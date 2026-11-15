import { z } from "zod";
import { playoutSummarySchema } from "./playout";
import { playoutMonitorSummarySchema } from "./playout-monitor";
import { playoutOutputProfileSchema } from "./playout-output";
import { id, revision } from "./values";

export const outputOutletSchema = z.enum(["1TV", "2TV"]);
export const outputBindingSchema = z.strictObject({
  projectId: id,
  projectRevision: revision.min(1),
  sessionId: id,
  outlet: outputOutletSchema,
  profile: playoutOutputProfileSchema,
});
export const outputClientSchema = z.strictObject({
  id,
  workspaceId: id,
  label: z.string().trim().min(1).max(80),
  ownerActorId: id,
  outlets: z.array(outputOutletSchema).min(1).max(2),
  revision: revision.min(1),
  revoked: z.boolean(),
  expiresAtMs: revision,
  binding: outputBindingSchema.nullable(),
});
export type OutputClient = z.infer<typeof outputClientSchema>;
export const registerOutputClientSchema = outputClientSchema
  .pick({ id: true, label: true, outlets: true })
  .superRefine((value, ctx) => {
    if (new Set(value.outlets).size !== value.outlets.length)
      ctx.addIssue({
        code: "custom",
        path: ["outlets"],
        message: "매체가 중복됩니다.",
      });
  });
export const changeOutputBindingSchema = z.strictObject({
  expectedRevision: revision.min(1),
  binding: outputBindingSchema.omit({ projectRevision: true }).nullable(),
});
export const outputDiscoveryQuerySchema = z.strictObject({
  outlet: outputOutletSchema,
  q: z.string().max(160).optional(),
  after: id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export const outputDiscoveryPageSchema = z.strictObject({
  workspaceId: id,
  outlet: outputOutletSchema,
  items: z
    .array(
      z.strictObject({
        project: playoutSummarySchema,
        conversionRequired: z.boolean(),
        execution: playoutMonitorSummarySchema.nullable(),
      }),
    )
    .max(100),
  nextCursor: id.nullable(),
});
export type OutputDiscoveryPage = z.infer<typeof outputDiscoveryPageSchema>;
export const outputClientPageSchema = z.strictObject({
  items: z.array(outputClientSchema).max(100),
  nextCursor: id.nullable(),
});
export const outputClientReceiptSchema = z.strictObject({
  client: outputClientSchema,
  credential: z.string().min(32).max(256).nullable(),
});
export const outputClientAccessSchema = z.strictObject({
  client: outputClientSchema,
  rendererGeneration: revision,
  workspace: z.strictObject({ id, name: z.string().nullable() }),
});
export const outputClientStatusSchema = outputClientAccessSchema.omit({
  workspace: true,
});
export const outputClientRevisionRequestSchema = z.strictObject({
  expectedRevision: revision.min(1),
});
export const outputClientListQuerySchema = z.strictObject({
  after: id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const outputClientLaunchSchema = z.strictObject({
  expectedRevision: revision.min(1),
  expectedRendererGeneration: revision,
});
export const outputClientLaunchReceiptSchema = z.strictObject({
  clientId: id,
  bindingRevision: revision.min(1),
  rendererUrl: z.url(),
  expiresAtMs: revision,
});
