import { canonicalJson, type GraphicPublication } from "@webcg/contracts";
import type { PoolClient } from "pg";
import type { AssetFiles } from "./asset-files";
import { sha256 } from "./asset-files";
import { ApiError } from "./errors";
import { type AssetRecord, findAccessibleAsset } from "./resource-access";
import {
  emptyImageReferences,
  staticEditorFontIssues,
  staticEditorImageOutputIssues,
  staticEditorVectorIssues,
  validEmptyImage,
} from "./static-editor-assets";
import type { WorkspaceScope } from "./workspaces";

/** Validate every descriptor retained in the immutable result, including unused catalogs.
 * Never fetch a caller-supplied URL: only the trusted content-addressed store is read.
 */
export async function publicationAssets(
  client: PoolClient,
  scope: WorkspaceScope,
  publication: GraphicPublication,
  files: AssetFiles | undefined,
) {
  const scene = publication.definition.base;
  const source = publication.definition.editorSource;
  const emptyImages = emptyImageReferences(scene, source);
  const records: AssetRecord[] = [];
  for (const catalog of ["assets", "fonts"] as const) {
    for (const descriptor of scene[catalog]) {
      const asset = await findAccessibleAsset(
        client,
        scope,
        descriptor.id,
        descriptor.revision,
      );
      if (
        !asset ||
        asset.kind !== (catalog === "assets" ? "image" : "font") ||
        canonicalJson(asset.descriptor) !== canonicalJson(descriptor)
      )
        throw new ApiError(422, "publication_blocked");
      if (!files) throw new ApiError(503, "asset_unavailable");
      try {
        const bytes = await files.read(asset.sha256, asset.byteLength);
        if (bytes.length !== asset.byteLength || sha256(bytes) !== asset.sha256)
          throw new Error("asset_integrity_mismatch");
        if (
          emptyImages.has(canonicalJson([asset.id, asset.revision])) &&
          !(await validEmptyImage(asset, bytes))
        )
          throw new Error("editor_empty_image_invalid");
      } catch {
        throw new ApiError(422, "publication_blocked");
      }
      records.push(asset);
    }
  }
  const images = new Map(
    records
      .filter((asset) => asset.kind === "image")
      .map((asset) => [asset.id, asset]),
  );
  if (
    staticEditorFontIssues(source, records).length ||
    staticEditorVectorIssues(source, records).length ||
    (await staticEditorImageOutputIssues(client, scope, source, scene, records))
      .length ||
    [...emptyImages.values()].some(
      ({ ref }) => images.get(ref.id)?.revision !== ref.revision,
    )
  )
    throw new ApiError(422, "publication_blocked");
  for (const family of scene.assetFamilies) {
    for (const variant of family.variants) {
      const asset = images.get(variant.asset.id);
      if (
        asset?.kind !== "image" ||
        asset.revision !== variant.asset.revision ||
        asset.sha256 !== variant.sha256 ||
        asset.width !== variant.pixelWidth ||
        asset.height !== variant.pixelHeight
      )
        throw new ApiError(422, "publication_blocked");
    }
  }
  return records.map((asset) => ({
    id: asset.id,
    revision: asset.revision,
    kind: asset.kind,
    name: asset.name,
    sha256: asset.sha256,
    byteLength: asset.byteLength,
    workspaceUsable: asset.access.workspaceUsable,
  }));
}
