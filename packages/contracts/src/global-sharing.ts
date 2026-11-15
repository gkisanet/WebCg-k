import { z } from "zod";

export const globalResourceKindSchema = z.enum([
  "graphic",
  "grid",
  "html",
  "image",
  "font",
]);
export type GlobalResourceKind = z.infer<typeof globalResourceKindSchema>;
/** Product policy, never per-resource user preferences. */
export const globalSharePolicy = {
  allowFork: true,
  allowReshare: false,
} as const;
const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const globalShareSettingsSchema = z
  .strictObject({
    expectedShareRevision: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER - 1),
    active: z.boolean(),
    allowFork: z.literal(true).default(globalSharePolicy.allowFork),
    allowReshare: z.literal(false).default(globalSharePolicy.allowReshare),
  })
  .refine((v) => !v.allowReshare || v.allowFork);
export const globalShareWriteSchema = globalShareSettingsSchema.safeExtend({
  candidateDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
export const globalShareStateSchema = z.object({
  id: z.uuid().nullable(),
  revision: z.number().int().nonnegative(),
  active: z.boolean(),
  allowFork: z.boolean(),
  allowReshare: z.boolean(),
});
export const globalShareSummarySchema = z.strictObject({
  id: z.uuid(),
  kind: globalResourceKindSchema,
  sourceRevision: revision,
  revision,
  title: z.string().max(160),
  description: z.string().max(4000),
  creatorLabel: z.string().max(160).nullable(),
  createdAt: z.iso.datetime(),
  allowFork: z.boolean(),
  allowReshare: z.boolean(),
  fileCount: z.number().int().nonnegative(),
  active: z.boolean(),
  management: z
    .strictObject({ id: z.string().min(1).max(160), revision })
    .optional(),
});
export type GlobalShareSummary = z.infer<typeof globalShareSummarySchema>;
export const globalSharePageSchema = z.strictObject({
  items: z.array(globalShareSummarySchema).max(100),
  nextCursor: z.uuid().nullable(),
});
export const globalShareImportSchema = z.strictObject({
  expectedShareRevision: revision,
  scope: z.enum(["workspace", "private"]),
  title: z.string().trim().min(1).max(160),
});
export const globalShareImportResultSchema = z.strictObject({
  shareId: z.uuid(),
  kind: globalResourceKindSchema,
  id: z.string().min(1).max(160),
  revision: z.literal(1),
  scope: z.enum(["workspace", "private"]),
});
export const globalShareReviewSchema = z.object({
  current: globalShareStateSchema,
  title: z.string(),
  description: z.string(),
  candidateDigest: z.string().regex(/^[a-f0-9]{64}$/),
  disclosure: z.unknown(),
  assets: z.array(
    z.object({
      id: z.string(),
      revision,
      name: z.string(),
      sha256: z.string(),
      byteLength: z.number(),
      permissionRevision: z.number(),
      allowed: z.boolean(),
    }),
  ),
});
export const globalShareDetailSchema = z.object({
  id: z.uuid(),
  kind: globalResourceKindSchema,
  title: z.string(),
  description: z.string(),
  revision,
  sourceRevision: revision,
  allowFork: z.boolean(),
  allowReshare: z.boolean(),
  payload: z.unknown(),
  files: z.array(
    z.strictObject({
      key: z.uuid(),
      kind: z.enum(["image", "font"]),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      byteLength: z.number().int().positive(),
      url: z.string(),
    }),
  ),
});
export const globalShareApproveSchema = globalShareSettingsSchema.safeExtend({
  candidateDigest: z.string().regex(/^[a-f0-9]{64}$/),
  basis: z.string().trim().min(1).max(2000),
});
export const globalShareListQuerySchema = z.object({
  kind: globalResourceKindSchema,
  managed: z.literal("1").optional(),
  after: z.uuid().optional(),
  q: z.string().max(160).default(""),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const globalSharingSchemas = {
  Settings: globalShareSettingsSchema,
  Write: globalShareWriteSchema,
  Approve: globalShareApproveSchema,
  State: globalShareStateSchema,
  Review: globalShareReviewSchema,
  Page: globalSharePageSchema,
  Detail: globalShareDetailSchema,
  Import: globalShareImportSchema,
  Imported: globalShareImportResultSchema,
  Approved: z.strictObject({ approved: z.literal(true) }),
  Receipt: z.union([
    z.strictObject({ status: z.literal("unknown") }),
    z.strictObject({
      status: z.literal("committed"),
      result: z.union([
        globalShareStateSchema,
        globalShareImportResultSchema,
        z.strictObject({ approved: z.literal(true) }),
      ]),
    }),
  ]),
};
const root = "/api/v2/workspaces/{workspaceId}/global-shares";
const managed = `${root}/manage/{kind}/{id}/revisions/{revision}`;
export const globalSharingOperations: [
  string,
  string,
  string,
  keyof typeof globalSharingSchemas | null,
  keyof typeof globalSharingSchemas | null,
][] = [
  ["GET", root, "listGlobalShares", null, "Page"],
  ["GET", managed, "getGlobalShareSettings", null, "State"],
  ["POST", `${managed}/prepare`, "reviewGlobalShare", "Settings", "Review"],
  ["PUT", managed, "updateGlobalShare", "Write", "State"],
  [
    "POST",
    `${managed}/approve-assets`,
    "approveGlobalShareFiles",
    "Approve",
    "Approved",
  ],
  [
    "GET",
    `${root}/operations/{action}/{key}`,
    "recoverGlobalShareOperation",
    null,
    "Receipt",
  ],
  ["GET", `${root}/{id}`, "getGlobalShare", null, "Detail"],
  ["POST", `${root}/{id}/imports`, "importGlobalShare", "Import", "Imported"],
  ["GET", `${root}/{id}/files/{key}/content`, "getGlobalShareFile", null, null],
];
