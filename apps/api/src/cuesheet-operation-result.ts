import { createHash } from "node:crypto";
import {
  cuesheetActionSchema,
  OPERATION_RESULT_CHUNK_BYTES,
  type WorkspaceOperationAction,
} from "@webcg/contracts";
import type { Pool, PoolClient } from "pg";
import { readCuesheetResultIndex } from "./cuesheet-result-index";
import {
  cuesheetResultBounds,
  visitCuesheetResult,
} from "./cuesheet-result-parts";
import { scanCuesheetResult } from "./cuesheet-result-scan";
import {
  type Audit,
  cachedOperationResult,
  entryBudget,
  type Identity,
  sourceBudget,
  startOperationCache,
  where,
} from "./operation-result-cache";
import type { WorkspaceScope } from "./workspaces";

const chunkBytes = OPERATION_RESULT_CHUNK_BYTES;
const headBudget = 512 * 1024;
const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** Only these eight readers have exactly the authority/integrity contract below.
 * Other actions need their own explicit policy; do not infer their rights from this cache. */
export function isCachedCuesheetAction(action: WorkspaceOperationAction) {
  return (
    action === "cuesheet.design.apply" ||
    cuesheetActionSchema.safeParse(action).success
  );
}

/** Cache normal results; scan larger supported parts without an aggregate receipt.
 * undefined still preserves the original reader for parts beyond scan budgets. */
export async function cuesheetOperationResult(
  pool: Pool,
  scope: WorkspaceScope,
  identity: Identity,
  chunk?: { sha256: string; offset: number },
  signal?: AbortSignal,
  onProgress?: (items: number) => Promise<void>,
) {
  if (!isCachedCuesheetAction(identity.action))
    throw Error("cuesheet_transfer_identity");
  let scanBounds: Awaited<ReturnType<typeof cuesheetResultBounds>> | undefined;
  return cachedOperationResult(
    pool,
    scope,
    identity,
    ["draft.read", "cuesheet.edit"],
    async (client, args, scope, audit, identity, signal) => {
      const bounds = await cuesheetResultBounds(client, args);
      if (
        bounds.bytes > sourceBudget ||
        bounds.head_bytes > headBudget ||
        bounds.item_bytes > chunkBytes
      ) {
        scanBounds = bounds;
        return undefined;
      }

      await startOperationCache(client, args, audit, signal);
      return build(client, args, scope, audit, identity, signal, onProgress);
    },
    chunk,
    signal,
    {
      read: (client, args, _scope, audit, currentIdentity, abort) =>
        readCuesheetResultIndex(
          client,
          args,
          audit,
          currentIdentity,
          chunk,
          abort,
        ),
      build: async (
        client,
        args,
        currentScope,
        audit,
        currentIdentity,
        abort,
      ) => {
        if (!scanBounds) throw Error("cuesheet_scan_bounds_missing");
        return scanCuesheetResult(
          client,
          args,
          currentScope,
          audit,
          currentIdentity,
          scanBounds,
          chunk,
          abort,
          onProgress,
        );
      },
    },
  );
}

async function build(
  client: PoolClient,
  args: string[],
  scope: WorkspaceScope,
  audit: Audit,
  identity: Identity,
  signal?: AbortSignal,
  onProgress?: (items: number) => Promise<void>,
) {
  const hash = createHash("sha256");
  let buffer = Buffer.allocUnsafe(chunkBytes),
    used = 0,
    ordinal = 0,
    length = 0;
  const flush = async () => {
    signal?.throwIfAborted();
    const bytes = buffer.subarray(0, used);
    await client.query(
      `INSERT INTO v2_authoring.operation_result_chunks
      (workspace_id,actor_id,action,key,ordinal,sha256,byte_length,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [...args, ordinal++, digest(bytes), used, bytes],
    );
    buffer = Buffer.allocUnsafe(chunkBytes);
    used = 0;
  };
  const append = async (text: string) => {
    signal?.throwIfAborted();
    const bytes = Buffer.from(text);
    length += bytes.length;
    if (length > entryBudget) throw Error("operation_cache_size");
    hash.update(bytes);
    for (let offset = 0; offset < bytes.length; ) {
      const count = Math.min(chunkBytes - used, bytes.length - offset);
      bytes.copy(buffer, used, offset, offset + count);
      used += count;
      offset += count;
      if (used === chunkBytes) await flush();
    }
  };
  await visitCuesheetResult(
    client,
    args,
    scope,
    audit,
    identity,
    append,
    signal,
    onProgress,
  );
  if (used) await flush();
  const sha256 = hash.digest("hex");
  signal?.throwIfAborted();
  await client.query(
    `UPDATE v2_authoring.operation_result_cache SET sha256=$5,byte_length=$6 WHERE ${where}`,
    [...args, sha256, length],
  );
  return { sha256, byte_length: length };
}
