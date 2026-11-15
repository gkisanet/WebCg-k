import { z } from "zod";
import { playoutExecuteSchema } from "./playout-execution";
import { graphicReferenceSchema, id } from "./values";

export const approvedExecutionSchema = playoutExecuteSchema
  .omit({ automationRunId: true })
  .refine(
    (v) => v.command.kind !== "cut",
    "Use explicit operator CUT; approvals target reviewed content.",
  );
export const issueApprovalSchema = z.strictObject({
  id,
  actorId: id,
  runId: id,
  projectId: id,
  sessionId: id,
  request: approvedExecutionSchema,
});
export const approvalGrantSchema = issueApprovalSchema.extend({
  workspaceId: id,
  issuerActorId: id,
  runInputHash: z.string().regex(/^[a-f0-9]{64}$/),
  recipe: graphicReferenceSchema,
  publication: graphicReferenceSchema,
  planHash: z.string().regex(/^[a-f0-9]{64}$/),
  operationKey: id,
  createdAt: z.string().datetime(),
});
export type ApprovalGrant = z.infer<typeof approvalGrantSchema>;
export const approvalViewSchema = z.strictObject({
  grant: approvalGrantSchema,
  status: z.enum(["queued", "working", "accepted", "rejected"]),
  revokedAt: z.string().datetime().nullable(),
  attempts: z.number().int().nonnegative(),
  commandId: id.nullable(),
  error: z.string().nullable(),
});
