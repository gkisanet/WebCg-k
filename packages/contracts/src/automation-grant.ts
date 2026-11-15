import { z } from "zod";
import { startAutomationRunSchema } from "./automation";
import { alertReferenceSchema } from "./automation-alert";
import { graphicReferenceSchema, id } from "./values";

const inputRule = z.discriminatedUnion("type", [
  z.strictObject({
    input: id,
    type: z.literal("text"),
    maxLength: z.number().int().min(1).max(20000),
  }),
  z
    .strictObject({
      input: id,
      type: z.literal("number"),
      min: z.number().finite(),
      max: z.number().finite(),
    })
    .refine((v) => v.max >= v.min),
  z.strictObject({ input: id, type: z.literal("boolean") }),
]);
/** Preparation authority only; this variant never grants output or controller acquisition. */
export const issueAutomationGrantSchema = z
  .strictObject({
    id,
    actorId: id,
    purpose: z.literal("preparation"),
    recipe: graphicReferenceSchema,
    roundId: id,
    source: alertReferenceSchema.shape.source,
    mode: z.enum(["actual", "exercise", "test"]),
    regions: z.array(z.string().min(1).max(200)).min(1).max(200),
    inputRules: z
      .array(inputRule)
      .max(200)
      .refine((v) => new Set(v.map((r) => r.input)).size === v.length),
    startsAt: z.string().datetime(),
    endsAt: z.string().datetime(),
    maxPreparations: z.number().int().min(1).max(10000),
    minIntervalMs: z.number().int().min(0).max(3600000),
  })
  .refine((v) => Date.parse(v.endsAt) > Date.parse(v.startsAt));
export const automationGrantSchema = issueAutomationGrantSchema.safeExtend({
  workspaceId: id,
  issuerActorId: id,
  cuesheetId: id,
  projectId: id,
  programId: id.nullable(),
  recipeHash: z.string().regex(/^[a-f0-9]{64}$/),
  publication: graphicReferenceSchema,
  policyHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.string().datetime(),
});
export type AutomationGrant = z.infer<typeof automationGrantSchema>;
export const automationGrantViewSchema = z.strictObject({
  grant: automationGrantSchema,
  revokedAt: z.string().datetime().nullable(),
});
export const automationJobSchema = z.strictObject({
  id,
  workspaceId: id,
  actorId: id,
  grantId: id,
  runId: id,
  purpose: z.enum(["prepare", "withdraw"]),
  request: startAutomationRunSchema,
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  status: z.enum([
    "queued",
    "working",
    "prepared",
    "withdrawn",
    "superseded",
    "needs_attention",
    "ignored",
  ]),
  dueAt: z.string().datetime(),
  attempts: z.number().int().nonnegative(),
  error: z.string().nullable(),
  replan: z.boolean(),
});
export type AutomationJob = z.infer<typeof automationJobSchema>;
