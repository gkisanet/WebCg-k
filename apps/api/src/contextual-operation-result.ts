import {
  type Capability,
  canonicalJson,
  matchesWorkspaceOperation,
  type WorkspaceOperationAction,
} from "@webcg/contracts";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { ApiError } from "./errors";
import { storeOperationReceipt } from "./operation-result-builder";
import {
  cachedOperationResult,
  digest,
  type Identity,
  sourceBudget,
  where,
} from "./operation-result-cache";
import { storedBytes } from "./output-preparation-budget";
import { assertResourceActive } from "./resource-lifecycle-state";
import { authorize, type WorkspaceScope } from "./workspaces";

export const cachedContextualActions = [
  "draft.create",
  "draft.save",
  "draft.archive",
  "publication.create",
  "publication.copy",
  "catalog.create",
  "catalog.save",
  "catalog.share",
  "catalog.html.publish",
] as const satisfies readonly WorkspaceOperationAction[];
export type ContextualAction = (typeof cachedContextualActions)[number];
export type ContextualReader = (
  client: PoolClient,
  scope: WorkspaceScope,
  key: string,
  onAssets: (required: boolean) => void,
) => Promise<unknown>;
const attestation = z.strictObject({ assetUse: z.boolean() });

/** Reuse the original reader's complete source validation and result transformation
 * once per source incarnation. Membership, visibility and lifecycle remain live. */
export function contextualOperationResult(
  pool: Pool,
  scope: WorkspaceScope,
  identity: Identity,
  reader: ContextualReader,
  chunk?: { sha256: string; offset: number },
  signal?: AbortSignal,
) {
  if (!cachedContextualActions.some((action) => action === identity.action))
    throw Error("contextual_transfer_identity");
  const catalog = identity.action.startsWith("catalog.");
  const kind = catalog ? "catalog" : "draft";
  const table = catalog ? "catalog_resources" : "drafts";
  const capabilities: Capability[] = [
    "draft.read",
    ["publication.create", "catalog.html.publish"].includes(identity.action)
      ? "graphic.publish"
      : "draft.edit",
  ];
  if (identity.action === "publication.copy") capabilities.push("asset.use");
  return cachedOperationResult(
    pool,
    scope,
    identity,
    capabilities,
    {
      async prepare(client, args, current, abort) {
        // Projection can still decompress TOAST in PostgreSQL; no full JSON crosses
        // into Node on a warm read. Invalid/oversize identities use the legacy reader.
        const expression = catalog
          ? "CASE WHEN action='catalog.share' AND result ? 'sharedFrom' THEN result#>>'{sharedFrom,id}' ELSE result->>'id' END"
          : "result#>>'{draft,id}'";
        const source = (
          await client.query<{ id: string | null }>(
            `SELECT CASE WHEN length(source_id) BETWEEN 1 AND 160 THEN source_id END AS id
         FROM (SELECT ${expression} AS source_id FROM v2_authoring.operations WHERE ${where}) source`,
            args,
          )
        ).rows[0];
        if (!source?.id) return undefined;
        const head = (
          await client.query<{
            access_scope: string;
            owner_actor_id: string | null;
            kind: "graphic" | "grid" | "html";
          }>(
            `SELECT access_scope,owner_actor_id,${catalog ? "kind" : "'graphic' AS kind"}
          FROM v2_authoring.${table} WHERE workspace_id=$1 AND id=$2
          AND (access_scope='workspace' OR owner_actor_id=$3) FOR SHARE`,
            [current.workspaceId, source.id, current.actorId],
          )
        ).rows[0];
        if (!head) throw new ApiError(404, "not_found");
        if (!identity.action.startsWith("draft."))
          await assertResourceActive(
            client,
            current.workspaceId,
            head.kind,
            source.id,
          );
        // Always lock the source row first: its trigger owns the version row on writes.
        const version = (
          await client.query<{ token: string }>(
            `SELECT token::text FROM v2_authoring.operation_read_sources
         WHERE workspace_id=$1 AND kind=$2 AND resource_id=$3 FOR SHARE`,
            [current.workspaceId, kind, source.id],
          )
        ).rows[0];
        if (!version) return undefined;
        abort?.throwIfAborted();
        return {
          key: digest(
            Buffer.from(canonicalJson([kind, source.id, version.token, head])),
          ),
          async authorize(value) {
            const parsed = attestation.safeParse(value);
            if (!parsed.success)
              throw Error("operation_cache_context_integrity");
            if (parsed.data.assetUse)
              await authorize(client, current, ["asset.use"]);
          },
          async build(
            connection,
            operationArgs,
            actor,
            audit,
            operation,
            buildSignal,
          ) {
            const sizes = (
              await connection.query<{
                result_bytes: number;
                document_bytes: number;
              }>(
                `SELECT octet_length(result::text) AS result_bytes,
              (SELECT octet_length(document::text) FROM v2_authoring.${table} WHERE workspace_id=$1 AND id=$5) AS document_bytes
             FROM v2_authoring.operations WHERE ${where}`,
                [...operationArgs, source.id],
              )
            ).rows[0];
            if (!sizes) throw Error("operation_receipt_missing");
            if (
              [sizes.result_bytes, sizes.document_bytes].some(
                (size) =>
                  storedBytes(size, Number.MAX_SAFE_INTEGER) > sourceBudget,
              )
            )
              return undefined;
            buildSignal?.throwIfAborted();
            let assetUse = false;
            const receipt = await reader(
              connection,
              actor,
              operation.key,
              (required) => {
                assetUse = required;
              },
            );
            if (
              !matchesWorkspaceOperation(
                receipt,
                operation.action,
                operation.key,
              ) ||
              (receipt as { status: string }).status !== "committed"
            )
              throw Error("operation_result_integrity");
            const built = await storeOperationReceipt(
              connection,
              operationArgs,
              audit,
              receipt,
              buildSignal,
            );
            return built ? { ...built, context: { assetUse } } : undefined;
          },
        };
      },
    },
    chunk,
    signal,
  );
}
