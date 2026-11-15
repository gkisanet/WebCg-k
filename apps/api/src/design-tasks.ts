import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  cuesheetPreparationSchema,
  type DesignTask,
  designTaskCommandSchema,
  designTaskContextSchema,
  designTaskDetailSchema,
  designTaskPageSchema,
  designTaskSchema,
  designTaskSummarySchema,
  isCuesheetGraphic,
  isCuesheetSection,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { lockCommunicationDelivery } from "./communication-delivery";
import {
  checkedCommunicationValue,
  checkedTaskRow,
  readCommunicationOperation,
} from "./communication-integrity";
import { readCuesheet } from "./cuesheets";
import { transaction } from "./db";
import {
  applyTaskResult,
  submittedTaskResult,
  taskApplicationStamp,
  taskAppliedScope,
  taskCandidates,
  taskDesignStamp,
  taskReview,
  validateTaskItems,
} from "./design-task-results";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { authorize, type WorkspaceScope } from "./workspaces";

export const designTaskAction = "design.task.write" as const;
// Preserve the existing test/integration entry point; all news streams now share it.
export { lockCommunicationDelivery as lockDesignTaskDelivery } from "./communication-delivery";

const numeric = z
  .string()
  .regex(/^[1-9]\d{0,18}$/)
  .refine((n) => BigInt(n) <= 9223372036854775807n);
const done = `t.document->>'status' IN ('applied','cancelled')`;
const canInput = `EXISTS(SELECT 1 FROM v2_authoring.memberships m WHERE m.workspace_id=$1 AND m.actor_id=$2 AND 'cuesheet.edit'=ANY(m.capabilities))`;
const canDesign = `EXISTS(SELECT 1 FROM v2_authoring.memberships m WHERE m.workspace_id=$1 AND m.actor_id=$2 AND m.job_role='designer' AND m.capabilities @> ARRAY['draft.read','draft.edit','cuesheet.edit']::text[])`;
const teamView = `EXISTS(SELECT 1 FROM v2_authoring.memberships m WHERE m.workspace_id=$1 AND m.actor_id=$2 AND m.job_role='designer')`;
const reviewer = `(${canInput} AND (t.document->'author'->>'id'=$2 OR c.document->>'assigneeActorId'=$2 OR EXISTS(SELECT 1 FROM v2_authoring.workspaces w WHERE w.id=$1 AND w.owner_actor_id=$2)))`;
const stale = `(t.document->>'status'='applied' AND (COALESCE(c.document->'programId','null'::jsonb) IS DISTINCT FROM t.document->'applied'->'scope'->'programId' OR COALESCE(c.document->'designRef','null'::jsonb) IS DISTINCT FROM t.document->'applied'->'scope'->'designRef' OR EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(t.document->'applied'->'items','[]'::jsonb)) a LEFT JOIN v2_authoring.cuesheet_items i ON i.workspace_id=t.workspace_id AND i.cuesheet_id=t.cuesheet_id AND i.id=a->>'id' WHERE i.document IS DISTINCT FROM a OR COALESCE((SELECT to_jsonb(s.id) FROM v2_authoring.cuesheet_items s WHERE s.workspace_id=i.workspace_id AND s.cuesheet_id=i.cuesheet_id AND s.document->>'kind'='section' AND s.position<=i.position ORDER BY s.position DESC LIMIT 1),'null'::jsonb) IS DISTINCT FROM COALESCE(t.document->'applied'->'scope'->'sections'->(a->>'id'),t.document->'sectionId','null'::jsonb)) OR EXISTS(SELECT 1 FROM jsonb_each(COALESCE(t.document->'applied'->'scope'->'sources','{}'::jsonb)) s WHERE s.value IS DISTINCT FROM CASE WHEN COALESCE(c.document->'designSourceRefs','{}'::jsonb) ? s.key THEN c.document->'designSourceRefs'->s.key WHEN COALESCE(c.document->'designExcludedItemIds','[]'::jsonb) ? s.key THEN '"unknown"'::jsonb WHEN c.document->>'programId' IS NOT NULL AND COALESCE(c.document->'designRef','null'::jsonb)<>'null'::jsonb THEN jsonb_build_object('programId',c.document->'programId','design',c.document->'designRef') ELSE 'null'::jsonb END)))`;
const projection = `t.id,t.cuesheet_id,t.document,t.sequence::text,c.document->>'title' AS cue_title,
 NOT EXISTS(SELECT 1 FROM v2_authoring.cuesheet_items i WHERE i.workspace_id=t.workspace_id AND i.cuesheet_id=t.cuesheet_id AND i.id=COALESCE(t.document->>'entryId',t.document->>'sectionId')) AS missing,
 NOT EXISTS(SELECT 1 FROM v2_authoring.design_task_notifications n WHERE n.workspace_id=t.workspace_id AND n.task_id=t.id AND n.actor_id=$2 AND n.read_at IS NULL) AS read,
 ${canDesign} AS designer,${reviewer} AS reviewer,${stale} AS stale`;
// Group the actor's deliveries by task, retaining a stable link and any unread
// delivery. Cursor/read cutoffs use the latest notification ID, not task ID.
export const designTaskNewsFeed = `
 SELECT n.id AS delivery_id,'task'::text AS kind,n.created_at,d.read,
   'cuesheet:'||t.cuesheet_id AS target_key,t.document->>'title' AS title,c.document->>'title' AS target_title,
   jsonb_build_object('type','task','id','task:'||t.sequence,'notificationRevision',n.revision,
     'read',d.read,'createdAt',n.created_at,'task',jsonb_build_object('id',t.id,
       'cuesheetId',t.cuesheet_id,'cuesheetTitle',c.document->>'title',
       'title',t.document->>'title','status',t.document->>'status','revision',t.document->'revision',
       'assignee',t.document->'assignee')) AS payload
 FROM v2_authoring.design_tasks t
 JOIN v2_authoring.cuesheets c ON c.workspace_id=t.workspace_id AND c.id=t.cuesheet_id
 JOIN LATERAL (SELECT max(p.id) AS id,bool_and(p.read_at IS NOT NULL) AS read
   FROM v2_authoring.design_task_notifications p
   WHERE p.workspace_id=t.workspace_id AND p.task_id=t.id AND p.actor_id=$2) d ON d.id IS NOT NULL
 JOIN v2_authoring.design_task_notifications n ON n.workspace_id=t.workspace_id AND n.id=d.id AND n.actor_id=$2
 WHERE t.workspace_id=$1`;
type Row = {
  id: string;
  cuesheet_id: string;
  document: DesignTask;
  sequence: string;
  cue_title: string;
  missing: boolean;
  read: boolean;
  designer: boolean;
  reviewer: boolean;
  stale: boolean;
};
function summary(row: Row, actor: string) {
  const task = checkedTaskRow(row),
    closed = ["applied", "cancelled"].includes(task.status);
  return checkedCommunicationValue(designTaskSummarySchema, {
    ...task,
    sequence: row.sequence,
    cuesheetTitle: row.cue_title,
    targetMissing: row.missing,
    read: row.read,
    canStart:
      !row.missing &&
      row.designer &&
      task.status === "requested" &&
      (!task.assignee || task.assignee.id === actor),
    canComment:
      task.author.id === actor || task.assignee?.id === actor || row.reviewer,
    canCancel: !closed && row.reviewer,
    canReview: row.reviewer,
    needsReview: row.stale,
  });
}
export async function designTaskUnread(c: PoolClient, scope: WorkspaceScope) {
  return (
    (
      await c.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM v2_authoring.design_task_notifications WHERE workspace_id=$1 AND actor_id=$2 AND read_at IS NULL",
        [scope.workspaceId, scope.actorId],
      )
    ).rows[0]?.count ?? 0
  );
}
export class DesignTaskStore {
  constructor(private readonly pool: Pool) {}
  preparation(scope: WorkspaceScope, cueId: string) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const record = await readCuesheet(c, scope.workspaceId, cueId);
      const rows = await c.query<{ id: string; document: DesignTask }>(
        "SELECT id,document FROM v2_authoring.design_tasks WHERE workspace_id=$1 AND cuesheet_id=$2 ORDER BY sequence",
        [scope.workspaceId, cueId],
      );
      const tasks = rows.rows.map(({ id, document }) => {
        const parsed = designTaskSchema.safeParse(document);
        if (
          !parsed.success ||
          parsed.data.id !== id ||
          parsed.data.cuesheetId !== cueId
        )
          throw Error("preparation_task_integrity");
        const task = parsed.data;
        const appliedItemIds = task.applied?.items.map((item) => item.id) ?? [];
        return {
          id: task.id,
          title: task.title,
          sectionId: task.sectionId,
          entryId: task.entryId,
          status: task.status,
          revision: task.revision,
          appliedItemIds,
          needsReview:
            task.status === "applied" &&
            !!task.applied &&
            task.applied.stamp !== taskApplicationStamp(record, appliedItemIds),
        };
      });
      const canUseAssets =
        (
          await c.query<{ allowed: boolean }>(
            "SELECT 'asset.use'=ANY(capabilities) AS allowed FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
            [scope.workspaceId, scope.actorId],
          )
        ).rows[0]?.allowed ?? false;
      const response = cuesheetPreparationSchema.safeParse({
        workspaceId: scope.workspaceId,
        actorId: scope.actorId,
        cue: record.cuesheet,
        items: record.items,
        tasks,
        canUseAssets,
        stamp: createHash("sha256")
          .update(canonicalJson({ record, tasks, canUseAssets }))
          .digest("hex"),
      });
      if (!response.success) throw Error("cue_preparation_integrity");
      return response.data;
    });
  }
  private async read(
    c: PoolClient,
    scope: WorkspaceScope,
    id: string,
    lock = false,
  ) {
    const row = (
      await c.query<Row>(
        `SELECT ${projection} FROM v2_authoring.design_tasks t JOIN v2_authoring.cuesheets c ON c.workspace_id=t.workspace_id AND c.id=t.cuesheet_id WHERE t.workspace_id=$1 AND t.id=$3 ${lock ? "FOR UPDATE OF t" : "FOR SHARE OF t"}`,
        [scope.workspaceId, scope.actorId, id],
      )
    ).rows[0];
    if (!row) throw new ApiError(404, "not_found");
    checkedTaskRow(row);
    return row;
  }
  list(
    scope: WorkspaceScope,
    query: {
      subset: "mine" | "requested" | "team" | "done" | "all";
      before?: string;
      q?: string;
      cuesheetId?: string;
    },
  ) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const result = await c.query<Row>(
        `SELECT ${projection} FROM v2_authoring.design_tasks t JOIN v2_authoring.cuesheets c ON c.workspace_id=t.workspace_id AND c.id=t.cuesheet_id
       WHERE t.workspace_id=$1 AND ($3::bigint IS NULL OR t.sequence<$3) AND ($4::text IS NULL OR t.cuesheet_id=$4)
       AND ($5::text IS NULL OR strpos(lower(t.document->>'title'),lower($5))>0 OR strpos(lower(t.document->>'body'),lower($5))>0 OR strpos(lower(c.document->>'title'),lower($5))>0 OR strpos(lower(COALESCE(t.document->'assignee'->>'label','')),lower($5))>0)
       AND ($6='all' OR ($6='done' AND ${done}) OR ($6='requested' AND t.document->'author'->>'id'=$2 AND NOT(${done}))
        OR ($6='team' AND ${teamView} AND t.document->'assignee'='null'::jsonb AND NOT(${done}))
        OR ($6='mine' AND ((t.document->'author'->>'id'=$2 AND ${canInput} AND (t.document->>'status'='review' OR ${stale})) OR (NOT(${done}) AND t.document->>'status'<>'review' AND t.document->'assignee'->>'id'=$2)))) ORDER BY t.sequence DESC LIMIT 51`,
        [
          scope.workspaceId,
          scope.actorId,
          query.before ?? null,
          query.cuesheetId ?? null,
          query.q?.trim() || null,
          query.subset,
        ],
      );
      const rows = result.rows.slice(0, 50);
      const designer =
        (
          await c.query(`SELECT ${teamView} AS allowed`, [
            scope.workspaceId,
            scope.actorId,
          ])
        ).rows[0]?.allowed ?? false;
      return checkedCommunicationValue(designTaskPageSchema, {
        workspaceId: scope.workspaceId,
        actorId: scope.actorId,
        items: rows.map((r) => summary(r, scope.actorId)),
        nextCursor:
          result.rows.length > 50 ? (rows.at(-1)?.sequence ?? null) : null,
        canDesign: designer,
      });
    });
  }
  detail(scope: WorkspaceScope, id: string, after?: string) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const row = await this.read(c, scope, id);
      const messages = await c.query<{
        id: string;
        author_id: string;
        author_label: string;
        body: string;
        system: boolean;
        created_at: Date;
      }>(
        "SELECT id::text,author_id,author_label,body,system,created_at FROM v2_authoring.design_task_messages WHERE workspace_id=$1 AND task_id=$2 AND ($3::bigint IS NULL OR id>$3) ORDER BY design_task_messages.id LIMIT 51",
        [scope.workspaceId, id, after ?? null],
      );
      const shown = messages.rows.slice(0, 50);
      return checkedCommunicationValue(designTaskDetailSchema, {
        workspaceId: scope.workspaceId,
        actorId: scope.actorId,
        task: summary(row, scope.actorId),
        messages: shown.map((m) => ({
          id: m.id,
          author: { id: m.author_id, label: m.author_label },
          body: m.body,
          system: m.system,
          createdAt: m.created_at.toISOString(),
        })),
        nextCursor:
          messages.rows.length > 50 ? (shown.at(-1)?.id ?? null) : null,
      });
    });
  }
  markRead(scope: WorkspaceScope, id: string, revision: number) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const row = await this.read(c, scope, id);
      if (revision > row.document.revision)
        throw new ApiError(400, "invalid_request");
      await c.query(
        "UPDATE v2_authoring.design_task_notifications SET read_at=COALESCE(read_at,now()) WHERE workspace_id=$1 AND actor_id=$2 AND task_id=$3 AND revision<=$4",
        [scope.workspaceId, scope.actorId, id, revision],
      );
      return { read: true };
    });
  }
  context(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const source = (
        await c.query<{ cuesheet_id: string }>(
          "SELECT cuesheet_id FROM v2_authoring.design_tasks WHERE workspace_id=$1 AND id=$2",
          [scope.workspaceId, id],
        )
      ).rows[0];
      if (!source) throw new ApiError(404, "not_found");
      const record = await readCuesheet(
          c,
          scope.workspaceId,
          source.cuesheet_id,
        ),
        row = await this.read(c, scope, id),
        task = checkedTaskRow(row);
      return checkedCommunicationValue(designTaskContextSchema, {
        workspaceId: scope.workspaceId,
        actorId: scope.actorId,
        taskId: id,
        taskRevision: task.revision,
        cue: record.cuesheet,
        items: record.items,
        designStamp: taskDesignStamp(record, task),
        canSubmit:
          row.designer &&
          !row.missing &&
          task.status === "working" &&
          task.assignee?.id === scope.actorId,
        needsReview:
          task.status === "applied" &&
          !!task.applied &&
          task.applied.stamp !==
            taskApplicationStamp(
              record,
              task.applied.items.map((item) => item.id),
            ),
        applicationStamp: task.applied
          ? taskApplicationStamp(
              record,
              task.applied.items.map((item) => item.id),
            )
          : null,
        review: taskReview(record, task),
      });
    });
  }
  operation(scope: WorkspaceScope, key: string) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const prior = await readCommunicationOperation(
        c,
        scope,
        designTaskAction,
        key,
      );
      if (!prior) return { status: "unknown" };
      await this.read(c, scope, prior.result.taskId);
      return { status: "committed", result: prior.result };
    });
  }
  write(scope: WorkspaceScope, key: string, raw: unknown) {
    const command = designTaskCommandSchema.parse(raw),
      hash = createHash("sha256").update(canonicalJson(command)).digest("hex");
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const identity = [
        scope.workspaceId,
        scope.actorId,
        designTaskAction,
        key,
      ];
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        canonicalJson(identity),
      ]);
      const prior = await readCommunicationOperation(
        c,
        scope,
        designTaskAction,
        key,
      );
      if (prior) {
        if (prior.request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        await this.read(c, scope, prior.result.taskId);
        return prior.result;
      }
      const actor = {
          id: scope.actorId,
          label: scope.actorLabel || scope.actorId,
        },
        now = new Date().toISOString();
      let task: DesignTask,
        before: number | null = null,
        message: string,
        system = true;
      if (command.command === "create") {
        await authorize(c, scope, ["cuesheet.edit"]);
        const record = await readCuesheet(
          c,
          scope.workspaceId,
          command.cuesheetId,
        );
        if (record.cuesheet.revision !== command.expectedCuesheetRevision)
          throw new ApiError(409, "revision_conflict");
        const items = record.items,
          target = items.find((i) => i.id === command.target.id);
        if (
          !target ||
          isCuesheetSection(target) !== (command.target.kind === "section")
        )
          throw new ApiError(404, "not_found");
        let sectionId: string | null = null;
        for (const i of items) {
          if (isCuesheetSection(i)) sectionId = i.id;
          if (i.id === target.id) break;
        }
        let assignee: DesignTask["assignee"] = null;
        if (command.assigneeId) {
          const member = (
            await c.query<{ actor_label: string | null }>(
              "SELECT actor_label FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2 AND job_role='designer' AND capabilities @> ARRAY['draft.read','draft.edit','cuesheet.edit']::text[] FOR SHARE",
              [scope.workspaceId, command.assigneeId],
            )
          ).rows[0];
          if (!member) throw new ApiError(422, "assignee_unavailable");
          assignee = {
            id: command.assigneeId,
            label: member.actor_label || command.assigneeId,
          };
        }
        task = {
          id: randomUUID(),
          cuesheetId: command.cuesheetId,
          sectionId,
          entryId: command.target.kind === "entry" ? target.id : null,
          title: target.title,
          body: command.body,
          author: actor,
          assignee,
          due: command.due,
          status: "requested",
          revision: 1,
          createdAt: now,
          updatedAt: now,
          result: null,
          applied: null,
        };
        message = command.body;
        system = false;
        task = checkedCommunicationValue(designTaskSchema, task);
        await c.query(
          "INSERT INTO v2_authoring.design_tasks(workspace_id,id,cuesheet_id,document) VALUES($1,$2,$3,$4::jsonb)",
          [scope.workspaceId, task.id, task.cuesheetId, JSON.stringify(task)],
        );
      } else {
        // Cue mutations lock the head first. Use the same order so deletion/
        // relocation and a new claim have a defined order, including future apply.
        const source = (
          await c.query<{ cuesheet_id: string }>(
            "SELECT cuesheet_id FROM v2_authoring.design_tasks WHERE workspace_id=$1 AND id=$2",
            [scope.workspaceId, command.taskId],
          )
        ).rows[0];
        if (!source) throw new ApiError(404, "not_found");
        await c.query(
          `SELECT id FROM v2_authoring.cuesheets WHERE workspace_id=$1 AND id=$2 FOR ${command.command === "apply" ? "UPDATE" : "SHARE"}`,
          [scope.workspaceId, source.cuesheet_id],
        );
        const row = await this.read(c, scope, command.taskId, true),
          permissions = summary(row, scope.actorId);
        task = checkedTaskRow(row);
        before = task.revision;
        if (
          task.revision !== command.expectedRevision ||
          task.revision === Number.MAX_SAFE_INTEGER
        )
          throw new ApiError(409, "revision_conflict");
        if (command.command === "start") {
          if (!permissions.canStart) throw new ApiError(403, "forbidden");
          task.status = "working";
          task.assignee = actor;
          message = "작업을 맡았습니다.";
        } else if (command.command === "cancel") {
          if (!permissions.canCancel) throw new ApiError(403, "forbidden");
          task.status = "cancelled";
          message = "요청을 취소했습니다.";
        } else if (command.command === "comment") {
          if (!permissions.canComment) throw new ApiError(403, "forbidden");
          message = command.body;
          system = false;
        } else {
          const record = await readCuesheet(
              c,
              scope.workspaceId,
              source.cuesheet_id,
            ),
            designer = row.designer && task.assignee?.id === scope.actorId;
          if (command.command === "submit") {
            if (!designer || row.missing || task.status !== "working")
              throw new ApiError(403, "forbidden");
            task.result = {
              ...(await submittedTaskResult(c, scope, record, task, command)),
              id: randomUUID(),
            };
            task.status = "review";
            message =
              "디자인 결과를 제출했습니다. 현재 문구와 함께 확인해 주세요.";
          } else if (command.command === "revise") {
            if (!row.reviewer || task.status !== "review")
              throw new ApiError(403, "forbidden");
            task.status = "working";
            message = `수정 요청: ${command.body}`;
          } else if (command.command === "prepare") {
            if (!designer || task.status !== "working" || row.missing)
              throw new ApiError(403, "forbidden");
            task.result = null;
            message =
              "최신 게시본과 보정 기준으로 결과를 다시 준비합니다. 이전 제출 기록은 유지됩니다.";
          } else if (command.command === "apply") {
            if (!row.reviewer || task.status !== "review" || row.missing)
              throw new ApiError(403, "forbidden");
            task.applied = await applyTaskResult(
              c,
              scope,
              record,
              task,
              command.stamp,
            );
            task.status = "applied";
            message =
              "디자인 결과를 큐시트에 적용했습니다. 송출 프로젝트 반영은 별도로 확인하세요.";
          } else {
            if (!row.reviewer || task.status !== "applied" || !task.applied)
              throw new ApiError(403, "forbidden");
            const ids = task.applied.items.map((item) => item.id),
              stamp = taskApplicationStamp(record, ids),
              items = record.items
                .filter((item) =>
                  task.applied?.items.some((before) => before.id === item.id),
                )
                .filter(isCuesheetGraphic);
            if (
              stamp !== command.stamp ||
              stamp === task.applied.stamp ||
              items.length !== ids.length ||
              items.some(
                (item) =>
                  !taskCandidates(record, task).some(
                    (candidate) => candidate.id === item.id,
                  ),
              )
            )
              throw new ApiError(409, "revision_conflict");
            await validateTaskItems(c, scope, items, items);
            task.applied = {
              items,
              stamp,
              scope: taskAppliedScope(record, ids),
            };
            message = "변경된 항목을 다시 확인했습니다.";
          }
          if (
            command.command === "submit" ||
            command.command === "apply" ||
            command.command === "recheck"
          )
            await c.query(
              "INSERT INTO v2_authoring.design_task_results(workspace_id,id,task_id,revision,kind,document) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
              [
                scope.workspaceId,
                command.command === "submit" ? task.result?.id : randomUUID(),
                task.id,
                task.revision + 1,
                command.command === "submit"
                  ? "submission"
                  : command.command === "apply"
                    ? "application"
                    : "recheck",
                JSON.stringify(
                  command.command === "submit" ? task.result : task.applied,
                ),
              ],
            );
        }
        task.revision++;
        task.updatedAt = now;
        task = checkedCommunicationValue(designTaskSchema, task);
        await c.query(
          "UPDATE v2_authoring.design_tasks SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
          [scope.workspaceId, task.id, JSON.stringify(task)],
        );
      }
      await c.query(
        "INSERT INTO v2_authoring.design_task_messages(workspace_id,task_id,author_id,author_label,body,system) VALUES($1,$2,$3,$4,$5,$6)",
        [scope.workspaceId, task.id, actor.id, actor.label, message, system],
      );
      // Starting is an activity entry, not a new personal notification.
      if (command.command !== "start" && command.command !== "recheck") {
        await lockCommunicationDelivery(c, scope.workspaceId);
        await c.query(
          `INSERT INTO v2_authoring.design_task_notifications(workspace_id,task_id,revision,actor_id)
       SELECT $1,$2,$3,m.actor_id FROM v2_authoring.memberships m WHERE m.workspace_id=$1 AND m.actor_id<>$4 AND 'draft.read'=ANY(m.capabilities)
       AND ($5::boolean AND m.job_role='designer' OR m.actor_id=$6 OR m.actor_id=$7)`,
          [
            scope.workspaceId,
            task.id,
            task.revision,
            scope.actorId,
            command.command === "create",
            task.author.id,
            task.assignee?.id ?? null,
          ],
        );
      }
      const result = { taskId: task.id, revision: task.revision };
      await c.query(
        "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
        [...identity, hash, JSON.stringify(result)],
      );
      await c.query(
        "INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [...identity, task.id, before, task.revision, [command.command]],
      );
      return result;
    });
  }
}
export function registerDesignTasks(app: FastifyInstance, pool: Pool) {
  const store = new DesignTaskStore(pool),
    base = "/api/v2/workspaces/:workspaceId/communication/tasks",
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
  app.get("/api/v2/workspaces/:workspaceId/cuesheets/:id/preparation", (r) =>
    store.preparation(
      scope(r),
      params.extend({ id: resourceId }).parse(r.params).id,
    ),
  );
  app.get(base, (r) =>
    store.list(
      scope(r),
      z
        .strictObject({
          subset: z
            .enum(["mine", "requested", "team", "done", "all"])
            .default("mine"),
          before: numeric.optional(),
          q: z.string().max(160).optional(),
          cuesheetId: resourceId.optional(),
        })
        .parse(r.query),
    ),
  );
  app.get(`${base}/:id`, (r) =>
    store.detail(
      scope(r),
      params.extend({ id: z.uuid() }).parse(r.params).id,
      z.strictObject({ after: numeric.optional() }).parse(r.query).after,
    ),
  );
  app.get(`${base}/:id/result-context`, (r) =>
    store.context(scope(r), params.extend({ id: z.uuid() }).parse(r.params).id),
  );
  app.put(`${base}/:id/read`, (r) =>
    store.markRead(
      scope(r),
      params.extend({ id: z.uuid() }).parse(r.params).id,
      z
        .strictObject({
          revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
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
