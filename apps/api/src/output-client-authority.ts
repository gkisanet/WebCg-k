import { type OutputClient, outputClientSchema } from "@webcg/contracts";
import type { PoolClient } from "pg";
import { sha256 } from "./asset-files";
import { ApiError } from "./errors";
import { currentWorkspaceAuthority } from "./workspaces";

/** Reusable only while this exact transaction still holds its workspace/member
 * locks. This is not a cross-request authorization cache. */
export type LockedOutputClientMember = {
  transaction: PoolClient;
  workspaceId: string;
  actorId: string;
  member: Awaited<ReturnType<typeof currentWorkspaceAuthority>>;
};

export type OutputClientRow = {
  workspace_id: string;
  id: string;
  owner_actor_id: string;
  authority_revision: string | number;
  token_hash: string;
  creation_hash: string;
  document: unknown;
  session_id: string | null;
};
export function checkedOutputClient(row: OutputClientRow): OutputClient {
  const parsed = outputClientSchema.safeParse(row.document);
  if (
    !parsed.success ||
    parsed.data.id !== row.id ||
    parsed.data.workspaceId !== row.workspace_id ||
    parsed.data.ownerActorId !== row.owner_actor_id ||
    (parsed.data.binding?.sessionId ?? null) !== row.session_id
  )
    throw new Error("output_client_integrity");
  return parsed.data;
}
/** Membership precedes client/session locks in every path, including renderer reports. */
export async function outputClientMember(
  client: PoolClient,
  workspaceId: string,
  actorId: string,
  locked?: LockedOutputClientMember,
) {
  if (
    locked &&
    (locked.transaction !== client ||
      locked.workspaceId !== workspaceId ||
      locked.actorId !== actorId)
  )
    throw new Error("output_client_authority_scope");
  const row = locked
    ? locked.member
    : await currentWorkspaceAuthority(client, { workspaceId, actorId });
  if (
    !row ||
    !["draft.read", "asset.use", "playout.rehearse"].every((cap) =>
      row.capabilities.includes(cap),
    )
  )
    throw new ApiError(403, "forbidden");
  return Number(row.authority_revision);
}
export async function authorizeOutputClientReference(
  client: PoolClient,
  ref: {
    workspaceId: string;
    clientId: string;
    revision: number;
    actorId: string;
    sessionId?: string;
  },
  locked?: LockedOutputClientMember,
) {
  const authority = await outputClientMember(
    client,
    ref.workspaceId,
    ref.actorId,
    locked,
  );
  const row = (
    await client.query<OutputClientRow>(
      "SELECT * FROM v2_authoring.output_clients WHERE workspace_id=$1 AND id=$2 FOR SHARE",
      [ref.workspaceId, ref.clientId],
    )
  ).rows[0];
  if (!row) throw new ApiError(401, "unauthenticated");
  const value = checkedOutputClient(row);
  if (
    row.owner_actor_id !== ref.actorId ||
    Number(row.authority_revision) !== authority ||
    value.revoked ||
    value.expiresAtMs <= Date.now() ||
    value.revision !== ref.revision ||
    (ref.sessionId !== undefined && value.binding?.sessionId !== ref.sessionId)
  )
    throw new ApiError(401, "unauthenticated");
  if (value.binding) {
    const binding = value.binding;
    const project = (
      await client.query<{ outlet: string }>(
        "SELECT document->>'outlet' AS outlet FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
        [ref.workspaceId, binding.projectId],
      )
    ).rows[0];
    if (
      !project ||
      project.outlet !== binding.outlet ||
      !value.outlets.includes(binding.outlet)
    )
      throw new ApiError(401, "unauthenticated");
  }
  return { row, client: value };
}

/** Used only by explicitly registered output-client routes. */
export async function authenticateOutputClient(
  client: PoolClient,
  token: string,
  lock: "SHARE" | "UPDATE" = "SHARE",
) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token))
    throw new ApiError(401, "unauthenticated");
  const hash = sha256(Buffer.from(token));
  const probe = (
    await client.query<OutputClientRow>(
      "SELECT * FROM v2_authoring.output_clients WHERE token_hash=$1",
      [hash],
    )
  ).rows[0];
  if (!probe) throw new ApiError(401, "unauthenticated");
  const scope = {
    workspaceId: probe.workspace_id,
    actorId: probe.owner_actor_id,
  };
  const authority = await outputClientMember(
    client,
    scope.workspaceId,
    scope.actorId,
  );
  const row = (
    await client.query<OutputClientRow>(
      `SELECT * FROM v2_authoring.output_clients WHERE workspace_id=$1 AND id=$2 FOR ${lock}`,
      [scope.workspaceId, probe.id],
    )
  ).rows[0];
  if (!row) throw new ApiError(401, "unauthenticated");
  const record = checkedOutputClient(row);
  if (
    row.token_hash !== hash ||
    record.revoked ||
    record.expiresAtMs <= Date.now() ||
    row.owner_actor_id !== scope.actorId ||
    Number(row.authority_revision) !== authority
  )
    throw new ApiError(401, "unauthenticated");
  return { row, client: record, scope };
}
