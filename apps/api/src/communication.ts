import { createHash, randomUUID } from "node:crypto";
import {
  type CommunicationTarget,
  canonicalJson,
  communicationCommandSchema,
  communicationTargetSchema,
  communicationThreadSchema,
  type ThreadSummary,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import {
  managesThread,
  targetContext,
  visibleThread,
} from "./communication-access";
import { lockCommunicationDelivery } from "./communication-delivery";
import {
  checkedCommunicationValue,
  readCommunicationOperation,
} from "./communication-integrity";
import { noticeUnread } from "./communication-notices";
import { transaction } from "./db";
import { designTaskUnread } from "./design-tasks";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { handoffUnread } from "./handoff-notifications";
import { playoutSourceUnread } from "./playout-source-notifications";
import { authorize, type WorkspaceScope } from "./workspaces";

export const communicationActionSchema = z.literal("communication.write");
const cursor = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .refine((v) => BigInt(v) <= 9223372036854775807n);
type ThreadRow = {
  id: string;
  sequence: string;
  target_kind: CommunicationTarget["kind"];
  target_id: string;
  source: CommunicationTarget["source"];
  target_revision: string;
  target_title: string;
  kind: ThreadSummary["kind"];
  title: string;
  author_id: string;
  revision: string;
  status: ThreadSummary["status"];
  effective_date: string | null;
  created_at: Date;
  updated_at: Date;
  can_manage: boolean;
};
const targetOf = (r: ThreadRow): CommunicationTarget => ({
  kind: r.target_kind,
  id: r.target_id,
  source: r.source,
  revision: Number(r.target_revision),
});
const summary = (r: ThreadRow, actor: string): ThreadSummary =>
  checkedCommunicationValue(communicationThreadSchema, {
    id: r.id,
    sequence: r.sequence,
    kind: r.kind,
    title: r.title,
    target: targetOf(r),
    targetTitle: r.target_title,
    revision: Number(r.revision),
    status: r.status,
    effectiveDate: r.effective_date,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
    canManage: r.can_manage,
    isAuthor: r.author_id === actor,
  });
const selectThread = `t.*,t.effective_date::text AS effective_date,${managesThread("$2")} AS can_manage`;

export class CommunicationStore {
  constructor(private readonly pool: Pool) {}
  private async read(
    client: PoolClient,
    scope: WorkspaceScope,
    id: string,
    lock = false,
  ) {
    const result = await client.query<ThreadRow>(
      `SELECT ${selectThread} FROM v2_authoring.communication_threads t WHERE t.workspace_id=$1 AND t.id=$3 AND ${visibleThread("$2")} ${lock ? "FOR UPDATE OF t" : "FOR SHARE OF t"}`,
      [scope.workspaceId, scope.actorId, id],
    );
    if (!result.rows[0]) throw new ApiError(404, "not_found");
    summary(result.rows[0], scope.actorId);
    return result.rows[0];
  }
  context(scope: WorkspaceScope, target: CommunicationTarget) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const { owner: _, ...result } = await targetContext(c, scope, target);
      return result;
    });
  }
  list(
    scope: WorkspaceScope,
    q: {
      kind?: "announcement" | "question";
      targetKind?: string;
      targetId?: string;
      before?: string;
      unread?: boolean;
      inbox?: boolean;
    },
  ) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const result = await c.query<
        ThreadRow & {
          notification_id: string;
          event: string;
          read: boolean;
          notification_created_at: Date;
        }
      >(
        `SELECT ${selectThread}${q.inbox ? ",n.id AS notification_id,n.event,(n.read_at IS NOT NULL) AS read,n.created_at AS notification_created_at" : ""}
    FROM v2_authoring.communication_threads t ${q.inbox ? "JOIN v2_authoring.communication_notifications n ON n.workspace_id=t.workspace_id AND n.thread_id=t.id AND n.actor_id=$2" : ""}
    WHERE t.workspace_id=$1 AND ${visibleThread("$2")}
    AND ($3::text IS NULL OR t.kind=$3) AND ($4::text IS NULL OR t.target_kind=$4) AND ($5::text IS NULL OR t.target_id=$5)
    AND ($6::bigint IS NULL OR ${q.inbox ? "n.id" : "t.sequence"}<$6) ${q.inbox && q.unread ? "AND n.read_at IS NULL" : ""}
    ORDER BY ${q.inbox ? "n.id" : "t.sequence"} DESC LIMIT 31`,
        [
          scope.workspaceId,
          scope.actorId,
          q.kind ?? null,
          q.targetKind ?? null,
          q.targetId ?? null,
          q.before ?? null,
        ],
      );
      const rows = result.rows.slice(0, 30);
      return {
        items: rows.map((r) =>
          q.inbox
            ? {
                id: r.notification_id,
                event: r.event,
                read: r.read,
                createdAt: r.notification_created_at.toISOString(),
                thread: summary(r, scope.actorId),
              }
            : summary(r, scope.actorId),
        ),
        nextCursor:
          result.rows.length > 30
            ? q.inbox
              ? rows.at(-1)?.notification_id
              : rows.at(-1)?.sequence
            : null,
      };
    });
  }
  detail(scope: WorkspaceScope, id: string, after?: string) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const row = await this.read(c, scope, id);
      const { owner: _, ...context } = await targetContext(
        c,
        scope,
        targetOf(row),
      );
      const result = await c.query<{
        id: string;
        body: string;
        actor_id: string;
        author_role: "manager" | "author";
        created_at: Date;
      }>(
        `SELECT id,body,actor_id,author_role,created_at FROM v2_authoring.communication_messages WHERE workspace_id=$1 AND thread_id=$2 AND ($3::bigint IS NULL OR id>$3) ORDER BY id LIMIT 51`,
        [scope.workspaceId, id, after ?? null],
      );
      const rows = result.rows.slice(0, 50);
      return {
        thread: summary(row, scope.actorId),
        context,
        messages: rows.map((r) => ({
          id: r.id,
          body: r.body,
          author: r.actor_id === scope.actorId ? "self" : r.author_role,
          createdAt: r.created_at.toISOString(),
        })),
        nextCursor: result.rows.length > 50 ? rows.at(-1)?.id : null,
      };
    });
  }
  count(scope: WorkspaceScope) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const result = (
        await c.query(
          `SELECT count(*)::int AS unread FROM v2_authoring.communication_notifications n JOIN v2_authoring.communication_threads t ON t.workspace_id=n.workspace_id AND t.id=n.thread_id WHERE n.workspace_id=$1 AND n.actor_id=$2 AND n.read_at IS NULL AND ${visibleThread("$2")}`,
          [scope.workspaceId, scope.actorId],
        )
      ).rows[0];
      const designUnread =
        (await handoffUnread(c, scope)) + (await designTaskUnread(c, scope));
      const sourceUnread = await playoutSourceUnread(c, scope);
      const boardUnread = await noticeUnread(c, scope);
      return {
        unread: result.unread + designUnread + sourceUnread + boardUnread,
        designUnread,
        sourceUnread,
      };
    });
  }
  markRead(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const result = await c.query(
        `UPDATE v2_authoring.communication_notifications n SET read_at=COALESCE(n.read_at,now()) FROM v2_authoring.communication_threads t
   WHERE n.workspace_id=$1 AND n.actor_id=$2 AND n.id=$3 AND t.workspace_id=n.workspace_id AND t.id=n.thread_id AND ${visibleThread("$2")} RETURNING n.id`,
        [scope.workspaceId, scope.actorId, id],
      );
      if (!result.rowCount) throw new ApiError(404, "not_found");
      return { read: true };
    });
  }
  markThreadRead(scope: WorkspaceScope, id: string, revision: number) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const row = await this.read(c, scope, id);
      if (revision > Number(row.revision))
        throw new ApiError(400, "invalid_request");
      await c.query(
        `UPDATE v2_authoring.communication_notifications SET read_at=COALESCE(read_at,now()) WHERE workspace_id=$1 AND actor_id=$2 AND thread_id=$3 AND thread_revision<=$4`,
        [scope.workspaceId, scope.actorId, id, revision],
      );
      return { read: true };
    });
  }
  operation(scope: WorkspaceScope, key: string) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const prior = await readCommunicationOperation(
        c,
        scope,
        "communication.write",
        key,
      );
      if (!prior) return { status: "unknown" };
      await this.read(c, scope, prior.result.threadId);
      return { status: "committed", result: prior.result };
    });
  }
  write(scope: WorkspaceScope, key: string, raw: unknown) {
    const command = communicationCommandSchema.parse(raw),
      action = "communication.write";
    const identity = [scope.workspaceId, scope.actorId, action, key];
    const hash = createHash("sha256")
      .update(canonicalJson(command))
      .digest("hex");
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        canonicalJson(identity),
      ]);
      const prior = await readCommunicationOperation(
        c,
        scope,
        "communication.write",
        key,
      );
      if (prior) {
        const row = await this.read(c, scope, prior.result.threadId);
        if (prior.request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        if (
          command.command === "create" &&
          command.kind === "announcement" &&
          !row.can_manage
        )
          throw new ApiError(403, "forbidden");
        return prior.result;
      }
      let id: string;
      let before: number | null = null;
      let revision = 1;
      let event: string;
      let manager = false;
      if (command.command === "create") {
        const context = await targetContext(c, scope, command.target, true);
        if (command.kind === "announcement" && !context.canManage)
          throw new ApiError(403, "forbidden");
        if (command.kind === "question" && command.effectiveDate !== null)
          throw new ApiError(400, "invalid_request");
        id = randomUUID();
        event = command.kind;
        manager = context.canManage;
        await c.query(
          `INSERT INTO v2_authoring.communication_threads(workspace_id,id,target_kind,target_id,source,target_revision,target_title,access_scope,owner_actor_id,kind,title,author_id,status,effective_date)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            scope.workspaceId,
            id,
            command.target.kind,
            command.target.id,
            command.target.source,
            command.target.revision,
            context.title,
            context.scope,
            context.owner,
            command.kind,
            command.title,
            scope.actorId,
            command.kind === "question" ? "waiting" : "answered",
            command.effectiveDate,
          ],
        );
      } else {
        id = command.threadId;
        const row = await this.read(c, scope, id, true);
        manager = row.can_manage;
        if (row.kind !== "question") throw new ApiError(400, "invalid_request");
        if (!manager && row.author_id !== scope.actorId)
          throw new ApiError(403, "forbidden");
        if (
          Number(row.revision) !== command.expectedRevision ||
          Number(row.revision) === Number.MAX_SAFE_INTEGER
        )
          throw new ApiError(409, "revision_conflict");
        if (command.command === "reply" && row.status === "resolved")
          throw new ApiError(409, "revision_conflict");
        before = Number(row.revision);
        revision = before + 1;
        event = command.command;
        const status =
          command.command === "status"
            ? command.status
            : manager
              ? "answered"
              : "waiting";
        await c.query(
          `UPDATE v2_authoring.communication_threads SET revision=$3,status=$4,updated_at=now() WHERE workspace_id=$1 AND id=$2`,
          [scope.workspaceId, id, revision, status],
        );
      }
      if (command.command !== "status")
        await c.query(
          `INSERT INTO v2_authoring.communication_messages(workspace_id,thread_id,actor_id,author_role,body) VALUES($1,$2,$3,$4,$5)`,
          [
            scope.workspaceId,
            id,
            scope.actorId,
            manager ? "manager" : "author",
            command.body,
          ],
        );
      await lockCommunicationDelivery(c, scope.workspaceId);
      // Delivery is atomic with the message; only current, permitted recipients get rows.
      await c.query(
        `INSERT INTO v2_authoring.communication_notifications(workspace_id,thread_id,thread_revision,actor_id,event)
    SELECT t.workspace_id,t.id,t.revision,m.actor_id,$4 FROM v2_authoring.communication_threads t JOIN v2_authoring.memberships m ON m.workspace_id=t.workspace_id
    WHERE t.workspace_id=$1 AND t.id=$2 AND m.actor_id<>$3 AND 'draft.read'=ANY(m.capabilities) AND ${visibleThread("m.actor_id")}
    ON CONFLICT DO NOTHING`,
        [scope.workspaceId, id, scope.actorId, event],
      );
      const result = { threadId: id, revision };
      await c.query(
        `INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
        [...identity, hash, JSON.stringify(result)],
      );
      await c.query(
        `INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [...identity, id, before, revision, [command.command]],
      );
      return result;
    });
  }
}
export function registerCommunicationRoutes(app: FastifyInstance, pool: Pool) {
  const store = new CommunicationStore(pool),
    base = "/api/v2/workspaces/:workspaceId/communication";
  const params = z.object({ workspaceId: resourceId });
  const scope = (request: {
    params: unknown;
    actorId: string;
  }): WorkspaceScope => ({
    workspaceId: params.parse(request.params).workspaceId,
    actorId: request.actorId,
  });
  app.get(`${base}/context`, (r) =>
    store.context(
      scope(r),
      communicationTargetSchema.parse({
        ...(r.query as object),
        revision: Number((r.query as { revision: unknown }).revision),
      }),
    ),
  );
  const query = z.strictObject({
    kind: z.enum(["announcement", "question"]).optional(),
    targetKind: z.enum(["graphic", "grid", "html"]).optional(),
    targetId: resourceId.optional(),
    before: cursor.optional(),
    unread: z.enum(["true", "false"]).optional(),
  });
  app.get(`${base}/threads`, (r) => {
    const { unread: _, ...q } = query.parse(r.query);
    return store.list(scope(r), q);
  });
  app.get(`${base}/notifications`, (r) => {
    const q = query.parse(r.query);
    return store.list(scope(r), {
      ...q,
      unread: q.unread === "true",
      inbox: true,
    });
  });
  app.get(`${base}/unread`, (r) => store.count(scope(r)));
  app.get(`${base}/threads/:id`, (r) =>
    store.detail(
      scope(r),
      params.extend({ id: z.uuid() }).parse(r.params).id,
      z.strictObject({ after: cursor.optional() }).parse(r.query).after,
    ),
  );
  app.put(`${base}/notifications/:id/read`, (r) =>
    store.markRead(scope(r), params.extend({ id: cursor }).parse(r.params).id),
  );
  app.put(`${base}/threads/:id/read`, (r) =>
    store.markThreadRead(
      scope(r),
      params.extend({ id: z.uuid() }).parse(r.params).id,
      z
        .strictObject({
          revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
        })
        .parse(r.body).revision,
    ),
  );
  app.post(`${base}/commands`, (r) =>
    store.write(
      scope(r),
      operationKey.parse(r.headers["idempotency-key"]),
      r.body,
    ),
  );
  return store;
}
