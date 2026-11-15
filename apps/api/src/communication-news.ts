import {
  communicationNewsCursorSchema,
  communicationNewsCutoffSchema,
  communicationNewsFiltersSchema,
  communicationNewsPageSchema,
  communicationNewsPositionSchema,
  communicationNewsSummarySchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { managesThread, visibleThread } from "./communication-access";
import { lockCommunicationDelivery } from "./communication-delivery";
import { checkedCommunicationValue } from "./communication-integrity";
import { managesNotice, noticeFeed } from "./communication-notices";
import { transaction } from "./db";
import { designTaskNewsFeed } from "./design-tasks";
import { resourceId } from "./drafts";
import { ApiError } from "./errors";
import { playoutNotificationVisibility } from "./playout-source-notifications";
import { authorize } from "./workspaces";

// Delivery namespaces and microsecond timestamp + numeric ID keep the combined cursor stable.
const feed = `
 SELECT COALESCE(n.id,t.sequence) AS delivery_id,CASE WHEN n.id IS NULL THEN 'authored' ELSE 'thread' END AS kind,COALESCE(n.created_at,t.created_at) AS created_at,(n.read_at IS NOT NULL OR n.id IS NULL) AS read,
   t.target_kind||':'||t.target_id AS target_key,t.title AS title,t.target_title AS target_title,
   jsonb_build_object('type','thread','id',CASE WHEN n.id IS NULL THEN 'authored:'||t.sequence ELSE 'thread:'||n.id END,'event',COALESCE(n.event,t.kind),'notificationRevision',COALESCE(n.thread_revision,t.revision),
     'read',n.read_at IS NOT NULL OR n.id IS NULL,'createdAt',COALESCE(n.created_at,t.created_at),
     'thread',jsonb_build_object('id',t.id,'sequence',t.sequence::text,'kind',t.kind,'title',t.title,
      'target',jsonb_build_object('kind',t.target_kind,'id',t.target_id,'source',t.source,'revision',t.target_revision),
      'targetTitle',t.target_title,'revision',t.revision,'status',t.status,'effectiveDate',t.effective_date::text,
      'createdAt',t.created_at,'updatedAt',t.updated_at,'canManage',${managesThread("$2")},'isAuthor',t.author_id=$2)) AS payload
 FROM v2_authoring.communication_threads t
 LEFT JOIN v2_authoring.communication_notifications n ON t.workspace_id=n.workspace_id AND t.id=n.thread_id AND n.actor_id=$2
 WHERE t.workspace_id=$1 AND (n.id IS NOT NULL OR (t.kind='announcement' AND t.author_id=$2)) AND ${visibleThread("$2")}
 UNION ALL
 SELECT n.id,'playout'::text,n.created_at,n.read_at IS NOT NULL,'project:'||n.project_id,
   p.document->>'title',c.document->>'title',
   jsonb_build_object('type','playout','id','source:'||n.id,'projectId',n.project_id,'projectTitle',p.document->>'title',
    'cuesheetId',n.cuesheet_id,'cuesheetTitle',c.document->>'title','cuesheetRevision',n.cuesheet_revision,
    'read',n.read_at IS NOT NULL,'createdAt',n.created_at)
 FROM v2_authoring.playout_source_notifications n
 JOIN v2_authoring.playout_preparations p ON p.workspace_id=n.workspace_id AND p.id=n.project_id
 JOIN v2_authoring.cuesheets c ON c.workspace_id=n.workspace_id AND c.id=n.cuesheet_id
 WHERE ${playoutNotificationVisibility}
 UNION ALL ${noticeFeed}
 UNION ALL ${designTaskNewsFeed}`;
const filtered = `($3::text IS NULL OR target_key=$3) AND ($4::text IS NULL OR strpos(lower(title),lower($4))>0 OR strpos(lower(target_title),lower($4))>0)`;
const key = z
  .string()
  .regex(/^(source|thread|notice|authored|task):[1-9]\d{0,18}$/);
const normalizeNewsPayload = (payload: unknown) => {
  const item = payload as {
    createdAt: string;
    thread?: { createdAt: string; updatedAt: string };
    notice?: { createdAt: string };
  };
  return {
    ...item,
    createdAt: new Date(item.createdAt).toISOString(),
    ...(item.notice
      ? {
          notice: {
            ...item.notice,
            createdAt: new Date(item.notice.createdAt).toISOString(),
          },
        }
      : {}),
    ...(item.thread
      ? {
          thread: {
            ...item.thread,
            createdAt: new Date(item.thread.createdAt).toISOString(),
            updatedAt: new Date(item.thread.updatedAt).toISOString(),
          },
        }
      : {}),
  };
};

export function registerCommunicationNews(app: FastifyInstance, pool: Pool) {
  const base = "/api/v2/workspaces/:workspaceId/communication/news",
    params = z.object({ workspaceId: resourceId });
  // The home mockup shows two board notices (pinned first) plus one asset
  // announcement. Select in SQL rather than paging all operational news on home.
  app.get(`${base}/summary`, async (request) => {
    const { workspaceId } = params.parse(request.params);
    return transaction(pool, async (client) => {
      await authorize(client, { workspaceId, actorId: request.actorId }, [
        "draft.read",
      ]);
      const row = (
        await client.query<{ items: unknown[] }>(
          `WITH feed AS (${feed}),
       board AS (SELECT *,0 AS group_order FROM feed WHERE kind='notice' ORDER BY (payload->'notice'->>'pinned')::boolean DESC,created_at DESC,delivery_id DESC LIMIT 2),
       asset AS (SELECT *,1 AS group_order FROM feed WHERE kind IN ('thread','authored') AND payload->'thread'->>'kind'='announcement' ORDER BY created_at DESC,delivery_id DESC LIMIT 1)
       SELECT COALESCE(jsonb_agg(payload ORDER BY group_order,(payload->'notice'->>'pinned')::boolean DESC NULLS LAST,created_at DESC,delivery_id DESC),'[]'::jsonb) AS items FROM (SELECT * FROM board UNION ALL SELECT * FROM asset) chosen`,
          [workspaceId, request.actorId],
        )
      ).rows[0];
      return checkedCommunicationValue(communicationNewsSummarySchema, {
        workspaceId,
        actorId: request.actorId,
        items: (row?.items ?? []).map(normalizeNewsPayload),
        nextCursor: null,
      });
    });
  });
  app.get(base, async (request) => {
    const { workspaceId } = params.parse(request.params),
      query = communicationNewsFiltersSchema
        .extend({
          before: communicationNewsCursorSchema.optional(),
          unread: z.enum(["true", "false"]).optional(),
          item: key.optional(),
        })
        .parse(request.query);
    let position: z.infer<typeof communicationNewsPositionSchema> | null = null;
    if (query.before) {
      try {
        position = communicationNewsPositionSchema.parse(
          JSON.parse(Buffer.from(query.before, "base64url").toString("utf8")),
        );
      } catch {
        throw new ApiError(400, "invalid_request");
      }
    }
    return transaction(pool, async (client) => {
      await authorize(client, { workspaceId, actorId: request.actorId }, [
        "draft.read",
      ]);
      await lockCommunicationDelivery(client, workspaceId, true);
      const result = await client.query<{
        items: Array<{
          payload: unknown;
          at: string;
          kind: "thread" | "playout" | "notice" | "authored" | "task";
          id: string;
        }>;
        playout: string | null;
        thread: string | null;
        notice: string | null;
        task: string | null;
        pinned: unknown[];
        can_manage: boolean;
      }>(
        `WITH feed AS (${feed}), filtered AS (SELECT * FROM feed WHERE ${filtered} AND (NOT $5::boolean OR NOT read) AND ($9::text IS NULL OR payload->>'id'=$9)),
      page AS (SELECT * FROM filtered WHERE ($9::text IS NOT NULL OR NOT COALESCE((payload->'notice'->>'pinned')::boolean,false)) AND ($6::timestamptz IS NULL OR (created_at,kind,delivery_id)<($6::timestamptz,$7::text,$8::bigint)) ORDER BY created_at DESC,kind DESC,delivery_id DESC LIMIT 51)
     SELECT (SELECT COALESCE(jsonb_agg(jsonb_build_object('payload',payload,'at',to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'kind',kind,'id',delivery_id::text) ORDER BY created_at DESC,kind DESC,delivery_id DESC),'[]'::jsonb) FROM page) AS items,
       (SELECT max(delivery_id)::text FROM filtered WHERE kind='playout') AS playout,(SELECT max(delivery_id)::text FROM filtered WHERE kind='thread') AS thread,(SELECT max(delivery_id)::text FROM filtered WHERE kind='notice') AS notice,(SELECT max(delivery_id)::text FROM filtered WHERE kind='task') AS task,
       (SELECT COALESCE(jsonb_agg(payload ORDER BY created_at DESC,delivery_id DESC),'[]'::jsonb) FROM feed WHERE kind='notice' AND (payload->'notice'->>'pinned')::boolean AND ${filtered}) AS pinned, ${managesNotice} AS can_manage`,
        [
          workspaceId,
          request.actorId,
          query.target ?? null,
          query.q?.trim() || null,
          query.unread === "true",
          position?.at ?? null,
          position?.kind ?? null,
          position?.id ?? null,
          query.item ?? null,
        ],
      );
      const data = result.rows[0];
      if (!data) throw Error("communication_news_query_failed");
      const rows = data.items.slice(0, 50),
        last = rows.at(-1);
      // PostgreSQL JSON timestamps preserve offsets; normalize only displayed dates, not the cursor.
      const items = rows.map(({ payload }) => normalizeNewsPayload(payload));
      return checkedCommunicationValue(communicationNewsPageSchema, {
        workspaceId,
        actorId: request.actorId,
        items,
        nextCursor:
          data.items.length > 50 && last
            ? Buffer.from(
                JSON.stringify({ at: last.at, kind: last.kind, id: last.id }),
              ).toString("base64url")
            : null,
        through: {
          playout: data.playout,
          thread: data.thread,
          notice: data.notice,
          task: data.task,
        },
        pinned: data.pinned.map(normalizeNewsPayload),
        canManageNotices: data.can_manage,
      });
    });
  });
  app.put(`${base}/read`, async (request) => {
    const { workspaceId } = params.parse(request.params),
      body = communicationNewsFiltersSchema
        .extend({ through: communicationNewsCutoffSchema })
        .parse(request.body);
    return transaction(pool, async (client) => {
      await authorize(client, { workspaceId, actorId: request.actorId }, [
        "draft.read",
      ]);
      // One snapshot and transaction for all streams. Current ACLs still apply.
      await client.query(
        `WITH feed AS (${feed}), chosen AS (SELECT * FROM feed WHERE ${filtered}),
     read_threads AS (UPDATE v2_authoring.communication_notifications n SET read_at=COALESCE(n.read_at,now()) FROM chosen f WHERE f.kind='thread' AND n.id=f.delivery_id AND n.workspace_id=$1 AND n.actor_id=$2 AND n.id<=$5::bigint RETURNING n.id),
     read_notices AS (UPDATE v2_authoring.communication_notice_notifications n SET read_at=COALESCE(n.read_at,now()) FROM chosen f JOIN v2_authoring.communication_notices a ON a.workspace_id=$1 AND a.sequence=f.delivery_id WHERE f.kind='notice' AND n.notice_id=a.id AND n.workspace_id=$1 AND n.actor_id=$2 AND a.sequence<=$7::bigint RETURNING n.notice_id),
     read_tasks AS (UPDATE v2_authoring.design_task_notifications n SET read_at=COALESCE(n.read_at,now()) FROM chosen f WHERE f.kind='task' AND n.task_id=(f.payload->'task'->>'id')::uuid AND n.workspace_id=$1 AND n.actor_id=$2 AND n.id<=$8::bigint RETURNING n.id)
     UPDATE v2_authoring.playout_source_notifications n SET read_at=COALESCE(n.read_at,now()) FROM chosen f WHERE f.kind='playout' AND n.id=f.delivery_id AND n.workspace_id=$1 AND n.actor_id=$2 AND n.id<=$6::bigint`,
        [
          workspaceId,
          request.actorId,
          body.target ?? null,
          body.q?.trim() || null,
          body.through.thread,
          body.through.playout,
          body.through.notice,
          body.through.task,
        ],
      );
      return { read: true };
    });
  });
}
