import { createHash } from "node:crypto";
import {
  type Capability,
  canonicalJson,
  OPERATION_RESULT_CHUNK_BYTES,
  type WorkspaceOperationAction,
} from "@webcg/contracts";
import type { Pool, PoolClient } from "pg";
import { transaction } from "./db";
import { ApiError } from "./errors";
import type { operationResultTransfer } from "./operation-result";
import { authorize, type WorkspaceScope } from "./workspaces";

const chunkBytes = OPERATION_RESULT_CHUNK_BYTES;
const cacheBudget = 256 * 1024 * 1024;
export const entryBudget = 128 * 1024 * 1024;
export const sourceBudget = 120 * 1024 * 1024;
export const where = "workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4";
export type Identity = {
  workspaceId: string;
  action: WorkspaceOperationAction;
  key: string;
};
export type Audit = { target_id: string; after_revision: number };
type Built = {
  sha256: string;
  byte_length: number;
  context?: unknown;
  context_sha256?: string;
};
type Cached = Audit & Built;
export const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
export type OperationCacheBuilder = (
  client: PoolClient,
  args: string[],
  scope: WorkspaceScope,
  audit: Audit,
  identity: Identity,
  signal?: AbortSignal,
) => Promise<Built | undefined>;

export type OperationCacheOverflow = (
  client: PoolClient,
  args: string[],
  scope: WorkspaceScope,
  audit: Audit,
  identity: Identity,
  signal?: AbortSignal,
) => Promise<ReturnType<typeof operationResultTransfer> | undefined>;

export type OperationCacheContext = {
  prepare: (
    client: PoolClient,
    args: string[],
    scope: WorkspaceScope,
    signal?: AbortSignal,
  ) => Promise<
    | {
        key: string;
        build: OperationCacheBuilder;
        authorize: (context: unknown) => Promise<void>;
      }
    | undefined
  >;
};
export const contextDigest = (key: string, sha256: string, context: unknown) =>
  digest(Buffer.from(canonicalJson([key, sha256, context])));

/** Only explicit action policies may select this cache. Rights are rechecked on
 * every request; source/audit locks and triggers protect verified bytes. */
export async function cachedOperationResult(
  pool: Pool,
  scope: WorkspaceScope,
  identity: Identity,
  capabilities: Capability[],
  build: OperationCacheBuilder | OperationCacheContext,
  chunk?: { sha256: string; offset: number },
  signal?: AbortSignal,
  overflow?: { read: OperationCacheOverflow; build: OperationCacheOverflow },
) {
  if (scope.workspaceId !== identity.workspaceId)
    throw Error("operation_transfer_identity");
  const args = [
    scope.workspaceId,
    scope.actorId,
    identity.action,
    identity.key,
  ];
  return transaction(pool, async (client) => {
    signal?.throwIfAborted();
    await authorize(client, scope, capabilities);
    // Lock the source before cache metadata. Update triggers invalidate the cache;
    // deletion cascades. Cache hits do not fetch/parse/hash the original result.
    const source = await client.query(
      `SELECT 1 FROM v2_authoring.operations WHERE ${where} FOR SHARE`,
      args,
    );
    if (!source.rowCount) {
      if (chunk) throw new ApiError(404, "not_found");
      return { ...identity, status: "unknown" as const };
    }
    const audit = (
      await client.query<Audit>(
        `SELECT target_id,after_revision::float8 AS after_revision FROM v2_authoring.audit WHERE ${where} FOR SHARE`,
        args,
      )
    ).rows[0];
    if (
      !audit?.target_id ||
      !Number.isSafeInteger(audit.after_revision) ||
      audit.after_revision < 1
    ) {
      // These legacy readers do not require audit rows. Preserve their fallback.
      if (typeof build !== "function") return undefined;
      throw Error("operation_receipt_audit_missing");
    }
    const context =
      typeof build === "function"
        ? undefined
        : await build.prepare(client, args, scope, signal);
    if (typeof build !== "function" && !context) return undefined;
    const contextKey = context?.key ?? "";
    const indexed = await overflow?.read(
      client,
      args,
      scope,
      audit,
      identity,
      signal,
    );
    if (indexed) return indexed;
    // Exclude stale contexts before FOR SHARE: a waiting builder must not hold
    // a shared lock on the stale entry that another builder needs to replace.
    const cached = async () =>
      (
        await client.query<Cached>(
          `SELECT target_id,after_revision::float8 AS after_revision,sha256,byte_length::float8 AS byte_length,
          CASE WHEN octet_length(context::text)<=1024 THEN context END AS context,context_sha256
       FROM v2_authoring.operation_result_cache WHERE ${where} AND context_key=$5 AND expires_at>clock_timestamp() FOR SHARE`,
          [...args, contextKey],
        )
      ).rows[0];
    let manifest = await cached();
    if (!manifest) {
      // One builder/evictor per DB; cached reads take no global lock.
      await client.query("SELECT pg_advisory_xact_lock(20261016, 54)");
      signal?.throwIfAborted();
      const indexed = await overflow?.read(
        client,
        args,
        scope,
        audit,
        identity,
        signal,
      );
      if (indexed) return indexed;
      manifest = await cached();
      if (!manifest) {
        const builder = typeof build === "function" ? build : context?.build;
        if (!builder) throw Error("operation_cache_context_missing");
        const built = await builder(
          client,
          args,
          scope,
          audit,
          identity,
          signal,
        );
        // An overflow visitor may reuse the same authority/source locks and
        // builder slot; it must not persist an aggregate outside the cache budget.
        if (!built)
          return overflow?.build(client, args, scope, audit, identity, signal);
        if (context) {
          built.context_sha256 = contextDigest(
            contextKey,
            built.sha256,
            built.context,
          );
          await client.query(
            `UPDATE v2_authoring.operation_result_cache SET context_key=$5,context=$6,context_sha256=$7 WHERE ${where}`,
            [
              ...args,
              contextKey,
              JSON.stringify(built.context),
              built.context_sha256,
            ],
          );
        }
        manifest = { ...audit, ...built };
      }
    }
    signal?.throwIfAborted();
    if (
      manifest.target_id !== audit.target_id ||
      manifest.after_revision !== audit.after_revision ||
      !Number.isSafeInteger(manifest.byte_length) ||
      manifest.byte_length < 1 ||
      manifest.byte_length > entryBudget ||
      !/^[0-9a-f]{64}$/.test(manifest.sha256)
    )
      throw Error("operation_cache_integrity");
    if (context) {
      if (
        manifest.context_sha256 !==
        contextDigest(contextKey, manifest.sha256, manifest.context)
      )
        throw Error("operation_cache_context_integrity");
      await context.authorize(manifest.context);
    }
    const shape = (
      await client.query<{ count: number; bytes: number; invalid: number }>(
        `SELECT count(*)::int AS count,coalesce(sum(byte_length),0)::float8 AS bytes,
        count(*) FILTER(WHERE ordinal>=ceil($5::numeric/$6) OR byte_length<>least($6,$5-ordinal*$6))::int AS invalid
        FROM v2_authoring.operation_result_chunks WHERE ${where}`,
        [...args, manifest.byte_length, chunkBytes],
      )
    ).rows[0];
    if (
      !shape ||
      shape.count !== Math.ceil(manifest.byte_length / chunkBytes) ||
      shape.bytes !== manifest.byte_length ||
      shape.invalid
    )
      throw Error("operation_cache_shape");
    const metadata = {
      ...identity,
      status: "committed" as const,
      sha256: manifest.sha256,
      byteLength: manifest.byte_length,
    };
    if (!chunk)
      return {
        ...metadata,
        encoding: "canonical-json-utf8" as const,
        chunkBytes,
      };
    if (chunk.sha256 !== manifest.sha256)
      throw new ApiError(409, "operation_result_changed");
    if (
      chunk.offset < 0 ||
      chunk.offset >= manifest.byte_length ||
      chunk.offset % chunkBytes !== 0
    )
      throw new ApiError(400, "invalid_request");
    const part = (
      await client.query<{ data: Buffer; sha256: string; byte_length: number }>(
        `SELECT data,sha256,byte_length FROM v2_authoring.operation_result_chunks WHERE ${where} AND ordinal=$5`,
        [...args, chunk.offset / chunkBytes],
      )
    ).rows[0];
    const end = Math.min(chunk.offset + chunkBytes, manifest.byte_length);
    if (
      !part ||
      part.byte_length !== end - chunk.offset ||
      part.data.length !== part.byte_length ||
      digest(part.data) !== part.sha256
    )
      throw Error("operation_chunk_integrity");
    signal?.throwIfAborted();
    return {
      ...metadata,
      encoding: "base64" as const,
      offset: chunk.offset,
      nextOffset: end < manifest.byte_length ? end : null,
      data: part.data.toString("base64"),
    };
  });
}

async function reserveCache(client: PoolClient, reserve: number) {
  await client.query(
    "DELETE FROM v2_authoring.operation_result_cache WHERE expires_at<=clock_timestamp()",
  );
  const summary = (
    await client.query(
      "SELECT coalesce(sum(byte_length),0) AS bytes,count(*)::int AS count FROM v2_authoring.operation_result_cache",
    )
  ).rows[0];
  let total = Number(summary.bytes),
    count = Number(summary.count);
  while (total + reserve > cacheBudget || count >= 256) {
    const removed = await client.query<{
      byte_length: string;
    }>(`DELETE FROM v2_authoring.operation_result_cache
      WHERE (workspace_id,actor_id,action,key)=(SELECT workspace_id,actor_id,action,key
        FROM v2_authoring.operation_result_cache ORDER BY created_at,workspace_id,actor_id,action,key LIMIT 1)
      RETURNING byte_length`);
    if (!removed.rows[0]) throw Error("operation_cache_capacity");
    total -= Number(removed.rows[0].byte_length);
    count--;
  }
}

export async function startOperationCache(
  client: PoolClient,
  args: string[],
  audit: Audit,
  signal?: AbortSignal,
) {
  await reserveCache(client, entryBudget);
  signal?.throwIfAborted();
  await client.query(
    `DELETE FROM v2_authoring.operation_result_cache WHERE ${where}`,
    args,
  );
  await client.query(
    `INSERT INTO v2_authoring.operation_result_cache
      (workspace_id,actor_id,action,key,target_id,after_revision,sha256,byte_length,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,1,clock_timestamp()+interval '30 minutes')`,
    [...args, audit.target_id, audit.after_revision, "0".repeat(64)],
  );
}
