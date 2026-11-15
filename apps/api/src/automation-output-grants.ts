import { randomUUID } from "node:crypto";
import {
  automationGrantActionSchema,
  automationPolicyPageQuerySchema,
  automationRecipeSchema,
  automationRetrySchema,
  canonicalJson,
  issueOutputGrantSchema,
  playoutExecutionSessionSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import {
  approvalHash,
  approvalNow,
  approvalOwner,
} from "./automation-approval-guard";
import { currentGrant } from "./automation-grant-guard";
import {
  currentOutputGrant,
  type OutputGrantRow,
  type OutputJobRow,
  outputGrantView,
  readOutputGrant,
} from "./automation-output-guard";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { ManagementOperations } from "./management-operations";
import { authorize, type WorkspaceScope } from "./workspaces";

export function outputJobView(row: OutputJobRow) {
  return {
    id: row.id,
    grantId: row.grant_id,
    runId: row.run_id,
    blockId: row.block_id,
    purpose: row.purpose,
    status: row.status,
    attempts: row.attempts,
    commandId: row.command_id,
    error: row.error,
    request: row.request,
    requestHash: row.request_hash,
  };
}
export class AutomationOutputGrantStore {
  private writes: ManagementOperations;
  constructor(private pool: Pool) {
    this.writes = new ManagementOperations(pool, ["draft.read"]);
  }
  operation(
    scope: WorkspaceScope,
    action: "issue" | "revoke" | "retry",
    key: string,
  ) {
    return this.writes.operation(scope, `automation.output.${action}`, key);
  }
  issue(scope: WorkspaceScope, key: string, value: unknown) {
    const input = issueOutputGrantSchema.parse(value);
    return this.writes.write(
      { scope, key, action: "automation.output.issue", targetId: input.id },
      input,
      async (client) => {
        await approvalOwner(client, scope);
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [
            canonicalJson([
              "automation.output.issue",
              scope.workspaceId,
              input.id,
            ]),
          ],
        );
        const hash = approvalHash({ actorId: scope.actorId, input });
        const existing = await client.query<OutputGrantRow>(
          "SELECT * FROM v2_authoring.automation_output_grants WHERE workspace_id=$1 AND id=$2",
          [scope.workspaceId, input.id],
        );
        if (existing.rows[0]) {
          if (existing.rows[0].request_hash !== hash)
            throw new ApiError(409, "idempotency_conflict");
          return {
            result: outputGrantView(existing.rows[0]),
            beforeRevision: 1,
            afterRevision: 1,
            changedSections: [],
          };
        }
        const parent = await currentGrant(
          client,
          scope.workspaceId,
          input.preparationGrantId,
          true,
        );
        if (parent.actorId === scope.actorId)
          throw new ApiError(403, "forbidden");
        await authorize(
          client,
          { workspaceId: scope.workspaceId, actorId: parent.actorId },
          ["draft.read", "playout.rehearse", "asset.use"],
        );
        const now = await approvalNow(client);
        if (
          Date.parse(input.endsAt) <= now ||
          Date.parse(input.endsAt) > Date.parse(parent.endsAt) ||
          Date.parse(input.startsAt) < Date.parse(parent.startsAt)
        )
          throw new ApiError(409, "automation_output_inactive");
        const rows = await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2",
          [scope.workspaceId, input.sessionId],
        );
        if (!rows.rows[0]) throw new ApiError(404, "not_found");
        const session = playoutExecutionSessionSchema.parse(
          rows.rows[0].document,
        );
        if (
          session.identity.projectId !== parent.projectId ||
          session.lease.epoch !== input.epoch ||
          session.lease.holder?.actorId !== parent.actorId ||
          session.lease.holder.controllerId !== input.controllerId ||
          (session.lease.expiresAtMs ?? 0) <= now
        )
          throw new ApiError(409, "automation_output_scope");
        const recipes = await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.automation_recipes WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 AND revision=$4",
          [
            scope.workspaceId,
            parent.actorId,
            parent.recipe.id,
            parent.recipe.revision,
          ],
        );
        const recipe = automationRecipeSchema.parse(recipes.rows[0]?.document);
        if (!input.steps.includes(recipe.value.htmlStep))
          throw new ApiError(409, "automation_output_scope");
        const policy = {
          ...input,
          workspaceId: scope.workspaceId,
          actorId: parent.actorId,
          issuerActorId: scope.actorId,
          projectId: parent.projectId,
          sequenceId: session.armedSequence.id,
          profile: session.identity.profile,
          preparationPolicyHash: parent.policyHash,
          createdAt: new Date(now).toISOString(),
        };
        const grant = { ...policy, policyHash: approvalHash(policy) };
        await client.query(
          "INSERT INTO v2_authoring.automation_output_grants(workspace_id,id,actor_id,preparation_grant_id,session_id,document,request_hash) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)",
          [
            scope.workspaceId,
            input.id,
            parent.actorId,
            parent.id,
            input.sessionId,
            canonicalJson(grant),
            hash,
          ],
        );
        return {
          result: outputGrantView(
            await readOutputGrant(client, scope.workspaceId, input.id),
          ),
          beforeRevision: null,
          afterRevision: 1,
          changedSections: ["automation.output.issued"],
        };
      },
    );
  }
  revoke(scope: WorkspaceScope, id: string, key: string) {
    return this.writes.write(
      { scope, key, action: "automation.output.revoke", targetId: id },
      { id },
      async (client) => {
        await approvalOwner(client, scope);
        // Do not acquire a shared row lock before upgrading a concurrent revocation.
        const row = await client.query<OutputGrantRow>(
          "UPDATE v2_authoring.automation_output_grants SET revoked_at=COALESCE(revoked_at,clock_timestamp()) WHERE workspace_id=$1 AND id=$2 RETURNING *",
          [scope.workspaceId, id],
        );
        if (!row.rows[0]) throw new ApiError(404, "not_found");
        return {
          result: outputGrantView(row.rows[0]),
          beforeRevision: 1,
          afterRevision: 2,
          changedSections: ["automation.output.revoked"],
        };
      },
    );
  }
  get(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const view = outputGrantView(
        await readOutputGrant(client, scope.workspaceId, id),
      );
      if (view.grant.actorId !== scope.actorId)
        await approvalOwner(client, scope);
      const occupied = await client.query<{
        block_id: string;
        run_id: string;
        command_id: string;
        status: string;
        started_at_ms: string;
        expires_at_ms: string;
      }>(
        "SELECT block_id,run_id,command_id,status,started_at_ms,expires_at_ms FROM v2_authoring.automation_output_occupancy WHERE workspace_id=$1 AND grant_id=$2 ORDER BY block_id",
        [scope.workspaceId, id],
      );
      return {
        ...view,
        occupancy: occupied.rows.map((r) => ({
          blockId: r.block_id,
          runId: r.run_id,
          commandId: r.command_id,
          status: r.status,
          startedAtMs: Number(r.started_at_ms),
          expiresAtMs: Number(r.expires_at_ms),
        })),
      };
    });
  }
  job(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const rows = await client.query<OutputJobRow>(
        "SELECT * FROM v2_authoring.automation_output_jobs WHERE workspace_id=$1 AND id=$2",
        [scope.workspaceId, id],
      );
      const job = rows.rows[0];
      if (!job) throw new ApiError(404, "not_found");
      const { grant } = outputGrantView(
        await readOutputGrant(client, scope.workspaceId, job.grant_id),
      );
      if (grant.actorId !== scope.actorId) await approvalOwner(client, scope);
      return outputJobView(job);
    });
  }
  retry(scope: WorkspaceScope, id: string, key: string, replan: boolean) {
    return this.writes.write(
      { scope, key, action: "automation.output.retry", targetId: id },
      { id, replan },
      async (client) => {
        const rows = await client.query<OutputJobRow>(
          "SELECT * FROM v2_authoring.automation_output_jobs WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
          [scope.workspaceId, id],
        );
        const job = rows.rows[0];
        if (!job) throw new ApiError(404, "not_found");
        const { grant } = await currentOutputGrant(
          client,
          scope.workspaceId,
          job.grant_id,
          job.purpose === "cleanup" ? "cleanup" : "display",
        );
        if (grant.actorId !== scope.actorId) await approvalOwner(client, scope);
        // Command acceptance and its job pointer commit together. A committed or
        // still running attempt can never be replanned through this endpoint.
        if (
          job.command_id ||
          !["needs_attention", "blocked"].includes(job.status)
        )
          throw new ApiError(409, "invalid_request");
        const result = await client.query<OutputJobRow>(
          `UPDATE v2_authoring.automation_output_jobs SET status='queued',error=NULL,attempt=NULL,lease_until=NULL,due_at=clock_timestamp(),
         request=CASE WHEN $3 THEN NULL ELSE request END,request_hash=CASE WHEN $3 THEN NULL ELSE request_hash END,
         preparation_request=CASE WHEN $3 THEN NULL ELSE preparation_request END,
         operation_key=CASE WHEN $3 THEN $4 ELSE operation_key END,preparation_key=CASE WHEN $3 THEN $5 ELSE preparation_key END
         WHERE workspace_id=$1 AND id=$2 RETURNING *`,
          [
            scope.workspaceId,
            id,
            replan,
            `output-job-${randomUUID()}`,
            `output-prep-${randomUUID()}`,
          ],
        );
        return {
          result: outputJobView(result.rows[0] as OutputJobRow),
          beforeRevision: 1,
          afterRevision: 2,
          changedSections: ["automation.output.retry"],
        };
      },
    );
  }
  list(
    scope: WorkspaceScope,
    jobs: boolean,
    after: string | undefined,
    limit: number,
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const owners = await client.query(
        "SELECT owner_actor_id FROM v2_authoring.workspaces WHERE id=$1",
        [scope.workspaceId],
      );
      const rows = await client.query<OutputGrantRow & OutputJobRow>(
        jobs
          ? `SELECT j.* FROM v2_authoring.automation_output_jobs j JOIN v2_authoring.automation_output_grants g ON g.workspace_id=j.workspace_id AND g.id=j.grant_id WHERE j.workspace_id=$1 AND (g.actor_id=$2 OR $3::boolean) AND ($4::text IS NULL OR j.id COLLATE "C">$4) ORDER BY j.id COLLATE "C" LIMIT $5`
          : `SELECT * FROM v2_authoring.automation_output_grants WHERE workspace_id=$1 AND (actor_id=$2 OR $3::boolean) AND ($4::text IS NULL OR id COLLATE "C">$4) ORDER BY id COLLATE "C" LIMIT $5`,
        [
          scope.workspaceId,
          scope.actorId,
          owners.rows[0]?.owner_actor_id === scope.actorId,
          after ?? null,
          limit + 1,
        ],
      );
      return {
        items: rows.rows
          .slice(0, limit)
          .map((r) => (jobs ? outputJobView(r) : outputGrantView(r))),
        nextCursor: rows.rows.length > limit ? rows.rows[limit - 1]?.id : null,
      };
    });
  }
}
export function registerAutomationOutputGrantRoutes(
  app: FastifyInstance,
  pool: Pool,
) {
  const store = new AutomationOutputGrantStore(pool),
    base = "/api/v2/workspaces/:workspaceId/automation";
  const scope = (r: { params: unknown; actorId: string }) => ({
    workspaceId: z.object({ workspaceId: resourceId }).parse(r.params)
      .workspaceId,
    actorId: r.actorId,
  });
  const id = (r: { params: unknown }) =>
    z.object({ id: resourceId }).parse(r.params).id;
  app.post(`${base}/output-grants`, (r) =>
    store.issue(
      scope(r),
      operationKey.parse(r.headers["idempotency-key"]),
      r.body,
    ),
  );
  app.get(`${base}/output-grants/:id`, (r) => store.get(scope(r), id(r)));
  app.post(`${base}/output-grants/:id/revoke`, (r) =>
    store.revoke(
      scope(r),
      id(r),
      operationKey.parse(r.headers["idempotency-key"]),
    ),
  );
  app.get(`${base}/output-grants/operations/:action/:key`, (r) => {
    const p = z
      .object({
        action: automationGrantActionSchema,
        key: operationKey,
      })
      .parse(r.params);
    return store.operation(scope(r), p.action, p.key);
  });
  app.get(`${base}/output-jobs/:id`, (r) => store.job(scope(r), id(r)));
  app.post(`${base}/output-jobs/:id/retry`, (r) =>
    store.retry(
      scope(r),
      id(r),
      operationKey.parse(r.headers["idempotency-key"]),
      automationRetrySchema.parse(r.body ?? {}).replan,
    ),
  );
  for (const kind of ["output-grants", "output-jobs"] as const)
    app.get(`${base}/${kind}`, (r) => {
      const q = automationPolicyPageQuerySchema.parse(r.query);
      return store.list(scope(r), kind === "output-jobs", q.after, q.limit);
    });
}
