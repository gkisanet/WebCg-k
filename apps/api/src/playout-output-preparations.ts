import { createHash, randomUUID } from "node:crypto";
import {
  buildPlayoutOutputCandidate,
  canonicalJson,
  type GraphicDataAssets,
  type GraphicPublication,
  type HtmlGraphicPublication,
  htmlPublicationSchema,
  htmlRequiredImages,
  isCuesheetHtml,
  isHtmlPlayoutInput,
  type PlayoutOutputAsset,
  type PlayoutOutputCandidate,
  type PlayoutOutputPreparation,
  parseGraphicPublication,
  parsePlayoutOutputPreparation,
  playoutBlocksAtPosition,
  playoutInputAssetDescriptors,
  playoutOutputPreparationPayload,
  playoutOutputPreviewProject,
  preparePlayoutOutputSchema,
  previewPlayoutBlocks,
  resolveGraphicInstanceDocument,
  resolveHtmlCuesheetUsage,
  validateGraphicUsage,
  validatePlayoutSequence,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { type AssetFiles, sha256 } from "./asset-files";
import { checkedAssetStream } from "./asset-integrity";
import { pinOutputAlerts } from "./automation-output-alerts";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { readHtmlFonts, validateHtmlImages } from "./html-assets";
import { withHttpAbort } from "./http-abort";
import { ManagementOperations } from "./management-operations";
import {
  jsonBytesWithin,
  outputPreparationBudget,
  storedBytes,
} from "./output-preparation-budget";
import { checkedStoredProject } from "./project-integrity";
import { type AssetRecord, findAccessibleAsset } from "./resource-access";
import { validateUsageAssets } from "./usage-assets";
import { authorize, type WorkspaceScope } from "./workspaces";

export const playoutOutputAction = "playout.output.prepare";
export const playoutRehearsalPreparationAction = "playout.rehearsal.prepare";

/** Storage only: no lease acquisition, renderer command, or on-air projection. */
export class PlayoutOutputPreparationStore {
  private readonly writes: ManagementOperations;
  private readonly action: string;
  constructor(
    private readonly pool: Pool,
    private readonly files: AssetFiles | undefined,
    purpose: "authoring" | "rehearsal" = "authoring",
    private readonly beforeWrite?: (client: PoolClient) => Promise<void>,
  ) {
    this.action =
      purpose === "rehearsal"
        ? playoutRehearsalPreparationAction
        : playoutOutputAction;
    this.writes = new ManagementOperations(
      pool,
      [
        "draft.read",
        purpose === "rehearsal" ? "playout.rehearse" : "playout.edit",
        "asset.use",
      ],
      beforeWrite,
      (value, context) => {
        const { preparation } = this.checkedResult(
          value,
          context.scope,
          context.targetId,
        );
        if (preparation.candidate.project.revision !== context.revision)
          throw Error("output_preparation_audit_revision");
      },
    );
  }

  operation(scope: WorkspaceScope, key: string) {
    return this.writes.operation(scope, this.action, key).then((receipt) =>
      receipt.status === "committed"
        ? {
            ...receipt,
            result: this.checkedResult(receipt.result, scope),
          }
        : receipt,
    );
  }

  private checkedResult(
    value: unknown,
    scope: WorkspaceScope,
    projectId?: string,
    id?: string,
  ): { preparation: PlayoutOutputPreparation } {
    try {
      const result = z.strictObject({ preparation: z.unknown() }).parse(value);
      const preparation = parsePlayoutOutputPreparation(result.preparation);
      if (
        (id !== undefined && preparation.id !== id) ||
        preparation.candidate.workspaceId !== scope.workspaceId ||
        (projectId !== undefined &&
          preparation.candidate.project.id !== projectId) ||
        preparation.digest !==
          sha256(Buffer.from(playoutOutputPreparationPayload(preparation)))
      )
        throw new Error("output_preparation_integrity");
      return { preparation };
    } catch {
      // Broken stored snapshots/receipts are server failures, never caller errors.
      throw new Error("output_preparation_integrity");
    }
  }

  get(scope: WorkspaceScope, projectId: string, id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "asset.use"]);
      const result = await client.query<{ document: unknown }>(
        `SELECT document FROM v2_authoring.playout_output_preparations
         WHERE workspace_id=$1 AND project_id=$2 AND id=$3`,
        [scope.workspaceId, projectId, id],
      );
      if (!result.rows[0]) throw new ApiError(404, "not_found");
      return this.checkedResult(
        { preparation: result.rows[0].document },
        scope,
        projectId,
        id,
      );
    });
  }

  prepare(
    scope: WorkspaceScope,
    projectId: string,
    key: string,
    value: unknown,
    signal?: AbortSignal,
  ) {
    const active = AbortSignal.any([
      AbortSignal.timeout(outputPreparationBudget.runtimeMs),
      ...(signal ? [signal] : []),
    ]);
    if (key.startsWith("output-prep-") && !this.beforeWrite)
      throw new ApiError(403, "forbidden");
    const request = preparePlayoutOutputSchema.parse(value);
    if (
      request.automationRunId &&
      this.action !== playoutRehearsalPreparationAction
    )
      throw new ApiError(400, "invalid_request");
    return this.writes
      .write(
        {
          scope,
          action: this.action,
          key,
          targetId: projectId,
          ...(request.automationRunId
            ? { automation: { runId: request.automationRunId, projectId } }
            : {}),
        },
        request,
        async (client) => {
          active.throwIfAborted();
          const size = (
            await client.query<{ bytes: number }>(
              `SELECT octet_length(document::text) AS bytes FROM v2_authoring.playout_preparations
             WHERE workspace_id=$1 AND id=$2 FOR SHARE`,
              [scope.workspaceId, projectId],
            )
          ).rows[0];
          if (!size) throw new ApiError(404, "not_found");
          storedBytes(size.bytes, outputPreparationBudget.projectBytes);
          // Edits/conversions lock this same row FOR UPDATE. Capture all sequence
          // fields under one revision while allowing concurrent independent candidates.
          const row = await client.query<{
            document: unknown;
            revision: number;
          }>(
            `SELECT document,revision::float8 AS revision FROM v2_authoring.playout_preparations
           WHERE workspace_id=$1 AND id=$2 FOR SHARE`,
            [scope.workspaceId, projectId],
          );
          if (!row.rows[0]) throw new ApiError(404, "not_found");
          const project = checkedStoredProject(
            row.rows[0].document,
            scope.workspaceId,
            projectId,
            row.rows[0].revision,
          );
          if (project.schemaVersion !== 2)
            throw new ApiError(
              409,
              "playout_conversion_required",
              project.revision,
            );
          if (project.revision !== request.expectedRevision)
            throw new ApiError(409, "revision_conflict", project.revision);
          if (request.htmlPreview) {
            try {
              const preview = playoutOutputPreviewProject(project, request);
              project.sequences = preview.sequences;
            } catch {
              throw new ApiError(422, "usage_invalid");
            }
          }
          const sequence = project.sequences.find(
            (item) => item.id === request.sequenceId,
          );
          if (
            !sequence ||
            (request.blockId !== undefined &&
              !sequence.blocks.some((b) => b.id === request.blockId))
          )
            throw new ApiError(422, "timeline_invalid");
          try {
            validatePlayoutSequence(sequence);
          } catch {
            throw new ApiError(422, "timeline_invalid");
          }
          const blocks =
            request.positionGu !== undefined
              ? playoutBlocksAtPosition(sequence, request.positionGu)
              : previewPlayoutBlocks(sequence, request.blockId as string);
          if (
            blocks.some(
              (block) => !isCuesheetHtml(block.usage) && block.steps.length,
            )
          )
            throw new ApiError(422, "playout_output_static_only");
          // Plan every distinct publication before transferring any document.
          // SHARE locks preserve the measured version even during out-of-band repairs.
          const references = new Map<
            string,
            { kind: "native" | "html"; id: string; revision: number }
          >();
          for (const block of blocks) {
            const html = isCuesheetHtml(block.usage);
            const ref = isCuesheetHtml(block.usage)
              ? block.usage.ref
              : block.usage.instance.definitionRef;
            references.set(canonicalJson([html, ref.id, ref.revision]), {
              kind: html ? "html" : "native",
              ...ref,
            });
          }
          let publicationBytes = 0;
          for (const [, ref] of [...references].sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          )) {
            active.throwIfAborted();
            const found = (
              await client.query<{ bytes: number }>(
                ref.kind === "html"
                  ? "SELECT octet_length(document::text) AS bytes FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 AND revision=$3 FOR SHARE"
                  : "SELECT octet_length(document::text) AS bytes FROM v2_authoring.publications WHERE workspace_id=$1 AND graphic_id=$2 AND revision=$3 FOR SHARE",
                [scope.workspaceId, ref.id, ref.revision],
              )
            ).rows[0];
            if (!found) throw new ApiError(422, "publication_missing");
            publicationBytes += storedBytes(
              found.bytes,
              outputPreparationBudget.publicationBytes,
            );
            storedBytes(
              publicationBytes,
              outputPreparationBudget.publicationTotalBytes,
            );
          }
          const publications = new Map<string, GraphicPublication>();
          const htmlPublications = new Map<string, HtmlGraphicPublication>();
          const dataAssets: GraphicDataAssets = {
            schemaVersion: 1,
            workspaceId: scope.workspaceId,
            assets: [],
            assetFamilies: [],
          };
          for (const block of blocks) {
            active.throwIfAborted();
            if (isCuesheetHtml(block.usage)) {
              const ref = block.usage.ref;
              const refKey = canonicalJson([ref.id, ref.revision]);
              let publication = htmlPublications.get(refKey);
              if (!publication) {
                const found = await client.query<{ document: unknown }>(
                  "SELECT document FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 AND revision=$3",
                  [scope.workspaceId, ref.id, ref.revision],
                );
                if (!found.rows[0])
                  throw new ApiError(422, "publication_missing");
                publication = htmlPublicationSchema.parse(
                  found.rows[0].document,
                );
                htmlPublications.set(refKey, publication);
              }
              try {
                resolveHtmlCuesheetUsage(publication, block.usage);
              } catch {
                throw new ApiError(422, "usage_invalid");
              }
              continue;
            }
            const ref = block.usage.instance.definitionRef;
            const refKey = canonicalJson([ref.id, ref.revision]);
            let publication = publications.get(refKey);
            if (!publication) {
              const found = await client.query<{ document: unknown }>(
                `SELECT document FROM v2_authoring.publications
               WHERE workspace_id=$1 AND graphic_id=$2 AND revision=$3`,
                [scope.workspaceId, ref.id, ref.revision],
              );
              if (!found.rows[0])
                throw new ApiError(422, "publication_missing");
              publication = parseGraphicPublication(found.rows[0].document);
              publications.set(refKey, publication);
            }
            try {
              validateGraphicUsage(publication, block.usage);
            } catch {
              throw new ApiError(422, "usage_invalid");
            }
            await validateUsageAssets(client, scope, publication, block.usage);
            const document = resolveGraphicInstanceDocument(
              publication.definition,
              block.usage.instance,
            );
            for (const source of Object.values(block.usage.data.values)) {
              if (typeof source === "string" || source.type === "family")
                continue;
              if (
                document.assets.some(
                  (asset) =>
                    asset.id === source.asset.id &&
                    asset.revision === source.asset.revision,
                )
              )
                continue;
              const asset = await findAccessibleAsset(
                client,
                scope,
                source.asset.id,
                source.asset.revision,
                "workspace",
              );
              if (asset?.kind !== "image")
                throw new ApiError(422, "usage_invalid");
              const existing = dataAssets.assets.find((a) => a.id === asset.id);
              if (
                existing &&
                canonicalJson(existing) !== canonicalJson(asset.descriptor)
              )
                throw new ApiError(422, "usage_invalid");
              if (!existing) dataAssets.assets.push(asset.descriptor);
            }
          }
          let candidate: PlayoutOutputCandidate;
          let layerBytes = 0;
          try {
            candidate = buildPlayoutOutputCandidate(project, request, {
              publications: [...publications.values()],
              dataAssets,
              htmlPublications: [...htmlPublications.values()],
              acceptLayer: (layer) => {
                active.throwIfAborted();
                layerBytes += jsonBytesWithin(
                  layer,
                  outputPreparationBudget.resultBytes - layerBytes,
                );
              },
            });
          } catch (error) {
            if (error instanceof ApiError) throw error;
            active.throwIfAborted();
            throw new ApiError(422, "usage_invalid");
          }
          await pinOutputAlerts(client, scope.workspaceId, candidate.layers);
          const envelope = {
            id: randomUUID(),
            createdAt: new Date().toISOString(),
            status: "candidate" as const,
            digest: "0".repeat(64),
            candidate,
            assets: [] as PlayoutOutputAsset[],
          };
          const remaining =
            outputPreparationBudget.resultBytes -
            jsonBytesWithin(
              { preparation: envelope },
              outputPreparationBudget.resultBytes,
            );
          const assets = await this.manifest(
            client,
            scope,
            candidate,
            remaining,
            active,
          );
          const preparation = parsePlayoutOutputPreparation({
            ...envelope,
            digest: sha256(
              Buffer.from(
                playoutOutputPreparationPayload({ candidate, assets }),
              ),
            ),
            candidate,
            assets,
          });
          const result = { preparation };
          jsonBytesWithin(result, outputPreparationBudget.resultBytes);
          active.throwIfAborted();
          await client.query(
            `INSERT INTO v2_authoring.playout_output_preparations
           (workspace_id,project_id,id,document,created_at) VALUES($1,$2,$3,$4::jsonb,$5)`,
            [
              scope.workspaceId,
              projectId,
              preparation.id,
              JSON.stringify(preparation),
              preparation.createdAt,
            ],
          );
          return {
            result,
            beforeRevision: project.revision,
            afterRevision: project.revision,
            changedSections: ["output.candidate"],
          };
        },
      )
      .then((result) => this.checkedResult(result, scope, projectId));
  }

  private async manifest(
    client: PoolClient,
    scope: WorkspaceScope,
    candidate: PlayoutOutputCandidate,
    remaining: number,
    signal: AbortSignal,
  ): Promise<PlayoutOutputAsset[]> {
    const records = new Map<string, AssetRecord>();
    const assets: PlayoutOutputAsset[] = [];
    let manifestBytes = 0,
      contentBytes = 0;
    const contents = new Map<string, AssetRecord>();
    for (const { input } of candidate.layers) {
      signal.throwIfAborted();
      if ("kind" in input && input.kind === "html") {
        await readHtmlFonts(
          client,
          scope,
          input.document.fonts ?? [],
          "workspace",
        );
        await validateHtmlImages(
          client,
          scope,
          htmlRequiredImages(input.document, input.data),
          "workspace",
        );
      }
      for (const kind of ["image", "font"] as const) {
        for (const descriptor of playoutInputAssetDescriptors(input, kind)) {
          const key = canonicalJson([descriptor.id, descriptor.revision]);
          let record = records.get(key);
          if (!record) {
            record =
              (await findAccessibleAsset(
                client,
                scope,
                descriptor.id,
                descriptor.revision,
                "workspace",
              )) ?? undefined;
            if (!record) throw new ApiError(422, "usage_invalid");
            records.set(key, record);
            const contentKey = canonicalJson([
              record.sha256,
              record.byteLength,
            ]);
            if (!contents.has(contentKey)) {
              contentBytes += storedBytes(record.byteLength, 68 * 1024 * 1024);
              storedBytes(
                contentBytes,
                outputPreparationBudget.assetTotalBytes,
              );
              contents.set(contentKey, record);
            }
            // Never project the StoredAsset original/metadata/access fields.
            const common = {
              id: record.id,
              revision: record.revision,
              sha256: record.sha256,
              byteLength: record.byteLength,
            };
            const asset: PlayoutOutputAsset =
              record.kind === "image"
                ? { ...common, kind: "image", descriptor: record.descriptor }
                : { ...common, kind: "font", descriptor: record.descriptor };
            manifestBytes +=
              (assets.length ? 1 : 0) +
              jsonBytesWithin(
                asset,
                remaining - manifestBytes - (assets.length ? 1 : 0),
              );
            assets.push(asset);
          }
          if (
            record.kind !== kind ||
            canonicalJson(record.descriptor) !== canonicalJson(descriptor)
          )
            throw new ApiError(422, "usage_invalid");
        }
      }
      if (isHtmlPlayoutInput(input)) continue;
      for (const family of input.document.assetFamilies) {
        for (const variant of family.variants) {
          const record = records.get(
            canonicalJson([variant.asset.id, variant.asset.revision]),
          );
          if (
            record?.kind !== "image" ||
            record.sha256 !== variant.sha256 ||
            record.width !== variant.pixelWidth ||
            record.height !== variant.pixelHeight
          )
            throw new ApiError(422, "usage_invalid");
        }
      }
    }
    // No file is read until all identities, descriptors and byte budgets pass.
    for (const asset of contents.values()) {
      signal.throwIfAborted();
      if (!this.files) throw new ApiError(503, "asset_unavailable");
      const stream = await checkedAssetStream(this.files, asset, signal).catch(
        () => {
          throw new ApiError(503, "asset_unavailable");
        },
      );
      const abort = () => {
        stream.destroy(Error("preparation_cancelled"));
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      try {
        const hash = createHash("sha256");
        let bytes = 0;
        for await (const part of stream) {
          signal.throwIfAborted();
          const data = Buffer.isBuffer(part) ? part : Buffer.from(part);
          bytes += data.length;
          if (bytes > asset.byteLength) throw Error("asset_bytes_integrity");
          hash.update(data);
        }
        if (bytes !== asset.byteLength || hash.digest("hex") !== asset.sha256)
          throw Error("asset_bytes_integrity");
      } catch {
        throw new ApiError(503, "asset_unavailable");
      } finally {
        signal.removeEventListener("abort", abort);
        stream.destroy();
      }
    }
    return assets.sort((a, b) => {
      const left = canonicalJson([a.id, a.revision]);
      const right = canonicalJson([b.id, b.revision]);
      return left < right ? -1 : left > right ? 1 : 0;
    });
  }
}

export function registerPlayoutOutputRoutes(
  app: FastifyInstance,
  pool: Pool,
  files: AssetFiles | undefined,
) {
  const store = new PlayoutOutputPreparationStore(pool, files);
  const base =
    "/api/v2/workspaces/:workspaceId/playout-projects/:projectId/output-preparations";
  const params = z.strictObject({
    workspaceId: resourceId,
    projectId: resourceId,
  });
  app.post(base, async (request, reply) => {
    const { workspaceId, projectId } = params.parse(request.params);
    const result = await withHttpAbort(reply, (signal) =>
      store.prepare(
        { workspaceId, actorId: request.actorId },
        projectId,
        operationKey.parse(request.headers["idempotency-key"]),
        request.body,
        signal,
      ),
    );
    return reply.code(201).send(result);
  });
  app.get(`${base}/:preparationId`, (request) => {
    const { workspaceId, projectId, preparationId } = params
      .extend({ preparationId: resourceId })
      .parse(request.params);
    return store.get(
      { workspaceId, actorId: request.actorId },
      projectId,
      preparationId,
    );
  });
  return store;
}
