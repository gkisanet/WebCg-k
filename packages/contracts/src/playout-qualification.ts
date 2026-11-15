import { z } from "zod";
import { jobRoleSchema } from "./access";
import { id, revision } from "./values";

/** Effective web output eligibility: current designer/operator job or an additional grant. */
export const rehearsalOperatorSchema = z.strictObject({
  actorId: id,
  label: z.string().min(1).max(160),
  jobRole: jobRoleSchema,
  allowed: z.boolean(),
  authorityRevision: revision,
});
export type RehearsalOperator = z.infer<typeof rehearsalOperatorSchema>;

export const rehearsalOperatorDirectorySchema = z.strictObject({
  items: z.array(rehearsalOperatorSchema).max(100),
  nextCursor: id.nullable(),
});
export type RehearsalOperatorDirectory = z.infer<
  typeof rehearsalOperatorDirectorySchema
>;

export const changeRehearsalQualificationSchema = z.strictObject({
  allowed: z.boolean(),
  expectedRevision: revision,
});
export type ChangeRehearsalQualification = z.infer<
  typeof changeRehearsalQualificationSchema
>;

/** Historical explicit-grant receipt, independent of job eligibility; replay never restores a revoked grant. */
export const rehearsalQualificationReceiptSchema = z.strictObject({
  qualification: z.strictObject({
    workspaceId: id,
    actorId: id,
    allowed: z.boolean(),
    authorityRevision: revision.min(1),
  }),
});
export type RehearsalQualificationReceipt = z.infer<
  typeof rehearsalQualificationReceiptSchema
>;
