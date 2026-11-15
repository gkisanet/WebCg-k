import { randomUUID } from "node:crypto";
import {
  automationRunSchema,
  canonicalJson,
  type OutputGrant,
  outputRegionsOverlap,
  type PlayoutExecute,
  playoutExecutionSessionSchema,
  playoutProjectSchema,
  preparePlayoutOutputSchema,
} from "@webcg/contracts";
import type { Pool } from "pg";
import type { AssetFiles } from "./asset-files";
import { readAlert } from "./automation-alerts";
import { approvalHash } from "./automation-approval-guard";
import { outputJobView } from "./automation-output-grants";
import {
  currentOutputGrant,
  type OutputGrantRow,
  type OutputJobRow,
  outputAttempt,
  outputGrantView,
  outputSessionMatches,
  readOutputGrant,
} from "./automation-output-guard";
import { transaction } from "./db";
import { ApiError } from "./errors";
import { PlayoutOutputPreparationStore } from "./playout-output-preparations";
import { PlayoutSessionStore } from "./playout-sessions";

/** Existing explicit controller handoff only. Never joins/takes over a session. */
export class AutomationOutputWorker {
  private sessions: PlayoutSessionStore;
  constructor(
    private pool: Pool,
    private files?: AssetFiles,
  ) {
    this.sessions = new PlayoutSessionStore(pool, files);
  }
  async maintain(workspaceId: string) {
    const grants = await this.pool.query<OutputGrantRow>(
      "SELECT * FROM v2_authoring.automation_output_grants WHERE workspace_id=$1 ORDER BY id",
      [workspaceId],
    );
    for (const row of grants.rows) {
      const { grant } = outputGrantView(row),
        scope = { workspaceId, actorId: grant.actorId };
      await this.reconcile(grant);
      if (row.stopped_at) continue;
      try {
        const { session, serverNowMs } = await this.sessions.get(
          scope,
          grant.projectId,
          grant.sessionId,
        );
        if (
          !outputSessionMatches(grant, session) ||
          (session.lease.expiresAtMs ?? 0) <= serverNowMs
        ) {
          await this.pool.query(
            "UPDATE v2_authoring.automation_output_grants SET stopped_at=clock_timestamp(),error='controller_handoff_or_expiry' WHERE workspace_id=$1 AND id=$2 AND stopped_at IS NULL",
            [workspaceId, grant.id],
          );
          continue;
        }
        if ((session.lease.expiresAtMs ?? 0) - serverNowMs < 7000)
          await this.sessions.lease(
            scope,
            grant.projectId,
            grant.sessionId,
            `output-control-${randomUUID()}`,
            {
              kind: "renew",
              controllerId: grant.controllerId,
              expectedEpoch: grant.epoch,
            },
            grant.id,
          );
        await this.schedule(grant);
      } catch (error) {
        const reason =
          error instanceof ApiError ? error.code : "outcome_unknown";
        await this.pool.query(
          "UPDATE v2_authoring.automation_output_grants SET error=$3 WHERE workspace_id=$1 AND id=$2",
          [workspaceId, grant.id, reason],
        );
      }
    }
  }
  private async reconcile(grant: OutputGrant) {
    const jobs = await this.pool.query<OutputJobRow>(
      "SELECT * FROM v2_authoring.automation_output_jobs WHERE workspace_id=$1 AND grant_id=$2 AND command_id IS NOT NULL AND status IN ('accepted','needs_attention')",
      [grant.workspaceId, grant.id],
    );
    for (const job of jobs.rows) {
      const commands = await this.pool.query<{
        document: {
          status: string;
          reason: string | null;
          readyAtMs: number | null;
        };
      }>(
        "SELECT document FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1 AND session_id=$2 AND id=$3",
        [grant.workspaceId, grant.sessionId, job.command_id],
      );
      const command = commands.rows[0]?.document;
      if (!command) throw new ApiError(503, "automation_integrity");
      if (command.status === "applied")
        await this.pool.query(
          "UPDATE v2_authoring.automation_output_jobs SET status='applied',error=NULL WHERE workspace_id=$1 AND id=$2",
          [grant.workspaceId, job.id],
        );
      else if (["failed", "unconfirmed"].includes(command.status)) {
        await this.pool.query(
          "UPDATE v2_authoring.automation_output_jobs SET status='needs_attention',error=$3 WHERE workspace_id=$1 AND id=$2",
          [grant.workspaceId, job.id, command.reason ?? command.status],
        );
        if (command.status === "failed" && command.readyAtMs === null)
          await this.pool.query(
            "UPDATE v2_authoring.automation_output_occupancy SET status='ended' WHERE workspace_id=$1 AND grant_id=$2 AND command_id=$3 AND status='reserved'",
            [grant.workspaceId, grant.id, job.command_id],
          );
      }
    }
  }
  private schedule(grant: OutputGrant) {
    return transaction(this.pool, async (client) => {
      const rows = await client.query<{ document: unknown }>(
        "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2 FOR SHARE",
        [grant.workspaceId, grant.sessionId],
      );
      const session = playoutExecutionSessionSchema.parse(
        rows.rows[0]?.document,
      );
      if (!outputSessionMatches(grant, session))
        throw new ApiError(409, "automation_output_scope");
      const { drain, now } = await currentOutputGrant(
        client,
        grant.workspaceId,
        grant.id,
        "control",
      );
      const occupied = await client.query<{
        block_id: string;
        run_id: string;
        expires_at_ms: string;
      }>(
        "SELECT block_id,run_id,expires_at_ms FROM v2_authoring.automation_output_occupancy WHERE workspace_id=$1 AND grant_id=$2 AND status='active'",
        [grant.workspaceId, grant.id],
      );
      const enqueue = async (
        runId: string,
        blockId: string,
        purpose: "display" | "cleanup",
      ) => {
        await client.query(
          `INSERT INTO v2_authoring.automation_output_jobs(workspace_id,id,grant_id,run_id,block_id,purpose,operation_key,preparation_key,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'queued') ON CONFLICT(workspace_id,grant_id,run_id,block_id,purpose) DO NOTHING`,
          [
            grant.workspaceId,
            randomUUID(),
            grant.id,
            runId,
            blockId,
            purpose,
            `output-job-${randomUUID()}`,
            `output-prep-${randomUUID()}`,
          ],
        );
      };
      for (const item of occupied.rows) {
        const layer = session.observed.snapshot.layers.find(
          (l) =>
            l.blockId === item.block_id && l.automation?.grantId === grant.id,
        );
        if (!layer) continue;
        let stop = drain || Number(item.expires_at_ms) <= now;
        const runs = await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.automation_runs WHERE workspace_id=$1 AND actor_id=$2 AND id=$3",
          [grant.workspaceId, grant.actorId, item.run_id],
        );
        const run = automationRunSchema.parse(runs.rows[0]?.document);
        if (run.alert) {
          const event = await readAlert(
            client,
            { workspaceId: grant.workspaceId, actorId: grant.actorId },
            run.alert,
          );
          // A correction uses UPDATE once its new preparation is ready; cancel/expiry drains now.
          stop ||= ["cancelled", "expired"].includes(event.state);
        }
        if (stop) await enqueue(item.run_id, item.block_id, "cleanup");
      }
      if (
        drain ||
        Date.parse(grant.startsAt) > now ||
        session.reconciliationRequired
      )
        return;
      const projectRows = await client.query<{ document: unknown }>(
        "SELECT document FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
        [grant.workspaceId, grant.projectId],
      );
      const project = playoutProjectSchema.parse(projectRows.rows[0]?.document),
        sequence = project.sequences.find((s) => s.id === grant.sequenceId);
      if (!sequence) throw new ApiError(409, "automation_output_scope");
      const runs = await client.query<{ document: unknown }>(
        "SELECT r.document FROM v2_authoring.automation_jobs j JOIN v2_authoring.automation_runs r ON r.workspace_id=j.workspace_id AND r.actor_id=j.actor_id AND r.id=j.run_id WHERE j.workspace_id=$1 AND j.grant_id=$2 AND j.status='prepared' ORDER BY r.document->>'createdAt'",
        [grant.workspaceId, grant.preparationGrantId],
      );
      for (const row of runs.rows) {
        const run = automationRunSchema.parse(row.document);
        if (!run.alert || run.status !== "prepared") continue;
        const event = await readAlert(
          client,
          { workspaceId: grant.workspaceId, actorId: grant.actorId },
          run.alert,
        );
        if (event.state !== "active") continue;
        const targets = sequence.blocks.filter(
          (b) => b.sourceItemId === run.itemId,
        );
        if (targets.length !== 1)
          throw new ApiError(409, "automation_output_scope");
        const block = targets[0];
        if (block) await enqueue(run.id, block.id, "display");
      }
    });
  }
  claim(workspaceId: string) {
    return transaction(this.pool, async (client) => {
      const rows = await client.query<OutputJobRow>(
        `SELECT j.* FROM v2_authoring.automation_output_jobs j JOIN v2_authoring.automation_output_grants g ON g.workspace_id=j.workspace_id AND g.id=j.grant_id WHERE j.workspace_id=$1 AND j.command_id IS NULL AND j.due_at<=clock_timestamp() AND (j.status IN ('queued','blocked') OR (j.status='working' AND j.lease_until<=clock_timestamp())) ORDER BY CASE WHEN j.purpose='cleanup' THEN 0 ELSE 1 END,(g.document->>'priority')::int DESC,j.created_at,j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1`,
        [workspaceId],
      );
      const job = rows.rows[0];
      if (!job) return null;
      const attempt = randomUUID();
      await client.query(
        "UPDATE v2_authoring.automation_output_jobs SET status='working',attempt=$3,attempts=attempts+1,lease_until=clock_timestamp()+interval '30 seconds' WHERE workspace_id=$1 AND id=$2",
        [workspaceId, job.id, attempt],
      );
      return { job, attempt };
    });
  }
  async execute(
    claim: NonNullable<Awaited<ReturnType<AutomationOutputWorker["claim"]>>>,
  ) {
    const { job, attempt } = claim,
      context = { id: job.id, attempt };
    const row = await transaction(this.pool, (c) =>
        readOutputGrant(c, job.workspace_id, job.grant_id),
      ),
      { grant } = outputGrantView(row),
      scope = { workspaceId: grant.workspaceId, actorId: grant.actorId };
    try {
      if (!job.request) {
        const basis = await this.sessions.get(
          scope,
          grant.projectId,
          grant.sessionId,
        );
        if (basis.session.pendingCommandId)
          throw new ApiError(409, "playout_session_busy");
        if (basis.session.reconciliationRequired)
          throw new ApiError(409, "playout_reconciliation_required");
        let command: PlayoutExecute["command"];
        if (job.purpose === "cleanup")
          command = { kind: "out", blockId: job.block_id };
        else {
          await transaction(this.pool, async (client) => {
            await outputAttempt(client, scope, context);
            if (job.preparation_request) return;
            const rows = await client.query<{ document: unknown }>(
              "SELECT document FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
              [grant.workspaceId, grant.projectId],
            );
            const project = playoutProjectSchema.parse(rows.rows[0]?.document);
            job.preparation_request = {
              automationRunId: job.run_id,
              expectedRevision: project.revision,
              sequenceId: grant.sequenceId,
              blockId: job.block_id,
              profile: grant.profile,
            };
            await client.query(
              "UPDATE v2_authoring.automation_output_jobs SET preparation_request=$3::jsonb WHERE workspace_id=$1 AND id=$2",
              [
                grant.workspaceId,
                job.id,
                canonicalJson(job.preparation_request),
              ],
            );
          });
          const preparation = new PlayoutOutputPreparationStore(
            this.pool,
            this.files,
            "rehearsal",
            async (client) => {
              await client.query(
                "SELECT 1 FROM v2_authoring.automation_runs WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 FOR SHARE",
                [grant.workspaceId, grant.actorId, job.run_id],
              );
              await outputAttempt(client, scope, context);
            },
          );
          const result = await preparation.prepare(
            scope,
            grant.projectId,
            job.preparation_key,
            preparePlayoutOutputSchema.parse(job.preparation_request),
          );
          const old = basis.session.observed.snapshot.layers.find(
            (l) => l.blockId === job.block_id,
          );
          const retire: string[] = [];
          for (const layer of basis.session.observed.snapshot.layers) {
            if (
              layer.blockId === job.block_id &&
              layer.automation?.grantId === grant.id
            )
              continue;
            if (
              layer.blockId === job.block_id ||
              grant.slotId === layer.automation?.slotId ||
              outputRegionsOverlap(
                grant.regions,
                layer.automation?.regions ?? [
                  { x: 0, y: 0, width: 1, height: 1 },
                ],
              )
            ) {
              if (!layer.automation)
                throw new ApiError(409, "automation_output_occupied");
              const other = outputGrantView(
                await transaction(this.pool, (c) =>
                  readOutputGrant(
                    c,
                    grant.workspaceId,
                    layer.automation?.grantId ?? "",
                  ),
                ),
              ).grant;
              if (other.priority >= grant.priority)
                throw new ApiError(409, "automation_output_occupied");
              if (layer.blockId !== job.block_id) retire.push(layer.blockId);
            }
          }
          command = {
            kind: old?.automation?.grantId === grant.id ? "update" : "take",
            preparationId: result.preparation.id,
            digest: result.preparation.digest,
            targetBlockId: job.block_id,
            ...(retire.length ? { retireBlockIds: retire } : {}),
          };
        }
        const request: PlayoutExecute = {
          controllerId: grant.controllerId,
          epoch: grant.epoch,
          expectedProgress: basis.session.progress,
          expectedObservedHash: basis.session.observed.hash,
          expiresAtMs: basis.serverNowMs + 20000,
          command,
        };
        await transaction(this.pool, async (client) => {
          await outputAttempt(client, scope, context);
          await client.query(
            "UPDATE v2_authoring.automation_output_jobs SET request=$3::jsonb,request_hash=$4 WHERE workspace_id=$1 AND id=$2",
            [
              grant.workspaceId,
              job.id,
              canonicalJson(request),
              approvalHash(request),
            ],
          );
        });
        job.request = request;
      }
      await this.sessions.execute(
        scope,
        grant.projectId,
        grant.sessionId,
        job.operation_key,
        job.request,
        undefined,
        context,
      );
    } catch (error) {
      const reason = error instanceof ApiError ? error.code : "outcome_unknown";
      const blocked = [
        "automation_output_occupied",
        "automation_output_frequency",
        "playout_session_busy",
        "playout_renderer_not_ready",
        "playout_reconciliation_required",
      ].includes(reason);
      const stopped = [
        "automation_output_inactive",
        "automation_grant_inactive",
        "automation_alert_inactive",
        "forbidden",
        "playout_lease_fenced",
        "playout_lease_expired",
      ].includes(reason);
      await this.pool.query(
        "UPDATE v2_authoring.automation_output_jobs SET status=$4,error=$5,lease_until=NULL,due_at=clock_timestamp()+interval '1 second' WHERE workspace_id=$1 AND id=$2 AND attempt=$3 AND status='working' AND command_id IS NULL",
        [
          grant.workspaceId,
          job.id,
          attempt,
          stopped
            ? "stopped"
            : blocked || reason === "outcome_unknown"
              ? "blocked"
              : "needs_attention",
          reason,
        ],
      );
    }
    const result = await this.pool.query<OutputJobRow>(
      "SELECT * FROM v2_authoring.automation_output_jobs WHERE workspace_id=$1 AND id=$2",
      [grant.workspaceId, job.id],
    );
    if (!result.rows[0]) throw new ApiError(404, "not_found");
    return outputJobView(result.rows[0]);
  }
  async tick(workspaceId: string) {
    await this.maintain(workspaceId);
    const job = await this.claim(workspaceId);
    return job ? this.execute(job) : null;
  }
}
