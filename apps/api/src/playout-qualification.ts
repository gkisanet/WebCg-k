import { createHash } from "node:crypto";
import {
  canonicalJson,
  changeRehearsalQualificationSchema,
  type RehearsalOperatorDirectory,
  type RehearsalQualificationReceipt,
  rehearsalOperatorDirectorySchema,
  rehearsalOperatorQuerySchema,
  rehearsalQualificationReceiptSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { checkManagementRevision } from "./management-operations";
import { playoutEligibilitySql } from "./playout-eligibility";
import { authorize, type WorkspaceScope } from "./workspaces";

export const playoutQualificationAction = "membership.rehearsal";

type AuthorityMember = {
  actor_id: string;
  capabilities: string[];
  authority_revision: string;
};

/** Additional grants for other jobs; designers and operators qualify automatically. */
export class PlayoutQualificationStore {
  constructor(private readonly pool: Pool) {}

  private async ownerWorkspace(client: PoolClient, scope: WorkspaceScope) {
    const owner = await client.query(
      `SELECT id FROM v2_authoring.workspaces
       WHERE id=$1 AND owner_actor_id=$2 AND lifecycle_state='active' FOR SHARE`,
      [scope.workspaceId, scope.actorId],
    );
    if (!owner.rowCount) throw new ApiError(403, "forbidden");
  }

  private async members(
    client: PoolClient,
    scope: WorkspaceScope,
    actorId: string,
    mode: "UPDATE" | "SHARE",
  ): Promise<AuthorityMember> {
    // Lock the owner and target together in one stable order. Acquiring SHARE
    // on the owner before upgrading a self-grant to UPDATE can deadlock.
    const members = await client.query<AuthorityMember>(
      `SELECT actor_id,capabilities,authority_revision::text
       FROM v2_authoring.memberships
       WHERE workspace_id=$1 AND actor_id=ANY($2::text[]) AND revoked_at IS NULL
       ORDER BY actor_id COLLATE "C" FOR ${mode}`,
      [scope.workspaceId, [...new Set([scope.actorId, actorId])]],
    );
    const owner = members.rows.find((row) => row.actor_id === scope.actorId);
    if (!owner?.capabilities.includes("draft.read"))
      throw new ApiError(403, "forbidden");
    const target = members.rows.find((row) => row.actor_id === actorId);
    if (!target) throw new ApiError(404, "not_found");
    if (!target.capabilities.includes("draft.read"))
      throw new ApiError(403, "forbidden");
    return target;
  }

  private checkedResult(
    value: unknown,
    scope: WorkspaceScope,
    actorId?: string,
    revision?: number,
  ): RehearsalQualificationReceipt {
    const parsed = rehearsalQualificationReceiptSchema.safeParse(value);
    if (
      !parsed.success ||
      parsed.data.qualification.workspaceId !== scope.workspaceId ||
      (actorId !== undefined &&
        parsed.data.qualification.actorId !== actorId) ||
      (revision !== undefined &&
        parsed.data.qualification.authorityRevision !== revision)
    )
      throw new Error("rehearsal_qualification_receipt_integrity");
    return parsed.data;
  }

  list(
    scope: WorkspaceScope,
    value: unknown,
  ): Promise<RehearsalOperatorDirectory> {
    const query = rehearsalOperatorQuerySchema.parse(value);
    return transaction(this.pool, async (client) => {
      await this.ownerWorkspace(client, scope);
      await authorize(client, scope, ["draft.read"]);
      // Directory is display state only. Execution always rechecks current
      // membership/capability, independently of this page or occupation.
      const rows = await client.query<{
        actorId: string;
        label: string;
        jobRole: string;
        allowed: boolean;
        authorityRevision: string;
      }>(
        `SELECT actor_id AS "actorId",COALESCE(actor_label,actor_id) AS label,
         job_role AS "jobRole",${playoutEligibilitySql()} AS allowed,
         authority_revision::text AS "authorityRevision"
         FROM v2_authoring.memberships
         WHERE workspace_id=$1 AND 'draft.read'=ANY(capabilities)
         AND ($2::text IS NULL OR actor_id COLLATE "C">$2)
         ORDER BY actor_id COLLATE "C" LIMIT $3`,
        [scope.workspaceId, query.after ?? null, query.limit + 1],
      );
      const items = rows.rows.slice(0, query.limit).map((row) => ({
        ...row,
        authorityRevision: Number(row.authorityRevision),
      }));
      const result = rehearsalOperatorDirectorySchema.safeParse({
        items,
        nextCursor:
          rows.rows.length > query.limit
            ? (items.at(-1)?.actorId ?? null)
            : null,
      });
      if (!result.success)
        throw Error("rehearsal_operator_directory_integrity");
      return result.data;
    });
  }

  set(
    scope: WorkspaceScope,
    actorId: string,
    key: string,
    value: unknown,
  ): Promise<RehearsalQualificationReceipt> {
    resourceId.parse(actorId);
    operationKey.parse(key);
    const body = changeRehearsalQualificationSchema.parse(value);
    const identity = [
      scope.workspaceId,
      scope.actorId,
      playoutQualificationAction,
      key,
    ];
    const hash = createHash("sha256")
      .update(canonicalJson({ actorId, body }))
      .digest("hex");
    return transaction(this.pool, async (client) => {
      await this.ownerWorkspace(client, scope);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [canonicalJson(identity)],
      );
      const target = await this.members(client, scope, actorId, "UPDATE");
      const prior = await client.query<{
        request_hash: string;
        result: unknown;
        target_id: string;
        after_revision: number;
      }>(
        `SELECT o.request_hash,o.result,a.target_id,a.after_revision::float8 AS after_revision FROM v2_authoring.operations o LEFT JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key)
         WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action=$3 AND o.key=$4`,
        identity,
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        if (
          prior.rows[0].target_id !== actorId ||
          prior.rows[0].after_revision !== body.expectedRevision + 1
        )
          throw Error("rehearsal_qualification_audit");
        const result = this.checkedResult(
          prior.rows[0].result,
          scope,
          actorId,
          prior.rows[0].after_revision,
        );
        if (result.qualification.allowed !== body.allowed)
          throw Error("rehearsal_qualification_result");
        return result;
      }
      const beforeRevision = Number(target.authority_revision);
      checkManagementRevision(beforeRevision, body.expectedRevision);
      const afterRevision = beforeRevision + 1;
      await client.query(
        `UPDATE v2_authoring.memberships
         SET capabilities=CASE WHEN $3 THEN array_append(array_remove(capabilities,'playout.rehearse'),'playout.rehearse')
           ELSE array_remove(capabilities,'playout.rehearse') END,
         authority_revision=$4
         WHERE workspace_id=$1 AND actor_id=$2`,
        [scope.workspaceId, actorId, body.allowed, afterRevision],
      );
      const result = rehearsalQualificationReceiptSchema.parse({
        qualification: {
          workspaceId: scope.workspaceId,
          actorId,
          allowed: body.allowed,
          authorityRevision: afterRevision,
        },
      });
      await client.query(
        `INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result)
         VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
        [...identity, hash, JSON.stringify(result)],
      );
      await client.query(
        `INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          ...identity,
          actorId,
          beforeRevision,
          afterRevision,
          ["capabilities.playout.rehearse"],
        ],
      );
      return result;
    });
  }

  operation(
    scope: WorkspaceScope,
    action: typeof playoutQualificationAction,
    key: string,
  ) {
    if (action !== playoutQualificationAction)
      throw new ApiError(400, "invalid_request");
    operationKey.parse(key);
    return transaction(this.pool, async (client) => {
      await this.ownerWorkspace(client, scope);
      const prior = await client.query<{
        result: unknown;
        target_id: string;
        after_revision: number;
      }>(
        `SELECT o.result,a.target_id,a.after_revision::float8 AS after_revision FROM v2_authoring.operations o LEFT JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key)
         WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action=$3 AND o.key=$4`,
        [scope.workspaceId, scope.actorId, action, key],
      );
      if (!prior.rows[0]) {
        await authorize(client, scope, ["draft.read"]);
        return { status: "unknown" as const };
      }
      if (
        !prior.rows[0].target_id ||
        !Number.isSafeInteger(prior.rows[0].after_revision)
      )
        throw Error("rehearsal_qualification_audit");
      const result = this.checkedResult(
        prior.rows[0].result,
        scope,
        prior.rows[0].target_id,
        prior.rows[0].after_revision,
      );
      await this.members(client, scope, result.qualification.actorId, "SHARE");
      return { status: "committed" as const, action, key, result };
    });
  }
}

export function registerPlayoutQualificationRoutes(
  app: FastifyInstance,
  pool: Pool,
) {
  const store = new PlayoutQualificationStore(pool);
  const base = "/api/v2/workspaces/:workspaceId/rehearsal-operators";
  const params = z.strictObject({ workspaceId: resourceId });
  app.get(base, (request) => {
    const { workspaceId } = params.parse(request.params);
    return store.list({ workspaceId, actorId: request.actorId }, request.query);
  });
  app.put(`${base}/:actorId`, (request) => {
    const { workspaceId, actorId } = params
      .extend({ actorId: resourceId })
      .parse(request.params);
    return store.set(
      { workspaceId, actorId: request.actorId },
      actorId,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  return store;
}
