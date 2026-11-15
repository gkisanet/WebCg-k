import { canonicalJson } from "@webcg/contracts";
import type { PoolClient } from "pg";
import { ApiError } from "./errors";

export async function assertAccountActive(client: PoolClient, actorId: string) {
  await client.query(
    "SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))",
    [canonicalJson(["account-offboarding", actorId])],
  );
  if (
    (
      await client.query(
        "SELECT 1 FROM v2_authoring.account_suspensions WHERE actor_id=$1",
        [actorId],
      )
    ).rowCount
  )
    throw new ApiError(403, "forbidden");
}

/** Membership locks precede these session locks, matching the playout writers. */
export async function assertNoActivePlayout(
  client: PoolClient,
  workspaceId: string,
  actorId: string | null = null,
) {
  const sessions = await client.query<{
    document: {
      lease?: { expiresAtMs?: number };
      desired?: { snapshot?: { paintOrder?: string[] } };
      observed?: { snapshot?: { paintOrder?: string[] } };
      pendingCommandId?: string | null;
      reconciliationRequired?: boolean;
    };
  }>(
    `SELECT s.document FROM v2_authoring.playout_sessions s WHERE s.workspace_id=$1 AND NOT s.retired
     AND ($2::text IS NULL OR s.document#>>'{lease,holder,actorId}'=$2 OR EXISTS(
       SELECT 1 FROM v2_authoring.playout_renderer_credentials c WHERE c.workspace_id=s.workspace_id AND c.session_id=s.id AND c.issuer_actor_id=$2 AND NOT c.revoked)) FOR SHARE OF s`,
    [workspaceId, actorId],
  );
  if (
    sessions.rows.some(
      ({ document: s }) =>
        (s.lease?.expiresAtMs ?? 0) > Date.now() ||
        s.desired?.snapshot?.paintOrder?.length ||
        s.observed?.snapshot?.paintOrder?.length ||
        s.pendingCommandId ||
        s.reconciliationRequired,
    )
  )
    throw new ApiError(409, "resource_in_use");
}

export async function revokeMembership(
  client: PoolClient,
  workspaceId: string,
  actorId: string,
) {
  await assertNoActivePlayout(client, workspaceId, actorId);
  await client.query(
    `INSERT INTO v2_authoring.membership_revocations(workspace_id,actor_id,job_revision,authority_revision)
    SELECT workspace_id,actor_id,job_revision+1,authority_revision+1 FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2
    ON CONFLICT(workspace_id,actor_id) DO UPDATE SET job_revision=EXCLUDED.job_revision,authority_revision=EXCLUDED.authority_revision`,
    [workspaceId, actorId],
  );
  await client.query(
    "UPDATE v2_authoring.memberships SET revoked_at=now(),capabilities='{}',job_role='other',job_revision=job_revision+1,authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id=$2 AND revoked_at IS NULL",
    [workspaceId, actorId],
  );
  await client.query(
    "UPDATE v2_authoring.output_clients SET document=document || jsonb_build_object('revoked',true,'revision',(document->>'revision')::bigint+1) WHERE workspace_id=$1 AND owner_actor_id=$2 AND document->>'revoked'='false'",
    [workspaceId, actorId],
  );
  await client.query(
    "UPDATE v2_authoring.playout_renderer_credentials SET revoked=true WHERE workspace_id=$1 AND issuer_actor_id=$2",
    [workspaceId, actorId],
  );
}
