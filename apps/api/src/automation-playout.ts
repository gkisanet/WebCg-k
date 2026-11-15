import {
  automationPlayoutActionSchema,
  automationPlayoutOperationSchema,
  automationPlayoutPageQuerySchema,
  automationRunSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { assertActiveAlert } from "./automation-alerts";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { authorize, type WorkspaceScope } from "./workspaces";

export interface AutomationPlayoutContext {
  runId: string;
  projectId: string;
  sessionId?: string;
}
export async function assertAutomationPlayout(
  client: PoolClient,
  scope: WorkspaceScope,
  context: AutomationPlayoutContext,
  allowInactive = false,
) {
  const rows = await client.query<{ document: unknown }>(
    "SELECT document FROM v2_authoring.automation_runs WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 FOR SHARE",
    [scope.workspaceId, scope.actorId, context.runId],
  );
  if (!rows.rows[0]) throw new ApiError(404, "not_found");
  const run = automationRunSchema.parse(rows.rows[0].document);
  if (
    (run.status !== "prepared" &&
      !(allowInactive && ["superseded", "withdrawn"].includes(run.status))) ||
    run.projectId !== context.projectId ||
    run.workspaceId !== scope.workspaceId ||
    run.actorId !== scope.actorId ||
    run.id !== context.runId
  )
    throw new ApiError(409, "identity_conflict");
  if (run.alert && !allowInactive)
    await assertActiveAlert(client, scope, run.alert);
}
export async function recordAutomationPlayout(
  client: PoolClient,
  scope: WorkspaceScope,
  context: AutomationPlayoutContext,
  action: string,
  key: string,
  requestHash: string,
  result: unknown,
) {
  automationPlayoutActionSchema.parse(action);
  const refs = z
    .object({
      sessionId: resourceId.optional(),
      commandId: resourceId.optional(),
      preparation: z.object({ id: resourceId }).optional(),
    })
    .parse(result);
  await client.query(
    "INSERT INTO v2_authoring.automation_playout_operations(workspace_id,actor_id,run_id,action,key,project_id,request_hash,session_id,preparation_id,command_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    [
      scope.workspaceId,
      scope.actorId,
      context.runId,
      action,
      key,
      context.projectId,
      requestHash,
      context.sessionId ?? refs.sessionId ?? null,
      refs.preparation?.id ?? null,
      refs.commandId ?? null,
    ],
  );
}
export function registerAutomationPlayoutRoutes(
  app: FastifyInstance,
  pool: Pool,
) {
  const base =
    "/api/v2/workspaces/:workspaceId/automation/runs/:id/rehearsal-operations";
  const params = z.object({ workspaceId: resourceId, id: resourceId });
  const select = `SELECT action,key,project_id AS "projectId",run_id AS "runId",request_hash AS "requestHash",session_id AS "sessionId",preparation_id AS "preparationId",command_id AS "commandId",created_at AS "createdAt" FROM v2_authoring.automation_playout_operations WHERE workspace_id=$1 AND actor_id=$2 AND run_id=$3`;
  const checked = (value: unknown) =>
    automationPlayoutOperationSchema.parse(value);
  const read = async (
    client: PoolClient,
    scope: WorkspaceScope,
    id: string,
  ) => {
    await authorize(client, scope, ["draft.read"]);
    const run = await client.query(
      "SELECT 1 FROM v2_authoring.automation_runs WHERE workspace_id=$1 AND actor_id=$2 AND id=$3",
      [scope.workspaceId, scope.actorId, id],
    );
    if (!run.rowCount) throw new ApiError(404, "not_found");
  };
  app.get(base, async (r) => {
    const p = params.parse(r.params),
      scope = { workspaceId: p.workspaceId, actorId: r.actorId };
    const q = automationPlayoutPageQuerySchema.parse(r.query);
    return transaction(pool, async (client) => {
      await read(client, scope, p.id);
      const split = q.after?.indexOf(".") ?? -1;
      const afterKey = q.after?.slice(0, split) ?? "",
        afterAction = q.after?.slice(split + 1) ?? "";
      const rows = await client.query(
        `${select} AND (key,action)>($4,$5) ORDER BY key,action LIMIT $6`,
        [
          scope.workspaceId,
          scope.actorId,
          p.id,
          afterKey,
          afterAction,
          q.limit + 1,
        ],
      );
      const items = rows.rows.slice(0, q.limit).map(checked);
      return {
        items,
        nextCursor:
          rows.rows.length > q.limit
            ? `${items.at(-1)?.key}.${items.at(-1)?.action}`
            : null,
      };
    });
  });
  app.get(`${base}/:action/:key`, async (r) => {
    const p = params
        .extend({ action: automationPlayoutActionSchema, key: operationKey })
        .parse(r.params),
      scope = { workspaceId: p.workspaceId, actorId: r.actorId };
    return transaction(pool, async (client) => {
      await read(client, scope, p.id);
      const rows = await client.query(`${select} AND action=$4 AND key=$5`, [
        scope.workspaceId,
        scope.actorId,
        p.id,
        p.action,
        p.key,
      ]);
      return rows.rows[0]
        ? { status: "committed", operation: checked(rows.rows[0]) }
        : { status: "unknown" };
    });
  });
}
