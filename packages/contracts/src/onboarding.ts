import { z } from "zod";
import { jobRoleSchema } from "./access";

const name = z.string().trim().min(1).max(80);
export const createWorkspaceSchema = z.strictObject({
  name,
  outlet: name,
  jobRole: jobRoleSchema,
});
export const inviteCodeSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const inviteAccessSchema = z.enum(["viewer", "contributor"]);
export const createInvitationSchema = z.strictObject({
  code: inviteCodeSchema,
  access: inviteAccessSchema,
});
export const joinWorkspaceSchema = z.strictObject({
  code: inviteCodeSchema,
  jobRole: jobRoleSchema,
});
export const changeJobSchema = z.strictObject({
  jobRole: jobRoleSchema,
  expectedRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
export type OnboardingReceipt = {
  workspaceId: string;
  invitationId?: string;
  expiresAt?: string;
};
