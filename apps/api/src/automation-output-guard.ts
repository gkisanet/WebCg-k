import {
  automationRunSchema,
  canonicalJson,
  isHtmlPlayoutInput,
  type OutputGrant,
  outputGrantSchema,
  outputRegionsOverlap,
  type PlayoutExecute,
  type PlayoutExecutionSession,
  type PlayoutOutputSnapshot,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import {
  approvalHash,
  approvalNow,
  approvalOwner,
} from "./automation-approval-guard";
import { currentGrant, grantView, readGrant } from "./automation-grant-guard";
import { ApiError } from "./errors";
import { authorize, type WorkspaceScope } from "./workspaces";

export type OutputAttempt = { id: string; attempt: string };
export type OutputGrantRow = {
  workspace_id: string;
  id: string;
  actor_id: string;
  preparation_grant_id: string;
  session_id: string;
  document: unknown;
  request_hash: string;
  revoked_at: Date | null;
  stopped_at: Date | null;
  error: string | null;
};
export type OutputJobRow = {
  workspace_id: string;
  id: string;
  grant_id: string;
  run_id: string;
  block_id: string;
  purpose: "display" | "cleanup";
  operation_key: string;
  preparation_key: string;
  preparation_request: unknown | null;
  request: PlayoutExecute | null;
  request_hash: string | null;
  status: string;
  attempt: string | null;
  attempts: number;
  lease_until: Date | null;
  command_id: string | null;
  error: string | null;
};
export function outputGrantView(row: OutputGrantRow) {
  const grant = outputGrantSchema.parse(row.document),
    { policyHash, ...policy } = grant;
  if (
    approvalHash(policy) !== policyHash ||
    grant.workspaceId !== row.workspace_id ||
    grant.id !== row.id ||
    grant.actorId !== row.actor_id ||
    grant.sessionId !== row.session_id ||
    grant.preparationGrantId !== row.preparation_grant_id
  )
    throw new ApiError(503, "automation_integrity");
  return {
    grant,
    revokedAt: row.revoked_at?.toISOString() ?? null,
    stoppedAt: row.stopped_at?.toISOString() ?? null,
    error: row.error,
  };
}
export async function readOutputGrant(
  client: PoolClient,
  workspaceId: string,
  id: string,
) {
  const rows = await client.query<OutputGrantRow>(
    "SELECT * FROM v2_authoring.automation_output_grants WHERE workspace_id=$1 AND id=$2 FOR SHARE",
    [workspaceId, id],
  );
  if (!rows.rows[0]) throw new ApiError(404, "not_found");
  return rows.rows[0];
}
export async function currentOutputGrant(
  client: PoolClient,
  workspaceId: string,
  id: string,
  mode: "display" | "control" | "cleanup" = "display",
) {
  const row = await readOutputGrant(client, workspaceId, id),
    { grant } = outputGrantView(row),
    now = await approvalNow(client);
  const parent = grantView(
    await readGrant(client, workspaceId, grant.preparationGrantId, true),
  );
  if (parent.grant.policyHash !== grant.preparationPolicyHash)
    throw new ApiError(409, "automation_output_scope");
  let drain =
    !!row.revoked_at ||
    !!parent.revokedAt ||
    Date.parse(grant.endsAt) <= now ||
    Date.parse(parent.grant.endsAt) <= now;
  if (
    row.stopped_at ||
    Date.parse(grant.cleanupUntil) <= now ||
    (mode === "display" && (drain || Date.parse(grant.startsAt) > now))
  )
    throw new ApiError(409, "automation_output_inactive");
  await approvalOwner(client, { workspaceId, actorId: grant.issuerActorId });
  await authorize(client, { workspaceId, actorId: grant.actorId }, [
    "draft.read",
    "playout.rehearse",
    "asset.use",
  ]);
  if (mode !== "cleanup" && !drain) {
    try {
      await currentGrant(
        client,
        workspaceId,
        grant.preparationGrantId,
        mode === "control",
      );
    } catch (error) {
      // A changed preparation scope stops new displays, but previously authorized
      // cleanup remains possible with current membership and the same controller.
      if (
        mode !== "control" ||
        !(error instanceof ApiError) ||
        !["automation_grant_scope", "automation_grant_inactive"].includes(
          error.code,
        )
      )
        throw error;
      drain = true;
    }
  }
  if (mode === "control" && drain) {
    const occupied = await client.query(
      "SELECT 1 FROM v2_authoring.automation_output_occupancy WHERE workspace_id=$1 AND grant_id=$2 AND status<>'ended' LIMIT 1",
      [workspaceId, id],
    );
    if (!occupied.rowCount)
      throw new ApiError(409, "automation_output_inactive");
  }
  return { grant, parent: parent.grant, now, drain };
}
export function outputSessionMatches(
  grant: OutputGrant,
  session: PlayoutExecutionSession,
) {
  return (
    grant.sessionId === session.identity.sessionId &&
    grant.projectId === session.identity.projectId &&
    grant.profile === session.identity.profile &&
    grant.sequenceId === session.armedSequence.id &&
    grant.epoch === session.lease.epoch &&
    grant.actorId === session.lease.holder?.actorId &&
    grant.controllerId === session.lease.holder.controllerId
  );
}
export async function assertOutputControl(
  client: PoolClient,
  scope: WorkspaceScope,
  session: PlayoutExecutionSession,
  grantId: string,
  request: { kind: string; controllerId: string; expectedEpoch?: number },
) {
  const { grant } = await currentOutputGrant(
    client,
    scope.workspaceId,
    grantId,
    "control",
  );
  if (
    grant.actorId !== scope.actorId ||
    !outputSessionMatches(grant, session) ||
    request.kind !== "renew" ||
    request.controllerId !== grant.controllerId ||
    request.expectedEpoch !== grant.epoch
  )
    throw new ApiError(409, "automation_output_scope");
  return Date.parse(grant.cleanupUntil);
}
export async function outputAttempt(
  client: PoolClient,
  scope: WorkspaceScope,
  context: OutputAttempt,
) {
  const rows = await client.query<OutputJobRow>(
    "SELECT * FROM v2_authoring.automation_output_jobs WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
    [scope.workspaceId, context.id],
  );
  const job = rows.rows[0],
    now = await approvalNow(client);
  if (
    !job ||
    job.attempt !== context.attempt ||
    job.status !== "working" ||
    !job.lease_until ||
    job.lease_until.getTime() <= now
  )
    throw new ApiError(409, "automation_fenced");
  const policy = await currentOutputGrant(
    client,
    scope.workspaceId,
    job.grant_id,
    job.purpose === "cleanup" ? "cleanup" : "display",
  );
  if (policy.grant.actorId !== scope.actorId)
    throw new ApiError(403, "forbidden");
  return { job, ...policy };
}
/** Session lock precedes job/grant locks. The final snapshot is the authority boundary. */
export async function guardOutputCommand(
  client: PoolClient,
  scope: WorkspaceScope,
  session: PlayoutExecutionSession,
  key: string,
  request: PlayoutExecute,
  snapshot: PlayoutOutputSnapshot,
  context: OutputAttempt,
) {
  const { job, grant, parent, now } = await outputAttempt(
    client,
    scope,
    context,
  );
  if (
    !outputSessionMatches(grant, session) ||
    key !== job.operation_key ||
    !job.request ||
    job.request_hash !== approvalHash(request) ||
    canonicalJson(request) !== canonicalJson(job.request) ||
    request.controllerId !== grant.controllerId ||
    request.epoch !== grant.epoch ||
    !grant.actions.includes(request.command.kind as "take")
  )
    throw new ApiError(409, "automation_output_scope");
  const action = request.command,
    before = session.observed.snapshot;
  const old = before.layers.find((l) => l.blockId === job.block_id);
  if (job.purpose === "cleanup") {
    if (
      action.kind !== "out" ||
      action.blockId !== job.block_id ||
      old?.automation?.grantId !== grant.id ||
      old.automation.runId !== job.run_id
    )
      throw new ApiError(409, "automation_output_scope");
    if (
      before.layers.some(
        (l) =>
          !snapshot.layers.some((n) => n.blockId === l.blockId) &&
          l.blockId !== job.block_id,
      )
    )
      throw new ApiError(409, "automation_output_scope");
    return {
      job,
      grant,
      expiresAtMs: Math.min(
        request.expiresAtMs,
        Date.parse(grant.cleanupUntil),
      ),
      startedAtMs: now,
    };
  }
  if (
    (action.kind !== "take" && action.kind !== "update") ||
    action.targetBlockId !== job.block_id
  )
    throw new ApiError(409, "automation_output_scope");
  const runs = await client.query<{ document: unknown }>(
    `SELECT r.document FROM v2_authoring.automation_runs r JOIN v2_authoring.automation_jobs j ON j.workspace_id=r.workspace_id AND j.actor_id=r.actor_id AND j.run_id=r.id WHERE r.workspace_id=$1 AND r.actor_id=$2 AND r.id=$3 AND j.grant_id=$4 AND j.status='prepared'`,
    [scope.workspaceId, scope.actorId, job.run_id, grant.preparationGrantId],
  );
  if (!runs.rows[0]) throw new ApiError(409, "automation_output_scope");
  const run = automationRunSchema.parse(runs.rows[0].document);
  const target = snapshot.layers.find((l) => l.blockId === job.block_id);
  if (
    run.status !== "prepared" ||
    run.projectId !== grant.projectId ||
    !target ||
    target.block.sourceItemId !== run.itemId ||
    target.alert?.runId !== run.id ||
    !isHtmlPlayoutInput(target.input) ||
    canonicalJson(target.input.ref) !== canonicalJson(parent.publication) ||
    !grant.steps.includes(target.input.step)
  )
    throw new ApiError(409, "automation_output_scope");
  if (action.kind === "update" && old?.automation?.grantId !== grant.id)
    throw new ApiError(409, "automation_output_occupied");
  const retire = new Set(
    action.kind === "take" ? (action.retireBlockIds ?? []) : [],
  );
  for (const layer of before.layers) {
    if (
      layer.blockId === job.block_id &&
      layer.automation?.grantId === grant.id
    )
      continue;
    const collision =
      layer.blockId === job.block_id ||
      grant.slotId === layer.automation?.slotId ||
      outputRegionsOverlap(
        grant.regions,
        layer.automation?.regions ?? [{ x: 0, y: 0, width: 1, height: 1 }],
      );
    if (retire.has(layer.blockId) && !collision)
      throw new ApiError(409, "automation_output_scope");
    if (collision || retire.has(layer.blockId)) {
      if (!layer.automation || layer.automation.grantId === grant.id)
        throw new ApiError(409, "automation_output_occupied");
      const other = outputGrantView(
        await readOutputGrant(
          client,
          scope.workspaceId,
          layer.automation.grantId,
        ),
      ).grant;
      if (
        other.priority >= grant.priority ||
        (!retire.has(layer.blockId) &&
          !(action.kind === "take" && layer.blockId === job.block_id))
      )
        throw new ApiError(409, "automation_output_occupied");
    }
    if (layer.blockId === job.block_id) continue;
    const kept = snapshot.layers.find((l) => l.blockId === layer.blockId);
    if (
      retire.has(layer.blockId)
        ? !!kept
        : canonicalJson(kept) !== canonicalJson(layer)
    )
      throw new ApiError(409, "automation_output_scope");
  }
  if (
    snapshot.layers.some(
      (l) =>
        l.blockId !== job.block_id &&
        !before.layers.some((old) => canonicalJson(old) === canonicalJson(l)),
    )
  )
    throw new ApiError(409, "automation_output_scope");
  const budget = await client.query<{ n: string; last: string | null }>(
    "SELECT count(*) AS n,max(accepted_at_ms)::text AS last FROM v2_authoring.automation_output_jobs WHERE workspace_id=$1 AND grant_id=$2 AND purpose='display' AND command_id IS NOT NULL",
    [scope.workspaceId, grant.id],
  );
  if (Number(budget.rows[0]?.n) >= grant.maxExecutions)
    throw new ApiError(409, "automation_output_limit");
  if (
    budget.rows[0]?.last &&
    Number(budget.rows[0].last) + grant.minIntervalMs > now
  )
    throw new ApiError(409, "automation_output_frequency");
  const occupied = await client.query<{ started_at_ms: string }>(
    "SELECT started_at_ms FROM v2_authoring.automation_output_occupancy WHERE workspace_id=$1 AND session_id=$2 AND block_id=$3 AND grant_id=$4 AND status<>'ended'",
    [scope.workspaceId, grant.sessionId, job.block_id, grant.id],
  );
  const startedAtMs = Number(occupied.rows[0]?.started_at_ms ?? now);
  target.automation = {
    grantId: grant.id,
    slotId: grant.slotId,
    runId: run.id,
    regions: grant.regions,
  };
  return {
    job,
    grant,
    startedAtMs,
    expiresAtMs: Math.min(
      request.expiresAtMs,
      Date.parse(grant.endsAt),
      startedAtMs + grant.maxDisplayMs,
    ),
  };
}
export async function recordOutputCommand(
  client: PoolClient,
  scope: WorkspaceScope,
  context: OutputAttempt,
  checked: Awaited<ReturnType<typeof guardOutputCommand>>,
  commandId: string,
  snapshot: PlayoutOutputSnapshot,
) {
  const { job, grant, startedAtMs } = checked;
  await client.query(
    "UPDATE v2_authoring.automation_output_jobs SET command_id=$4,accepted_at_ms=floor(extract(epoch FROM clock_timestamp())*1000),status='accepted',lease_until=NULL,error=NULL WHERE workspace_id=$1 AND id=$2 AND attempt=$3",
    [scope.workspaceId, job.id, context.attempt, commandId],
  );
  if (job.purpose === "display") {
    const layer = snapshot.layers.find((l) => l.blockId === job.block_id);
    if (!layer?.alert) throw new ApiError(503, "automation_integrity");
    await client.query(
      `INSERT INTO v2_authoring.automation_output_occupancy(workspace_id,session_id,block_id,grant_id,run_id,command_id,status,started_at_ms,expires_at_ms) VALUES($1,$2,$3,$4,$5,$6,'reserved',$7,$8)
      ON CONFLICT(workspace_id,session_id,block_id) DO NOTHING`,
      [
        scope.workspaceId,
        grant.sessionId,
        job.block_id,
        grant.id,
        job.run_id,
        commandId,
        startedAtMs,
        Math.min(
          Date.parse(layer.alert.expiresAt),
          Date.parse(grant.endsAt),
          startedAtMs + grant.maxDisplayMs,
        ),
      ],
    );
  }
}
export async function syncOutputOccupancy(
  client: PoolClient,
  session: PlayoutExecutionSession,
) {
  const workspaceId = session.identity.workspaceId,
    sessionId = session.identity.sessionId;
  const prior = await client.query<{
    block_id: string;
    grant_id: string;
    started_at_ms: string;
    status: string;
  }>(
    "SELECT block_id,grant_id,started_at_ms,status FROM v2_authoring.automation_output_occupancy WHERE workspace_id=$1 AND session_id=$2",
    [workspaceId, sessionId],
  );
  // Duplicate ACKs may arrive while the next command is pending. Keep its
  // reservation; actual ownership always comes from the observed snapshot.
  await client.query(
    "UPDATE v2_authoring.automation_output_occupancy SET status='ended' WHERE workspace_id=$1 AND session_id=$2 AND command_id IS DISTINCT FROM $3",
    [workspaceId, sessionId, session.pendingCommandId],
  );
  for (const layer of session.observed.snapshot.layers) {
    if (!layer.automation) continue;
    const pin = layer.automation;
    const { grant } = outputGrantView(
      await readOutputGrant(client, workspaceId, pin.grantId),
    );
    const jobs = await client.query<{
      command_id: string;
      accepted_at_ms: string;
    }>(
      "SELECT command_id,accepted_at_ms FROM v2_authoring.automation_output_jobs WHERE workspace_id=$1 AND grant_id=$2 AND run_id=$3 AND block_id=$4 AND purpose='display' AND command_id IS NOT NULL",
      [workspaceId, pin.grantId, pin.runId, layer.blockId],
    );
    const job = jobs.rows[0];
    if (!job || !layer.alert) throw new ApiError(503, "automation_integrity");
    const old = prior.rows.find(
      (r) =>
        r.block_id === layer.blockId &&
        r.grant_id === pin.grantId &&
        r.status !== "ended",
    );
    const startedAtMs = Number(old?.started_at_ms ?? job.accepted_at_ms);
    await client.query(
      `INSERT INTO v2_authoring.automation_output_occupancy(workspace_id,session_id,block_id,grant_id,run_id,command_id,status,started_at_ms,expires_at_ms)
       VALUES($1,$2,$3,$4,$5,$6,'active',$7,$8) ON CONFLICT(workspace_id,session_id,block_id) DO UPDATE SET grant_id=EXCLUDED.grant_id,run_id=EXCLUDED.run_id,command_id=EXCLUDED.command_id,status='active',started_at_ms=EXCLUDED.started_at_ms,expires_at_ms=EXCLUDED.expires_at_ms`,
      [
        workspaceId,
        sessionId,
        layer.blockId,
        pin.grantId,
        pin.runId,
        job.command_id,
        startedAtMs,
        Math.min(
          Date.parse(layer.alert.expiresAt),
          Date.parse(grant.endsAt),
          startedAtMs + grant.maxDisplayMs,
        ),
      ],
    );
  }
}
export async function outputCommandValid(
  client: PoolClient,
  session: PlayoutExecutionSession,
  commandId: string,
) {
  const rows = await client.query<OutputJobRow>(
    "SELECT j.* FROM v2_authoring.automation_output_jobs j JOIN v2_authoring.automation_output_grants g ON g.workspace_id=j.workspace_id AND g.id=j.grant_id WHERE j.workspace_id=$1 AND g.session_id=$2 AND j.command_id=$3",
    [session.identity.workspaceId, session.identity.sessionId, commandId],
  );
  const job = rows.rows[0];
  if (!job) return true;
  try {
    const { grant } = await currentOutputGrant(
      client,
      job.workspace_id,
      job.grant_id,
      job.purpose === "cleanup" ? "cleanup" : "display",
    );
    return outputSessionMatches(grant, session);
  } catch (error) {
    if (
      error instanceof ApiError &&
      [
        "forbidden",
        "automation_output_inactive",
        "automation_output_scope",
        "automation_grant_inactive",
        "automation_grant_scope",
      ].includes(error.code)
    )
      return false;
    throw error;
  }
}
export async function stopOutputGrants(
  client: PoolClient,
  workspaceId: string,
  sessionId: string,
  reason: string,
) {
  await client.query(
    "UPDATE v2_authoring.automation_output_grants SET stopped_at=COALESCE(stopped_at,clock_timestamp()),error=$3 WHERE workspace_id=$1 AND session_id=$2",
    [workspaceId, sessionId, reason],
  );
}
