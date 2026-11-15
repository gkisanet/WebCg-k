import { z } from "zod";
import {
  automationApiSchemas,
  automationOperationKeySchema,
} from "./automation-api";
import {
  graphicBundleDraftSchema,
  graphicBundleItemsSchema,
  graphicBundleSchema,
  graphicBundleSlotKeysSchema,
} from "./bundles";
import type { ProductionApiOperation } from "./production-api";
import { cuesheetRecordSchema } from "./production-api";
import {
  createProgramDesignSchema,
  cuesheetDesignApplyRequestSchema,
  cuesheetDesignPlanRequestSchema,
  cuesheetDesignPlanSchema,
  programDesignCatalogSchema,
  programDesignReferenceSchema,
  programDesignReleasePageSchema,
  programDesignReleaseSchema,
  programDesignVersionSchema,
  publishProgramDesignSchema,
  saveProgramDesignSchema,
  setProgramDesignDefaultSchema,
} from "./program-designs";

const id = z.string().min(1).max(160),
  revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  title = z.string().trim().min(1).max(160);
export const programDesignActionSchema = z.enum([
  "program.design.create",
  "program.design.save",
  "program.design.publish",
  "program.design.default",
]);
export const bundleActionSchema = z.enum([
  "bundle.publish",
  "bundle.draft.open",
  "bundle.draft.save",
  "bundle.release.publish",
]);
export const bundleCreateRequestSchema = z.strictObject({
  id,
  title,
  programId: id.nullable(),
  items: graphicBundleItemsSchema,
  designRef: programDesignReferenceSchema.nullable(),
  slotKeys: graphicBundleSlotKeysSchema,
});
export const bundleOpenDraftRequestSchema = z.strictObject({
  sourceRevision: revision,
  expectedRevision: revision.nullable(),
});
export const bundleSaveDraftRequestSchema = z.strictObject({
  expectedRevision: revision,
  title,
  items: graphicBundleItemsSchema,
  slotKeys: graphicBundleSlotKeysSchema,
});
export const bundlePublishDraftRequestSchema = z.strictObject({
  expectedDraftRevision: revision,
});
const limit = z.coerce.number().int().min(1).max(100).default(50);
const revQuery = z.coerce
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER);
export const designReleaseQuerySchema = z.strictObject({
  before: revQuery.optional(),
  limit,
});
export const bundleListQuerySchema = z.strictObject({
  after: id.optional(),
  limit,
  programId: id.optional(),
  q: z.string().trim().max(160).optional(),
});
export const bundleGetQuerySchema = z.strictObject({
  revision: revQuery.optional(),
});
export const bundleReleaseQuerySchema = z.strictObject({
  after: revQuery.optional(),
  limit,
});
export const designSourceIssuesSchema = z
  .unknown()
  .transform((value, context): Record<string, string> => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      context.addIssue({
        code: "custom",
        message: "Invalid source issues map",
      });
      return z.NEVER;
    }
    const entries: [string, string][] = [];
    for (const [key, raw] of Object.entries(value)) {
      if (!id.safeParse(key).success || typeof raw !== "string") {
        context.addIssue({
          code: "custom",
          path: [key],
          message: "Invalid source issue",
        });
        continue;
      }
      entries.push([key, raw]);
    }
    return Object.fromEntries(entries);
  });
export const designPlanResultSchema = cuesheetDesignPlanSchema.strict().extend({
  cuesheetId: id,
  sourceIssues: designSourceIssuesSchema.optional(),
});
export const designResultSchema = z.strictObject({
  design: programDesignVersionSchema,
});
export const designPublishedResultSchema = designResultSchema.extend({
  release: programDesignReleaseSchema,
});
export const designDefaultResultSchema = z.strictObject({
  defaultDesign: programDesignReferenceSchema.nullable(),
  programRevision: revision,
});
export const bundleResultSchema = z.strictObject({
  bundle: graphicBundleSchema,
});
export const bundleDraftResultSchema = z.strictObject({
  draft: graphicBundleDraftSchema,
});
export const bundlePublishedResultSchema = bundleResultSchema.extend({
  draft: graphicBundleDraftSchema,
});
export const designLibraryReceiptSchema = z.union([
  z.strictObject({ status: z.literal("unknown") }),
  ...(
    [
      ["program.design.create", designResultSchema],
      ["program.design.save", designResultSchema],
      ["program.design.publish", designPublishedResultSchema],
      ["program.design.default", designDefaultResultSchema],
      ["cuesheet.design.apply", cuesheetRecordSchema],
      ["bundle.publish", bundleResultSchema],
      ["bundle.draft.open", bundleDraftResultSchema],
      ["bundle.draft.save", bundleDraftResultSchema],
      ["bundle.release.publish", bundlePublishedResultSchema],
    ] as const
  ).map(([action, result]) =>
    z.strictObject({
      status: z.literal("committed"),
      action: z.literal(action),
      key: automationOperationKeySchema,
      result,
    }),
  ),
]);
export const designLibraryApiSchemas = {
  Designs: programDesignCatalogSchema,
  Design: designResultSchema,
  DesignRelease: z.strictObject({ design: programDesignReleaseSchema }),
  DesignReleases: programDesignReleasePageSchema,
  DesignPublished: designPublishedResultSchema,
  DesignDefault: designDefaultResultSchema,
  CreateDesign: createProgramDesignSchema,
  SaveDesign: saveProgramDesignSchema,
  PublishDesign: publishProgramDesignSchema,
  DefaultDesign: setProgramDesignDefaultSchema,
  Plan: cuesheetDesignPlanRequestSchema,
  Planned: designPlanResultSchema,
  Apply: cuesheetDesignApplyRequestSchema,
  Applied: cuesheetRecordSchema,
  Bundle: bundleResultSchema,
  BundleDraft: bundleDraftResultSchema,
  BundlePublished: bundlePublishedResultSchema,
  BundlePage: z.strictObject({
    items: z.array(graphicBundleSchema).max(100),
    nextCursor: id.nullable(),
  }),
  BundleReleases: z.strictObject({
    items: z.array(graphicBundleSchema).max(100),
    nextCursor: z
      .string()
      .regex(/^[1-9][0-9]*$/)
      .nullable(),
  }),
  CreateBundle: bundleCreateRequestSchema,
  OpenBundleDraft: bundleOpenDraftRequestSchema,
  SaveBundleDraft: bundleSaveDraftRequestSchema,
  PublishBundleDraft: bundlePublishDraftRequestSchema,
  Receipt: designLibraryReceiptSchema,
  ApiError: automationApiSchemas.ApiError,
};
export type DesignLibrarySchemaName = keyof typeof designLibraryApiSchemas;
export type DesignLibraryApiOperation = Omit<
  ProductionApiOperation,
  "body" | "response"
> & { body?: DesignLibrarySchemaName; response: DesignLibrarySchemaName };
const read =
  "Current draft.read. Mutable/library reads exclude archived resources; exact fixed releases can remain readable.";
const edit = "Current draft.read + draft.edit.";
const publish =
  "Current draft.read + graphic.publish; pinned publication and content validation still apply.";
const retry =
  "Recover the original actor/workspace/action/key receipt before retrying the identical target/body. Historical results never overwrite newer state.";
export const designLibraryApiOperations: readonly DesignLibraryApiOperation[] =
  [
    {
      operationId: "listProgramDesigns",
      method: "GET",
      path: "/workspaces/{workspaceId}/programs/{programId}/designs",
      summary: "List program design drafts and the default release",
      status: 200,
      response: "Designs",
      authority: read,
      recovery:
        "Read current state or an explicitly pinned immutable release; preview does not commit changes.",
    },
    {
      operationId: "listProgramDesignReleases",
      method: "GET",
      path: "/workspaces/{workspaceId}/programs/{programId}/designs/{designId}/releases",
      summary: "List fixed design releases newest first",
      status: 200,
      response: "DesignReleases",
      authority: read,
      query: designReleaseQuerySchema,
      recovery:
        "Read current state or an explicitly pinned immutable release; preview does not commit changes.",
    },
    {
      operationId: "getProgramDesignRelease",
      method: "GET",
      path: "/workspaces/{workspaceId}/programs/{programId}/designs/{designId}/releases/{revision}",
      summary: "Read an exact design release",
      status: 200,
      response: "DesignRelease",
      authority: read,
      parameters: { revision: revQuery },
      recovery:
        "Read current state or an explicitly pinned immutable release; preview does not commit changes.",
    },
    {
      operationId: "createProgramDesign",
      method: "POST",
      path: "/workspaces/{workspaceId}/programs/{programId}/designs",
      summary: "Create a program design draft",
      status: 201,
      response: "Design",
      authority: edit,
      body: "CreateDesign",
      idempotencyKey: true,
      recovery: retry,
    },
    {
      operationId: "saveProgramDesign",
      method: "PUT",
      path: "/workspaces/{workspaceId}/programs/{programId}/designs/{designId}",
      summary: "Save fixed and pending design mappings",
      status: 200,
      response: "Design",
      authority: edit,
      body: "SaveDesign",
      idempotencyKey: true,
      recovery: retry,
    },
    {
      operationId: "publishProgramDesign",
      method: "POST",
      path: "/workspaces/{workspaceId}/programs/{programId}/designs/{designId}/releases",
      summary: "Publish a fixed program design release",
      status: 201,
      response: "DesignPublished",
      authority: publish,
      body: "PublishDesign",
      idempotencyKey: true,
      recovery: retry,
    },
    {
      operationId: "setDefaultProgramDesign",
      method: "PUT",
      path: "/workspaces/{workspaceId}/programs/{programId}/design-default",
      summary: "Select the default display design for the graphics library",
      status: 200,
      response: "DesignDefault",
      authority: edit,
      body: "DefaultDesign",
      idempotencyKey: true,
      recovery: retry,
    },
    {
      operationId: "planCuesheetDesign",
      method: "POST",
      path: "/workspaces/{workspaceId}/cuesheets/{cuesheetId}/design-plan",
      summary: "Review cuesheet mapping and input conversion",
      status: 200,
      response: "Planned",
      authority: "Current draft.read + cuesheet.edit; read-only preview.",
      body: "Plan",
      recovery:
        "Read current state or an explicitly pinned immutable release; preview does not commit changes.",
    },
    {
      operationId: "applyCuesheetDesign",
      method: "POST",
      path: "/workspaces/{workspaceId}/cuesheets/{cuesheetId}/design-apply",
      summary: "Apply reviewed design choices atomically",
      status: 200,
      response: "Applied",
      authority: "Current draft.read + cuesheet.edit.",
      body: "Apply",
      idempotencyKey: true,
      recovery: retry,
    },
    {
      operationId: "listBundles",
      method: "GET",
      path: "/workspaces/{workspaceId}/bundles",
      summary: "List the latest active bundle releases",
      status: 200,
      response: "BundlePage",
      authority: read,
      query: bundleListQuerySchema,
      recovery:
        "Read current state or an explicitly pinned immutable release; preview does not commit changes.",
    },
    {
      operationId: "getBundle",
      method: "GET",
      path: "/workspaces/{workspaceId}/bundles/{bundleId}",
      summary: "Read the latest or an exact bundle release",
      status: 200,
      response: "Bundle",
      authority: read,
      query: bundleGetQuerySchema,
      recovery:
        "Read current state or an explicitly pinned immutable release; preview does not commit changes.",
    },
    {
      operationId: "listBundleReleases",
      method: "GET",
      path: "/workspaces/{workspaceId}/bundles/{bundleId}/releases",
      summary: "List fixed bundle releases newest first",
      status: 200,
      response: "BundleReleases",
      authority: read,
      query: bundleReleaseQuerySchema,
      recovery:
        "Read current state or an explicitly pinned immutable release; preview does not commit changes.",
    },
    {
      operationId: "getBundleDraft",
      method: "GET",
      path: "/workspaces/{workspaceId}/bundles/{bundleId}/draft",
      summary: "Read a mutable bundle draft",
      status: 200,
      response: "BundleDraft",
      authority: read,
      recovery:
        "Read current state or an explicitly pinned immutable release; preview does not commit changes.",
    },
    {
      operationId: "publishBundle",
      method: "POST",
      path: "/workspaces/{workspaceId}/bundles",
      summary: "Create and publish a bundle",
      status: 201,
      response: "Bundle",
      authority: publish,
      body: "CreateBundle",
      idempotencyKey: true,
      recovery: retry,
    },
    {
      operationId: "openBundleDraft",
      method: "POST",
      path: "/workspaces/{workspaceId}/bundles/{bundleId}/draft",
      summary: "Open a fixed release as the editing draft",
      status: 200,
      response: "BundleDraft",
      authority: edit,
      body: "OpenBundleDraft",
      idempotencyKey: true,
      recovery: retry,
    },
    {
      operationId: "saveBundleDraft",
      method: "PUT",
      path: "/workspaces/{workspaceId}/bundles/{bundleId}/draft",
      summary: "Save bundle draft contents",
      status: 200,
      response: "BundleDraft",
      authority: edit,
      body: "SaveBundleDraft",
      idempotencyKey: true,
      recovery: retry,
    },
    {
      operationId: "publishBundleDraft",
      method: "POST",
      path: "/workspaces/{workspaceId}/bundles/{bundleId}/releases",
      summary: "Publish the editing draft as a new release",
      status: 201,
      response: "BundlePublished",
      authority: publish,
      body: "PublishBundleDraft",
      idempotencyKey: true,
      recovery: retry,
    },
  ];
