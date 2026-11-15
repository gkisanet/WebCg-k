import { randomUUID } from "node:crypto";
import {
  approvalGrantSchema,
  automationApprovalActionSchema,
  automationPolicyPageQuerySchema,
  automationRunSchema,
  canonicalJson,
  issueApprovalSchema,
  parsePlayoutOutputPreparation,
  playoutExecutionSessionSchema,
  playoutOutputPreparationPayload,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { sha256 } from "./asset-files";
import {
  type ApprovalRow,
  approvalHash,
  approvalNow,
  approvalOwner,
  approvalPlanHash,
  approvalRow,
  approvalView,
} from "./automation-approval-guard";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { ManagementOperations } from "./management-operations";
import { authorize, type WorkspaceScope } from "./workspaces";

export class AutomationApprovalStore {
  private writes: ManagementOperations;
  constructor(private pool: Pool) {
    this.writes = new ManagementOperations(pool, ["draft.read"]);
  }
  operation(scope: WorkspaceScope, action: "issue" | "revoke", key: string) {
    return this.writes.operation(scope, `automation.approval.${action}`, key);
  }
  list(scope: WorkspaceScope, after: string | undefined, limit: number) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const owner = await client.query(
        "SELECT owner_actor_id FROM v2_authoring.workspaces WHERE id=$1",
        [scope.workspaceId],
      );
      const rows = await client.query<ApprovalRow>(
        `SELECT * FROM v2_authoring.automation_approvals WHERE workspace_id=$1
         AND (actor_id=$2 OR $3::boolean) AND ($4::text IS NULL OR id COLLATE "C">$4)
         ORDER BY id COLLATE "C" LIMIT $5`,
        [
          scope.workspaceId,
          scope.actorId,
          owner.rows[0]?.owner_actor_id === scope.actorId,
          after ?? null,
          limit + 1,
        ],
      );
      const items = rows.rows.slice(0, limit).map(approvalView);
      return {
        items,
        nextCursor:
          rows.rows.length > limit ? (items.at(-1)?.grant.id ?? null) : null,
      };
    });
  }
  issue(scope: WorkspaceScope, key: string, value: unknown) {
    const input = issueApprovalSchema.parse(value);
    if (input.actorId === scope.actorId) throw new ApiError(403, "forbidden");
    return this.writes.write(
      { scope, key, action: "automation.approval.issue", targetId: input.id },
      input,
      async (client) => {
        await approvalOwner(client, scope);
        await authorize(
          client,
          { workspaceId: scope.workspaceId, actorId: input.actorId },
          ["draft.read", "playout.rehearse"],
        );
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [canonicalJson(["automation.approval", scope.workspaceId, input.id])],
        );
        const existing = await client.query(
          "SELECT request_hash FROM v2_authoring.automation_approvals WHERE workspace_id=$1 AND id=$2",
          [scope.workspaceId, input.id],
        );
        const requestHash = approvalHash({
          issuerActorId: scope.actorId,
          input,
        });
        if (existing.rows[0]) {
          if (existing.rows[0].request_hash !== requestHash)
            throw new ApiError(409, "idempotency_conflict");
          return {
            result: approvalView(
              await approvalRow(client, scope.workspaceId, input.id),
            ),
            beforeRevision: 1,
            afterRevision: 1,
            changedSections: [],
          };
        }
        const now = await approvalNow(client);
        if (
          input.request.expiresAtMs <= now ||
          input.request.expiresAtMs > now + 30000
        )
          throw new ApiError(409, "automation_approval_inactive");
        const runs = await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.automation_runs WHERE workspace_id=$1 AND actor_id=$2 AND id=$3",
          [scope.workspaceId, input.actorId, input.runId],
        );
        if (!runs.rows[0]) throw new ApiError(404, "not_found");
        const run = automationRunSchema.parse(runs.rows[0].document);
        if (
          run.projectId !== input.projectId ||
          (input.request.command.kind !== "out" && run.status !== "prepared")
        )
          throw new ApiError(409, "automation_approval_mismatch");
        const sessions = await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2",
          [scope.workspaceId, input.sessionId],
        );
        if (!sessions.rows[0]) throw new ApiError(404, "not_found");
        const session = playoutExecutionSessionSchema.parse(
          sessions.rows[0].document,
        );
        if (
          session.identity.projectId !== input.projectId ||
          session.progress !== input.request.expectedProgress ||
          session.observed.hash !== input.request.expectedObservedHash ||
          session.lease.epoch !== input.request.epoch ||
          session.lease.holder?.actorId !== input.actorId ||
          session.lease.holder.controllerId !== input.request.controllerId
        )
          throw new ApiError(409, "automation_approval_mismatch");
        const command = input.request.command;
        if ("preparationId" in command) {
          const rows = await client.query<{ document: unknown }>(
            "SELECT document FROM v2_authoring.playout_output_preparations WHERE workspace_id=$1 AND project_id=$2 AND id=$3",
            [scope.workspaceId, input.projectId, command.preparationId],
          );
          if (!rows.rows[0]) throw new ApiError(404, "not_found");
          const prep = parsePlayoutOutputPreparation(rows.rows[0].document);
          if (
            prep.digest !== command.digest ||
            prep.digest !==
              sha256(Buffer.from(playoutOutputPreparationPayload(prep))) ||
            prep.candidate.profile !== session.identity.profile
          )
            throw new ApiError(409, "automation_approval_mismatch");
        }
        const plan = {
          ...input,
          workspaceId: scope.workspaceId,
          issuerActorId: scope.actorId,
          runInputHash: run.inputHash,
          recipe: run.recipe,
          publication: run.publication,
        };
        const grant = approvalGrantSchema.parse({
          ...plan,
          planHash: approvalPlanHash(plan),
          operationKey: `approval-${randomUUID()}`,
          createdAt: new Date(now).toISOString(),
        });
        await client.query(
          `INSERT INTO v2_authoring.automation_approvals(workspace_id,id,actor_id,run_id,session_id,document,request_hash,expires_at_ms,status)
           VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,'queued')`,
          [
            scope.workspaceId,
            input.id,
            input.actorId,
            input.runId,
            input.sessionId,
            canonicalJson(grant),
            requestHash,
            input.request.expiresAtMs,
          ],
        );
        return {
          result: approvalView(
            await approvalRow(client, scope.workspaceId, input.id),
          ),
          beforeRevision: null,
          afterRevision: 1,
          changedSections: ["automation.approval.issued"],
        };
      },
    );
  }
  get(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const row = await approvalRow(client, scope.workspaceId, id);
      const view = approvalView(row);
      if (view.grant.actorId !== scope.actorId)
        await approvalOwner(client, scope);
      return view;
    });
  }
  revoke(scope: WorkspaceScope, id: string, key: string) {
    return this.writes.write(
      { scope, key, action: "automation.approval.revoke", targetId: id },
      { id },
      async (client) => {
        await approvalOwner(client, scope);
        await approvalRow(client, scope.workspaceId, id, true);
        await client.query(
          `UPDATE v2_authoring.automation_approvals SET revoked_at=COALESCE(revoked_at,clock_timestamp()),
         status=CASE WHEN command_id IS NULL THEN 'rejected' ELSE status END,
         error=CASE WHEN command_id IS NULL THEN 'automation_approval_inactive' ELSE error END
         WHERE workspace_id=$1 AND id=$2`,
          [scope.workspaceId, id],
        );
        return {
          result: approvalView(
            await approvalRow(client, scope.workspaceId, id),
          ),
          beforeRevision: 1,
          afterRevision: 2,
          changedSections: ["automation.approval.revoked"],
        };
      },
    );
  }
}
export function registerAutomationApprovalRoutes(
  app: FastifyInstance,
  pool: Pool,
) {
  const store = new AutomationApprovalStore(pool);
  const base = "/api/v2/workspaces/:workspaceId/automation/approvals";
  const params = z.object({ workspaceId: resourceId, id: resourceId });
  app.get(`${base}/operations/:action/:key`, (r) => {
    const p = z
      .object({
        workspaceId: resourceId,
        action: automationApprovalActionSchema,
        key: operationKey,
      })
      .parse(r.params);
    return store.operation(
      { workspaceId: p.workspaceId, actorId: r.actorId },
      p.action,
      p.key,
    );
  });
  app.get(base, (r) => {
    const p = params.pick({ workspaceId: true }).parse(r.params);
    const query = automationPolicyPageQuerySchema.parse(r.query);
    return store.list(
      { workspaceId: p.workspaceId, actorId: r.actorId },
      query.after,
      query.limit,
    );
  });
  app.post(base, (r) =>
    store.issue(
      {
        workspaceId: params.pick({ workspaceId: true }).parse(r.params)
          .workspaceId,
        actorId: r.actorId,
      },
      operationKey.parse(r.headers["idempotency-key"]),
      r.body,
    ),
  );
  app.get(`${base}/:id`, (r) => {
    const p = params.parse(r.params);
    return store.get({ workspaceId: p.workspaceId, actorId: r.actorId }, p.id);
  });
  app.post(`${base}/:id/revoke`, (r) => {
    const p = params.parse(r.params);
    return store.revoke(
      { workspaceId: p.workspaceId, actorId: r.actorId },
      p.id,
      operationKey.parse(r.headers["idempotency-key"]),
    );
  });
}
