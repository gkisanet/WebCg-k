import { createHash } from "node:crypto";
import {
  type ApprovalGrant,
  approvalGrantSchema,
  approvalViewSchema,
  automationRunSchema,
  canonicalJson,
  type PlayoutExecute,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import { ApiError } from "./errors";
import { authorize, type WorkspaceScope } from "./workspaces";

export type ApprovalAttempt = { id: string; attempt: string };
export type ApprovalRow = {
  workspace_id: string;
  id: string;
  actor_id: string;
  run_id: string;
  session_id: string;
  expires_at_ms: string | number;
  document: unknown;
  request_hash: string;
  status: string;
  revoked_at: Date | null;
  attempt: string | null;
  attempts: number;
  lease_until: Date | null;
  command_id: string | null;
  error: string | null;
};
export const approvalHash = (value: unknown) =>
  createHash("sha256").update(canonicalJson(value)).digest("hex");
export const approvalPlanHash = (
  grant: Omit<ApprovalGrant, "planHash" | "createdAt" | "operationKey">,
) => approvalHash(grant);
export function checkedApproval(row: ApprovalRow) {
  const grant = approvalGrantSchema.parse(row.document);
  const {
    planHash,
    createdAt: _createdAt,
    operationKey: _operationKey,
    ...plan
  } = grant;
  if (
    planHash !== approvalPlanHash(plan) ||
    grant.workspaceId !== row.workspace_id ||
    grant.id !== row.id ||
    grant.actorId !== row.actor_id ||
    grant.runId !== row.run_id ||
    grant.sessionId !== row.session_id ||
    grant.request.expiresAtMs !== Number(row.expires_at_ms)
  )
    throw new Error("approval_integrity");
  return grant;
}
export function approvalView(row: ApprovalRow) {
  return approvalViewSchema.parse({
    grant: checkedApproval(row),
    status: row.status,
    revokedAt: row.revoked_at?.toISOString() ?? null,
    attempts: row.attempts,
    commandId: row.command_id,
    error: row.error,
  });
}
export async function approvalNow(client: PoolClient) {
  const result = await client.query<{ now: string }>(
    "SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS now",
  );
  return Number(result.rows[0]?.now);
}
export async function approvalOwner(client: PoolClient, scope: WorkspaceScope) {
  await authorize(client, scope, ["draft.read"]);
  const result = await client.query<{ owner_actor_id: string | null }>(
    "SELECT owner_actor_id FROM v2_authoring.workspaces WHERE id=$1 FOR SHARE",
    [scope.workspaceId],
  );
  if (result.rows[0]?.owner_actor_id !== scope.actorId)
    throw new ApiError(403, "forbidden");
}
export async function approvalRow(
  client: PoolClient,
  workspaceId: string,
  id: string,
  lock = false,
) {
  const rows = await client.query<ApprovalRow>(
    `SELECT * FROM v2_authoring.automation_approvals WHERE workspace_id=$1 AND id=$2${lock ? " FOR UPDATE" : ""}`,
    [workspaceId, id],
  );
  if (!rows.rows[0]) throw new ApiError(404, "not_found");
  return rows.rows[0];
}
async function current(client: PoolClient, row: ApprovalRow, now: number) {
  const grant = checkedApproval(row);
  if (
    row.revoked_at ||
    grant.request.expiresAtMs <= now ||
    row.status === "rejected"
  )
    throw new ApiError(409, "automation_approval_inactive");
  await approvalOwner(client, {
    workspaceId: grant.workspaceId,
    actorId: grant.issuerActorId,
  });
  const runs = await client.query<{ document: unknown }>(
    "SELECT document FROM v2_authoring.automation_runs WHERE workspace_id=$1 AND actor_id=$2 AND id=$3",
    [grant.workspaceId, grant.actorId, grant.runId],
  );
  const run = automationRunSchema.parse(runs.rows[0]?.document);
  if (
    run.inputHash !== grant.runInputHash ||
    run.projectId !== grant.projectId ||
    canonicalJson(run.recipe) !== canonicalJson(grant.recipe) ||
    canonicalJson(run.publication) !== canonicalJson(grant.publication)
  )
    throw new ApiError(409, "automation_approval_mismatch");
  return grant;
}

/** Internal worker context only. HTTP/MCP requests cannot supply an attempt. */
export async function assertApprovalExecution(
  client: PoolClient,
  scope: WorkspaceScope,
  projectId: string,
  sessionId: string,
  key: string,
  request: PlayoutExecute,
  context: ApprovalAttempt,
) {
  const row = await approvalRow(client, scope.workspaceId, context.id, true);
  const now = await approvalNow(client);
  const grant = await current(client, row, now);
  if (
    row.status !== "working" ||
    row.command_id ||
    row.attempt !== context.attempt ||
    !row.lease_until ||
    row.lease_until.getTime() <= now
  )
    throw new ApiError(409, "automation_fenced");
  if (
    grant.actorId !== scope.actorId ||
    grant.projectId !== projectId ||
    grant.sessionId !== sessionId ||
    grant.operationKey !== key ||
    canonicalJson(request) !==
      canonicalJson({ ...grant.request, automationRunId: grant.runId })
  )
    throw new ApiError(409, "automation_approval_mismatch");
}
export async function consumeApproval(
  client: PoolClient,
  workspaceId: string,
  context: ApprovalAttempt,
  commandId: string,
) {
  const result = await client.query(
    `UPDATE v2_authoring.automation_approvals SET status='accepted',command_id=$4,lease_until=NULL,error=NULL
     WHERE workspace_id=$1 AND id=$2 AND attempt=$3 AND status='working' AND command_id IS NULL`,
    [workspaceId, context.id, context.attempt, commandId],
  );
  if (result.rowCount !== 1) throw new ApiError(409, "automation_fenced");
}

/** A consumed approval is still revocable before a new renderer permit. */
export async function approvalCommandValid(
  client: PoolClient,
  workspaceId: string,
  sessionId: string,
  commandId: string,
  now: number,
) {
  const rows = await client.query<ApprovalRow>(
    "SELECT * FROM v2_authoring.automation_approvals WHERE workspace_id=$1 AND session_id=$2 AND command_id=$3 FOR SHARE",
    [workspaceId, sessionId, commandId],
  );
  const row = rows.rows[0];
  if (!row) return true;
  try {
    await current(client, row, now);
    return true;
  } catch (error) {
    if (
      error instanceof ApiError &&
      [
        "forbidden",
        "automation_approval_inactive",
        "automation_approval_mismatch",
      ].includes(error.code)
    )
      return false;
    throw error;
  }
}
