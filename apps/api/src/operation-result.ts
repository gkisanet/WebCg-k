import { createHash } from "node:crypto";
import {
  canonicalJson,
  matchesWorkspaceOperation,
  OPERATION_RESULT_CHUNK_BYTES,
  type WorkspaceOperationAction,
} from "@webcg/contracts";
import { ApiError } from "./errors";

/** This bounds wire transfers, not the underlying authorized reader's heap use.
 * Every request must call the original current-authority reader before reaching here. */
export function operationResultTransfer(
  receipt: unknown,
  identity: {
    workspaceId: string;
    action: WorkspaceOperationAction;
    key: string;
  },
  chunk?: { sha256: string; offset: number },
) {
  if (!matchesWorkspaceOperation(receipt, identity.action, identity.key))
    throw Error("operation_result_integrity");
  if ((receipt as { status: string }).status === "unknown") {
    if (chunk) throw new ApiError(404, "not_found");
    return { ...identity, status: "unknown" as const };
  }
  const bytes = Buffer.from(canonicalJson(receipt));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const metadata = {
    ...identity,
    status: "committed" as const,
    sha256,
    byteLength: bytes.length,
  };
  if (!chunk)
    return {
      ...metadata,
      encoding: "canonical-json-utf8" as const,
      chunkBytes: OPERATION_RESULT_CHUNK_BYTES,
    };
  if (chunk.sha256 !== sha256)
    throw new ApiError(409, "operation_result_changed");
  if (
    chunk.offset >= bytes.length ||
    chunk.offset % OPERATION_RESULT_CHUNK_BYTES !== 0
  )
    throw new ApiError(400, "invalid_request");
  const end = Math.min(
    chunk.offset + OPERATION_RESULT_CHUNK_BYTES,
    bytes.length,
  );
  return {
    ...metadata,
    encoding: "base64" as const,
    offset: chunk.offset,
    nextOffset: end < bytes.length ? end : null,
    data: bytes.subarray(chunk.offset, end).toString("base64"),
  };
}
