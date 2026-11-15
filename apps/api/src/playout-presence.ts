import {
  playoutPresenceRequestSchema,
  playoutPresenceSchema,
} from "@webcg/contracts";
import type { Pool } from "pg";
import { transaction } from "./db";
import { ApiError } from "./errors";
import { playoutEligibilitySql } from "./playout-eligibility";
import { assertResourceActive } from "./resource-lifecycle-state";
import { authorize, type WorkspaceScope } from "./workspaces";

export const PLAYOUT_PRESENCE_TTL_MS = 35_000;

export class PlayoutPresenceStore {
  constructor(private readonly pool: Pool) {}

  update(scope: WorkspaceScope, projectId: string, value: unknown) {
    const input = playoutPresenceRequestSchema.parse(value);
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const project = await client.query(
        "SELECT id FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
        [scope.workspaceId, projectId],
      );
      if (!project.rowCount) throw new ApiError(404, "not_found");
      await assertResourceActive(
        client,
        scope.workspaceId,
        "project",
        projectId,
      );
      const {
        rows: [clock],
      } = await client.query<{ now: number }>(
        "SELECT floor(extract(epoch from clock_timestamp())*1000)::float8 AS now",
      );
      if (!clock) throw new Error("presence_clock_missing");
      const now = clock.now;
      const args = [
        scope.workspaceId,
        projectId,
        input.controllerId,
        scope.actorId,
      ];
      // Serialize refresh/leave for the same project and reject another actor's window ID.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [JSON.stringify(["playout-session", scope.workspaceId, projectId])],
      );
      const collision = await client.query(
        `SELECT 1 FROM v2_authoring.playout_presence WHERE workspace_id=$1 AND project_id=$2 AND controller_id=$3 AND actor_id<>$4
         UNION ALL SELECT 1 FROM v2_authoring.playout_controllers c JOIN v2_authoring.playout_sessions s
         ON s.workspace_id=c.workspace_id AND s.id=c.session_id
         WHERE s.workspace_id=$1 AND s.project_id=$2 AND c.id=$3 AND c.actor_id<>$4`,
        args,
      );
      if (collision.rowCount) throw new ApiError(403, "forbidden");
      if (input.present) {
        await client.query(
          `INSERT INTO v2_authoring.playout_presence VALUES($1,$2,$3,$4,$5)
           ON CONFLICT(workspace_id,project_id,controller_id) DO UPDATE SET last_seen_at_ms=$5`,
          [...args, now],
        );
        // Registration is observational: never claim, renew a lease, or alter PGM/PVW.
        await client.query(
          `INSERT INTO v2_authoring.playout_controllers(workspace_id,session_id,id,actor_id,authority_revision,last_seen_at_ms)
           SELECT s.workspace_id,s.id,$3,m.actor_id,m.authority_revision,$5
           FROM v2_authoring.playout_sessions s JOIN v2_authoring.memberships m
           ON m.workspace_id=s.workspace_id AND m.actor_id=$4
           WHERE s.workspace_id=$1 AND s.project_id=$2 AND ${playoutEligibilitySql("m")}
           ON CONFLICT(workspace_id,session_id,id) DO UPDATE
           SET authority_revision=EXCLUDED.authority_revision,last_seen_at_ms=EXCLUDED.last_seen_at_ms`,
          [...args, now],
        );
      } else {
        await client.query(
          "DELETE FROM v2_authoring.playout_presence WHERE workspace_id=$1 AND project_id=$2 AND controller_id=$3 AND actor_id=$4",
          args,
        );
        await client.query(
          `UPDATE v2_authoring.playout_controllers c SET last_seen_at_ms=0 FROM v2_authoring.playout_sessions s
           WHERE s.workspace_id=c.workspace_id AND s.id=c.session_id AND s.workspace_id=$1 AND s.project_id=$2 AND c.id=$3 AND c.actor_id=$4`,
          args,
        );
      }
      await client.query(
        "DELETE FROM v2_authoring.playout_presence WHERE workspace_id=$1 AND project_id=$2 AND last_seen_at_ms<$3",
        [scope.workspaceId, projectId, now - 86400000],
      );
      const rows = await client.query<{
        actor_id: string;
        controller_id: string;
        label: string;
        qualified: boolean;
        last_seen_at_ms: number;
        main: boolean;
      }>(
        `SELECT p.actor_id,p.controller_id,coalesce(m.actor_label,p.actor_id) AS label,
          (${playoutEligibilitySql("m")} AND NOT EXISTS(
            SELECT 1 FROM v2_authoring.playout_sessions s WHERE s.workspace_id=p.workspace_id AND s.project_id=p.project_id
            AND NOT EXISTS(SELECT 1 FROM v2_authoring.playout_controllers c WHERE c.workspace_id=s.workspace_id AND c.session_id=s.id
              AND c.id=p.controller_id AND c.actor_id=p.actor_id AND c.authority_revision=m.authority_revision)
          )) AS qualified,p.last_seen_at_ms::float8,
          EXISTS(SELECT 1 FROM v2_authoring.playout_sessions s WHERE s.workspace_id=p.workspace_id AND s.project_id=p.project_id
            AND s.document#>>'{lease,holder,actorId}'=p.actor_id AND s.document#>>'{lease,holder,controllerId}'=p.controller_id
            AND (s.document#>>'{lease,expiresAtMs}')::bigint>$3) AS main
         FROM v2_authoring.playout_presence p JOIN v2_authoring.memberships m ON m.workspace_id=p.workspace_id AND m.actor_id=p.actor_id
         WHERE p.workspace_id=$1 AND p.project_id=$2 AND p.last_seen_at_ms>$4 AND 'draft.read'=ANY(m.capabilities)
         ORDER BY main DESC,p.actor_id,p.last_seen_at_ms DESC,p.controller_id LIMIT 100`,
        [scope.workspaceId, projectId, now, now - PLAYOUT_PRESENCE_TTL_MS],
      );
      return playoutPresenceSchema.parse({
        serverNowMs: now,
        participants: rows.rows.map((row) => ({
          actorId: row.actor_id,
          controllerId: row.controller_id,
          label: row.label,
          qualified: row.qualified,
          lastSeenAtMs: row.last_seen_at_ms,
          role:
            row.main && row.qualified
              ? "main"
              : row.qualified
                ? "backup"
                : "viewer",
        })),
      });
    });
  }
}
