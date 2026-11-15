import type { ImageAssetMetadata } from "@webcg/contracts";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { StoredAsset } from "./assets";
import { checkedNativeDraft } from "./authoring-integrity";
import { ApiError, type ApiErrorCode } from "./errors";
import { assertResourceActive } from "./resource-lifecycle-state";
import type { WorkspaceScope } from "./workspaces";

export const resourceScopeSchema = z.enum(["workspace", "private"]);
export const scopeFilterSchema = z.enum(["all", "workspace", "private"]);
export type ResourceScope = z.infer<typeof resourceScopeSchema>;
export type ScopeFilter = z.infer<typeof scopeFilterSchema>;
export interface AccessRow {
  access_scope: ResourceScope;
  owner_actor_id: string | null;
}
export interface ResourceAccess {
  scope: ResourceScope;
  ownerActorId: string | null;
}
export function resourceAccess(row: AccessRow): ResourceAccess {
  return { scope: row.access_scope, ownerActorId: row.owner_actor_id };
}

/** Callers must authorize workspace capabilities in the same transaction first. */
export async function readAccessibleDraft(
  client: PoolClient,
  scope: WorkspaceScope,
  id: string,
  lock = false,
  allowArchived = false,
) {
  const result = await client.query<
    AccessRow & { document: unknown; archived: boolean }
  >(
    `SELECT document, archived, access_scope, owner_actor_id FROM v2_authoring.drafts
     WHERE workspace_id = $1 AND id = $2
       AND (access_scope = 'workspace' OR owner_actor_id = $3)
     ${lock ? "FOR UPDATE" : "FOR SHARE"}`,
    [scope.workspaceId, id, scope.actorId],
  );
  const row = result.rows[0];
  if (!row) throw new ApiError(404, "not_found");
  if (!allowArchived)
    await assertResourceActive(client, scope.workspaceId, "graphic", id);
  return {
    draft: checkedNativeDraft(row.document, scope.workspaceId, id),
    archived: row.archived,
    access: resourceAccess(row),
  };
}

export type AssetRecord = StoredAsset & {
  access: ResourceAccess & { workspaceUsable: boolean };
  metadata?: ImageAssetMetadata;
};
/** SQL fragments always refer to an assets row aliased as `a`. */
export const explicitWorkspaceAssetAccess = `(a.access_scope = 'workspace' OR EXISTS (
  SELECT 1 FROM v2_authoring.image_asset_workspace_grants ig
  WHERE ig.workspace_id=a.workspace_id AND ig.asset_revision=a.revision
    AND ig.asset_id=COALESCE(a.document->'derivedFrom'->'asset'->>'id',a.id)
))`;
/** Publication grants cover only output files, never the raw original. */
export const originalAssetAccess = `(${explicitWorkspaceAssetAccess} OR a.owner_actor_id=$4)`;
export const workspaceAssetAccess = `(${explicitWorkspaceAssetAccess} OR EXISTS (
  SELECT 1 FROM v2_authoring.publication_assets pa
  WHERE pa.workspace_id = a.workspace_id AND pa.asset_id = a.id AND pa.asset_revision = a.revision
) OR EXISTS (
  SELECT 1 FROM v2_authoring.html_publication_assets hp
  WHERE hp.workspace_id=a.workspace_id AND hp.asset_id=a.id AND hp.asset_revision=a.revision AND hp.sha256=a.document->>'sha256'
) OR EXISTS (
  SELECT 1 FROM v2_authoring.catalog_snapshot_assets cs
  WHERE cs.workspace_id=a.workspace_id AND cs.asset_id=a.id AND cs.asset_revision=a.revision AND cs.sha256=a.document->>'sha256'
))`;
export type AssetAccessRow = AccessRow & {
  document: StoredAsset;
  workspace_usable: boolean;
  original_accessible?: boolean;
  metadata?: ImageAssetMetadata | null;
};
export const assetMetadataProjection = (actorParameter: string) => `
  (${explicitWorkspaceAssetAccess} OR a.owner_actor_id=${actorParameter}) AS original_accessible,
  CASE WHEN ${explicitWorkspaceAssetAccess} OR a.owner_actor_id=${actorParameter} THEN (
    SELECT jsonb_build_object('revision',m.revision::float8,'title',m.title,
      'programId',m.program_id,'description',m.description,
      'scope',CASE WHEN ${explicitWorkspaceAssetAccess} THEN 'workspace' ELSE 'private' END,
      'updatedAt',m.updated_at)
    FROM v2_authoring.image_asset_metadata m
    WHERE m.workspace_id=a.workspace_id AND m.asset_id=a.id AND m.asset_revision=a.revision
  ) END AS metadata`;
export function assetRecord(row: AssetAccessRow): AssetRecord {
  const document = { ...row.document };
  if (document.kind === "image" && !row.original_accessible) {
    delete document.original;
    delete document.vector;
    delete document.derivedFrom;
  }
  return {
    ...document,
    ...(row.metadata ? { metadata: row.metadata } : {}),
    access: {
      ...resourceAccess(row),
      ...(row.metadata?.scope === "workspace"
        ? { scope: "workspace" as const }
        : {}),
      workspaceUsable: row.workspace_usable,
    },
  };
}

/** No membership/capability bypass: the caller owns the authorized transaction. */
export async function findAccessibleAsset(
  client: PoolClient,
  scope: WorkspaceScope,
  id: string,
  revision: number,
  usage: "personal" | "workspace" = "personal",
  options: { readOnly?: boolean } = {},
): Promise<AssetRecord | null> {
  const result = await client.query<AssetAccessRow>(
    `SELECT a.document, a.access_scope, a.owner_actor_id, ${workspaceAssetAccess} AS workspace_usable,
      ${assetMetadataProjection("$4")}
     FROM v2_authoring.assets a WHERE a.workspace_id = $1 AND a.id = $2 AND a.revision = $3
       AND (${workspaceAssetAccess} OR ($5 = 'personal' AND a.owner_actor_id = $4)) ${options.readOnly ? "" : "FOR SHARE OF a"}`,
    [scope.workspaceId, id, revision, scope.actorId, usage],
  );
  return result.rows[0] ? assetRecord(result.rows[0]) : null;
}

/** Preserve existing external catalogs, but reject private assets without a published grant.
 * Also check the managed URL: an alias ID must not smuggle a private content URL.
 */
export async function assertWorkspaceAssetCatalog(
  client: PoolClient,
  workspaceId: string,
  descriptors: readonly { id: string; revision: number; url: string }[],
  errorCode: ApiErrorCode,
  options: { readOnly?: boolean } = {},
) {
  if (!descriptors.length) return;
  const ids = [...new Set(descriptors.map((asset) => asset.id))];
  const rows = await client.query<{
    id: string;
    revision: string;
    workspace_usable: boolean;
  }>(
    `SELECT a.id, a.revision, ${workspaceAssetAccess} AS workspace_usable FROM v2_authoring.assets a
     WHERE a.workspace_id = $1 AND a.id = ANY($2::text[]) ORDER BY a.id COLLATE "C" ${options.readOnly ? "" : "FOR SHARE OF a"}`,
    [workspaceId, ids],
  );
  const byId = new Map(rows.rows.map((row) => [row.id, row]));
  for (const descriptor of descriptors) {
    const stored = byId.get(descriptor.id);
    if (
      stored &&
      (!stored.workspace_usable ||
        Number(stored.revision) !== descriptor.revision)
    )
      throw new ApiError(422, errorCode);
    let url: URL;
    try {
      url = new URL(descriptor.url, "http://asset.invalid");
    } catch {
      throw new ApiError(422, errorCode);
    }
    if (!url.pathname.startsWith("/api/v2/workspaces/")) continue;
    const expected = `/api/v2/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(descriptor.id)}/revisions/${descriptor.revision}/content`;
    if (
      url.pathname !== expected ||
      url.search ||
      url.hash ||
      !stored ||
      Number(stored.revision) !== descriptor.revision
    )
      throw new ApiError(422, errorCode);
  }
}
