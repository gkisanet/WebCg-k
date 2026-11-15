import { z } from "zod";
import { capabilities, capabilitySchema, jobRoleSchema } from "./access";

const actorId = z.string().min(1).max(160);
/** A workspace-scoped display directory, never a cached authorization grant. */
export const workspaceMemberSchema = z.strictObject({
  actorId,
  label: z.string().min(1).max(160),
  jobRole: jobRoleSchema,
});
export type WorkspaceMember = z.infer<typeof workspaceMemberSchema>;
export const workspaceMemberDirectorySchema = z.strictObject({
  items: z.array(workspaceMemberSchema).max(100),
  nextCursor: actorId.nullable(),
});
export type WorkspaceMemberDirectory = z.infer<
  typeof workspaceMemberDirectorySchema
>;

export const managedMemberSchema = workspaceMemberSchema.extend({
  capabilities: z.array(capabilitySchema).max(capabilities.length),
  revision: z.number().int().nonnegative().max(2147483646),
  authorityRevision: z
    .number()
    .int()
    .nonnegative()
    .max(Number.MAX_SAFE_INTEGER),
  isOwner: z.boolean(),
});
export type ManagedMember = z.infer<typeof managedMemberSchema>;
export const managedMemberPageSchema = z.strictObject({
  items: z.array(managedMemberSchema).max(100),
  nextCursor: actorId.nullable(),
});
export const memberChangeSchema = z.strictObject({
  expectedRevision: z.number().int().nonnegative().max(2147483646),
  expectedAuthorityRevision: z
    .number()
    .int()
    .nonnegative()
    .max(Number.MAX_SAFE_INTEGER),
  jobRole: jobRoleSchema,
  capabilities: z
    .array(capabilitySchema)
    .max(capabilities.length)
    .refine((items) => new Set(items).size === items.length)
    .refine((items) => items.includes("draft.read")),
});
export const memberRevokeSchema = memberChangeSchema.pick({
  expectedRevision: true,
  expectedAuthorityRevision: true,
});
export const memberManagementResultSchema = z.strictObject({
  workspaceId: actorId,
  actorId,
  revision: z.number().int().positive().max(2147483647),
  revoked: z.boolean(),
});
export const memberManagementOperationSchema = z.union([
  z.strictObject({ status: z.literal("unknown") }),
  z.strictObject({
    status: z.literal("committed"),
    result: memberManagementResultSchema,
  }),
]);
