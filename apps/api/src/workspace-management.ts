import { createHash } from "node:crypto";
import {
  accountOffboardingPlanSchema,
  canonicalJson,
  RESOURCE_ARCHIVE_RETENTION_DAYS,
  type WorkspaceManagementStatus,
  workspaceManagementActionSchema,
  workspaceManagementRequestSchema,
  workspaceManagementStatusSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { lockMembershipChanges } from "./member-management";
import {
  assertAccountActive,
  assertNoActivePlayout,
  revokeMembership,
} from "./offboarding";

const fingerprint = (value: unknown) =>
  createHash("sha256").update(canonicalJson(value)).digest("hex");
type Workspace = {
  id: string;
  name: string | null;
  owner_actor_id: string;
  management_revision: string;
  lifecycle_state: WorkspaceManagementStatus["state"];
  closed_at: Date | null;
  deletion_requested_at: Date | null;
  purged_at: Date | null;
};
async function status(
  client: PoolClient,
  workspace: Workspace,
): Promise<WorkspaceManagementStatus> {
  const counts: Record<string, number> = {};
  for (const [label, table] of Object.entries({
    graphics: "drafts",
    catalog: "catalog_resources",
    imagesAndFonts: "assets",
    bundles: "graphic_bundles",
    programs: "programs",
    cuesheets: "cuesheets",
    projects: "playout_preparations",
  }))
    counts[label] = Number(
      (
        await client.query(
          `SELECT count(DISTINCT id)::text AS count FROM v2_authoring.${table} WHERE workspace_id=$1`,
          [workspace.id],
        )
      ).rows[0].count,
    );
  const successors = (
    await client.query<{ id: string; label: string }>(
      "SELECT actor_id AS id,COALESCE(actor_label,actor_id) AS label FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id<>$2 AND revoked_at IS NULL AND 'draft.read'=ANY(capabilities) ORDER BY actor_id COLLATE \"C\"",
      [workspace.id, workspace.owner_actor_id],
    )
  ).rows;
  let blockedReason = null;
  try {
    await assertNoActivePlayout(client, workspace.id);
  } catch (error) {
    if (!(error instanceof ApiError && error.code === "resource_in_use"))
      throw error;
    blockedReason =
      "송출을 종료하고 조작권과 미처리 명령을 해소한 뒤 공간을 폐쇄해 주세요.";
  }
  return workspaceManagementStatusSchema.parse({
    workspaceId: workspace.id,
    name: workspace.name ?? workspace.id,
    ownerActorId: workspace.owner_actor_id,
    revision: Number(workspace.management_revision),
    state: workspace.lifecycle_state,
    closedAt: workspace.closed_at?.toISOString() ?? null,
    purgeAfter: workspace.deletion_requested_at
      ? new Date(
          workspace.deletion_requested_at.getTime() +
            RESOURCE_ARCHIVE_RETENTION_DAYS * 86400000,
        ).toISOString()
      : null,
    purgedAt: workspace.purged_at?.toISOString() ?? null,
    counts,
    successors,
    blockedReason,
  });
}
async function currentMember(
  client: PoolClient,
  workspaceId: string,
  actorId: string,
  lock = false,
) {
  if (
    !(
      await client.query(
        `SELECT 1 FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2 AND revoked_at IS NULL FOR ${lock ? "UPDATE" : "SHARE"}`,
        [workspaceId, actorId],
      )
    ).rowCount
  )
    throw new ApiError(403, "forbidden");
}
async function operation(
  client: PoolClient,
  workspaceId: string,
  actorId: string,
  key: string,
) {
  const row = (
    await client.query<{
      request_hash: string;
      result: unknown;
      target_id: string | null;
      after_revision: string | null;
    }>(
      `SELECT o.request_hash,o.result,a.target_id,a.after_revision FROM v2_authoring.operations o LEFT JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key) WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action='workspace.management' AND o.key=$3`,
      [workspaceId, actorId, key],
    )
  ).rows[0];
  if (!row) return null;
  const result = workspaceManagementStatusSchema.parse(row.result);
  if (
    result.workspaceId !== workspaceId ||
    row.target_id !== workspaceId ||
    Number(row.after_revision) !== result.revision
  )
    throw Error("workspace_management_receipt_integrity");
  return { hash: row.request_hash, result };
}

export function registerWorkspaceManagement(app: FastifyInstance, pool: Pool) {
  const base = "/api/v2/workspaces/:workspaceId/workspace-management";
  const params = z.strictObject({ workspaceId: resourceId });
  app.get(base, async (request) => {
    const { workspaceId } = params.parse(request.params);
    return transaction(pool, async (client) => {
      await assertAccountActive(client, request.actorId);
      const w = (
        await client.query<Workspace>(
          "SELECT * FROM v2_authoring.workspaces WHERE id=$1 AND owner_actor_id=$2 AND lifecycle_state<>'purged' FOR SHARE",
          [workspaceId, request.actorId],
        )
      ).rows[0];
      if (!w) throw new ApiError(403, "forbidden");
      await currentMember(client, workspaceId, request.actorId);
      return status(client, w);
    });
  });
  app.get(`${base}/operations/:key`, async (request) => {
    const { workspaceId, key } = params
      .extend({ key: operationKey })
      .parse(request.params);
    return transaction(pool, async (client) => {
      await currentMember(client, workspaceId, request.actorId);
      const prior = await operation(client, workspaceId, request.actorId, key);
      return prior
        ? { status: "committed", result: prior.result }
        : { status: "unknown" };
    });
  });
  app.post(`${base}/:action`, async (request) => {
    const { workspaceId, action } = params
      .extend({ action: workspaceManagementActionSchema })
      .parse(request.params);
    const body = workspaceManagementRequestSchema.parse(request.body);
    const key = operationKey.parse(request.headers["idempotency-key"]);
    const hash = fingerprint({ workspaceId, action, body });
    return transaction(pool, async (client) => {
      await assertAccountActive(client, request.actorId);
      if (action === "transfer" && body.successorActorId)
        await assertAccountActive(client, body.successorActorId);
      await lockMembershipChanges(client, workspaceId);
      const w = (
        await client.query<Workspace>(
          "SELECT * FROM v2_authoring.workspaces WHERE id=$1 FOR UPDATE",
          [workspaceId],
        )
      ).rows[0];
      await currentMember(client, workspaceId, request.actorId, true);
      const prior = await operation(client, workspaceId, request.actorId, key);
      if (prior) {
        if (prior.hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        return prior.result;
      }
      if (
        !w ||
        w.owner_actor_id !== request.actorId ||
        w.lifecycle_state === "purged"
      )
        throw new ApiError(403, "forbidden");
      if (
        Number(w.management_revision) !== body.expectedRevision ||
        Number(w.management_revision) >= Number.MAX_SAFE_INTEGER
      )
        throw new ApiError(409, "revision_conflict");
      if (body.confirmation !== workspaceId)
        throw new ApiError(400, "invalid_request");
      if (action === "transfer") {
        if (!body.successorActorId || body.successorActorId === request.actorId)
          throw new ApiError(400, "invalid_request");
        const target = await client.query(
          "SELECT 1 FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2 AND revoked_at IS NULL AND 'draft.read'=ANY(capabilities) FOR SHARE",
          [workspaceId, body.successorActorId],
        );
        if (!target.rowCount) throw new ApiError(409, "revision_conflict");
        await client.query(
          "UPDATE v2_authoring.workspaces SET owner_actor_id=$2,management_revision=management_revision+1 WHERE id=$1",
          [workspaceId, body.successorActorId],
        );
      } else {
        if (action !== "restore")
          await assertNoActivePlayout(client, workspaceId);
        if (
          (action === "close" && w.lifecycle_state !== "active") ||
          (action === "restore" && w.lifecycle_state === "active") ||
          (action === "schedule-deletion" && w.lifecycle_state !== "closed") ||
          (action === "purge" &&
            (w.lifecycle_state !== "deletion_pending" ||
              !w.deletion_requested_at ||
              Date.now() <
                w.deletion_requested_at.getTime() +
                  RESOURCE_ARCHIVE_RETENTION_DAYS * 86400000 ||
              !body.backupReference))
        )
          throw new ApiError(409, "revision_conflict");
        const next =
          action === "restore"
            ? "active"
            : action === "close"
              ? "closed"
              : action === "schedule-deletion"
                ? "deletion_pending"
                : "purged";
        await client.query(
          `UPDATE v2_authoring.workspaces SET lifecycle_state=$2,management_revision=management_revision+1,closed_at=CASE WHEN $2='active' THEN NULL ELSE COALESCE(closed_at,now()) END,deletion_requested_at=CASE WHEN $2='deletion_pending' THEN now() WHEN $2='purged' THEN deletion_requested_at ELSE NULL END,purged_at=CASE WHEN $2='purged' THEN now() ELSE NULL END WHERE id=$1`,
          [workspaceId, next],
        );
        if (action === "close") {
          await client.query(
            "UPDATE v2_authoring.memberships SET authority_revision=authority_revision+1 WHERE workspace_id=$1",
            [workspaceId],
          );
          await client.query(
            "UPDATE v2_authoring.workspace_invitations SET revoked_at=now() WHERE workspace_id=$1 AND revoked_at IS NULL",
            [workspaceId],
          );
          await client.query(
            "UPDATE v2_authoring.program_output_links SET revoked=true WHERE workspace_id=$1",
            [workspaceId],
          );
          await client.query(
            "UPDATE v2_authoring.playout_renderer_credentials SET revoked=true WHERE workspace_id=$1",
            [workspaceId],
          );
          await client.query(
            "UPDATE v2_authoring.output_clients SET document=document || jsonb_build_object('revoked',true,'revision',(document->>'revision')::bigint+1) WHERE workspace_id=$1 AND document->>'revoked'='false'",
            [workspaceId],
          );
        }
      }
      const current = (
        await client.query<Workspace>(
          "SELECT * FROM v2_authoring.workspaces WHERE id=$1",
          [workspaceId],
        )
      ).rows[0];
      if (!current) throw Error("workspace_management_missing");
      const result = workspaceManagementStatusSchema.parse({
        ...(await status(client, current)),
        ...(action === "purge"
          ? { backupReference: body.backupReference }
          : {}),
      });
      await client.query(
        "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,$2,'workspace.management',$3,$4,$5::jsonb)",
        [workspaceId, request.actorId, key, hash, JSON.stringify(result)],
      );
      await client.query(
        "INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES($1,$2,'workspace.management',$3,$1,$4,$5,$6)",
        [
          workspaceId,
          request.actorId,
          key,
          body.expectedRevision,
          result.revision,
          [action],
        ],
      );
      return result;
    });
  });

  app.get("/api/v2/account-offboarding", async (request) =>
    transaction(pool, async (client) => {
      await assertAccountActive(client, request.actorId);
      const owned = await client.query(
        "SELECT id,COALESCE(name,id) AS name FROM v2_authoring.workspaces WHERE owner_actor_id=$1 AND lifecycle_state<>'purged' ORDER BY id",
        [request.actorId],
      );
      const memberships = await client.query(
        "SELECT w.id,COALESCE(w.name,w.id) AS name FROM v2_authoring.workspaces w JOIN v2_authoring.memberships m ON m.workspace_id=w.id WHERE m.actor_id=$1 AND m.revoked_at IS NULL ORDER BY w.id",
        [request.actorId],
      );
      return accountOffboardingPlanSchema.parse({
        actorId: request.actorId,
        ownedWorkspaces: owned.rows,
        memberships: memberships.rows,
      });
    }),
  );
  app.post(
    "/api/v2/account-offboarding/deactivate",
    { config: { accountRecovery: true } },
    async (request) => {
      const body = z
        .strictObject({ confirmation: resourceId })
        .parse(request.body);
      const key = operationKey.parse(request.headers["idempotency-key"]);
      if (body.confirmation !== request.actorId)
        throw new ApiError(400, "invalid_request");
      const hash = fingerprint(body);
      return transaction(pool, async (client) => {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [canonicalJson(["account-offboarding", request.actorId])],
        );
        const prior = (
          await client.query(
            "SELECT operation_key,request_hash,result FROM v2_authoring.account_suspensions WHERE actor_id=$1",
            [request.actorId],
          )
        ).rows[0];
        if (prior) {
          if (prior.operation_key !== key || prior.request_hash !== hash)
            throw new ApiError(409, "idempotency_conflict");
          return prior.result;
        }
        const spaces = await client.query<{ workspace_id: string }>(
          'SELECT workspace_id FROM v2_authoring.memberships WHERE actor_id=$1 AND revoked_at IS NULL ORDER BY workspace_id COLLATE "C"',
          [request.actorId],
        );
        for (const { workspace_id } of spaces.rows)
          await lockMembershipChanges(client, workspace_id);
        await client.query(
          'SELECT 1 FROM v2_authoring.memberships WHERE actor_id=$1 ORDER BY workspace_id COLLATE "C" FOR UPDATE',
          [request.actorId],
        );
        if (
          (
            await client.query(
              "SELECT 1 FROM v2_authoring.workspaces WHERE owner_actor_id=$1 AND lifecycle_state<>'purged' LIMIT 1",
              [request.actorId],
            )
          ).rowCount
        )
          throw new ApiError(409, "resource_in_use");
        for (const { workspace_id } of spaces.rows) {
          await revokeMembership(client, workspace_id, request.actorId);
          const member = (
            await client.query<{ job_revision: number }>(
              "SELECT job_revision FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
              [workspace_id, request.actorId],
            )
          ).rows[0];
          if (!member) throw Error("account_membership_missing");
          const revoked = {
            workspaceId: workspace_id,
            actorId: request.actorId,
            revoked: true,
            revision: member.job_revision,
          };
          await client.query(
            "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,$2,'membership.account-deactivate',$3,$4,$5::jsonb)",
            [workspace_id, request.actorId, key, hash, JSON.stringify(revoked)],
          );
          await client.query(
            "INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES($1,$2,'membership.account-deactivate',$3,$2,$4,$5,ARRAY['revoke'])",
            [
              workspace_id,
              request.actorId,
              key,
              member.job_revision - 1,
              member.job_revision,
            ],
          );
        }
        const result = {
          actorId: request.actorId,
          deactivated: true,
          revokedWorkspaceCount: spaces.rows.length,
        };
        await client.query(
          "INSERT INTO v2_authoring.account_suspensions(actor_id,operation_key,request_hash,result) VALUES($1,$2,$3,$4::jsonb)",
          [request.actorId, key, hash, JSON.stringify(result)],
        );
        return result;
      });
    },
  );
}
