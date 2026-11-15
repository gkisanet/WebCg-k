import { Readable } from "node:stream";
import { assetRecordSchema, storedAssetSchema } from "@webcg/contracts";
import { type AssetFiles, sha256 } from "./asset-files";

export function checkedStoredAsset(value: unknown, workspaceId: string) {
  const parsed = storedAssetSchema.safeParse(value);
  if (!parsed.success || parsed.data.workspaceId !== workspaceId)
    throw Error("stored_asset_integrity");
  return parsed.data;
}
export function checkedAssetRecord(
  value: unknown,
  workspaceId: string,
  id?: string,
  revision?: number,
) {
  const parsed = assetRecordSchema.safeParse(value);
  if (!parsed.success) throw Error("asset_record_integrity");
  const asset = parsed.data;
  const content = `/api/v2/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(asset.id)}/revisions/${asset.revision}/content`;
  if (
    asset.workspaceId !== workspaceId ||
    (id !== undefined && asset.id !== id) ||
    (revision !== undefined && asset.revision !== revision) ||
    asset.descriptor.id !== asset.id ||
    asset.descriptor.revision !== asset.revision ||
    asset.descriptor.url !== content
  )
    throw Error("asset_identity_integrity");
  if (
    asset.kind === "image" &&
    asset.original &&
    asset.original.url !== content.replace(/content$/, "original")
  )
    throw Error("asset_original_integrity");
  if (
    asset.kind === "font" &&
    asset.fontInfo &&
    (asset.fontInfo.weight !== asset.descriptor.weight ||
      asset.fontInfo.style !== asset.descriptor.style)
  )
    throw Error("asset_font_integrity");
  if (
    asset.kind === "image" &&
    asset.vector &&
    (asset.original?.mimeType !== "image/svg+xml" ||
      asset.vector.width !== asset.original.width ||
      asset.vector.height !== asset.original.height)
  )
    throw Error("asset_vector_integrity");
  return asset;
}
export async function checkedAssetBytes(
  files: AssetFiles,
  asset: { sha256: string; byteLength: number },
) {
  const bytes = await files.read(asset.sha256, asset.byteLength);
  if (bytes.length !== asset.byteLength || sha256(bytes) !== asset.sha256)
    throw Error("asset_bytes_integrity");
  return bytes;
}

/** Legacy/test adapters may use the bounded existing buffer reader; production local files stream. */
export async function checkedAssetStream(
  files: AssetFiles,
  asset: { sha256: string; byteLength: number },
  signal?: AbortSignal,
): Promise<Readable> {
  signal?.throwIfAborted();
  if (files.stream) return files.stream(asset.sha256, asset.byteLength, signal);
  const bytes = await checkedAssetBytes(files, asset);
  signal?.throwIfAborted();
  return Readable.from([bytes]);
}
