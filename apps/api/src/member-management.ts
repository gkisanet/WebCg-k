import { createHash } from "node:crypto";
import {
  canonicalJson,
  type ManagedMember,
  managedMemberPageSchema,
  memberChangeSchema,
  memberManagementResultSchema,
  memberPageQuerySchema,
  memberRevokeSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { assertAccountActive, revokeMembership } from "./offboarding";
import { onboardingOwner } from "./onboarding-integrity";

// Join and removal share this lock: a rejoin must observe the committed revocation epoch.
export async function lockMembershipChanges(
  client: PoolClient,
  workspaceId: string,
) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    canonicalJson(["membership-management", workspaceId]),
  ]);
}

async function receipt(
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
      changed_sections: string[] | null;
    }>(
      `SELECT o.request_hash,o.result,a.target_id,a.after_revision,a.changed_sections
    FROM v2_authoring.operations o LEFT JOIN v2_authoring.audit a
    ON a.workspace_id=o.workspace_id AND a.actor_id=o.actor_id AND a.action=o.action AND a.key=o.key
    WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action='membership.manage' AND o.key=$3`,
      [workspaceId, actorId, key],
    )
  ).rows[0];
  if (!row) return null;
  const result = memberManagementResultSchema.parse(row.result);
  if (
    result.workspaceId !== workspaceId ||
    result.actorId !== row.target_id ||
    result.revision !== Number(row.after_revision) ||
    canonicalJson(row.changed_sections) !==
      canonicalJson([result.revoked ? "revoke" : "permissions"])
  )
    throw Error("member_management_receipt_integrity");
  return { result, hash: row.request_hash };
}

export function registerMemberManagement(app: FastifyInstance, pool: Pool) {
  const base = "/api/v2/workspaces/:workspaceId/member-management";
  const params = z.strictObject({ workspaceId: resourceId });
  const targetParams = params.extend({ actorId: resourceId });
  app.get(base, async (request) => {
    const { workspaceId } = params.parse(request.params);
    const query = memberPageQuerySchema.parse(request.query);
    return transaction(pool, async (client) => {
      await onboardingOwner(client, request.actorId, workspaceId);
      const rows = await client.query<{
        actor_id: string;
        actor_label: string | null;
        job_role: ManagedMember["jobRole"];
        capabilities: ManagedMember["capabilities"];
        job_revision: number;
        authority_revision: string;
        is_owner: boolean;
      }>(
        `SELECT m.actor_id,m.actor_label,m.job_role,m.capabilities,m.job_revision,m.authority_revision,
        m.actor_id=w.owner_actor_id AS is_owner
        FROM v2_authoring.memberships m JOIN v2_authoring.workspaces w ON w.id=m.workspace_id
        WHERE workspace_id=$1 AND m.revoked_at IS NULL AND ($2::text IS NULL OR actor_id COLLATE "C">$2)
        ORDER BY actor_id COLLATE "C" LIMIT $3`,
        [workspaceId, query.after ?? null, query.limit + 1],
      );
      const items = rows.rows.slice(0, query.limit).map((row) => ({
        actorId: row.actor_id,
        label: row.actor_label ?? row.actor_id,
        jobRole: row.job_role,
        capabilities: row.capabilities,
        revision: row.job_revision,
        authorityRevision: Number(row.authority_revision),
        isOwner: row.is_owner,
      }));
      return managedMemberPageSchema.parse({
        items,
        nextCursor:
          rows.rows.length > query.limit ? items.at(-1)?.actorId : null,
      });
    });
  });
  app.get(`${base}/operations/:key`, async (request) => {
    const { workspaceId, key } = params
      .extend({ key: operationKey })
      .parse(request.params);
    return transaction(pool, async (client) => {
      await onboardingOwner(client, request.actorId, workspaceId);
      const prior = await receipt(client, workspaceId, request.actorId, key);
      return prior
        ? { status: "committed", result: prior.result }
        : { status: "unknown" };
    });
  });
  for (const revoked of [false, true]) {
    app.post(`${base}/:actorId${revoked ? "/revoke" : ""}`, async (request) => {
      const { workspaceId, actorId } = targetParams.parse(request.params);
      const body = revoked
        ? memberRevokeSchema.parse(request.body)
        : memberChangeSchema.parse(request.body);
      const key = operationKey.parse(request.headers["idempotency-key"]);
      const hash = createHash("sha256")
        .update(canonicalJson({ workspaceId, actorId, revoked, body }))
        .digest("hex");
      return transaction(pool, async (client) => {
        await assertAccountActive(client, request.actorId);
        await lockMembershipChanges(client, workspaceId);
        const workspace = await client.query(
          "SELECT id FROM v2_authoring.workspaces WHERE id=$1 AND owner_actor_id=$2 AND lifecycle_state='active' FOR SHARE",
          [workspaceId, request.actorId],
        );
        if (!workspace.rowCount) throw new ApiError(403, "forbidden");
        // Match the existing qualification writer's stable owner/target lock order.
        const locked = await client.query<{
          actor_id: string;
          capabilities: string[];
          job_revision: number;
          authority_revision: string;
        }>(
          `SELECT actor_id,capabilities,job_revision,authority_revision FROM v2_authoring.memberships
           WHERE workspace_id=$1 AND actor_id=ANY($2::text[]) AND revoked_at IS NULL ORDER BY actor_id COLLATE "C" FOR UPDATE`,
          [workspaceId, [request.actorId, actorId]],
        );
        if (!locked.rows.some((row) => row.actor_id === request.actorId))
          throw new ApiError(403, "forbidden");
        // The sole management principal cannot remove or reduce their own access.
        if (actorId === request.actorId) throw new ApiError(403, "forbidden");
        const prior = await receipt(client, workspaceId, request.actorId, key);
        if (prior) {
          if (prior.hash !== hash)
            throw new ApiError(409, "idempotency_conflict");
          return prior.result;
        }
        const row = locked.rows.find((member) => member.actor_id === actorId);
        if (!row) throw new ApiError(404, "not_found");
        if (
          row.job_revision !== body.expectedRevision ||
          Number(row.authority_revision) !== body.expectedAuthorityRevision ||
          row.job_revision >= 2147483646 ||
          BigInt(row.authority_revision) >= 9007199254740990n
        )
          throw new ApiError(409, "revision_conflict");
        const revision = row.job_revision + 1;
        if (revoked) {
          await revokeMembership(client, workspaceId, actorId);
        } else {
          const change = memberChangeSchema.parse(body);
          await client.query(
            `UPDATE v2_authoring.memberships SET job_role=$3,capabilities=$4,
            job_revision=$5,authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id=$2`,
            [
              workspaceId,
              actorId,
              change.jobRole,
              change.capabilities,
              revision,
            ],
          );
        }
        const result = { workspaceId, actorId, revision, revoked };
        await client.query(
          `INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result)
          VALUES($1,$2,'membership.manage',$3,$4,$5::jsonb)`,
          [workspaceId, request.actorId, key, hash, JSON.stringify(result)],
        );
        await client.query(
          `INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections)
          VALUES($1,$2,'membership.manage',$3,$4,$5,$6,$7)`,
          [
            workspaceId,
            request.actorId,
            key,
            actorId,
            row.job_revision,
            revision,
            [revoked ? "revoke" : "permissions"],
          ],
        );
        return result;
      });
    });
  }
}

export function readMemberManagementOperation(
  pool: Pool,
  workspaceId: string,
  actorId: string,
  key: string,
) {
  return transaction(pool, async (client) => {
    await onboardingOwner(client, actorId, workspaceId);
    const prior = await receipt(client, workspaceId, actorId, key);
    return prior
      ? { status: "committed" as const, result: prior.result }
      : { status: "unknown" as const };
  });
}
