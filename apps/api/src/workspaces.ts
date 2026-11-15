import type { PoolClient } from "pg";
import { ApiError } from "./errors";
import { effectiveCapabilitiesSql } from "./playout-eligibility";

export interface WorkspaceScope {
  workspaceId: string;
  actorId: string;
  actorLabel?: string;
}
export type { Capability } from "@webcg/contracts";

/** A current discovery snapshot, never authorization for later operations. */
export async function sessionAccess(
  pool: Pool,
  actorId: string,
  after?: string,
  actorLabel?: string,
): Promise<SessionAccess> {
  if (
    (
      await pool.query(
        "SELECT 1 FROM v2_authoring.account_suspensions WHERE actor_id=$1",
        [actorId],
      )
    ).rowCount
  )
    return { actorId, suspended: true, workspaces: [], nextCursor: null };
  // The caller supplies only the verified authentication label. A cache miss stays
  // an actor ID in the directory and never changes assignment or authorization.
  if (actorLabel)
    await pool.query(
      `UPDATE v2_authoring.memberships SET actor_label=$2
       WHERE actor_id=$1 AND actor_label IS DISTINCT FROM $2`,
      [actorId, actorLabel.slice(0, 160)],
    );
  const result = await pool.query<{
    id: string;
    capabilities: string[];
    job_role: JobRole;
    name: string | null;
    outlet: string | null;
    owner_actor_id: string | null;
    job_revision: number;
    lifecycle_state: "active" | "closed" | "deletion_pending";
  }>(
    `SELECT workspace_id AS id, capabilities, job_role, job_revision, w.name, w.outlet, w.owner_actor_id,w.lifecycle_state FROM v2_authoring.memberships m JOIN v2_authoring.workspaces w ON w.id=m.workspace_id
     WHERE actor_id = $1 AND m.revoked_at IS NULL AND w.lifecycle_state<>'purged' AND (w.lifecycle_state='active' OR w.owner_actor_id=$1) AND ($2::text IS NULL OR workspace_id > $2)
     ORDER BY workspace_id LIMIT 51`,
    [actorId, after ?? null],
  );
  const rows = result.rows.slice(0, 50);
  const parsed = sessionAccessSchema.safeParse({
    actorId,
    workspaces: rows.map((row) => {
      const grants =
        row.lifecycle_state === "active"
          ? effectiveCapabilities(row.capabilities, row.job_role)
          : [];
      return {
        id: row.id,
        ...(row.lifecycle_state === "active"
          ? {}
          : { state: row.lifecycle_state }),
        jobRole: row.job_role,
        ...(row.owner_actor_id
          ? { canManage: row.owner_actor_id === actorId }
          : {}),
        ...(row.name
          ? {
              name: row.name,
              outlet: row.outlet ?? undefined,
              jobRevision: row.job_revision,
            }
          : row.job_revision
            ? { jobRevision: row.job_revision }
            : {}),
        capabilities: capabilities.filter((cap) => grants.includes(cap)),
      };
    }),
    nextCursor: result.rows.length > 50 ? (rows.at(-1)?.id ?? null) : null,
  });
  if (!parsed.success) throw Error("session_access_integrity");
  return parsed.data;
}

/** Lock the current member so revocation and assignment have a defined order. */
export async function validateAssignee(
  client: PoolClient,
  workspaceId: string,
  actorId: string,
) {
  const result = await client.query<{ capabilities: string[] }>(
    `SELECT capabilities FROM v2_authoring.memberships
     WHERE workspace_id=$1 AND actor_id=$2 AND revoked_at IS NULL FOR SHARE`,
    [workspaceId, actorId],
  );
  if (!result.rows[0]?.capabilities.includes("draft.read"))
    throw new ApiError(422, "assignee_unavailable");
}

export async function currentWorkspaceAuthority(
  client: PoolClient,
  scope: WorkspaceScope,
) {
  // Workspace closure precedes membership locks; account revocation is ordered by the member row.
  const membership = await client.query<{
    capabilities: string[];
    authority_revision: string | number;
  }>(
    `WITH active_workspace AS MATERIALIZED (
       SELECT w.id FROM v2_authoring.workspaces w
       WHERE w.id=$1 AND w.lifecycle_state='active'
       AND NOT EXISTS(SELECT 1 FROM v2_authoring.account_suspensions WHERE actor_id=$2) FOR SHARE OF w)
     SELECT ${effectiveCapabilitiesSql("m")} AS capabilities,m.authority_revision FROM v2_authoring.memberships m
     JOIN active_workspace w ON w.id=m.workspace_id
     WHERE m.workspace_id=$1 AND m.actor_id=$2 AND m.revoked_at IS NULL FOR SHARE OF m`,
    [scope.workspaceId, scope.actorId],
  );
  return membership.rows[0] ?? null;
}

export async function authorize(
  client: PoolClient,
  scope: WorkspaceScope,
  required: Capability[],
) {
  const grants = (await currentWorkspaceAuthority(client, scope))?.capabilities;
  if (!grants || required.some((capability) => !grants.includes(capability)))
    throw new ApiError(403, "forbidden");
}

import {
  type Capability,
  capabilities,
  effectiveCapabilities,
  type JobRole,
  type SessionAccess,
  sessionAccessSchema,
} from "@webcg/contracts";
import type { Pool } from "pg";
