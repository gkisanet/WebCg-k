import { createHash } from "node:crypto";
import {
  canonicalJson,
  type DocumentIdentity,
  OPERATION_RESULT_CHUNK_BYTES,
} from "@webcg/contracts";
import type { Pool, PoolClient } from "pg";
import { checkedNativePublication } from "./authoring-integrity";
import { transaction } from "./db";
import { ApiError } from "./errors";
import { jsonBytesWithin, storedBytes } from "./output-preparation-budget";
import { checkedStoredProject } from "./project-integrity";
import { assertResourceActive } from "./resource-lifecycle-state";
import { authorize, type WorkspaceScope } from "./workspaces";

export const documentTransferBudget = {
  sourceBytes: 120 * 1024 * 1024,
  resultBytes: 128 * 1024 * 1024,
  cacheBytes: 256 * 1024 * 1024,
  cacheEntries: 256,
  validSeconds: 1800,
} as const;
const partBytes = OPERATION_RESULT_CHUNK_BYTES;
const where = "workspace_id=$1 AND kind=$2 AND resource_id=$3 AND revision=$4";
const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
type Cached = { sha256: string; byte_length: number };

/** Explicit stored-document export. No v1 project conversion or live source status.
 * Cold validation assembles one bounded source; warm reads only metadata/chunks.
 * The budget is logical, not a hard JS/PG heap, CPU or physical disk quota. */
export async function documentTransfer(
  pool: Pool,
  scope: WorkspaceScope,
  identity: DocumentIdentity,
  chunk?: { sha256: string; offset: number },
  signal?: AbortSignal,
) {
  if (identity.workspaceId !== scope.workspaceId)
    throw Error("document_transfer_identity");
  const args = [
    scope.workspaceId,
    identity.kind,
    identity.id,
    identity.revision,
  ];
  const project = identity.kind === "playout-project";
  const table = project ? "playout_preparations" : "publications";
  const sourceWhere = project
    ? "workspace_id=$1 AND id=$2"
    : "workspace_id=$1 AND graphic_id=$2 AND revision=$3";
  const sourceArgs = project
    ? [scope.workspaceId, identity.id]
    : [scope.workspaceId, identity.id, identity.revision];
  return transaction(pool, async (client) => {
    signal?.throwIfAborted();
    await authorize(client, scope, ["draft.read"]);
    const source = (
      await client.query<{ revision: number }>(
        `SELECT revision::float8 AS revision FROM v2_authoring.${table} WHERE ${sourceWhere} FOR SHARE`,
        sourceArgs,
      )
    ).rows[0];
    if (!source) throw new ApiError(404, "not_found");
    if (project)
      await assertResourceActive(
        client,
        scope.workspaceId,
        "project",
        identity.id,
      );
    if (!Number.isSafeInteger(source.revision) || source.revision < 1)
      throw Error("document_source_revision");
    if (source.revision !== identity.revision)
      throw new ApiError(409, "revision_conflict", source.revision);
    const cached = async () =>
      (
        await client.query<Cached>(
          `SELECT sha256,byte_length::float8 AS byte_length FROM v2_authoring.document_transfer_cache
       WHERE ${where} AND expires_at>clock_timestamp() FOR SHARE`,
          args,
        )
      ).rows[0];
    let entry = await cached();
    if (!entry) {
      // One cold builder across API processes. Readers of valid caches need no builder lock.
      const lock = (
        await client.query<{ locked: boolean }>(
          "SELECT pg_try_advisory_xact_lock(20261016, 5501) AS locked",
        )
      ).rows[0];
      if (!lock?.locked) throw new ApiError(429, "workload_unavailable");
      entry = await cached();
      if (!entry) {
        const size = (
          await client.query<{ bytes: number }>(
            `SELECT octet_length(document::text) AS bytes FROM v2_authoring.${table} WHERE ${sourceWhere}`,
            sourceArgs,
          )
        ).rows[0];
        storedBytes(size?.bytes, documentTransferBudget.sourceBytes);
        signal?.throwIfAborted();
        await reserveCache(client);
        signal?.throwIfAborted();
        await client.query(
          `DELETE FROM v2_authoring.document_transfer_cache WHERE ${where}`,
          args,
        );
        const row = (
          await client.query<{ document: unknown }>(
            `SELECT document FROM v2_authoring.${table} WHERE ${sourceWhere}`,
            sourceArgs,
          )
        ).rows[0];
        if (!row) throw Error("document_source_missing");
        signal?.throwIfAborted();
        if (project)
          checkedStoredProject(
            row.document,
            scope.workspaceId,
            identity.id,
            identity.revision,
          );
        else
          checkedNativePublication(
            row.document,
            scope.workspaceId,
            identity.id,
            identity.revision,
          );
        jsonBytesWithin(row.document, documentTransferBudget.resultBytes);
        signal?.throwIfAborted();
        const bytes = Buffer.from(canonicalJson(row.document));
        entry = { sha256: digest(bytes), byte_length: bytes.length };
        await client.query(
          `INSERT INTO v2_authoring.document_transfer_cache(workspace_id,kind,resource_id,revision,sha256,byte_length,expires_at)
           VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '30 minutes')`,
          [...args, entry.sha256, entry.byte_length],
        );
        for (
          let start = 0, ordinal = 0;
          start < bytes.length;
          start += partBytes, ordinal++
        ) {
          signal?.throwIfAborted();
          const part = bytes.subarray(start, start + partBytes);
          await client.query(
            `INSERT INTO v2_authoring.document_transfer_chunks(workspace_id,kind,resource_id,revision,ordinal,sha256,byte_length,data)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
            [...args, ordinal, digest(part), part.length, part],
          );
        }
      }
    }
    signal?.throwIfAborted();
    if (
      !/^[0-9a-f]{64}$/.test(entry.sha256) ||
      !Number.isSafeInteger(entry.byte_length) ||
      entry.byte_length < 1 ||
      entry.byte_length > documentTransferBudget.resultBytes
    )
      throw Error("document_cache_integrity");
    const shape = (
      await client.query<{ count: number; bytes: number; invalid: number }>(
        `SELECT count(*)::int AS count,coalesce(sum(byte_length),0)::float8 AS bytes,
       count(*) FILTER(WHERE ordinal>=ceil($5::numeric/$6) OR byte_length<>least($6,$5-ordinal*$6))::int AS invalid
       FROM v2_authoring.document_transfer_chunks WHERE ${where}`,
        [...args, entry.byte_length, partBytes],
      )
    ).rows[0];
    if (
      !shape ||
      shape.count !== Math.ceil(entry.byte_length / partBytes) ||
      shape.bytes !== entry.byte_length ||
      shape.invalid
    )
      throw Error("document_cache_shape");
    const metadata = {
      ...identity,
      sha256: entry.sha256,
      byteLength: entry.byte_length,
    };
    if (!chunk)
      return {
        ...metadata,
        encoding: "canonical-json-utf8" as const,
        chunkBytes: partBytes,
      };
    if (chunk.sha256 !== entry.sha256)
      throw new ApiError(409, "operation_result_changed");
    if (
      chunk.offset < 0 ||
      chunk.offset >= entry.byte_length ||
      chunk.offset % partBytes
    )
      throw new ApiError(400, "invalid_request");
    const part = (
      await client.query<{ data: Buffer; byte_length: number; sha256: string }>(
        `SELECT data,byte_length,sha256 FROM v2_authoring.document_transfer_chunks WHERE ${where} AND ordinal=$5`,
        [...args, chunk.offset / partBytes],
      )
    ).rows[0];
    const end = Math.min(chunk.offset + partBytes, entry.byte_length);
    if (
      !part ||
      part.byte_length !== end - chunk.offset ||
      part.data.length !== part.byte_length ||
      digest(part.data) !== part.sha256
    )
      throw Error("document_chunk_integrity");
    signal?.throwIfAborted();
    return {
      ...metadata,
      encoding: "base64" as const,
      offset: chunk.offset,
      nextOffset: end < entry.byte_length ? end : null,
      data: part.data.toString("base64"),
    };
  });
}
async function reserveCache(client: PoolClient) {
  await client.query(
    "DELETE FROM v2_authoring.document_transfer_cache WHERE expires_at<=clock_timestamp()",
  );
  const row = (
    await client.query(
      "SELECT count(*)::int AS count,coalesce(sum(byte_length),0)::float8 AS bytes FROM v2_authoring.document_transfer_cache",
    )
  ).rows[0];
  let total = Number(row.bytes),
    count = Number(row.count);
  while (
    total + documentTransferBudget.resultBytes >
      documentTransferBudget.cacheBytes ||
    count >= documentTransferBudget.cacheEntries
  ) {
    const removed = (
      await client.query<{ byte_length: number }>(
        `DELETE FROM v2_authoring.document_transfer_cache WHERE (workspace_id,kind,resource_id,revision)=
       (SELECT workspace_id,kind,resource_id,revision FROM v2_authoring.document_transfer_cache ORDER BY created_at,workspace_id,kind,resource_id,revision LIMIT 1)
       RETURNING byte_length::float8 AS byte_length`,
      )
    ).rows[0];
    if (!removed) throw Error("document_cache_capacity");
    total -= removed.byte_length;
    count--;
  }
}
