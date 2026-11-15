import {
  buildPlayoutOutputCandidate,
  canonicalJson,
  type GraphicDataAssets,
  type GraphicPublication,
  HTML_OUTPUT_RUNTIME_VERSION,
  type HtmlGraphicPublication,
  htmlPublicationSchema,
  htmlRequiredImages,
  isCuesheetHtml,
  isHtmlPlayoutInput,
  type OutputSyncManifest,
  type OutputSyncScope,
  outputSyncManifestPayload,
  outputSyncManifestSchema,
  type PlayoutOutputAsset,
  type PlayoutProject,
  parseGraphicPublication,
  playoutInputAssetDescriptors,
  RUNTIME_VERSION,
  resolveGraphicInstanceDocument,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import { sha256 } from "./asset-files";
import { checkedAssetRecord } from "./asset-integrity";
import { ApiError } from "./errors";
import { readHtmlFonts, validateHtmlImages } from "./html-assets";
import {
  jsonBytesWithin,
  outputPreparationBudget,
  storedBytes,
} from "./output-preparation-budget";
import { findAccessibleAsset } from "./resource-access";
import { validateUsageAssets } from "./usage-assets";
import type { WorkspaceScope } from "./workspaces";

export const outputSyncManifestBytes = 8 * 1024 * 1024;

/** No download, execution command, arbitrary URL fetch or renderer-ready assertion. */
export async function captureOutputSyncManifest(
  client: PoolClient,
  authority: WorkspaceScope,
  scope: OutputSyncScope,
  project: PlayoutProject,
  signal: AbortSignal,
): Promise<OutputSyncManifest> {
  const blocks = project.sequences.flatMap((sequence) => sequence.blocks);
  if (blocks.length > 500 || project.sequences.length > 500)
    throw new ApiError(413, "payload_too_large");
  const refs = new Map<
    string,
    { html: boolean; id: string; revision: number }
  >();
  for (const block of blocks) {
    const html = isCuesheetHtml(block.usage);
    const ref = isCuesheetHtml(block.usage)
      ? block.usage.ref
      : block.usage.instance.definitionRef;
    refs.set(canonicalJson([html, ref.id, ref.revision]), { html, ...ref });
  }
  const publications = new Map<string, GraphicPublication>();
  const htmlPublications = new Map<string, HtmlGraphicPublication>();
  let publicationBytes = 0;
  for (const [key, ref] of [...refs].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    signal.throwIfAborted();
    const table = ref.html ? "html_catalog_publications" : "publications";
    const column = ref.html ? "id" : "graphic_id";
    const params = [scope.workspaceId, ref.id, ref.revision];
    const size = (
      await client.query<{ bytes: number }>(
        `SELECT octet_length(document::text) AS bytes FROM v2_authoring.${table} WHERE workspace_id=$1 AND ${column}=$2 AND revision=$3 FOR SHARE`,
        params,
      )
    ).rows[0];
    if (!size) throw new ApiError(422, "publication_missing");
    publicationBytes += storedBytes(
      size.bytes,
      outputPreparationBudget.publicationBytes,
    );
    storedBytes(
      publicationBytes,
      outputPreparationBudget.publicationTotalBytes,
    );
    const row = (
      await client.query<{ document: unknown }>(
        `SELECT document FROM v2_authoring.${table} WHERE workspace_id=$1 AND ${column}=$2 AND revision=$3`,
        params,
      )
    ).rows[0];
    if (ref.html) {
      const value = htmlPublicationSchema.parse(row?.document);
      if (
        value.workspaceId !== scope.workspaceId ||
        value.id !== ref.id ||
        value.revision !== ref.revision
      )
        throw Error("output_sync_publication_integrity");
      htmlPublications.set(key, value);
    } else {
      const value = parseGraphicPublication(row?.document);
      if (
        value.workspaceId !== scope.workspaceId ||
        value.definition.id !== ref.id ||
        value.definition.revision !== ref.revision
      )
        throw Error("output_sync_publication_integrity");
      publications.set(key, value);
    }
  }
  const dataAssets: GraphicDataAssets = {
    schemaVersion: 1,
    workspaceId: scope.workspaceId,
    assets: [],
    assetFamilies: [],
  };
  for (const block of blocks) {
    signal.throwIfAborted();
    if (isCuesheetHtml(block.usage)) continue;
    const ref = block.usage.instance.definitionRef;
    const publication = publications.get(
      canonicalJson([false, ref.id, ref.revision]),
    );
    if (!publication) throw Error("output_sync_publication_integrity");
    await validateUsageAssets(client, authority, publication, block.usage);
    const document = resolveGraphicInstanceDocument(
      publication.definition,
      block.usage.instance,
    );
    for (const value of Object.values(block.usage.data.values)) {
      if (
        typeof value === "string" ||
        value.type === "family" ||
        document.assets.some(
          (a) => a.id === value.asset.id && a.revision === value.asset.revision,
        )
      )
        continue;
      const asset = await findAccessibleAsset(
        client,
        authority,
        value.asset.id,
        value.asset.revision,
        "workspace",
      );
      if (asset?.kind !== "image") throw new ApiError(422, "usage_invalid");
      const existing = dataAssets.assets.find((a) => a.id === asset.id);
      if (
        existing &&
        canonicalJson(existing) !== canonicalJson(asset.descriptor)
      )
        throw new ApiError(422, "usage_invalid");
      if (!existing) dataAssets.assets.push(asset.descriptor);
    }
  }
  const sequences: OutputSyncManifest["sequences"] = [];
  let layerBytes = 0;
  for (const sequence of project.sequences) {
    const layers: OutputSyncManifest["sequences"][number]["layers"] = [];
    for (const block of sequence.blocks) {
      signal.throwIfAborted();
      try {
        const candidate = buildPlayoutOutputCandidate(
          project,
          {
            expectedRevision: project.revision,
            sequenceId: sequence.id,
            blockId: block.id,
            profile: scope.profile,
          },
          {
            publications: [...publications.values()],
            htmlPublications: [...htmlPublications.values()],
            dataAssets,
          },
        );
        const layer = candidate.layers.find(
          (entry) => entry.block.id === block.id,
        );
        if (!layer) throw Error("output_sync_layer_missing");
        layerBytes += jsonBytesWithin(
          layer,
          outputSyncManifestBytes - layerBytes,
        );
        layers.push(layer);
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError(422, "usage_invalid");
      }
    }
    sequences.push({ id: sequence.id, revision: sequence.revision, layers });
  }
  const assets = new Map<string, PlayoutOutputAsset>();
  const dimensions = new Map<string, { width: number; height: number }>();
  const contents = new Map<string, number>();
  let assetBytes = 0;
  for (const { layers } of sequences)
    for (const { input } of layers) {
      if (isHtmlPlayoutInput(input)) {
        await readHtmlFonts(
          client,
          authority,
          input.document.fonts ?? [],
          "workspace",
        );
        await validateHtmlImages(
          client,
          authority,
          htmlRequiredImages(input.document, input.data),
          "workspace",
        );
      }
      for (const kind of ["image", "font"] as const)
        for (const descriptor of playoutInputAssetDescriptors(input, kind)) {
          signal.throwIfAborted();
          const key = canonicalJson([descriptor.id, descriptor.revision]);
          const old = assets.get(key);
          if (old) {
            if (
              old.kind !== kind ||
              canonicalJson(old.descriptor) !== canonicalJson(descriptor)
            )
              throw new ApiError(422, "usage_invalid");
            continue;
          }
          const found = await findAccessibleAsset(
            client,
            authority,
            descriptor.id,
            descriptor.revision,
            "workspace",
          );
          if (!found) throw new ApiError(422, "usage_invalid");
          const record = checkedAssetRecord(
            found,
            scope.workspaceId,
            descriptor.id,
            descriptor.revision,
          );
          if (
            record.kind !== kind ||
            canonicalJson(record.descriptor) !== canonicalJson(descriptor)
          )
            throw new ApiError(422, "usage_invalid");
          if (
            contents.has(record.sha256) &&
            contents.get(record.sha256) !== record.byteLength
          )
            throw Error("output_sync_asset_integrity");
          if (!contents.has(record.sha256)) {
            assetBytes += record.byteLength;
            storedBytes(assetBytes, 2 * 1024 * 1024 * 1024);
            contents.set(record.sha256, record.byteLength);
          }
          if (record.kind === "image") dimensions.set(key, record);
          assets.set(key, {
            kind: record.kind,
            id: record.id,
            revision: record.revision,
            sha256: record.sha256,
            byteLength: record.byteLength,
            descriptor: record.descriptor,
          } as PlayoutOutputAsset);
        }
      if (!isHtmlPlayoutInput(input))
        for (const family of input.document.assetFamilies)
          for (const variant of family.variants) {
            const key = canonicalJson([
              variant.asset.id,
              variant.asset.revision,
            ]);
            const asset = assets.get(key);
            const size = dimensions.get(key);
            if (
              asset?.kind !== "image" ||
              asset.sha256 !== variant.sha256 ||
              size?.width !== variant.pixelWidth ||
              size.height !== variant.pixelHeight
            )
              throw new ApiError(422, "usage_invalid");
          }
    }
  const manifest = outputSyncManifestSchema.parse({
    schemaVersion: 1,
    bundleId: "0".repeat(64),
    scope,
    project: { id: project.id, revision: project.revision },
    runtimeVersion: RUNTIME_VERSION,
    htmlRuntimeVersion: HTML_OUTPUT_RUNTIME_VERSION,
    dependencyStatus: sequences.some((s) =>
      s.layers.some((l) => isHtmlPlayoutInput(l.input)),
    )
      ? "runtime-check-required"
      : "managed-assets",
    sequences,
    assets: [...assets]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, asset]) => asset),
  });
  jsonBytesWithin(manifest, outputSyncManifestBytes);
  manifest.bundleId = sha256(Buffer.from(outputSyncManifestPayload(manifest)));
  return manifest;
}
