import { z } from "zod";
import {
  automationApiSchemas,
  automationOperationKeySchema,
} from "./automation-api";
import { memberPageQuerySchema } from "./context-project-api";
import {
  changeJobSchema,
  createInvitationSchema,
  createWorkspaceSchema,
  inviteAccessSchema,
  joinWorkspaceSchema,
} from "./onboarding";
import type { ProductionApiOperation } from "./production-api";
import {
  managedMemberPageSchema,
  memberChangeSchema,
  memberManagementOperationSchema,
  memberManagementResultSchema,
  memberRevokeSchema,
} from "./workspace-members";

const id = z.string().min(1).max(160);
export const onboardingActionSchema = z.enum([
  "workspace.create",
  "workspace.join",
  "workspace.invite",
  "workspace.invite-revoke",
  "membership.job",
]);
export const onboardingResultSchema = z.strictObject({ workspaceId: id });
export const invitationCreatedSchema = onboardingResultSchema.extend({
  invitationId: z.uuid(),
  expiresAt: z.iso.datetime(),
});
export const invitationRevokedSchema = onboardingResultSchema.extend({
  invitationId: z.uuid(),
});
export const onboardingResultSchemas = {
  "workspace.create": onboardingResultSchema,
  "workspace.join": onboardingResultSchema,
  "workspace.invite": invitationCreatedSchema,
  "workspace.invite-revoke": invitationRevokedSchema,
  "membership.job": onboardingResultSchema,
};
export const onboardingOperationSchema = z.union([
  z.strictObject({ status: z.literal("unknown") }),
  ...Object.entries(onboardingResultSchemas).map(([action, result]) =>
    z.strictObject({
      status: z.literal("committed"),
      action: z.literal(action),
      key: automationOperationKeySchema,
      result,
    }),
  ),
]);
export const invitationPageSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id: z.uuid(),
        access: inviteAccessSchema,
        expiresAt: z.iso.datetime(),
      }),
    )
    .max(100),
});
export const onboardingApiSchemas = {
  CreateWorkspace: createWorkspaceSchema,
  Join: joinWorkspaceSchema,
  CreateInvitation: createInvitationSchema,
  Revoke: z.strictObject({}),
  ChangeJob: changeJobSchema,
  Workspace: onboardingResultSchema,
  Invitation: invitationCreatedSchema,
  Revoked: invitationRevokedSchema,
  Invitations: invitationPageSchema,
  Receipt: onboardingOperationSchema,
  ManagedMembers: managedMemberPageSchema,
  ChangeMember: memberChangeSchema,
  RevokeMember: memberRevokeSchema,
  MemberResult: memberManagementResultSchema,
  MemberOperation: memberManagementOperationSchema,
  ApiError: automationApiSchemas.ApiError,
};
export type OnboardingSchemaName = keyof typeof onboardingApiSchemas;
export type OnboardingApiOperation = Omit<
  ProductionApiOperation,
  "body" | "response"
> & { body?: OnboardingSchemaName; response: OnboardingSchemaName };
const retry =
  "Retain original actor/key/action/target/body. GET /onboarding-operations/{key} recovers results even when the workspace ID was lost. Retry the identical request; current membership or ownership is checked again. Historical results never restore membership or authority.";
const owner =
  "Current workspace owner and membership; job title is not management authority.";
export const onboardingApiOperations: readonly OnboardingApiOperation[] = [
  {
    operationId: "listManagedMembers",
    method: "GET",
    path: "/workspaces/{workspaceId}/member-management",
    response: "ManagedMembers",
    query: memberPageQuerySchema,
    summary: "List members and their explicit permissions",
    authority: owner,
    recovery:
      "Cursor by actor ID; current stored capabilities and both revisions, including members without draft.read. Derived job qualification is separate.",
  },
  {
    operationId: "changeWorkspaceMember",
    method: "POST",
    path: "/workspaces/{workspaceId}/member-management/{actorId}",
    body: "ChangeMember",
    response: "MemberResult",
    summary: "Change a member job and explicit permissions",
    authority: owner,
    recovery:
      "Protect the owner; compare job and authority revisions. GET member-management/operations/{key} or operations/membership.manage/{key} before identical retry. A stale update returns 409.",
    idempotencyKey: true,
  },
  {
    operationId: "revokeWorkspaceMember",
    method: "POST",
    path: "/workspaces/{workspaceId}/member-management/{actorId}/revoke",
    body: "RevokeMember",
    response: "MemberResult",
    summary: "Revoke member access and preserve resources",
    authority: owner,
    recovery:
      "Same membership.manage key namespace as permission edits. Owner cannot be removed. Rejoining requires a new invitation and advances authority epochs.",
    idempotencyKey: true,
  },
  {
    operationId: "getMemberManagementOperation",
    method: "GET",
    path: "/workspaces/{workspaceId}/member-management/operations/{key}",
    parameters: { key: automationOperationKeySchema },
    response: "MemberOperation",
    summary: "Recover an own membership management result",
    authority: owner,
    recovery:
      "unknown includes uncommitted requests. Current ownership and membership are required for every lookup. Historical results never restore access.",
  },
  {
    operationId: "createWorkspace",
    method: "POST",
    path: "/workspaces",
    body: "CreateWorkspace",
    response: "Workspace",
    summary: "Create an independent owned workspace",
    authority:
      "Authenticated user. Creator receives authoring capabilities; no live output lease is created.",
    recovery: retry,
    idempotencyKey: true,
  },
  {
    operationId: "joinWorkspace",
    method: "POST",
    path: "/workspace-joins",
    body: "Join",
    response: "Workspace",
    summary: "Consume one invitation and join its workspace",
    authority:
      "Authenticated user; unused/unexpired/unrevoked invitation and current owner membership required. Existing members cannot elevate grants by joining again.",
    recovery: retry,
    idempotencyKey: true,
  },
  {
    operationId: "createWorkspaceInvitation",
    method: "POST",
    path: "/workspaces/{workspaceId}/invitations",
    body: "CreateInvitation",
    response: "Invitation",
    summary: "Issue a single-use workspace invitation",
    authority: owner,
    recovery:
      retry +
      " The client-generated code is never recoverable from the server; retain it securely while the request is uncertain.",
    idempotencyKey: true,
  },
  {
    operationId: "listWorkspaceInvitations",
    method: "GET",
    path: "/workspaces/{workspaceId}/invitations",
    response: "Invitations",
    summary: "List up to 100 currently usable invitations",
    authority: owner,
    recovery:
      "Newest first, no cursor; codes and code hashes are not returned. Listing does not prolong expiry.",
  },
  {
    operationId: "revokeWorkspaceInvitation",
    method: "POST",
    path: "/workspaces/{workspaceId}/invitations/{invitationId}/revoke",
    parameters: { invitationId: z.uuid() },
    body: "Revoke",
    response: "Revoked",
    summary: "Revoke a workspace invitation",
    authority: owner,
    recovery:
      retry +
      " Revocation prevents future admission; it does not remove an existing member.",
    idempotencyKey: true,
  },
  {
    operationId: "changeMyJob",
    method: "POST",
    path: "/workspaces/{workspaceId}/my-job",
    body: "ChangeJob",
    response: "Workspace",
    summary: "Change own job label using its revision",
    authority:
      "Current membership. Job role changes do not change capabilities or ownership.",
    recovery:
      retry +
      " Refresh /session for the new jobRevision; receipt workspaceId is not a revision acknowledgement.",
    idempotencyKey: true,
  },
  {
    operationId: "getOnboardingOperation",
    method: "GET",
    path: "/onboarding-operations/{key}",
    parameters: { key: automationOperationKeySchema },
    response: "Receipt",
    summary: "Recover an own onboarding operation by key",
    authority:
      "Authenticated actor; committed results additionally require current membership, and invitation management results require current ownership.",
    recovery:
      "unknown includes not-yet-committed operations. Global actor/key namespace spans all five onboarding write actions; receipt contains no invitation code/hash.",
  },
].map(
  (op) =>
    ({
      ...op,
      status: 200 as const,
      bodyLimit: 2 * 1024 * 1024,
    }) as OnboardingApiOperation,
);
