import { randomUUID } from "node:crypto";
import {
  type OperationPreparation,
  operationPreparationActionSchema,
  operationPreparationSchema,
} from "@webcg/contracts";
import type { Pool, PoolClient } from "pg";
import { transaction } from "./db";
import { ApiError } from "./errors";
import { authorize, type WorkspaceScope } from "./workspaces";

export const PREPARATION_LIMITS = {
  active: 32,
  actorActive: 2,
  retained: 1024,
  leaseSeconds: 30,
  attemptSeconds: 300,
  attempts: 3,
  ttlSeconds: 1800,
} as const;
export type PreparationIdentity = {
  workspaceId: string;
  action: string;
  key: string;
  id: string;
};
export type PreparationRow = {
  workspace_id: string;
  actor_id: string;
  id: string;
  action: string;
  key: string;
  status: OperationPreparation["status"];
  attempts: number;
  validated_items: number;
  attempt: string | null;
  manifest: unknown;
  error: OperationPreparation["error"];
  expires_at: Date;
};
const own = "workspace_id=$1 AND actor_id=$2 AND id=$3";
export const preparationView = (row: PreparationRow) =>
  operationPreparationSchema.parse({
    workspaceId: row.workspace_id,
    action: row.action,
    key: row.key,
    id: row.id,
    status: row.status,
    attempts: row.attempts,
    validatedItems: row.validated_items,
    expiresAt: row.expires_at.toISOString(),
    manifest: row.manifest,
    error: row.error,
  });

/** Persistent preparation metadata only; no HTTP request builds a receipt here. */
export class OperationResultPreparations {
  constructor(readonly pool: Pool) {}
  private async authorized(
    client: PoolClient,
    scope: WorkspaceScope,
    identity: PreparationIdentity,
  ) {
    if (
      scope.workspaceId !== identity.workspaceId ||
      !operationPreparationActionSchema.safeParse(identity.action).success
    )
      throw new ApiError(400, "invalid_request");
    await authorize(client, scope, ["draft.read", "cuesheet.edit"]);
  }
  private async read(
    client: PoolClient,
    scope: WorkspaceScope,
    identity: PreparationIdentity,
  ) {
    const args = [scope.workspaceId, scope.actorId, identity.id];
    let row = (
      await client.query<PreparationRow>(
        `SELECT * FROM v2_authoring.operation_result_preparations WHERE ${own}`,
        args,
      )
    ).rows[0];
    if (!row) throw new ApiError(404, "not_found");
    if (row.action !== identity.action || row.key !== identity.key)
      throw new ApiError(409, "idempotency_conflict");
    // Source/audit triggers invalidate jobs; eviction or TTL of either cache also
    // makes a ready job stale. Never rebuild from a status request.
    row = (
      await client.query<PreparationRow>(
        `UPDATE v2_authoring.operation_result_preparations p SET
      status=CASE WHEN expires_at<=clock_timestamp() THEN 'expired'
        WHEN status='ready' AND NOT EXISTS(SELECT 1 FROM v2_authoring.operation_result_cache c WHERE c.workspace_id=$1 AND c.actor_id=$2 AND c.action=$4 AND c.key=$5 AND c.expires_at>clock_timestamp() AND c.sha256=p.manifest->>'sha256' AND c.byte_length=(p.manifest->>'byteLength')::bigint)
          AND NOT EXISTS(SELECT 1 FROM v2_authoring.operation_result_indexes c WHERE c.workspace_id=$1 AND c.actor_id=$2 AND c.action=$4 AND c.key=$5 AND c.expires_at>clock_timestamp() AND c.sha256=p.manifest->>'sha256' AND c.byte_length=(p.manifest->>'byteLength')::bigint) THEN 'stale' ELSE status END
      WHERE ${own} RETURNING *`,
        [...args, identity.action, identity.key],
      )
    ).rows[0];
    if (!row) throw new ApiError(404, "not_found");
    if (row.status !== "ready") row.manifest = null;
    const view = preparationView(row);
    if (
      view.status === "ready" &&
      (view.manifest?.status !== "committed" ||
        view.manifest.action !== identity.action ||
        view.manifest.key !== identity.key ||
        view.manifest.workspaceId !== scope.workspaceId)
    )
      throw Error("preparation_integrity");
    return view;
  }
  get(scope: WorkspaceScope, identity: PreparationIdentity) {
    return transaction(this.pool, async (client) => {
      await this.authorized(client, scope, identity);
      return this.read(client, scope, identity);
    });
  }
  start(scope: WorkspaceScope, identity: PreparationIdentity) {
    return transaction(this.pool, async (client) => {
      await this.authorized(client, scope, identity);
      // Lock source before admission/job rows, matching source invalidation triggers.
      const sourceArgs = [
        scope.workspaceId,
        scope.actorId,
        identity.action,
        identity.key,
      ];
      const source = await client.query(
        "SELECT 1 FROM v2_authoring.operations WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4 FOR SHARE",
        sourceArgs,
      );
      const audit = await client.query(
        "SELECT 1 FROM v2_authoring.audit WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4 FOR SHARE",
        sourceArgs,
      );
      if (!source.rowCount || !audit.rowCount)
        throw new ApiError(404, "not_found");
      await client.query("SELECT pg_advisory_xact_lock(20261017,58)");
      const existing = await client.query(
        `SELECT 1 FROM v2_authoring.operation_result_preparations WHERE ${own}`,
        [scope.workspaceId, scope.actorId, identity.id],
      );
      if (existing.rowCount) return this.read(client, scope, identity);
      await client.query(
        "DELETE FROM v2_authoring.operation_result_preparations WHERE expires_at<=clock_timestamp() AND (status<>'working' OR lease_until<=clock_timestamp())",
      );
      const counts = (
        await client.query(
          `SELECT count(*)::int AS retained,
        count(*) FILTER(WHERE status IN ('queued','working'))::int AS active,
        count(*) FILTER(WHERE status IN ('queued','working') AND actor_id=$1)::int AS actor
        FROM v2_authoring.operation_result_preparations`,
          [scope.actorId],
        )
      ).rows[0];
      if (
        counts.retained >= PREPARATION_LIMITS.retained ||
        counts.active >= PREPARATION_LIMITS.active ||
        counts.actor >= PREPARATION_LIMITS.actorActive
      )
        throw new ApiError(503, "workload_unavailable");
      const busy = await client.query(
        "SELECT 1 FROM v2_authoring.operation_result_preparations WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4 AND status IN ('queued','working')",
        sourceArgs,
      );
      if (busy.rowCount) throw new ApiError(409, "operation_preparation_busy");
      await client.query(
        "INSERT INTO v2_authoring.operation_result_preparations(workspace_id,actor_id,id,action,key,status) VALUES($1,$2,$3,$4,$5,'queued')",
        [
          scope.workspaceId,
          scope.actorId,
          identity.id,
          identity.action,
          identity.key,
        ],
      );
      return this.read(client, scope, identity);
    });
  }
  cancel(scope: WorkspaceScope, identity: PreparationIdentity) {
    return transaction(this.pool, async (client) => {
      await this.authorized(client, scope, identity);
      await this.read(client, scope, identity);
      await client.query(
        `UPDATE v2_authoring.operation_result_preparations SET status='cancelled',attempt=NULL,lease_until=NULL,manifest=NULL WHERE ${own} AND status IN ('queued','working')`,
        [scope.workspaceId, scope.actorId, identity.id],
      );
      return this.read(client, scope, identity);
    });
  }
  claim() {
    return transaction(this.pool, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(20261017,58)");
      await client.query(
        "UPDATE v2_authoring.operation_result_preparations SET status='expired',attempt=NULL,lease_until=NULL,manifest=NULL WHERE status IN ('queued','working') AND expires_at<=clock_timestamp()",
      );
      await client.query(
        "UPDATE v2_authoring.operation_result_preparations SET status='failed',error='attempts_exhausted',attempt=NULL,lease_until=NULL WHERE status='working' AND lease_until<=clock_timestamp() AND attempts>=3",
      );
      const running = await client.query(
        "SELECT 1 FROM v2_authoring.operation_result_preparations WHERE status='working' AND lease_until>clock_timestamp() LIMIT 1",
      );
      if (running.rowCount) return null;
      const row = (
        await client.query<PreparationRow>(
          "SELECT * FROM v2_authoring.operation_result_preparations WHERE (status='queued' OR (status='working' AND lease_until<=clock_timestamp())) AND attempts<3 AND expires_at>clock_timestamp() ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1",
        )
      ).rows[0];
      if (!row) return null;
      return (
        (
          await client.query<PreparationRow>(
            `UPDATE v2_authoring.operation_result_preparations SET status='working',attempt=$4,attempts=attempts+1,validated_items=0,lease_until=clock_timestamp()+interval '30 seconds',deadline=LEAST(expires_at,clock_timestamp()+interval '5 minutes') WHERE ${own} RETURNING *`,
            [row.workspace_id, row.actor_id, row.id, randomUUID()],
          )
        ).rows[0] ?? null
      );
    });
  }
  async renew(row: PreparationRow, validatedItems?: number) {
    const changed = await this.pool.query(
      `UPDATE v2_authoring.operation_result_preparations SET lease_until=LEAST(deadline,clock_timestamp()+interval '30 seconds'),validated_items=COALESCE($5,validated_items) WHERE ${own} AND attempt=$4 AND status='working' AND lease_until>clock_timestamp() AND deadline>clock_timestamp() AND expires_at>clock_timestamp()`,
      [
        row.workspace_id,
        row.actor_id,
        row.id,
        row.attempt,
        validatedItems ?? null,
      ],
    );
    if (changed.rowCount !== 1) throw Error("preparation_fenced");
  }
  async finish(
    row: PreparationRow,
    manifest: OperationPreparation["manifest"],
    error: OperationPreparation["error"] = null,
  ) {
    return (
      (
        await this.pool.query(
          `UPDATE v2_authoring.operation_result_preparations SET status=$5,manifest=$6,error=$7,attempt=NULL,lease_until=NULL WHERE ${own} AND attempt=$4 AND status='working' AND lease_until>clock_timestamp() AND deadline>clock_timestamp() AND expires_at>clock_timestamp()`,
          [
            row.workspace_id,
            row.actor_id,
            row.id,
            row.attempt,
            error ? "failed" : "ready",
            manifest,
            error,
          ],
        )
      ).rowCount === 1
    );
  }
}
