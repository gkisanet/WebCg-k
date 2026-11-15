import { z } from "zod";
import { id } from "./values";

export const outputRegionSchema = z
  .strictObject({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().positive().max(1),
    height: z.number().positive().max(1),
  })
  .refine((r) => r.x + r.width <= 1 && r.y + r.height <= 1);
export const issueOutputGrantSchema = z
  .strictObject({
    id,
    preparationGrantId: id,
    sessionId: id,
    controllerId: id,
    epoch: z.number().int().positive(),
    slotId: id,
    regions: z.array(outputRegionSchema).min(1).max(16),
    priority: z.number().int().min(0).max(100),
    startsAt: z.string().datetime(),
    endsAt: z.string().datetime(),
    cleanupUntil: z.string().datetime(),
    maxDisplayMs: z.number().int().min(1000).max(86400000),
    minIntervalMs: z.number().int().min(0).max(3600000),
    maxExecutions: z.number().int().min(1).max(10000),
    actions: z
      .array(z.enum(["take", "update", "out"]))
      .min(1)
      .max(3)
      .refine((v) => new Set(v).size === v.length && v.includes("out")),
    steps: z.array(id).min(1).max(100),
  })
  .refine(
    (v) =>
      Date.parse(v.endsAt) > Date.parse(v.startsAt) &&
      Date.parse(v.cleanupUntil) >= Date.parse(v.endsAt) &&
      Date.parse(v.cleanupUntil) <= Date.parse(v.endsAt) + 30000,
  );
export const outputGrantSchema = issueOutputGrantSchema.safeExtend({
  workspaceId: id,
  actorId: id,
  issuerActorId: id,
  projectId: id,
  sequenceId: id,
  profile: z.enum(["hd", "uhd"]),
  preparationPolicyHash: z.string().regex(/^[a-f0-9]{64}$/),
  policyHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.string().datetime(),
});
export type OutputGrant = z.infer<typeof outputGrantSchema>;
export const outputAutomationPinSchema = z.strictObject({
  grantId: id,
  slotId: id,
  runId: id,
  regions: z.array(outputRegionSchema).min(1).max(16),
});
export type OutputAutomationPin = z.infer<typeof outputAutomationPinSchema>;
export function outputRegionsOverlap(
  a: z.infer<typeof outputRegionSchema>[],
  b: z.infer<typeof outputRegionSchema>[],
) {
  return a.some((x) =>
    b.some(
      (y) =>
        Math.min(x.x + x.width, y.x + y.width) > Math.max(x.x, y.x) &&
        Math.min(x.y + x.height, y.y + y.height) > Math.max(x.y, y.y),
    ),
  );
}
