import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import {
  operationResultChunkSchema,
  operationResultManifestSchema,
  type WorkspaceOperationAction,
} from "@webcg/contracts";
import type { WebCgApi } from "./api-client";
import { McpFailure } from "./errors";
import { prepareOperationDownload } from "./operation-prepare";
import { writeVerifiedChunks } from "./verified-file";

/** Explicit file recovery: never concatenate a large result into MCP tool output or overwrite a file. */
export async function downloadOperationResult(
  api: Pick<WebCgApi, "get"> & Partial<Pick<WebCgApi, "prepareResult">>,
  input: {
    workspaceId: string;
    action: WorkspaceOperationAction;
    key: string;
    output: string;
    maxBytes?: number;
    prepare?: { id?: string; timeoutMs?: number };
  },
  signal?: AbortSignal,
) {
  if (!isAbsolute(input.output)) throw new McpFailure("invalid_request");
  const limit = input.maxBytes ?? 256 * 1024 * 1024;
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new McpFailure("invalid_request");
  const segments = ["operations", input.action, input.key, "result"];
  const manifest = operationResultManifestSchema.parse(
    input.prepare
      ? await prepareOperationDownload(
          api,
          {
            ...input,
            id: input.prepare.id ?? randomUUID(),
            timeoutMs: input.prepare.timeoutMs,
          },
          signal,
        )
      : await api.get(input.workspaceId, segments, {}, signal),
  );
  const identity = (value: {
    workspaceId: string;
    action: string;
    key: string;
  }) =>
    value.workspaceId === input.workspaceId &&
    value.action === input.action &&
    value.key === input.key;
  if (!identity(manifest)) throw new McpFailure("invalid_response");
  if (manifest.status === "unknown") return { status: "unknown" as const };
  if (manifest.byteLength > limit) throw new McpFailure("response_too_large");
  const result = await writeVerifiedChunks(
    input.output,
    manifest,
    async (offset) => {
      const chunk = operationResultChunkSchema.parse(
        await api.get(
          input.workspaceId,
          [...segments, "chunks"],
          { sha256: manifest.sha256, offset },
          signal,
        ),
      );
      if (!identity(chunk)) throw new McpFailure("invalid_response");
      return chunk;
    },
    signal,
  );
  return { status: "committed" as const, ...result };
}
