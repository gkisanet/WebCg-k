import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import {
  type ApprovalRow,
  approvalRow,
  approvalView,
  checkedApproval,
} from "./automation-approval-guard";
import { transaction } from "./db";
import { ApiError } from "./errors";
import { PlayoutSessionStore } from "./playout-sessions";

/** One persisted approved request, claimed independently of any browser or MCP process. */
export class AutomationApprovalWorker {
  constructor(private pool: Pool) {}
  async claim(workspaceId: string) {
    return transaction(this.pool, async (client) => {
      await client.query(
        `UPDATE v2_authoring.automation_approvals SET status='rejected',error='automation_approval_inactive',lease_until=NULL
         WHERE workspace_id=$1 AND command_id IS NULL AND status IN ('queued','working')
         AND expires_at_ms<=floor(extract(epoch FROM clock_timestamp())*1000)`,
        [workspaceId],
      );
      const rows = await client.query<ApprovalRow & { id: string }>(
        `SELECT * FROM v2_authoring.automation_approvals WHERE workspace_id=$1 AND command_id IS NULL
         AND revoked_at IS NULL AND (status='queued' OR (status='working' AND lease_until<=clock_timestamp()))
         AND expires_at_ms>floor(extract(epoch FROM clock_timestamp())*1000)
         ORDER BY expires_at_ms,id FOR UPDATE SKIP LOCKED LIMIT 1`,
        [workspaceId],
      );
      const row = rows.rows[0];
      if (!row) return null;
      const grant = checkedApproval(row);
      const attempt = randomUUID();
      await client.query(
        `UPDATE v2_authoring.automation_approvals SET status='working',attempt=$3,attempts=attempts+1,
         lease_until=clock_timestamp()+interval '5 seconds' WHERE workspace_id=$1 AND id=$2`,
        [workspaceId, row.id, attempt],
      );
      return { grant, attempt };
    });
  }
  async execute(
    job: NonNullable<Awaited<ReturnType<AutomationApprovalWorker["claim"]>>>,
  ) {
    const { grant, attempt } = job;
    try {
      await new PlayoutSessionStore(this.pool).execute(
        { workspaceId: grant.workspaceId, actorId: grant.actorId },
        grant.projectId,
        grant.sessionId,
        grant.operationKey,
        { ...grant.request, automationRunId: grant.runId },
        { id: grant.id, attempt },
      );
    } catch (error) {
      if (error instanceof ApiError) {
        // Never erase a committed command if only its read-back/response failed.
        await this.pool.query(
          `UPDATE v2_authoring.automation_approvals SET status='rejected',error=$4,lease_until=NULL
           WHERE workspace_id=$1 AND id=$2 AND attempt=$3 AND command_id IS NULL AND status='working'`,
          [grant.workspaceId, grant.id, attempt, error.code],
        );
      } else {
        // Unknown outcome stays claimable after its lease. Do not mint a new key.
        throw new Error("automation_approval_outcome_unknown");
      }
    }
    return transaction(this.pool, async (client) =>
      approvalView(await approvalRow(client, grant.workspaceId, grant.id)),
    );
  }
  async tick(workspaceId: string) {
    const job = await this.claim(workspaceId);
    return job ? this.execute(job) : null;
  }
}
