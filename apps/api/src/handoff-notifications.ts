import {
  handoffNotificationQuerySchema,
  playoutNotificationIdSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { transaction } from "./db";
import { resourceId } from "./drafts";
import { ApiError } from "./errors";
import { authorize, type WorkspaceScope } from "./workspaces";

export async function requireDesigner(
  client: PoolClient,
  scope: WorkspaceScope,
) {
  const member = await client.query(
    "SELECT job_role FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2 FOR SHARE",
    [scope.workspaceId, scope.actorId],
  );
  if (member.rows[0]?.job_role !== "designer")
    throw new ApiError(403, "forbidden");
}
export async function deliverHandoff(
  client: PoolClient,
  workspace: string,
  cue: string,
  section: string,
  revision: number,
) {
  // Membership changes and recipient selection have a transaction order. Include the author if a designer.
  const members = await client.query<{ actor_id: string }>(
    "SELECT actor_id FROM v2_authoring.memberships WHERE workspace_id=$1 AND job_role='designer' AND capabilities @> ARRAY['draft.read']::text[] ORDER BY actor_id FOR SHARE",
    [workspace],
  );
  const result = await client.query(
    `INSERT INTO v2_authoring.handoff_notifications(workspace_id,cuesheet_id,section_id,request_revision,actor_id)
    SELECT $1,$2,$3,$4,unnest($5::text[]) ON CONFLICT DO NOTHING`,
    [workspace, cue, section, revision, members.rows.map((m) => m.actor_id)],
  );
  return result.rowCount ?? 0;
}
// Recheck current role/access, and hide deleted sections. Saved deliveries survive restarts/offline clients.
const visible = `n.workspace_id=$1 AND n.actor_id=$2
  AND EXISTS (SELECT 1 FROM v2_authoring.memberships m WHERE m.workspace_id=n.workspace_id AND m.actor_id=n.actor_id AND m.job_role='designer')
  AND EXISTS (SELECT 1 FROM v2_authoring.cuesheet_items i WHERE i.workspace_id=n.workspace_id AND i.cuesheet_id=n.cuesheet_id AND i.id=n.section_id)`;
export async function handoffUnread(
  client: PoolClient,
  scope: WorkspaceScope,
): Promise<number> {
  return (
    await client.query(
      `SELECT count(*)::int AS count FROM v2_authoring.handoff_notifications n WHERE ${visible} AND n.read_at IS NULL`,
      [scope.workspaceId, scope.actorId],
    )
  ).rows[0].count;
}
export function registerHandoffNotifications(app: FastifyInstance, pool: Pool) {
  const base = "/api/v2/workspaces/:workspaceId/handoff-notifications";
  const params = z.object({ workspaceId: resourceId });
  const id = playoutNotificationIdSchema;
  app.get(base, (request) => {
    const { workspaceId } = params.parse(request.params);
    const query = handoffNotificationQuerySchema.parse(request.query);
    const scope = { workspaceId, actorId: request.actorId };
    return transaction(pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const result = await client.query(
        `SELECT n.id::text, n.request_revision, n.read_at, n.created_at, n.cuesheet_id, n.section_id,
        c.document->>'title' AS cue_title, i.document->>'title' AS section_title, w.document->'handoff'->'assignee' AS assignee
        FROM v2_authoring.handoff_notifications n
        JOIN v2_authoring.cuesheets c ON c.workspace_id=n.workspace_id AND c.id=n.cuesheet_id
        JOIN v2_authoring.cuesheet_items i ON i.workspace_id=n.workspace_id AND i.cuesheet_id=n.cuesheet_id AND i.id=n.section_id
        JOIN v2_authoring.cuesheet_workflows w ON w.workspace_id=n.workspace_id AND w.cuesheet_id=n.cuesheet_id AND w.section_id=n.section_id
        WHERE ${visible} AND ($3::bigint IS NULL OR n.id<$3) AND (NOT $4::boolean OR n.read_at IS NULL)
        ORDER BY n.id DESC LIMIT 51`,
        [
          workspaceId,
          request.actorId,
          query.before ?? null,
          query.unread === "true",
        ],
      );
      const rows = result.rows.slice(0, 50);
      return {
        items: rows.map((r) => ({
          id: r.id,
          cuesheetId: r.cuesheet_id,
          sectionId: r.section_id,
          requestRevision: Number(r.request_revision),
          title: r.section_title,
          cuesheetTitle: r.cue_title,
          assignee: r.assignee,
          read: !!r.read_at,
          createdAt: r.created_at.toISOString(),
        })),
        nextCursor: result.rows.length > 50 ? rows.at(-1)?.id : null,
      };
    });
  });
  app.put(`${base}/:id/read`, (request) => {
    const { workspaceId, id: notificationId } = params
      .extend({ id })
      .parse(request.params);
    return transaction(pool, async (client) => {
      await authorize(client, { workspaceId, actorId: request.actorId }, [
        "draft.read",
      ]);
      const result = await client.query(
        `UPDATE v2_authoring.handoff_notifications n SET read_at=COALESCE(read_at,now()) WHERE ${visible} AND n.id=$3 RETURNING n.id`,
        [workspaceId, request.actorId, notificationId],
      );
      if (!result.rowCount) throw new ApiError(404, "not_found");
      return { read: true };
    });
  });
}
