import { z } from "zod";

export const RESOURCE_ARCHIVE_RETENTION_DAYS = 30;

export const managedResourceKindSchema = z.enum([
  "graphic",
  "image",
  "font",
  "grid",
  "html",
  "bundle",
  "cuesheet",
  "program",
  "project",
]);
export type ManagedResourceKind = z.infer<typeof managedResourceKindSchema>;
export const managedResourceLabels: Record<ManagedResourceKind, string> = {
  graphic: "그래픽 원본",
  image: "이미지",
  font: "폰트",
  grid: "그리드",
  html: "HTML 그래픽",
  bundle: "그래픽 묶음",
  cuesheet: "큐시트",
  program: "프로그램",
  project: "송출 프로젝트",
};
export const resourceLifecycleRequestSchema = z.strictObject({
  expectedRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  lifecycleRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});
export const resourceLifecycleStatusSchema = z.strictObject({
  kind: managedResourceKindSchema,
  id: z.string().min(1).max(160),
  title: z.string(),
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  lifecycleRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  archivedAt: z.string().datetime().nullable(),
  deletionRequestedAt: z.string().datetime().nullable().optional(),
  canDelete: z.boolean().optional(),
  purgeAfter: z.string().datetime().nullable(),
  purgedAt: z.string().datetime().nullable(),
  blockedReason: z.string().nullable(),
});
export type ResourceLifecycleStatus = z.infer<
  typeof resourceLifecycleStatusSchema
>;
