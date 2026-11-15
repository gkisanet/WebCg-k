import {
  type AutomationGrant,
  type AutomationJob,
  type AutomationRun,
  automationGrantSchema,
  automationGrantViewSchema,
  automationJobSchema,
  automationRecipeSchema,
  canonicalJson,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import {
  approvalHash,
  approvalNow,
  approvalOwner,
} from "./automation-approval-guard";
import { ApiError } from "./errors";
import { authorize, type WorkspaceScope } from "./workspaces";

export type AutomationJobAttempt = { id: string; attempt: string };
export type GrantRow = {
  workspace_id: string;
  id: string;
  actor_id: string;
  round_id: string;
  document: unknown;
  request_hash: string;
  revoked_at: Date | null;
};
export type JobRow = {
  workspace_id: string;
  id: string;
  actor_id: string;
  grant_id: string;
  run_id: string;
  source: string;
  event_id: string;
  version: string | number;
  purpose: string;
  request: unknown;
  request_hash: string;
  status: string;
  due_at: Date;
  attempt: string | null;
  attempts: number;
  lease_until: Date | null;
  error: string | null;
  replan: boolean;
};
export function grantView(row: GrantRow) {
  const grant = automationGrantSchema.parse(row.document);
  const { policyHash, ...policy } = grant;
  if (
    policyHash !== approvalHash(policy) ||
    grant.workspaceId !== row.workspace_id ||
    grant.id !== row.id ||
    grant.actorId !== row.actor_id ||
    grant.roundId !== row.round_id
  )
    throw new ApiError(503, "automation_integrity");
  return automationGrantViewSchema.parse({
    grant,
    revokedAt: row.revoked_at?.toISOString() ?? null,
  });
}
export function jobView(row: JobRow): AutomationJob {
  const job = automationJobSchema.parse({
    id: row.id,
    workspaceId: row.workspace_id,
    actorId: row.actor_id,
    grantId: row.grant_id,
    runId: row.run_id,
    purpose: row.purpose,
    request: row.request,
    requestHash: row.request_hash,
    status: row.status,
    dueAt: row.due_at.toISOString(),
    attempts: row.attempts,
    error: row.error,
    replan: row.replan,
  });
  if (
    approvalHash(job.request) !== job.requestHash ||
    job.runId !== job.request.id ||
    job.request.alert?.source !== row.source ||
    job.request.alert.eventId !== row.event_id ||
    job.request.alert.version !== Number(row.version) ||
    (job.request.alertAction === "withdraw") !== (job.purpose === "withdraw")
  )
    throw new ApiError(503, "automation_integrity");
  return job;
}
export async function readGrant(
  client: PoolClient,
  workspaceId: string,
  id: string,
  lock = false,
) {
  const rows = await client.query<GrantRow>(
    `SELECT * FROM v2_authoring.automation_grants WHERE workspace_id=$1 AND id=$2${lock ? " FOR SHARE" : ""}`,
    [workspaceId, id],
  );
  if (!rows.rows[0]) throw new ApiError(404, "not_found");
  return rows.rows[0];
}
export async function currentGrant(
  client: PoolClient,
  workspaceId: string,
  id: string,
  allowScheduled = false,
): Promise<AutomationGrant> {
  const row = await readGrant(client, workspaceId, id, true);
  const { grant } = grantView(row);
  const now = await approvalNow(client);
  if (
    row.revoked_at ||
    Date.parse(grant.endsAt) <= now ||
    (!allowScheduled && Date.parse(grant.startsAt) > now)
  )
    throw new ApiError(409, "automation_grant_inactive");
  await approvalOwner(client, { workspaceId, actorId: grant.issuerActorId });
  await authorize(client, { workspaceId, actorId: grant.actorId }, [
    "draft.read",
    "cuesheet.edit",
    "playout.edit",
  ]);
  const cuesheets = await client.query<{ program_id: string | null }>(
    "SELECT document->>'programId' AS program_id FROM v2_authoring.cuesheets WHERE workspace_id=$1 AND id=$2 FOR SHARE",
    [workspaceId, grant.cuesheetId],
  );
  if (!cuesheets.rows[0] || cuesheets.rows[0].program_id !== grant.programId)
    throw new ApiError(409, "automation_grant_scope");
  const recipes = await client.query<{ document: unknown }>(
    "SELECT document FROM v2_authoring.automation_recipes WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 AND revision=$4",
    [workspaceId, grant.actorId, grant.recipe.id, grant.recipe.revision],
  );
  const recipe = automationRecipeSchema.parse(recipes.rows[0]?.document);
  if (approvalHash(recipe) !== grant.recipeHash)
    throw new ApiError(409, "automation_grant_scope");
  return grant;
}
/** Lock order follows the preparation Store: run, job, grant. No public attempt DTO. */
export async function assertAutomationJob(
  client: PoolClient,
  scope: WorkspaceScope,
  runId: string,
  context?: AutomationJobAttempt,
  request?: unknown,
  run?: AutomationRun,
) {
  const rows = await client.query<JobRow>(
    "SELECT * FROM v2_authoring.automation_jobs WHERE workspace_id=$1 AND actor_id=$2 AND run_id=$3 FOR UPDATE",
    [scope.workspaceId, scope.actorId, runId],
  );
  const row = rows.rows[0];
  if (!row) {
    if (context || runId.startsWith("job-"))
      throw new ApiError(403, "forbidden");
    return;
  }
  if (!context) throw new ApiError(403, "forbidden");
  const job = jobView(row);
  const now = await approvalNow(client);
  if (
    context.id !== job.id ||
    context.attempt !== row.attempt ||
    row.status !== "working" ||
    !row.lease_until ||
    row.lease_until.getTime() <= now
  )
    throw new ApiError(409, "automation_fenced");
  const grant = await currentGrant(client, scope.workspaceId, job.grantId);
  if (request && job.purpose === "prepare" && grant.minIntervalMs > 0) {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      canonicalJson(["automation.frequency", scope.workspaceId, grant.id]),
    ]);
    const existing = await client.query(
      "SELECT 1 FROM v2_authoring.automation_runs WHERE workspace_id=$1 AND actor_id=$2 AND id=$3",
      [scope.workspaceId, scope.actorId, runId],
    );
    if (!existing.rowCount) {
      const rows = await client.query<{ last: string | null }>(
        `SELECT max(r.document->>'createdAt') AS last FROM v2_authoring.automation_jobs j JOIN v2_authoring.automation_runs r ON r.workspace_id=j.workspace_id AND r.actor_id=j.actor_id AND r.id=j.run_id WHERE j.workspace_id=$1 AND j.grant_id=$2 AND j.purpose='prepare'`,
        [scope.workspaceId, grant.id],
      );
      if (
        rows.rows[0]?.last &&
        Date.parse(rows.rows[0].last) + grant.minIntervalMs >
          (await approvalNow(client))
      )
        throw new ApiError(409, "automation_busy");
    }
  }

  if (
    grant.actorId !== scope.actorId ||
    job.request.target.kind !== "existing-round" ||
    job.request.target.roundId !== grant.roundId ||
    canonicalJson(job.request.recipe) !== canonicalJson(grant.recipe) ||
    (request && canonicalJson(request) !== canonicalJson(job.request)) ||
    (run &&
      (run.projectId !== grant.projectId ||
        run.cuesheetId !== grant.cuesheetId ||
        run.inputHash !== approvalHash(job.request.inputs)))
  )
    throw new ApiError(409, "automation_grant_scope");
}
