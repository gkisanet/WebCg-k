import type {
  CommunicationContext,
  CommunicationTarget,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import { ApiError } from "./errors";
import type { WorkspaceScope } from "./workspaces";

// SQL expressions below receive trusted identifiers only, never request strings.
export function managesThread(actor: string) {
  return `EXISTS (SELECT 1 FROM v2_authoring.memberships cm WHERE cm.workspace_id=t.workspace_id AND cm.actor_id=${actor}
    AND 'draft.read'=ANY(cm.capabilities) AND 'draft.edit'=ANY(cm.capabilities) AND (
      (t.target_kind='graphic' AND EXISTS (SELECT 1 FROM v2_authoring.drafts d WHERE d.workspace_id=t.workspace_id AND d.graphic_id=t.target_id
        AND (d.owner_actor_id=${actor} OR (d.owner_actor_id IS NULL AND d.access_scope='workspace' AND 'graphic.publish'=ANY(cm.capabilities)))))
      OR (t.target_kind IN ('grid','html') AND EXISTS (SELECT 1 FROM v2_authoring.catalog_resources c WHERE c.workspace_id=t.workspace_id AND c.id=t.target_id AND c.kind=t.target_kind AND c.owner_actor_id=${actor}))
    ))`;
}
export function visibleThread(actor: string) {
  return `(t.access_scope='workspace' OR t.owner_actor_id=${actor}) AND (
    (t.source='publication' AND EXISTS (SELECT 1 FROM v2_authoring.publications p WHERE p.workspace_id=t.workspace_id AND p.graphic_id=t.target_id AND p.revision=t.target_revision))
    OR (t.source='draft' AND EXISTS (SELECT 1 FROM v2_authoring.drafts d WHERE d.workspace_id=t.workspace_id AND d.graphic_id=t.target_id AND (d.access_scope='workspace' OR d.owner_actor_id=${actor})))
    OR (t.source='catalog' AND EXISTS (SELECT 1 FROM v2_authoring.catalog_resources c WHERE c.workspace_id=t.workspace_id AND c.id=t.target_id AND c.kind=t.target_kind AND (c.access_scope='workspace' OR c.owner_actor_id=${actor})))
  ) AND (t.kind='announcement' OR t.author_id=${actor} OR ${managesThread(actor)})`;
}

/** Current resource authority; thread audience remains fixed even if a private draft is published later. */
export async function targetContext(
  client: PoolClient,
  scope: WorkspaceScope,
  target: CommunicationTarget,
  creating = false,
): Promise<CommunicationContext & { owner: string | null }> {
  const params = [scope.workspaceId, target.id];
  let row:
    | {
        title: string;
        revision: string;
        access_scope: "private" | "workspace";
        owner_actor_id: string | null;
        id: string;
      }
    | undefined;
  if (target.source === "publication") {
    const result = await client.query(
      `SELECT p.document->'metadata'->>'title' AS title,p.revision,'workspace' AS access_scope,d.owner_actor_id,p.graphic_id AS id
      FROM v2_authoring.publications p JOIN v2_authoring.drafts d ON d.workspace_id=p.workspace_id AND d.graphic_id=p.graphic_id
      WHERE p.workspace_id=$1 AND p.graphic_id=$2 AND p.revision=$3 FOR SHARE OF p,d`,
      [...params, target.revision],
    );
    row = result.rows[0];
  } else if (target.source === "draft") {
    const result = await client.query(
      `SELECT document->'metadata'->>'title' AS title,revision,access_scope,owner_actor_id,id FROM v2_authoring.drafts
      WHERE workspace_id=$1 AND graphic_id=$2 AND (access_scope='workspace' OR owner_actor_id=$3) FOR SHARE`,
      [...params, scope.actorId],
    );
    row = result.rows[0];
  } else {
    const result = await client.query(
      `SELECT document->>'title' AS title,revision,access_scope,owner_actor_id,id FROM v2_authoring.catalog_resources
      WHERE workspace_id=$1 AND id=$2 AND kind=$3 AND (access_scope='workspace' OR owner_actor_id=$4) FOR SHARE`,
      [...params, target.kind, scope.actorId],
    );
    row = result.rows[0];
  }
  if (!row) throw new ApiError(404, "not_found");
  if (creating && Number(row.revision) !== target.revision)
    throw new ApiError(409, "revision_conflict");
  const grants =
    (
      await client.query<{ capabilities: string[] }>(
        `SELECT capabilities FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2`,
        [scope.workspaceId, scope.actorId],
      )
    ).rows[0]?.capabilities ?? [];
  const canManage =
    grants.includes("draft.edit") &&
    (row.owner_actor_id === scope.actorId ||
      (target.kind === "graphic" &&
        row.owner_actor_id === null &&
        grants.includes("graphic.publish")));
  const path =
    target.kind === "html"
      ? "/html-graphics/"
      : target.kind === "grid"
        ? "/grids/"
        : "/graphics/";
  return {
    target: { ...target, revision: Number(row.revision) },
    title: row.title,
    scope: row.access_scope,
    canManage,
    owner: row.owner_actor_id,
    href: `${path}?${new URLSearchParams({ workspace: scope.workspaceId, ...(target.source === "publication" ? { source: "publication", resource: target.id, revision: String(target.revision) } : { item: row.id }) })}`,
  };
}
