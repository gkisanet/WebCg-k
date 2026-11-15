import { createHash } from "node:crypto";
import { OPERATION_RESULT_CHUNK_BYTES } from "@webcg/contracts";
import type { PoolClient } from "pg";
import {
  type CuesheetResultPart,
  saveCuesheetResultIndex,
} from "./cuesheet-result-index";
import {
  CUESHEET_SCAN_HEAD_BYTES,
  CUESHEET_SCAN_ITEM_BYTES,
  type cuesheetResultBounds,
  visitCuesheetResult,
} from "./cuesheet-result-parts";
import { segmentedCuesheetResult } from "./cuesheet-segment-builder";
import { ApiError } from "./errors";
import type { Audit, Identity } from "./operation-result-cache";
import { digest } from "./operation-result-cache";
import type { WorkspaceScope } from "./workspaces";

// These bound one transferred/validated part, not total heap, DB TOAST or CPU.
export {
  CUESHEET_SCAN_HEAD_BYTES,
  CUESHEET_SCAN_ITEM_BYTES,
} from "./cuesheet-result-parts";

const chunkBytes = OPERATION_RESULT_CHUNK_BYTES;

/** The cache owns the authorized transaction, operation/audit locks and single
 * builder slot. Revalidate the complete receipt before returning one window.
 * Never retain the aggregate or increase the shared cache budget. */
export async function scanCuesheetResult(
  client: PoolClient,
  args: string[],
  scope: WorkspaceScope,
  audit: Audit,
  identity: Identity,
  bounds: Awaited<ReturnType<typeof cuesheetResultBounds>>,
  chunk?: { sha256: string; offset: number },
  signal?: AbortSignal,
  onProgress?: (items: number) => Promise<void>,
) {
  signal?.throwIfAborted();
  if (
    bounds.head_bytes > CUESHEET_SCAN_HEAD_BYTES ||
    bounds.item_bytes > CUESHEET_SCAN_ITEM_BYTES
  )
    return segmentedCuesheetResult(
      client,
      args,
      scope,
      audit,
      identity,
      bounds.item_count,
      chunk,
      signal,
      onProgress,
    );
  if (chunk && (chunk.offset < 0 || chunk.offset % chunkBytes !== 0))
    throw new ApiError(400, "invalid_request");
  const hash = createHash("sha256");
  const parts: CuesheetResultPart[] = [];
  const selected = chunk ? Buffer.allocUnsafe(chunkBytes) : undefined;
  let length = 0,
    selectedBytes = 0;
  await visitCuesheetResult(
    client,
    args,
    scope,
    audit,
    identity,
    async (text) => {
      signal?.throwIfAborted();
      const bytes = Buffer.from(text);
      const start = length;
      length += bytes.length;
      if (!Number.isSafeInteger(length)) throw Error("operation_result_size");
      hash.update(bytes);
      parts.push({ byteLength: bytes.length, sha256: digest(bytes) });
      if (chunk && selected) {
        const from = Math.max(chunk.offset, start);
        const to = Math.min(chunk.offset + chunkBytes, length);
        if (to > from) {
          bytes.copy(selected, from - chunk.offset, from - start, to - start);
          selectedBytes += to - from;
        }
      }
    },
    signal,
    onProgress,
  );
  signal?.throwIfAborted();
  const sha256 = hash.digest("hex");
  await saveCuesheetResultIndex(
    client,
    args,
    audit,
    { sha256, byteLength: length, parts },
    signal,
  );
  const metadata = {
    ...identity,
    status: "committed" as const,
    sha256,
    byteLength: length,
  };
  if (!chunk)
    return {
      ...metadata,
      encoding: "canonical-json-utf8" as const,
      chunkBytes,
    };
  if (chunk.sha256 !== sha256)
    throw new ApiError(409, "operation_result_changed");
  if (chunk.offset >= length) throw new ApiError(400, "invalid_request");
  const end = Math.min(chunk.offset + chunkBytes, length);
  if (!selected || selectedBytes !== end - chunk.offset)
    throw Error("operation_result_window");
  return {
    ...metadata,
    encoding: "base64" as const,
    offset: chunk.offset,
    nextOffset: end < length ? end : null,
    data: selected.subarray(0, selectedBytes).toString("base64"),
  };
}
