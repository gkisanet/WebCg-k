import {
  automationGrantActionSchema,
  automationPolicyPageQuerySchema,
  automationRecipeSchema,
  automationRetrySchema,
  canonicalJson,
  issueAutomationGrantSchema,
  storedPlayoutProjectSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import {
  approvalHash,
  approvalNow,
  approvalOwner,
} from "./automation-approval-guard";
import {
  currentGrant,
  type GrantRow,
  grantView,
  type JobRow,
  jobView,
  readGrant,
} from "./automation-grant-guard";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { ManagementOperations } from "./management-operations";
import { authorize, type WorkspaceScope } from "./workspaces";

export class AutomationGrantStore {
  private writes: ManagementOperations;
  constructor(private pool: Pool) {
    this.writes = new ManagementOperations(pool, ["draft.read"]);
  }
  operation(
    scope: WorkspaceScope,
    action: "issue" | "revoke" | "retry",
    key: string,
  ) {
    return this.writes.operation(scope, `automation.grant.${action}`, key);
  }
  issue(scope: WorkspaceScope, key: string, value: unknown) {
    const input = issueAutomationGrantSchema.parse(value);
    if (input.actorId === scope.actorId) throw new ApiError(403, "forbidden");
    return this.writes.write(
      { scope, key, action: "automation.grant.issue", targetId: input.id },
      input,
      async (client) => {
        await approvalOwner(client, scope);
        await authorize(
          client,
          { workspaceId: scope.workspaceId, actorId: input.actorId },
          ["draft.read", "cuesheet.edit", "playout.edit"],
        );
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [canonicalJson(["automation.grant", scope.workspaceId])],
        );
        const prior = await client.query<GrantRow>(
          "SELECT * FROM v2_authoring.automation_grants WHERE workspace_id=$1 AND id=$2",
          [scope.workspaceId, input.id],
        );
        const requestHash = approvalHash({
          issuerActorId: scope.actorId,
          input,
        });
        if (prior.rows[0]) {
          if (prior.rows[0].request_hash !== requestHash)
            throw new ApiError(409, "idempotency_conflict");
          return {
            result: grantView(prior.rows[0]),
            beforeRevision: 1,
            afterRevision: 1,
            changedSections: [],
          };
        }
        const now = await approvalNow(client);
        if (
          Date.parse(input.endsAt) <= now ||
          Date.parse(input.endsAt) - Date.parse(input.startsAt) > 86400000
        )
          throw new ApiError(409, "automation_grant_inactive");
        const existing = await client.query(
          "SELECT 1 FROM v2_authoring.automation_grants WHERE workspace_id=$1 AND actor_id=$2 AND round_id=$3 AND revoked_at IS NULL",
          [scope.workspaceId, input.actorId, input.roundId],
        );
        if (existing.rowCount) throw new ApiError(409, "already_exists");
        const rounds = await client.query<{
          recipe_id: string;
          recipe_revision: string;
          cuesheet_id: string;
          project_id: string;
        }>(
          "SELECT * FROM v2_authoring.automation_rounds WHERE workspace_id=$1 AND actor_id=$2 AND id=$3",
          [scope.workspaceId, input.actorId, input.roundId],
        );
        const round = rounds.rows[0];
        if (
          !round ||
          round.recipe_id !== input.recipe.id ||
          Number(round.recipe_revision) !== input.recipe.revision
        )
          throw new ApiError(409, "automation_grant_scope");
        const projects = await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
          [scope.workspaceId, round.project_id],
        );
        if (
          !projects.rows[0] ||
          storedPlayoutProjectSchema.parse(projects.rows[0].document).source
            .cuesheetId !== round.cuesheet_id
        )
          throw new ApiError(409, "automation_grant_scope");
        const recipes = await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.automation_recipes WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 AND revision=$4",
          [
            scope.workspaceId,
            input.actorId,
            input.recipe.id,
            input.recipe.revision,
          ],
        );
        const recipe = automationRecipeSchema.parse(recipes.rows[0]?.document);
        if (
          canonicalJson(recipe.value.bindings.map((b) => b.input).sort()) !==
          canonicalJson(input.inputRules.map((r) => r.input).sort())
        )
          throw new ApiError(409, "automation_grant_scope");
        const cuesheets = await client.query<{ program_id: string | null }>(
          "SELECT document->>'programId' AS program_id FROM v2_authoring.cuesheets WHERE workspace_id=$1 AND id=$2 FOR SHARE",
          [scope.workspaceId, round.cuesheet_id],
        );
        if (!cuesheets.rows[0])
          throw new ApiError(409, "automation_grant_scope");
        const policy = {
          ...input,
          workspaceId: scope.workspaceId,
          issuerActorId: scope.actorId,
          cuesheetId: round.cuesheet_id,
          projectId: round.project_id,
          programId: cuesheets.rows[0].program_id,
          recipeHash: approvalHash(recipe),
          publication: recipe.value.publication,
          createdAt: new Date(now).toISOString(),
        };
        const grant = { ...policy, policyHash: approvalHash(policy) };
        await client.query(
          "INSERT INTO v2_authoring.automation_grants(workspace_id,id,actor_id,round_id,document,request_hash) VALUES($1,$2,$3,$4,$5::jsonb,$6)",
          [
            scope.workspaceId,
            input.id,
            input.actorId,
            input.roundId,
            canonicalJson(grant),
            requestHash,
          ],
        );
        return {
          result: grantView(
            await readGrant(client, scope.workspaceId, input.id),
          ),
          beforeRevision: null,
          afterRevision: 1,
          changedSections: ["automation.grant.issued"],
        };
      },
    );
  }
  get(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const view = grantView(await readGrant(client, scope.workspaceId, id));
      if (view.grant.actorId !== scope.actorId)
        await approvalOwner(client, scope);
      return view;
    });
  }
  list(
    scope: WorkspaceScope,
    kind: "grants" | "jobs",
    after: string | undefined,
    limit: number,
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const owner = await client.query(
        "SELECT owner_actor_id FROM v2_authoring.workspaces WHERE id=$1",
        [scope.workspaceId],
      );
      const rows = await client.query<GrantRow & JobRow>(
        `SELECT * FROM v2_authoring.automation_${kind} WHERE workspace_id=$1 AND (actor_id=$2 OR $3::boolean) AND ($4::text IS NULL OR id COLLATE "C">$4) ORDER BY id COLLATE "C" LIMIT $5`,
        [
          scope.workspaceId,
          scope.actorId,
          owner.rows[0]?.owner_actor_id === scope.actorId,
          after ?? null,
          limit + 1,
        ],
      );
      return {
        items: rows.rows
          .slice(0, limit)
          .map((r) => (kind === "grants" ? grantView(r) : jobView(r))),
        nextCursor: rows.rows.length > limit ? rows.rows[limit - 1]?.id : null,
      };
    });
  }
  job(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const rows = await client.query<JobRow>(
        "SELECT * FROM v2_authoring.automation_jobs WHERE workspace_id=$1 AND id=$2",
        [scope.workspaceId, id],
      );
      if (!rows.rows[0]) throw new ApiError(404, "not_found");
      const job = jobView(rows.rows[0]);
      if (job.actorId !== scope.actorId) await approvalOwner(client, scope);
      return job;
    });
  }
  revoke(scope: WorkspaceScope, id: string, key: string) {
    return this.writes.write(
      { scope, key, action: "automation.grant.revoke", targetId: id },
      { id },
      async (client) => {
        await approvalOwner(client, scope);
        await readGrant(client, scope.workspaceId, id);
        await client.query(
          "UPDATE v2_authoring.automation_grants SET revoked_at=COALESCE(revoked_at,clock_timestamp()) WHERE workspace_id=$1 AND id=$2",
          [scope.workspaceId, id],
        );
        return {
          result: grantView(await readGrant(client, scope.workspaceId, id)),
          beforeRevision: 1,
          afterRevision: 2,
          changedSections: ["automation.grant.revoked"],
        };
      },
    );
  }
  retry(scope: WorkspaceScope, id: string, key: string, replan: boolean) {
    return this.writes.write(
      { scope, key, action: "automation.grant.retry", targetId: id },
      { id, replan },
      async (client) => {
        const rows = await client.query<JobRow>(
          "SELECT * FROM v2_authoring.automation_jobs WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
          [scope.workspaceId, id],
        );
        if (!rows.rows[0]) throw new ApiError(404, "not_found");
        const job = jobView(rows.rows[0]);
        if (job.actorId !== scope.actorId) await approvalOwner(client, scope);
        await currentGrant(client, scope.workspaceId, job.grantId);
        if (job.status !== "needs_attention")
          throw new ApiError(409, "invalid_request");
        const result = await client.query<JobRow>(
          "UPDATE v2_authoring.automation_jobs SET status='queued',due_at=clock_timestamp(),error=NULL,replan=$3 WHERE workspace_id=$1 AND id=$2 RETURNING *",
          [scope.workspaceId, id, replan],
        );
        if (!result.rows[0]) throw new ApiError(409, "automation_fenced");
        return {
          result: jobView(result.rows[0]),
          beforeRevision: 1,
          afterRevision: 2,
          changedSections: ["automation.job.retry"],
        };
      },
    );
  }
}
export function registerAutomationGrantRoutes(
  app: FastifyInstance,
  pool: Pool,
) {
  const store = new AutomationGrantStore(pool),
    base = "/api/v2/workspaces/:workspaceId/automation";
  const params = z.object({ workspaceId: resourceId, id: resourceId });
  const scope = (r: { params: unknown; actorId: string }) => ({
    workspaceId: params.pick({ workspaceId: true }).parse(r.params).workspaceId,
    actorId: r.actorId,
  });
  app.post(`${base}/grants`, (r) =>
    store.issue(
      scope(r),
      operationKey.parse(r.headers["idempotency-key"]),
      r.body,
    ),
  );
  app.get(`${base}/grants/:id`, (r) =>
    store.get(scope(r), params.parse(r.params).id),
  );
  app.post(`${base}/grants/:id/revoke`, (r) =>
    store.revoke(
      scope(r),
      params.parse(r.params).id,
      operationKey.parse(r.headers["idempotency-key"]),
    ),
  );
  app.get(`${base}/grants/operations/:action/:key`, (r) => {
    const p = z
      .object({
        action: automationGrantActionSchema,
        key: operationKey,
      })
      .parse(r.params);
    return store.operation(scope(r), p.action, p.key);
  });
  for (const kind of ["grants", "jobs"] as const)
    app.get(`${base}/${kind}`, (r) => {
      const q = automationPolicyPageQuerySchema.parse(r.query);
      return store.list(scope(r), kind, q.after, q.limit);
    });
  app.get(`${base}/jobs/:id`, (r) =>
    store.job(scope(r), params.parse(r.params).id),
  );
  app.post(`${base}/jobs/:id/retry`, (r) =>
    store.retry(
      scope(r),
      params.parse(r.params).id,
      operationKey.parse(r.headers["idempotency-key"]),
      automationRetrySchema.parse(r.body ?? {}).replan,
    ),
  );
}
