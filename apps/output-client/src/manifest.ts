import { createHash } from "node:crypto";
import {
  canonicalJson,
  type OutputSyncManifest,
  type OutputSyncScope,
  outputSyncManifestPayload,
  outputSyncManifestSchema,
} from "@webcg/contracts";
import { SyncError } from "./config";

export const digest = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
export const scopeKey = (scope: OutputSyncScope) => canonicalJson(scope);
export function checkedManifest(
  value: unknown,
  scope?: OutputSyncScope,
): OutputSyncManifest {
  const parsed = outputSyncManifestSchema.safeParse(value);
  if (
    !parsed.success ||
    Buffer.byteLength(JSON.stringify(value)) > 8 * 1024 ** 2
  )
    throw new SyncError("invalid_manifest");
  const manifest = parsed.data;
  if (
    digest(outputSyncManifestPayload(manifest)) !== manifest.bundleId ||
    (scope && scopeKey(scope) !== scopeKey(manifest.scope))
  )
    throw new SyncError("manifest_integrity");
  let total = 0;
  const seen = new Map<string, { byteLength: number; kind: string }>();
  for (const asset of manifest.assets) {
    const old = seen.get(asset.sha256);
    if (old && (old.byteLength !== asset.byteLength || old.kind !== asset.kind))
      throw new SyncError("manifest_integrity");
    if (!old) {
      seen.set(asset.sha256, asset);
      total += asset.byteLength;
    }
  }
  if (total > 2 * 1024 ** 3) throw new SyncError("manifest_too_large");
  return manifest;
}
export function uniqueAssets(manifest: OutputSyncManifest) {
  return [
    ...new Map(manifest.assets.map((asset) => [asset.sha256, asset])).values(),
  ];
}
export async function boundedJson(response: Response, maximum: number) {
  if (!response.body) throw new SyncError("invalid_response");
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maximum) throw new SyncError("response_too_large");
      chunks.push(Buffer.from(next.value));
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error instanceof SyncError
      ? error
      : new SyncError("invalid_response");
  } finally {
    reader.releaseLock();
  }
}
