import { z } from "zod";

/** Stored creation/authoring defaults. Job-based output eligibility is derived separately. */
export const authoringCapabilities = [
  "draft.read",
  "draft.edit",
  "graphic.publish",
  "graphic.share",
  "graphic.fork",
  "cuesheet.edit",
  "playout.edit",
  "asset.use",
  "asset.upload",
  "font.register",
] as const;
export const capabilities = [
  ...authoringCapabilities,
  "playout.rehearse",
] as const;
export const capabilitySchema = z.enum(capabilities);
export type Capability = z.infer<typeof capabilitySchema>;
export const jobRoleSchema = z.enum([
  "reporter",
  "producer",
  "designer",
  "operator",
  "engineer",
  "other",
]);
export type JobRole = z.infer<typeof jobRoleSchema>;

export const automaticPlayoutJobRoles = ["designer", "operator"] as const;

export function hasAutomaticPlayoutQualification(jobRole: string) {
  return automaticPlayoutJobRoles.some((role) => role === jobRole);
}

/** Never persist derived grants: changing jobs must remove automatic eligibility. */
export function effectiveCapabilities(
  grants: readonly string[],
  jobRole: string,
): string[] {
  return grants.includes("draft.read") &&
    hasAutomaticPlayoutQualification(jobRole) &&
    !grants.includes("playout.rehearse")
    ? [...grants, "playout.rehearse"]
    : [...grants];
}
export const workspaceAccessSchema = z.strictObject({
  id: z.string().min(1).max(160),
  capabilities: z.array(capabilitySchema),
  name: z.string().min(1).max(80).optional(),
  outlet: z.string().min(1).max(80).optional(),
  canManage: z.boolean().optional(),
  state: z.enum(["active", "closed", "deletion_pending"]).optional(),
  jobRevision: z.number().int().nonnegative().optional(),
  jobRole: jobRoleSchema.optional(),
});
export const sessionAccessSchema = z.strictObject({
  actorId: z.string().min(1).max(160),
  suspended: z.boolean().optional(),
  workspaces: z.array(workspaceAccessSchema).max(50),
  nextCursor: z.string().min(1).max(160).nullable(),
});
export type SessionAccess = z.infer<typeof sessionAccessSchema>;

export const jobRoleLabels: Record<JobRole, string> = {
  reporter: "기자",
  producer: "PD·제작",
  designer: "디자이너",
  operator: "송출 운영",
  engineer: "기술 운영",
  other: "기타",
};
