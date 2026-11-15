import { canonicalJson, OPERATION_RESULT_CHUNK_BYTES } from "@webcg/contracts";
import type { PoolClient } from "pg";
import { ApiError } from "./errors";
import type { ManagementResultCheck } from "./management-operations";
import {
  type Audit,
  digest,
  entryBudget,
  type OperationCacheBuilder,
  sourceBudget,
  startOperationCache,
  where,
} from "./operation-result-cache";
import { jsonBytesWithin, storedBytes } from "./output-preparation-budget";

/** The action-specific reader's full check must be reused without transforming
 * historical JSON. This bounds cold input, not heap/CPU; legacy stays recoverable. */
export function boundedOperationBuilder(
  check: ManagementResultCheck,
): OperationCacheBuilder {
  return async (client, args, scope, audit, identity, signal) => {
    const size = (
      await client.query<{ bytes: number }>(
        `SELECT octet_length(result::text) AS bytes FROM v2_authoring.operations WHERE ${where}`,
        args,
      )
    ).rows[0];
    if (!size) throw Error("operation_receipt_missing");
    if (storedBytes(size.bytes, Number.MAX_SAFE_INTEGER) > sourceBudget)
      return undefined;
    signal?.throwIfAborted();
    const row = (
      await client.query<{ result: unknown }>(
        `SELECT result FROM v2_authoring.operations WHERE ${where}`,
        args,
      )
    ).rows[0];
    signal?.throwIfAborted();
    if (!row) throw Error("operation_receipt_missing");
    check(row.result, {
      scope,
      action: identity.action,
      targetId: audit.target_id,
      revision: audit.after_revision,
    });
    const receipt = {
      status: "committed",
      action: identity.action,
      key: identity.key,
      result: row.result,
    };
    return storeOperationReceipt(client, args, audit, receipt, signal);
  };
}

export async function storeOperationReceipt(
  client: PoolClient,
  args: string[],
  audit: Audit,
  receipt: unknown,
  signal?: AbortSignal,
) {
  try {
    jsonBytesWithin(receipt, entryBudget);
  } catch (error) {
    if (error instanceof ApiError && error.status === 413) return undefined;
    throw error;
  }
  signal?.throwIfAborted();
  const bytes = Buffer.from(canonicalJson(receipt));
  await startOperationCache(client, args, audit, signal);
  for (
    let offset = 0;
    offset < bytes.length;
    offset += OPERATION_RESULT_CHUNK_BYTES
  ) {
    signal?.throwIfAborted();
    const part = bytes.subarray(offset, offset + OPERATION_RESULT_CHUNK_BYTES);
    await client.query(
      `INSERT INTO v2_authoring.operation_result_chunks
          (workspace_id,actor_id,action,key,ordinal,sha256,byte_length,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        ...args,
        offset / OPERATION_RESULT_CHUNK_BYTES,
        digest(part),
        part.length,
        part,
      ],
    );
  }
  signal?.throwIfAborted();
  const sha256 = digest(bytes);
  await client.query(
    `UPDATE v2_authoring.operation_result_cache SET sha256=$5,byte_length=$6 WHERE ${where}`,
    [...args, sha256, bytes.length],
  );
  return { sha256, byte_length: bytes.length };
}
