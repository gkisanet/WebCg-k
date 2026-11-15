import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  communicationNoticeCommandSchema,
  communicationNoticeDetailSchema,
  communicationNoticeSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { lockCommunicationDelivery } from "./communication-delivery";
import {
  checkedCommunicationValue,
  readCommunicationOperation,
} from "./communication-integrity";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { authorize, type WorkspaceScope } from "./workspaces";

export const noticeAction = "communication.notice.write" as const;
// A job title controls menu defaults, never grants this operation. Current
// authoring/input grants control board management; resource ownership is unrelated.
export const managesNotice = `EXISTS(SELECT 1 FROM v2_authoring.memberships m WHERE m.workspace_id=$1 AND m.actor_id=$2 AND ('draft.edit'=ANY(m.capabilities) OR 'cuesheet.edit'=ANY(m.capabilities)))`;
export const noticePayload = `jsonb_build_object('id',a.id,'sequence',a.sequence::text,'title',a.title,'programId',a.program_id,'programTitle',COALESCE(p.title,a.program_title),'authorLabel',a.author_label,'revision',a.revision,'pinned',a.pinned,'createdAt',a.created_at,'canManage',${managesNotice},'isAuthor',a.author_id=$2)`;
export const noticeFeed = `SELECT a.sequence AS delivery_id,'notice'::text AS kind,a.created_at,(n.read_at IS NOT NULL OR n.actor_id IS NULL) AS read,
 COALESCE('program:'||a.program_id,'workspace:'||a.workspace_id) AS target_key,a.title,COALESCE(p.title,a.program_title,'작업공간 전체') AS target_title,
 jsonb_build_object('type','notice','id','notice:'||a.sequence,'read',n.read_at IS NOT NULL OR n.actor_id IS NULL,'createdAt',a.created_at,'notice',${noticePayload}) AS payload
 FROM v2_authoring.communication_notices a LEFT JOIN v2_authoring.programs p ON p.workspace_id=a.workspace_id AND p.id=a.program_id
 LEFT JOIN v2_authoring.communication_notice_notifications n ON n.workspace_id=a.workspace_id AND n.notice_id=a.id AND n.actor_id=$2 WHERE a.workspace_id=$1`;

export async function noticeUnread(c: PoolClient, scope: WorkspaceScope) {
  return (
    (
      await c.query<{ unread: number }>(
        `SELECT count(*)::int AS unread FROM v2_authoring.communication_notice_notifications WHERE workspace_id=$1 AND actor_id=$2 AND read_at IS NULL`,
        [scope.workspaceId, scope.actorId],
      )
    ).rows[0]?.unread ?? 0
  );
}
export class CommunicationNoticeStore {
  constructor(private readonly pool: Pool) {}
  private async manager(c: PoolClient, scope: WorkspaceScope) {
    if (
      !(
        await c.query(`SELECT ${managesNotice} AS allowed`, [
          scope.workspaceId,
          scope.actorId,
        ])
      ).rows[0]?.allowed
    )
      throw new ApiError(403, "forbidden");
  }
  private async exists(c: PoolClient, scope: WorkspaceScope, id: string) {
    if (
      !(
        await c.query(
          "SELECT 1 FROM v2_authoring.communication_notices WHERE workspace_id=$1 AND id=$2",
          [scope.workspaceId, id],
        )
      ).rowCount
    )
      throw new ApiError(404, "not_found");
  }
  operation(scope: WorkspaceScope, key: string) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      await this.manager(c, scope);
      const prior = await readCommunicationOperation(
        c,
        scope,
        noticeAction,
        key,
      );
      if (!prior) return { status: "unknown" };
      await this.exists(c, scope, prior.result.noticeId);
      return { status: "committed", result: prior.result };
    });
  }
  detail(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const row = (
        await c.query<{ notice: unknown; body: string; read: boolean }>(
          `SELECT ${noticePayload} AS notice,a.body,n.read_at IS NOT NULL OR n.actor_id IS NULL AS read FROM v2_authoring.communication_notices a LEFT JOIN v2_authoring.programs p ON p.workspace_id=a.workspace_id AND p.id=a.program_id LEFT JOIN v2_authoring.communication_notice_notifications n ON n.workspace_id=a.workspace_id AND n.notice_id=a.id AND n.actor_id=$2 WHERE a.workspace_id=$1 AND a.id=$3`,
          [scope.workspaceId, scope.actorId, id],
        )
      ).rows[0];
      if (!row) throw new ApiError(404, "not_found");
      const notice = checkedCommunicationValue(communicationNoticeSchema, {
        ...(row.notice as object),
        createdAt: new Date(
          (row.notice as { createdAt: string }).createdAt,
        ).toISOString(),
      });
      return checkedCommunicationValue(communicationNoticeDetailSchema, {
        workspaceId: scope.workspaceId,
        actorId: scope.actorId,
        ...row,
        notice,
      });
    });
  }
  read(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      await this.exists(c, scope, id);
      await c.query(
        "UPDATE v2_authoring.communication_notice_notifications SET read_at=COALESCE(read_at,now()) WHERE workspace_id=$1 AND actor_id=$2 AND notice_id=$3",
        [scope.workspaceId, scope.actorId, id],
      );
      return { read: true };
    });
  }
  write(scope: WorkspaceScope, key: string, raw: unknown) {
    const command = communicationNoticeCommandSchema.parse(raw),
      hash = createHash("sha256").update(canonicalJson(command)).digest("hex");
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      await this.manager(c, scope);
      // One workspace board lock orders pin cap checks, concurrent creates and
      // unpins. It is also the order for same-key receipts, without lock inversion.
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        canonicalJson([noticeAction, scope.workspaceId]),
      ]);
      const identity = [scope.workspaceId, scope.actorId, noticeAction, key];
      const prior = await readCommunicationOperation(
        c,
        scope,
        noticeAction,
        key,
      );
      if (prior) {
        if (prior.request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        await this.exists(c, scope, prior.result.noticeId);
        return prior.result;
      }
      let before: number | null = null;
      let id: string;
      let revision = 1;
      if (command.command === "pin") {
        id = command.noticeId;
        const row = (
          await c.query<{ revision: string }>(
            "SELECT revision FROM v2_authoring.communication_notices WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
            [scope.workspaceId, id],
          )
        ).rows[0];
        if (!row) throw new ApiError(404, "not_found");
        before = Number(row.revision);
        if (
          before !== command.expectedRevision ||
          before === Number.MAX_SAFE_INTEGER
        )
          throw new ApiError(409, "revision_conflict");
        revision = before + 1;
      } else id = randomUUID();
      if (command.pinned) {
        const count =
          (
            await c.query<{ count: number }>(
              "SELECT count(*)::int AS count FROM v2_authoring.communication_notices WHERE workspace_id=$1 AND pinned AND id<>$2",
              [scope.workspaceId, id],
            )
          ).rows[0]?.count ?? 0;
        if (count >= 3) throw new ApiError(409, "communication_pin_limit");
      }
      if (command.command === "create") {
        let programTitle: string | null = null;
        if (command.programId) {
          const row = (
            await c.query<{ title: string }>(
              "SELECT title FROM v2_authoring.programs WHERE workspace_id=$1 AND id=$2 FOR SHARE",
              [scope.workspaceId, command.programId],
            )
          ).rows[0];
          if (!row) throw new ApiError(404, "not_found");
          programTitle = row.title;
        }
        await lockCommunicationDelivery(c, scope.workspaceId);
        await c.query(
          "INSERT INTO v2_authoring.communication_notices(workspace_id,id,program_id,program_title,title,body,author_id,author_label,pinned) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
          [
            scope.workspaceId,
            id,
            command.programId,
            programTitle,
            command.title,
            command.body,
            scope.actorId,
            scope.actorLabel || scope.actorId,
            command.pinned,
          ],
        );
        await c.query(
          "INSERT INTO v2_authoring.communication_notice_notifications(workspace_id,notice_id,actor_id) SELECT $1,$2,m.actor_id FROM v2_authoring.memberships m WHERE m.workspace_id=$1 AND m.actor_id<>$3 AND 'draft.read'=ANY(m.capabilities)",
          [scope.workspaceId, id, scope.actorId],
        );
      } else
        await c.query(
          "UPDATE v2_authoring.communication_notices SET pinned=$3,revision=$4 WHERE workspace_id=$1 AND id=$2",
          [scope.workspaceId, id, command.pinned, revision],
        );
      const result = { noticeId: id, revision };
      await c.query(
        "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
        [...identity, hash, JSON.stringify(result)],
      );
      await c.query(
        "INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [...identity, id, before, revision, [command.command]],
      );
      return result;
    });
  }
}
export function registerCommunicationNotices(app: FastifyInstance, pool: Pool) {
  const store = new CommunicationNoticeStore(pool),
    base = "/api/v2/workspaces/:workspaceId/communication/notices",
    params = z.object({ workspaceId: resourceId });
  const scope = (r: {
    params: unknown;
    actorId: string;
    actorLabel?: string;
  }): WorkspaceScope => ({
    ...params.parse(r.params),
    actorId: r.actorId,
    actorLabel: r.actorLabel,
  });
  app.get(`${base}/:id`, (r) =>
    store.detail(scope(r), params.extend({ id: z.uuid() }).parse(r.params).id),
  );
  app.put(`${base}/:id/read`, (r) =>
    store.read(scope(r), params.extend({ id: z.uuid() }).parse(r.params).id),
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
