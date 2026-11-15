import {
  canonicalJson,
  onboardingActionSchema,
  onboardingResultSchemas,
} from "@webcg/contracts";
import type { Pool, PoolClient } from "pg";
import { transaction } from "./db";
import { ApiError } from "./errors";
import { authorize } from "./workspaces";
export async function onboardingOwner(
  client: PoolClient,
  actorId: string,
  workspaceId: string,
) {
  await authorize(client, { actorId, workspaceId }, []);
  const row = await client.query(
    "SELECT owner_actor_id FROM v2_authoring.workspaces WHERE id=$1 FOR SHARE",
    [workspaceId],
  );
  if (row.rows[0]?.owner_actor_id !== actorId)
    throw new ApiError(403, "forbidden");
}
export function checkOnboardingResult(
  value: unknown,
  workspaceId: string,
  action: string,
  actorId: string,
  targetId?: string,
) {
  const actionResult = onboardingActionSchema.safeParse(action);
  if (!actionResult.success) throw Error("onboarding_action_integrity");
  const parsed = onboardingResultSchemas[actionResult.data].safeParse(value);
  if (!parsed.success || parsed.data.workspaceId !== workspaceId)
    throw Error("onboarding_result_integrity");
  const target =
    "invitationId" in parsed.data ? parsed.data.invitationId : actorId;
  if (targetId !== undefined && targetId !== target)
    throw Error("onboarding_audit_target_integrity");
  return value as {
    workspaceId: string;
    invitationId?: string;
    expiresAt?: string;
  };
}
export type OnboardingOperationRow = {
  request_hash: string;
  workspace_id: string;
  action: string;
  result: unknown;
  mirror_action: string | null;
  mirror_hash: string | null;
  mirror_result: unknown;
  target_id: string | null;
  after_revision: string | number | null;
  changed_sections: string[] | null;
};
export async function onboardingOperation(
  client: PoolClient,
  actorId: string,
  key: string,
) {
  return (
    await client.query<OnboardingOperationRow>(
      `SELECT o.request_hash,o.workspace_id,o.action,o.result,m.action AS mirror_action,m.request_hash AS mirror_hash,m.result AS mirror_result,a.target_id,a.after_revision,a.changed_sections
 FROM v2_authoring.onboarding_operations o
 LEFT JOIN v2_authoring.operations m ON m.workspace_id=o.workspace_id AND m.actor_id=o.actor_id AND m.action=o.action AND m.key=o.key
 LEFT JOIN v2_authoring.audit a ON a.workspace_id=o.workspace_id AND a.actor_id=o.actor_id AND a.action=o.action AND a.key=o.key
 WHERE o.actor_id=$1 AND o.key=$2`,
      [actorId, key],
    )
  ).rows[0];
}
export function checkedOnboardingOperation(
  row: OnboardingOperationRow,
  actorId: string,
) {
  if (
    row.action !== row.mirror_action ||
    row.request_hash !== row.mirror_hash ||
    canonicalJson(row.result) !== canonicalJson(row.mirror_result) ||
    !row.target_id ||
    Number(row.after_revision) !== 1 ||
    row.changed_sections?.length !== 1 ||
    row.changed_sections[0] !== row.action
  )
    throw Error("onboarding_operation_integrity");
  return checkOnboardingResult(
    row.result,
    row.workspace_id,
    row.action,
    actorId,
    row.target_id,
  );
}
export async function authorizeOnboardingResult(
  client: PoolClient,
  actorId: string,
  workspaceId: string,
  action: string,
) {
  if (action === "workspace.invite" || action === "workspace.invite-revoke")
    await onboardingOwner(client, actorId, workspaceId);
  else await authorize(client, { actorId, workspaceId }, []);
}
export function readOnboardingOperation(
  pool: Pool,
  actorId: string,
  key: string,
  scope?: { workspaceId: string; action: string },
) {
  return transaction(pool, async (client) => {
    if (scope)
      await authorizeOnboardingResult(
        client,
        actorId,
        scope.workspaceId,
        scope.action,
      );
    const row = await onboardingOperation(client, actorId, key);
    if (
      !row ||
      (scope &&
        (row.workspace_id !== scope.workspaceId || row.action !== scope.action))
    )
      return { status: "unknown" as const };
    const result = checkedOnboardingOperation(row, actorId);
    if (!scope)
      await authorizeOnboardingResult(
        client,
        actorId,
        row.workspace_id,
        row.action,
      );
    return { status: "committed" as const, action: row.action, key, result };
  });
}
