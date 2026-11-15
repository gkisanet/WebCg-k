import { z } from "zod";
import { alertReferenceSchema } from "./automation-alert";
import { htmlDocumentSchema } from "./catalog-resources";
import { cuesheetAirDateSchema } from "./cuesheet-metadata";
import { htmlValuesSchema } from "./html-assets";
import { playoutLayoutSchema } from "./playout";
import { id, revision } from "./values";

const positiveRevision = revision.min(1);
const reference = z.strictObject({ id, revision: positiveRevision });
export const automationRecipeValueSchema = z.strictObject({
  title: z.string().min(1).max(160),
  publication: reference,
  htmlStep: id,
  bindings: z
    .array(z.strictObject({ input: id, fieldId: id }))
    .max(200)
    .refine(
      (v) =>
        new Set(v.map((b) => b.input)).size === v.length &&
        new Set(v.map((b) => b.fieldId)).size === v.length,
    ),
  outlet: z.enum(["1TV", "2TV"]),
  layout: playoutLayoutSchema,
});
export const saveAutomationRecipeSchema = z.strictObject({
  id,
  expectedRevision: revision,
  value: automationRecipeValueSchema,
});
export const automationRecipeSchema = z.strictObject({
  id,
  workspaceId: id,
  actorId: id,
  revision: positiveRevision,
  value: automationRecipeValueSchema,
  sourceRevision: positiveRevision,
  validationId: id.nullable(),
  gridSnapshot: htmlDocumentSchema.shape.layout,
  createdAt: z.string().datetime(),
});
export const startAutomationRunSchema = z.strictObject({
  id,
  alert: alertReferenceSchema.optional(),
  alertAction: z.literal("withdraw").optional(),
  recipe: reference,
  title: z.string().min(1).max(160),
  inputs: htmlValuesSchema,
  target: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("new-round"),
      roundId: id,
      cuesheetId: id,
      projectId: id,
      title: z.string().min(1).max(160),
      airDate: cuesheetAirDateSchema.nullable(),
      programId: id.nullable(),
    }),
    z.strictObject({ kind: z.literal("existing-round"), roundId: id }),
  ]),
});
export const automationStepSchema = z.strictObject({
  action: z.enum([
    "cuesheet.create",
    "cuesheet.append",
    "playout.create",
    "playout.urgent.add",
    "cuesheet.event.apply",
    "playout.event.apply",
    "automation.noop",
  ]),
  operationKey: id,
  requestHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  previousKeys: z.array(id).max(20).default([]),
  status: z.enum(["pending", "committed"]),
  result: z
    .strictObject({
      id,
      revision,
      entryId: id.optional(),
      placement: z.enum(["placed", "waiting"]).optional(),
    })
    .nullable(),
});
export const automationRunSchema = z.strictObject({
  id,
  alert: alertReferenceSchema.optional(),
  alertAction: z.literal("withdraw").optional(),
  previousRunId: id.optional(),
  workspaceId: id,
  actorId: id,
  recipe: reference,
  roundId: id,
  cuesheetId: id,
  projectId: id,
  itemId: id,
  title: z.string().min(1).max(160),
  inputs: htmlValuesSchema,
  inputHash: z.string().regex(/^[a-f0-9]{64}$/),
  publication: reference,
  validationId: id.nullable(),
  status: z.enum([
    "pending",
    "working",
    "needs_attention",
    "prepared",
    "superseded",
    "withdrawn",
  ]),
  steps: z.array(automationStepSchema).length(2),
  error: z.string().max(160).nullable(),
  leaseUntil: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type AutomationRecipe = z.infer<typeof automationRecipeSchema>;
export type AutomationRun = z.infer<typeof automationRunSchema>;
export type AutomationStep = z.infer<typeof automationStepSchema>;

export const automationPlayoutActionSchema = z.enum([
  "playout.session.create",
  "playout.session.lease",
  "playout.session.arm",
  "playout.session.execute",
  "playout.rehearsal.prepare",
]);
export const automationPlayoutOperationSchema = z.strictObject({
  action: automationPlayoutActionSchema,
  key: id,
  runId: id,
  projectId: id,
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  sessionId: id.nullable(),
  preparationId: id.nullable(),
  commandId: id.nullable(),
  createdAt: z.coerce.date().transform((d) => d.toISOString()),
});
