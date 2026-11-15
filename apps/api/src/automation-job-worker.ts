import { randomUUID } from "node:crypto";
import {
  type AlertSnapshot,
  type AutomationGrant,
  type AutomationRun,
  alertSnapshotSchema,
  automationRunSchema,
  canonicalJson,
} from "@webcg/contracts";
import type { Pool } from "pg";
import { AutomationStore } from "./automation";
import { approvalHash, approvalNow } from "./automation-approval-guard";
import {
  currentGrant,
  type GrantRow,
  type JobRow,
  jobView,
} from "./automation-grant-guard";
import { transaction } from "./db";
import { ApiError } from "./errors";

function withinPolicy(grant: AutomationGrant, snapshot: AlertSnapshot) {
  const m = snapshot.message;
  if (
    m.source !== grant.source ||
    m.mode !== grant.mode ||
    !m.regions.length ||
    m.regions.some((r) => !grant.regions.includes(r))
  )
    return false;
  if (
    canonicalJson(Object.keys(m.inputs).sort()) !==
    canonicalJson(grant.inputRules.map((r) => r.input).sort())
  )
    return false;
  return grant.inputRules.every((rule) => {
    const value = m.inputs[rule.input];
    if (rule.type === "text")
      return typeof value === "string" && value.length <= rule.maxLength;
    if (rule.type === "number")
      return (
        typeof value === "number" && value >= rule.min && value <= rule.max
      );
    return typeof value === "boolean";
  });
}
/** Normalized ledger adapter and persisted preparation queue. No output control. */
export class AutomationJobWorker {
  constructor(private pool: Pool) {}
  async schedule(workspaceId: string) {
    const grants = await this.pool.query<GrantRow>(
      "SELECT * FROM v2_authoring.automation_grants WHERE workspace_id=$1 AND revoked_at IS NULL ORDER BY id",
      [workspaceId],
    );
    let scheduled = 0;
    for (const row of grants.rows) {
      try {
        scheduled += await this.scheduleGrant(workspaceId, row.id);
      } catch (error) {
        if (
          !(
            error instanceof ApiError &&
            [
              "forbidden",
              "automation_grant_inactive",
              "automation_grant_scope",
            ].includes(error.code)
          )
        )
          throw error;
      }
    }
    return scheduled;
  }
  private scheduleGrant(workspaceId: string, grantId: string) {
    return transaction(this.pool, async (client) => {
      // Serialize scheduling/budget allocation, without holding a grant update lock.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [canonicalJson(["automation.schedule", workspaceId, grantId])],
      );
      const grant = await currentGrant(client, workspaceId, grantId, true);
      const now = await approvalNow(client);
      const rows = await client.query<{
        document: unknown;
        purpose: "prepare" | "withdraw";
      }>(
        `SELECT s.document, CASE WHEN h.cancelled_version IS NOT NULL OR (s.document->'message'->>'expiresAt')::timestamptz<=clock_timestamp() THEN 'withdraw' ELSE 'prepare' END AS purpose
         FROM v2_authoring.automation_alert_heads h JOIN v2_authoring.automation_alert_snapshots s USING(workspace_id,actor_id,source,event_id)
         WHERE h.workspace_id=$1 AND h.actor_id=$2 AND h.source=$3 AND s.version=h.latest_version
         AND NOT EXISTS(SELECT 1 FROM v2_authoring.automation_jobs j WHERE j.workspace_id=h.workspace_id AND j.grant_id=$4 AND j.source=h.source AND j.event_id=h.event_id AND j.version=h.latest_version
           AND j.purpose=CASE WHEN h.cancelled_version IS NOT NULL OR (s.document->'message'->>'expiresAt')::timestamptz<=clock_timestamp() THEN 'withdraw' ELSE 'prepare' END)
         ORDER BY s.document->>'receivedAt',h.event_id LIMIT 100`,
        [workspaceId, grant.actorId, grant.source, grant.id],
      );
      const counts = await client.query<{ n: string; last: Date | null }>(
        "SELECT count(*) AS n,max(created_at) AS last FROM v2_authoring.automation_jobs WHERE workspace_id=$1 AND grant_id=$2 AND purpose='prepare' AND status<>'ignored'",
        [workspaceId, grant.id],
      );
      let count = Number(counts.rows[0]?.n ?? 0);
      for (const row of rows.rows) {
        const snapshot = alertSnapshotSchema.parse(row.document),
          m = snapshot.message;
        const runId = `job-${randomUUID()}`,
          id = randomUUID();
        const request = {
          id: runId,
          recipe: grant.recipe,
          title: m.title,
          inputs: m.inputs,
          alert: { source: m.source, eventId: m.eventId, version: m.version },
          ...(row.purpose === "withdraw"
            ? { alertAction: "withdraw" as const }
            : {}),
          target: { kind: "existing-round" as const, roundId: grant.roundId },
        };
        let error: string | null = null;
        if (row.purpose === "prepare") {
          if (!withinPolicy(grant, snapshot)) error = "automation_grant_scope";
          else if (count >= grant.maxPreparations)
            error = "automation_grant_limit";
        } else {
          // Cleanup only events with a preparation job in this grant. Cancel fields may differ.
          const known = await client.query(
            "SELECT 1 FROM v2_authoring.automation_jobs WHERE workspace_id=$1 AND grant_id=$2 AND source=$3 AND event_id=$4 AND purpose='prepare' AND status<>'ignored'",
            [workspaceId, grant.id, m.source, m.eventId],
          );
          if (!known.rowCount) error = "automation_grant_scope";
        }
        const due = Math.max(
          now,
          Date.parse(grant.startsAt),
          row.purpose === "prepare" ? Date.parse(m.effectiveAt) : now,
        );
        if (
          due >= Date.parse(grant.endsAt) ||
          (row.purpose === "prepare" && due >= Date.parse(m.expiresAt))
        )
          error = "automation_grant_inactive";
        await client.query(
          `INSERT INTO v2_authoring.automation_jobs(workspace_id,id,actor_id,grant_id,run_id,source,event_id,version,purpose,request,request_hash,status,due_at,error)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14)`,
          [
            workspaceId,
            id,
            grant.actorId,
            grant.id,
            runId,
            m.source,
            m.eventId,
            m.version,
            row.purpose,
            canonicalJson(request),
            approvalHash(request),
            error ? "ignored" : "queued",
            new Date(due),
            error,
          ],
        );
        if (!error && row.purpose === "prepare") count++;
      }
      return rows.rowCount ?? 0;
    });
  }
  claim(workspaceId: string) {
    return transaction(this.pool, async (client) => {
      const rows = await client.query<JobRow>(
        `SELECT j.* FROM v2_authoring.automation_jobs j JOIN v2_authoring.automation_grants g ON g.workspace_id=j.workspace_id AND g.id=j.grant_id
         WHERE j.workspace_id=$1
         AND (j.status='queued' OR (j.status='working' AND j.lease_until<=clock_timestamp()) OR (j.status='needs_attention' AND (g.revoked_at IS NOT NULL OR (g.document->>'endsAt')::timestamptz<=clock_timestamp())))
         AND (j.due_at<=clock_timestamp() OR g.revoked_at IS NOT NULL OR (g.document->>'endsAt')::timestamptz<=clock_timestamp())
         ORDER BY CASE WHEN j.purpose='withdraw' THEN 0 ELSE 1 END,j.due_at,j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1`,
        [workspaceId],
      );
      const row = rows.rows[0];
      if (!row) return null;
      const job = jobView(row),
        attempt = randomUUID();
      await client.query(
        "UPDATE v2_authoring.automation_jobs SET status='working',attempt=$3,attempts=attempts+1,lease_until=clock_timestamp()+interval '30 seconds' WHERE workspace_id=$1 AND id=$2",
        [workspaceId, job.id, attempt],
      );
      return { job, attempt };
    });
  }
  async execute(
    claim: NonNullable<Awaited<ReturnType<AutomationJobWorker["claim"]>>>,
  ) {
    const { job, attempt } = claim,
      scope = { workspaceId: job.workspaceId, actorId: job.actorId };
    const context = { id: job.id, attempt };
    const store = new AutomationStore(this.pool);
    try {
      await store.start(scope, job.request, context);
      const run = await store.resume(scope, job.runId, job.replan, context);
      return this.finish(claim, run);
    } catch (error) {
      return this.finish(
        claim,
        undefined,
        error instanceof ApiError ? error.code : "outcome_unknown",
      );
    }
  }
  private finish(
    claim: NonNullable<Awaited<ReturnType<AutomationJobWorker["claim"]>>>,
    result?: AutomationRun,
    error?: string,
  ) {
    const { job, attempt } = claim;
    return transaction(this.pool, async (client) => {
      // Same order as the business guard; a late attempt cannot release another run.
      const runs = await client.query<{ document: unknown }>(
        "SELECT document FROM v2_authoring.automation_runs WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 FOR UPDATE",
        [job.workspaceId, job.actorId, job.runId],
      );
      const rows = await client.query<JobRow>(
        "SELECT * FROM v2_authoring.automation_jobs WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
        [job.workspaceId, job.id],
      );
      const row = rows.rows[0];
      if (!row) throw new ApiError(404, "not_found");
      if (row.attempt !== attempt || row.status !== "working")
        return jobView(row);
      const reason = error ?? result?.error ?? null;
      let status: string = result?.status ?? "needs_attention";
      if (
        status === "pending" ||
        status === "working" ||
        reason === "automation_busy" ||
        reason === "outcome_unknown" ||
        reason === "automation_fenced"
      )
        status = "queued";
      if (
        reason &&
        [
          "automation_grant_inactive",
          "forbidden",
          "automation_alert_inactive",
          "automation_grant_scope",
        ].includes(reason)
      ) {
        status = "superseded";
        if (runs.rows[0]) {
          const run = automationRunSchema.parse(runs.rows[0].document);
          if (!["prepared", "withdrawn"].includes(run.status)) {
            run.status = "superseded";
            run.error = reason;
            run.leaseUntil = null;
            run.updatedAt = new Date().toISOString();
            await client.query(
              "UPDATE v2_authoring.automation_runs SET document=$4::jsonb,attempt=NULL,lease_until=NULL WHERE workspace_id=$1 AND actor_id=$2 AND id=$3",
              [job.workspaceId, job.actorId, job.runId, canonicalJson(run)],
            );
            await client.query(
              "UPDATE v2_authoring.automation_rounds SET active_run_id=NULL WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 AND active_run_id=$4",
              [job.workspaceId, job.actorId, run.roundId, job.runId],
            );
          }
        }
      }
      const updated = await client.query<JobRow>(
        "UPDATE v2_authoring.automation_jobs SET status=$4,error=$5,lease_until=NULL,attempt=NULL,due_at=clock_timestamp()+($6::int * interval '1 millisecond'),replan=CASE WHEN $7::boolean THEN false ELSE replan END WHERE workspace_id=$1 AND id=$2 AND attempt=$3 RETURNING *",
        [
          job.workspaceId,
          job.id,
          attempt,
          status,
          reason,
          reason ? 1000 : 0,
          !!result && result.status !== "needs_attention",
        ],
      );
      if (!updated.rows[0]) throw new ApiError(409, "automation_fenced");
      return jobView(updated.rows[0]);
    });
  }
  async tick(workspaceId: string) {
    await this.schedule(workspaceId);
    const job = await this.claim(workspaceId);
    return job ? this.execute(job) : null;
  }
}
