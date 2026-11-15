import { z } from "zod";

export const provenanceKindSchema = z.enum([
  "graphic",
  "grid",
  "html",
  "image",
  "bundle",
]);
const creator = z.strictObject({
  id: z.string().min(1).max(160),
  label: z.string().min(1).max(160),
});
export const resourceSourceSchema = z.strictObject({
  workspaceId: z.string().min(1).max(160),
  kind: provenanceKindSchema,
  id: z.string().min(1).max(160),
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  title: z.string().max(160),
  description: z.string().max(4000),
  createdAt: z.string().datetime().nullable(),
  creator: creator.nullable(),
});
export const resourceProvenanceSchema = z.strictObject({
  kind: provenanceKindSchema,
  id: z.string().min(1).max(160),
  createdAt: z.string().datetime().nullable(),
  creator: creator.nullable(),
  source: resourceSourceSchema.nullable(),
});
export type ResourceSource = z.infer<typeof resourceSourceSchema>;
export type ResourceProvenance = z.infer<typeof resourceProvenanceSchema>;
