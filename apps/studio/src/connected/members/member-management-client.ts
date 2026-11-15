import {
  createInvitationSchema,
  invitationCreatedSchema,
  invitationRevokedSchema,
  memberChangeSchema,
  memberManagementOperationSchema,
  memberManagementResultSchema,
  memberRevokeSchema,
  onboardingOperationSchema,
} from "@webcg/contracts";
import { accountRequest } from "../../services/account";
import type { GraphicApi } from "../../services/api";

export type MemberCommand =
  | {
      kind: "save";
      actorId: string;
      body: ReturnType<typeof memberChangeSchema.parse>;
    }
  | {
      kind: "revoke";
      actorId: string;
      body: ReturnType<typeof memberRevokeSchema.parse>;
    }
  | { kind: "invite"; body: ReturnType<typeof createInvitationSchema.parse> }
  | { kind: "cancel"; invitationId: string; body: Record<string, never> };
export type PendingMemberCommand = { key: string; command: MemberCommand };

export function restoreMemberCommand(
  raw: string | null,
): PendingMemberCommand | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if (typeof value.key !== "string" || !/^[a-f0-9-]{36}$/.test(value.key))
      return null;
    const c = value.command;
    if (c.kind === "invite")
      return {
        key: value.key,
        command: { kind: "invite", body: createInvitationSchema.parse(c.body) },
      };
    if (c.kind === "cancel" && /^[a-f0-9-]{36}$/.test(c.invitationId))
      return {
        key: value.key,
        command: { kind: "cancel", invitationId: c.invitationId, body: {} },
      };
    if (
      (c.kind === "save" || c.kind === "revoke") &&
      typeof c.actorId === "string" &&
      c.actorId.length > 0 &&
      c.actorId.length <= 160
    )
      return {
        key: value.key,
        command:
          c.kind === "save"
            ? {
                kind: "save",
                actorId: c.actorId,
                body: memberChangeSchema.parse(c.body),
              }
            : {
                kind: "revoke",
                actorId: c.actorId,
                body: memberRevokeSchema.parse(c.body),
              },
      };
  } catch {
    /* Invalid browser state is never executed. */
  }
  return null;
}

export async function sendMemberCommand(
  api: GraphicApi,
  pending: PendingMemberCommand,
) {
  const { command: c, key } = pending;
  const path =
    c.kind === "invite"
      ? "/invitations"
      : c.kind === "cancel"
        ? `/invitations/${encodeURIComponent(c.invitationId)}/revoke`
        : `/member-management/${encodeURIComponent(c.actorId)}${c.kind === "revoke" ? "/revoke" : ""}`;
  const result = await accountRequest(
    api.session,
    api.owner,
    `/workspaces/${encodeURIComponent(api.workspace)}${path}`,
    c.body,
    key,
  );
  return checkedResult(api, c, result);
}

function checkedResult(
  api: GraphicApi,
  command: MemberCommand,
  value: unknown,
) {
  const result =
    command.kind === "invite"
      ? invitationCreatedSchema.parse(value)
      : command.kind === "cancel"
        ? invitationRevokedSchema.parse(value)
        : memberManagementResultSchema.parse(value);
  if (
    result.workspaceId !== api.workspace ||
    ("actorId" in result &&
      (result.actorId !== (command as { actorId: string }).actorId ||
        result.revoked !== (command.kind === "revoke"))) ||
    (command.kind === "cancel" &&
      "invitationId" in result &&
      result.invitationId !== command.invitationId)
  )
    throw Error("member_result_scope");
  return result;
}

export async function recoverMemberCommand(
  api: GraphicApi,
  pending: PendingMemberCommand,
) {
  const member =
    pending.command.kind === "save" || pending.command.kind === "revoke";
  const value = await accountRequest(
    api.session,
    api.owner,
    member
      ? `/workspaces/${encodeURIComponent(api.workspace)}/member-management/operations/${pending.key}`
      : `/onboarding-operations/${pending.key}`,
  );
  const operation = member
    ? memberManagementOperationSchema.parse(value)
    : onboardingOperationSchema.parse(value);
  if (operation.status === "unknown") return null;
  if (
    "action" in operation &&
    operation.action !==
      (pending.command.kind === "invite"
        ? "workspace.invite"
        : "workspace.invite-revoke")
  )
    throw Error("member_result_action");
  return checkedResult(api, pending.command, operation.result);
}

export function invitationCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
