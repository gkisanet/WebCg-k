import { createHash, randomUUID } from "node:crypto";
import {
  authoringCapabilities,
  type Capability,
  canonicalJson,
  changeJobSchema,
  createInvitationSchema,
  createWorkspaceSchema,
  hasAutomaticPlayoutQualification,
  joinWorkspaceSchema,
  type OnboardingReceipt,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { lockMembershipChanges } from "./member-management";
import { assertAccountActive } from "./offboarding";
import {
  checkedOnboardingOperation,
  checkOnboardingResult,
  onboardingOperation,
  onboardingOwner as owner,
  readOnboardingOperation,
} from "./onboarding-integrity";
import { authorize } from "./workspaces";

// Designers/operators also derive output eligibility from their current job.
// Neither a job nor creating a workspace acquires a live playout lease.
const invitedGrants: Record<"viewer" | "contributor", Capability[]> = {
  viewer: ["draft.read", "asset.use"],
  contributor: [
    "draft.read",
    "draft.edit",
    "graphic.publish",
    "graphic.fork",
    "cuesheet.edit",
    "playout.edit",
    "asset.use",
    "asset.upload",
  ],
};
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export function registerOnboarding(app: FastifyInstance, pool: Pool) {
  // A global actor/key receipt is necessary before membership exists. The same key
  // and payload can be retried after an ambiguous network failure, including join.
  async function write(
    actorId: string,
    key: string,
    action: string,
    payload: unknown,
    check: (client: PoolClient, workspaceId: string) => Promise<void>,
    change: (client: PoolClient) => Promise<OnboardingReceipt>,
  ) {
    const requestHash = hash(canonicalJson({ action, payload }));
    return transaction(pool, async (client) => {
      await assertAccountActive(client, actorId);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [canonicalJson(["onboarding", actorId, key])],
      );
      const prior = await onboardingOperation(client, actorId, key);
      if (prior) {
        if (prior.request_hash !== requestHash)
          throw new ApiError(409, "idempotency_conflict");
        if (prior.action !== action)
          throw Error("onboarding_replay_action_integrity");
        const result = checkedOnboardingOperation(prior, actorId);
        if (
          payload &&
          typeof payload === "object" &&
          "workspaceId" in payload &&
          payload.workspaceId !== result.workspaceId
        )
          throw Error("onboarding_replay_workspace_integrity");
        await check(client, prior.workspace_id);
        return result;
      }
      const result = await change(client);
      checkOnboardingResult(result, result.workspaceId, action, actorId);
      await client.query(
        "INSERT INTO v2_authoring.onboarding_operations(actor_id,key,action,request_hash,workspace_id,result) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
        [
          actorId,
          key,
          action,
          requestHash,
          result.workspaceId,
          JSON.stringify(result),
        ],
      );
      await client.query(
        "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
        [
          result.workspaceId,
          actorId,
          action,
          key,
          requestHash,
          JSON.stringify(result),
        ],
      );
      await client.query(
        "INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES($1,$2,$3,$4,$5,NULL,1,$6)",
        [
          result.workspaceId,
          actorId,
          action,
          key,
          result.invitationId ?? actorId,
          [action],
        ],
      );
      return result;
    });
  }
  const member = (actor: string) => (c: PoolClient, w: string) =>
    authorize(c, { actorId: actor, workspaceId: w }, []);
  const manager = (actor: string) => (c: PoolClient, w: string) =>
    owner(c, actor, w);
  const params = z.strictObject({ workspaceId: resourceId });
  const base = "/api/v2/workspaces/:workspaceId";
  app.get("/api/v2/onboarding-operations/:key", (request) =>
    readOnboardingOperation(
      pool,
      request.actorId,
      z.strictObject({ key: operationKey }).parse(request.params).key,
    ),
  );
  app.post("/api/v2/workspaces", async (request) => {
    const body = createWorkspaceSchema.parse(request.body);
    return write(
      request.actorId,
      operationKey.parse(request.headers["idempotency-key"]),
      "workspace.create",
      body,
      member(request.actorId),
      async (client) => {
        const workspaceId = randomUUID();
        await client.query(
          "INSERT INTO v2_authoring.workspaces(id,name,outlet,owner_actor_id) VALUES($1,$2,$3,$4)",
          [workspaceId, body.name, body.outlet, request.actorId],
        );
        await client.query(
          "INSERT INTO v2_authoring.memberships(workspace_id,actor_id,capabilities,job_role) VALUES($1,$2,$3,$4)",
          [
            workspaceId,
            request.actorId,
            [...authoringCapabilities],
            body.jobRole,
          ],
        );
        return { workspaceId };
      },
    );
  });
  app.post("/api/v2/workspace-joins", async (request) => {
    const body = joinWorkspaceSchema.parse(request.body);
    return write(
      request.actorId,
      operationKey.parse(request.headers["idempotency-key"]),
      "workspace.join",
      body,
      member(request.actorId),
      async (client) => {
        // Workspace management locks precede invitation rows, including concurrent closure.
        const probe = (
          await client.query<{ workspace_id: string }>(
            "SELECT workspace_id FROM v2_authoring.workspace_invitations WHERE code_hash=$1 AND used_by IS NULL AND revoked_at IS NULL AND expires_at>now()",
            [hash(body.code)],
          )
        ).rows[0];
        if (!probe) throw new ApiError(409, "invitation_unavailable");
        await lockMembershipChanges(client, probe.workspace_id);
        const invitation = await client.query<{
          id: string;
          workspace_id: string;
          access: "viewer" | "contributor";
        }>(
          "SELECT id,workspace_id,access FROM v2_authoring.workspace_invitations WHERE code_hash=$1 AND used_by IS NULL AND revoked_at IS NULL AND expires_at>now() FOR UPDATE",
          [hash(body.code)],
        );
        const row = invitation.rows[0];
        if (!row || row.workspace_id !== probe.workspace_id)
          throw new ApiError(409, "invitation_unavailable");
        // A revoked creator cannot issue authority through an older invitation.
        const valid = await client.query(
          "SELECT 1 FROM v2_authoring.memberships m JOIN v2_authoring.workspaces w ON w.id=m.workspace_id WHERE w.id=$1 AND m.actor_id=w.owner_actor_id AND m.revoked_at IS NULL AND w.lifecycle_state='active' FOR SHARE OF m,w",
          [row.workspace_id],
        );
        if (!valid.rowCount) throw new ApiError(409, "invitation_unavailable");
        const existing = await client.query(
          "SELECT 1 FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2 AND revoked_at IS NULL",
          [row.workspace_id, request.actorId],
        );
        if (existing.rowCount) throw new ApiError(409, "already_exists");
        await client.query(
          `INSERT INTO v2_authoring.memberships(workspace_id,actor_id,capabilities,job_role,job_revision,authority_revision)
           SELECT $1,$2,$3,$4,COALESCE(r.job_revision+1,0),COALESCE(r.authority_revision+1,0)
           FROM (SELECT 1) seed LEFT JOIN v2_authoring.membership_revocations r ON r.workspace_id=$1 AND r.actor_id=$2
           ON CONFLICT(workspace_id,actor_id) DO UPDATE SET capabilities=EXCLUDED.capabilities,job_role=EXCLUDED.job_role,revoked_at=NULL,job_revision=GREATEST(memberships.job_revision+1,EXCLUDED.job_revision),authority_revision=GREATEST(memberships.authority_revision+1,EXCLUDED.authority_revision)`,
          [
            row.workspace_id,
            request.actorId,
            invitedGrants[row.access],
            body.jobRole,
          ],
        );
        await client.query(
          "UPDATE v2_authoring.workspace_invitations SET used_by=$2 WHERE id=$1",
          [row.id, request.actorId],
        );
        return { workspaceId: row.workspace_id };
      },
    );
  });
  app.post(`${base}/invitations`, async (request) => {
    const { workspaceId } = params.parse(request.params),
      body = createInvitationSchema.parse(request.body);
    return write(
      request.actorId,
      operationKey.parse(request.headers["idempotency-key"]),
      "workspace.invite",
      { workspaceId, ...body },
      manager(request.actorId),
      async (client) => {
        await owner(client, request.actorId, workspaceId);
        const invitationId = randomUUID();
        const r = await client.query<{ expires_at: Date }>(
          "INSERT INTO v2_authoring.workspace_invitations(id,workspace_id,code_hash,access,created_by) VALUES($1,$2,$3,$4,$5) RETURNING expires_at",
          [
            invitationId,
            workspaceId,
            hash(body.code),
            body.access,
            request.actorId,
          ],
        );
        return {
          workspaceId,
          invitationId,
          expiresAt: r.rows[0]?.expires_at.toISOString(),
        };
      },
    );
  });
  app.get(`${base}/invitations`, async (request) => {
    const { workspaceId } = params.parse(request.params);
    return transaction(pool, async (client) => {
      await owner(client, request.actorId, workspaceId);
      const result = await client.query(
        'SELECT id,access,expires_at AS "expiresAt" FROM v2_authoring.workspace_invitations WHERE workspace_id=$1 AND used_by IS NULL AND revoked_at IS NULL AND expires_at>now() ORDER BY created_at DESC LIMIT 100',
        [workspaceId],
      );
      return {
        items: result.rows.map((row) => ({
          ...row,
          expiresAt: row.expiresAt.toISOString(),
        })),
      };
    });
  });
  app.post(`${base}/invitations/:invitationId/revoke`, async (request) => {
    const { workspaceId, invitationId } = params
      .extend({ invitationId: z.uuid() })
      .parse(request.params);
    z.strictObject({}).parse(request.body);
    return write(
      request.actorId,
      operationKey.parse(request.headers["idempotency-key"]),
      "workspace.invite-revoke",
      { workspaceId, invitationId },
      manager(request.actorId),
      async (client) => {
        await owner(client, request.actorId, workspaceId);
        const r = await client.query(
          "UPDATE v2_authoring.workspace_invitations SET revoked_at=now() WHERE workspace_id=$1 AND id=$2 RETURNING id",
          [workspaceId, invitationId],
        );
        if (!r.rowCount) throw new ApiError(404, "not_found");
        return { workspaceId, invitationId };
      },
    );
  });
  app.post(`${base}/my-job`, async (request) => {
    const { workspaceId } = params.parse(request.params),
      body = changeJobSchema.parse(request.body);
    return write(
      request.actorId,
      operationKey.parse(request.headers["idempotency-key"]),
      "membership.job",
      { workspaceId, ...body },
      member(request.actorId),
      async (client) => {
        // UPDATE takes the membership lock directly; concurrent self-edits compare revisions.
        const r = await client.query(
          `UPDATE v2_authoring.memberships SET job_role=$3,job_revision=job_revision+1,
           authority_revision=authority_revision+CASE WHEN (job_role IN ('designer','operator')) IS DISTINCT FROM $5::boolean THEN 1 ELSE 0 END
           WHERE workspace_id=$1 AND actor_id=$2 AND job_revision=$4 AND job_revision<2147483647
           AND authority_revision<9007199254740991 RETURNING actor_id`,
          [
            workspaceId,
            request.actorId,
            body.jobRole,
            body.expectedRevision,
            hasAutomaticPlayoutQualification(body.jobRole),
          ],
        );
        if (!r.rowCount) {
          await authorize(
            client,
            { workspaceId, actorId: request.actorId },
            [],
          );
          throw new ApiError(409, "revision_conflict");
        }
        return { workspaceId };
      },
    );
  });
}
