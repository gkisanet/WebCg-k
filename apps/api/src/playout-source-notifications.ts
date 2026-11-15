import {
  playoutNotificationIdSchema,
  playoutSourceNotificationsSchema,
  sourceNotificationQuerySchema,
  sourceNotificationReadSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { lockCommunicationDelivery } from "./communication-delivery";
import { transaction } from "./db";
import { resourceId } from "./drafts";
import { ApiError } from "./errors";
import { authorize, type WorkspaceScope } from "./workspaces";

/** All source writers call this in the same transaction as the cue head/items.
 * Does not lock/mutate projects, execution sessions, snapshots or renderer state. */
export async function deliverPlayoutSourceChange(
  client: PoolClient,
  workspace: string,
  cue: string,
  revision: number,
) {
  await lockCommunicationDelivery(client, workspace);
  await client.query(
    `INSERT INTO v2_authoring.playout_source_notifications(workspace_id,project_id,cuesheet_id,cuesheet_revision,actor_id)
     SELECT p.workspace_id,p.id,$2,$3,m.actor_id
     FROM v2_authoring.playout_preparations p
     JOIN v2_authoring.memberships m ON m.workspace_id=p.workspace_id
     WHERE p.workspace_id=$1 AND p.document#>>'{source,cuesheetId}'=$2
       AND m.capabilities @> ARRAY['draft.read','playout.edit']::text[]
     ON CONFLICT DO NOTHING`,
    [workspace, cue, revision],
  );
}
// Recheck grants and the current project/source relationship for every list/read/count.
export const playoutNotificationVisibility = `n.workspace_id=$1 AND n.actor_id=$2
 AND p.workspace_id=n.workspace_id AND p.id=n.project_id
 AND p.document#>>'{source,cuesheetId}'=n.cuesheet_id
 AND EXISTS (SELECT 1 FROM v2_authoring.memberships m WHERE m.workspace_id=n.workspace_id
   AND m.actor_id=n.actor_id AND m.capabilities @> ARRAY['draft.read','playout.edit']::text[])`;
export async function playoutSourceUnread(
  client: PoolClient,
  scope: WorkspaceScope,
): Promise<number> {
  return (
    (
      await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM v2_authoring.playout_source_notifications n
     JOIN v2_authoring.playout_preparations p ON p.workspace_id=n.workspace_id AND p.id=n.project_id
     WHERE ${playoutNotificationVisibility} AND n.read_at IS NULL`,
        [scope.workspaceId, scope.actorId],
      )
    ).rows[0]?.count ?? 0
  );
}
const filtered = `($3::text IS NULL OR n.project_id=$3)
 AND ($4::text IS NULL OR strpos(lower(p.document->>'title'),lower($4))>0
   OR strpos(lower(c.document->>'title'),lower($4))>0)`;
export function registerPlayoutSourceNotifications(
  app: FastifyInstance,
  pool: Pool,
) {
  const base = "/api/v2/workspaces/:workspaceId/playout-source-notifications";
  const params = z.object({ workspaceId: resourceId });
  app.get(base, async (request) => {
    const { workspaceId } = params.parse(request.params);
    const query = sourceNotificationQuerySchema.parse(request.query);
    const scope = { workspaceId, actorId: request.actorId };
    return transaction(pool, async (client) => {
      await authorize(client, scope, ["draft.read", "playout.edit"]);
      await lockCommunicationDelivery(client, workspaceId, true);
      const result = await client.query<{
        id: string;
        project_id: string;
        cuesheet_id: string;
        project_title: string;
        cue_title: string;
        cuesheet_revision: string;
        read: boolean;
        created_at: Date;
      }>(
        `SELECT n.id::text,n.project_id,n.cuesheet_id,n.cuesheet_revision,
         n.read_at IS NOT NULL AS read,n.created_at,p.document->>'title' AS project_title,c.document->>'title' AS cue_title
       FROM v2_authoring.playout_source_notifications n
       JOIN v2_authoring.playout_preparations p ON p.workspace_id=n.workspace_id AND p.id=n.project_id
       JOIN v2_authoring.cuesheets c ON c.workspace_id=n.workspace_id AND c.id=n.cuesheet_id
       WHERE ${playoutNotificationVisibility} AND ${filtered} AND ($5::bigint IS NULL OR n.id<$5)
         AND (NOT $6::boolean OR n.read_at IS NULL) AND ($7::bigint IS NULL OR n.id=$7) ORDER BY n.id DESC LIMIT 51`,
        [
          workspaceId,
          scope.actorId,
          query.projectId ?? null,
          query.q?.trim() || null,
          query.before ?? null,
          query.unread === "true",
          query.notificationId ?? null,
        ],
      );
      const rows = result.rows.slice(0, 50);
      const response = playoutSourceNotificationsSchema.safeParse({
        workspaceId,
        actorId: scope.actorId,
        items: rows.map((r) => ({
          id: r.id,
          projectId: r.project_id,
          projectTitle: r.project_title,
          cuesheetId: r.cuesheet_id,
          cuesheetTitle: r.cue_title,
          cuesheetRevision: Number(r.cuesheet_revision),
          read: r.read,
          createdAt: r.created_at.toISOString(),
        })),
        nextCursor: result.rows.length > 50 ? rows.at(-1)?.id : null,
        readThrough: rows[0]?.id ?? null,
      });
      if (!response.success) throw Error("source_notification_integrity");
      return response.data;
    });
  });
  app.put(`${base}/read`, async (request) => {
    const { workspaceId } = params.parse(request.params);
    const body = sourceNotificationReadSchema.parse(request.body);
    return transaction(pool, async (client) => {
      await authorize(client, { workspaceId, actorId: request.actorId }, [
        "draft.read",
        "playout.edit",
      ]);
      await client.query(
        `UPDATE v2_authoring.playout_source_notifications n SET read_at=COALESCE(n.read_at,now())
        FROM v2_authoring.playout_preparations p,v2_authoring.cuesheets c
        WHERE ${playoutNotificationVisibility} AND c.workspace_id=n.workspace_id AND c.id=n.cuesheet_id
          AND ${filtered} AND n.id<=$5`,
        [
          workspaceId,
          request.actorId,
          body.projectId ?? null,
          body.q?.trim() || null,
          body.through,
        ],
      );
      return { read: true };
    });
  });
  app.put(`${base}/:id/read`, async (request) => {
    const { workspaceId, id } = params
      .extend({ id: playoutNotificationIdSchema })
      .parse(request.params);
    return transaction(pool, async (client) => {
      await authorize(client, { workspaceId, actorId: request.actorId }, [
        "draft.read",
        "playout.edit",
      ]);
      const result = await client.query(
        `UPDATE v2_authoring.playout_source_notifications n SET read_at=COALESCE(n.read_at,now())
       FROM v2_authoring.playout_preparations p WHERE ${playoutNotificationVisibility} AND n.id=$3 RETURNING n.id`,
        [workspaceId, request.actorId, id],
      );
      if (!result.rowCount) throw new ApiError(404, "not_found");
      return { read: true };
    });
  });
}
