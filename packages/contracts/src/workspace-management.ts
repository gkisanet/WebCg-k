import { z } from "zod";

const id = z.string().min(1).max(160);
export const workspaceManagementActionSchema = z.enum([
  "transfer",
  "close",
  "restore",
  "schedule-deletion",
  "purge",
]);
export const workspaceManagementRequestSchema = z.strictObject({
  expectedRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  confirmation: id,
  successorActorId: id.optional(),
  backupReference: z.string().trim().min(1).max(512).optional(),
});
export const workspaceManagementStatusSchema = z.strictObject({
  workspaceId: id,
  name: z.string(),
  ownerActorId: id,
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  state: z.enum(["active", "closed", "deletion_pending", "purged"]),
  closedAt: z.string().datetime().nullable(),
  purgeAfter: z.string().datetime().nullable(),
  purgedAt: z.string().datetime().nullable(),
  counts: z.record(z.string(), z.number().int().nonnegative()),
  successors: z.array(z.strictObject({ id, label: z.string() })),
  blockedReason: z.string().nullable(),
  backupReference: z.string().max(512).optional(),
});
export const workspaceManagementReceiptSchema = z.union([
  z.strictObject({ status: z.literal("unknown") }),
  z.strictObject({
    status: z.literal("committed"),
    result: workspaceManagementStatusSchema,
  }),
]);
export const accountOffboardingPlanSchema = z.strictObject({
  actorId: id,
  ownedWorkspaces: z.array(z.strictObject({ id, name: z.string() })),
  memberships: z.array(z.strictObject({ id, name: z.string() })),
});
export type WorkspaceManagementStatus = z.infer<
  typeof workspaceManagementStatusSchema
>;
