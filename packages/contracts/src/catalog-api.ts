import { z } from "zod";
import {
  automationApiSchemas,
  automationOperationKeySchema,
} from "./automation-api";
import {
  catalogAssetDisclosureSchema,
  catalogAssetReviewSchema,
} from "./catalog-asset-review";
import {
  catalogRecordSchema,
  catalogResourceSchema,
  catalogSummarySchema,
} from "./catalog-resources";
import {
  htmlPublicationSchema,
  htmlPublicationSummarySchema,
} from "./html-cuesheet";
import {
  htmlValidationRequestSchema,
  htmlValidationResultSchema,
} from "./html-validation";
import { id, revision } from "./values";

export const catalogKindSchema = z.enum(["grid", "html"]);
export const catalogOperationActionSchema = z.enum([
  "catalog.create",
  "catalog.save",
  "catalog.share",
  "catalog.html.publish",
]);
export const createCatalogRequestSchema = z.strictObject({
  id,
  scope: z.enum(["workspace", "private"]),
  value: catalogResourceSchema,
  source: z.strictObject({ id, revision: revision.min(1) }).optional(),
});
export const saveCatalogRequestSchema = z.strictObject({
  expectedRevision: revision.min(1),
  value: catalogResourceSchema,
});
export const shareCatalogRequestSchema = z.strictObject({
  id,
  expectedRevision: revision.min(1),
  disclosure: catalogAssetDisclosureSchema.optional(),
});
export const publishHtmlRequestSchema = z.strictObject({
  expectedRevision: revision.min(1),
  programId: id.nullable(),
  disclosure: catalogAssetDisclosureSchema.optional(),
  validationId: htmlValidationRequestSchema.shape.requestId.optional(),
});
export const catalogPageQuerySchema = z.strictObject({
  after: id.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});
export const htmlLibraryQuerySchema = z
  .strictObject({
    programScope: z.enum(["program", "common", "all"]).optional(),
    q: z.string().max(160).default(""),
    programId: id.optional(),
    after: id.optional(),
    limit: z.coerce.number().int().min(1).max(50).default(12),
  })
  .refine(
    (query) => query.programScope !== "program" || !!query.programId,
    "program scope requires programId",
  );
export const htmlRevisionsQuerySchema = z.strictObject({
  before: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const catalogHistoryQuerySchema = z.strictObject({
  after: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  through: z.coerce
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER)
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const catalogReviewQuerySchema = z.strictObject({
  expectedRevision: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER),
  purpose: z.enum(["publication", "share"]),
});
export const catalogReceiptSchema = z.union([
  z.strictObject({ status: z.literal("unknown") }),
  z.strictObject({
    status: z.literal("committed"),
    action: z.enum(["catalog.create", "catalog.save"]),
    key: automationOperationKeySchema,
    result: catalogRecordSchema,
  }),
  z.strictObject({
    status: z.literal("committed"),
    action: z.literal("catalog.share"),
    key: automationOperationKeySchema,
    result: catalogRecordSchema.required({ sharedFrom: true }),
  }),
  z.strictObject({
    status: z.literal("committed"),
    action: z.literal("catalog.html.publish"),
    key: automationOperationKeySchema,
    result: htmlPublicationSchema,
  }),
]);
export const catalogApiSchemas = {
  Create: createCatalogRequestSchema,
  Save: saveCatalogRequestSchema,
  Share: shareCatalogRequestSchema,
  Publish: publishHtmlRequestSchema,
  Record: catalogRecordSchema,
  CatalogPage: z.strictObject({
    items: z.array(catalogSummarySchema).max(50),
    nextCursor: id.nullable(),
  }),
  Shares: z.strictObject({ items: z.array(catalogRecordSchema) }),
  SharesPage: z.strictObject({
    items: z.array(catalogRecordSchema.required({ sharedFrom: true })).max(100),
    nextCursor: revision.min(1).nullable(),
    throughRevision: revision,
  }),
  SourcePublicationsPage: z.strictObject({
    items: z.array(htmlPublicationSchema).max(100),
    nextCursor: revision.min(1).nullable(),
    throughRevision: revision,
  }),
  Publication: htmlPublicationSchema,
  Publications: z.strictObject({ items: z.array(htmlPublicationSchema) }),
  PublicationPage: z.strictObject({
    items: z.array(htmlPublicationSchema).max(100),
    nextCursor: revision.min(1).nullable(),
  }),
  LibraryPage: z.strictObject({
    items: z.array(htmlPublicationSummarySchema).max(50),
    nextCursor: id.nullable(),
  }),
  Review: catalogAssetReviewSchema,
  StartValidation: htmlValidationRequestSchema,
  Validation: htmlValidationResultSchema,
  Receipt: catalogReceiptSchema,
  ApiError: automationApiSchemas.ApiError,
};
export type CatalogApiSchemaName = keyof typeof catalogApiSchemas;
export type CatalogApiOperation = {
  operationId: string;
  method: "GET" | "POST" | "PUT";
  path: string;
  summary: string;
  status: 200 | 201 | 202;
  body?: CatalogApiSchemaName;
  response?: CatalogApiSchemaName;
  query?: z.ZodObject;
  parameters?: Record<string, z.ZodType>;
  idempotencyKey?: boolean;
  bodyLimit?: number;
  authority: string;
  recovery: string;
};
const workspace = "/workspaces/{workspaceId}";
const base = `${workspace}/catalog/{kind}`;
const current = `${base}/{id}`;
const library = `${workspace}/html-publications`;
const validations = `${workspace}/html-validations/{id}`;
const kind = { kind: catalogKindSchema };
const html = { kind: z.literal("html") };
const read =
  "Current draft.read; private resources are visible only to their owner, and archived sources are unavailable. Published workspace copies are separately readable.";
const write =
  "Current draft.read + draft.edit, current source access and matching revision. Shared copies are immutable. HTML dependencies also require current asset authority.";
const publication =
  "Current draft.read + graphic.publish and current source access. Exact source revision/program/candidate/validation method/runtime and asset disclosure are checked transactionally. Shared copies cannot be published.";
const retry =
  "Preserve action, key, exact body and path. GET workspace operations/{action}/{key} recovers the actor's original result under current source/asset authority. unknown does not rule out an in-flight commit. Never create a new key solely after a lost response.";
export const catalogApiOperations: readonly CatalogApiOperation[] = [
  {
    operationId: "listCatalog",
    method: "GET",
    path: base,
    summary: "List accessible grid or HTML source summaries",
    parameters: kind,
    query: catalogPageQuerySchema,
    response: "CatalogPage",
    status: 200,
    authority: read,
    recovery:
      "Continue with nextCursor as after. ID ordering does not freeze revisions across requests.",
  },
  {
    operationId: "getCatalog",
    method: "GET",
    path: current,
    summary: "Read the current accessible authoring source",
    parameters: kind,
    response: "Record",
    status: 200,
    authority: read,
    recovery:
      "Read current revision before saving; retain local edits on a revision conflict.",
  },
  {
    operationId: "createCatalog",
    method: "POST",
    path: base,
    summary: "Create a private or workspace grid/HTML source",
    parameters: kind,
    body: "Create",
    response: "Record",
    status: 201,
    idempotencyKey: true,
    bodyLimit: 24 * 1024 * 1024,
    authority: write,
    recovery: retry,
  },
  {
    operationId: "saveCatalog",
    method: "PUT",
    path: current,
    summary: "Save an exact source revision",
    parameters: kind,
    body: "Save",
    response: "Record",
    status: 200,
    idempotencyKey: true,
    bodyLimit: 24 * 1024 * 1024,
    authority: write,
    recovery: retry,
  },
  {
    operationId: "listCatalogShares",
    method: "GET",
    path: `${current}/shares`,
    summary: "Read immutable workspace copies of the source",
    parameters: kind,
    response: "Shares",
    status: 200,
    authority: read,
    recovery:
      "Legacy complete list: at most 100 items and 28 MiB; larger lists return 413 without truncation. Use shares/page to traverse all copies. Each copy pins sharedFrom.id/revision; the private original remains private.",
  },
  {
    operationId: "listCatalogSharesPage",
    method: "GET",
    path: `${current}/shares/page`,
    summary: "Read a bounded page of immutable workspace copies oldest first",
    parameters: kind,
    query: catalogHistoryQuerySchema,
    response: "SharesPage",
    status: 200,
    authority: read,
    recovery:
      "Continue with nextCursor as after and the first throughRevision as through until nextCursor is null, including short pages. Ordering uses sharedFrom.revision. Newer copies are excluded by the fixed upper bound. Current source access is checked on every page. Pages including their envelope are at most 28 MiB; an oversized individual item or look-ahead returns 413.",
  },
  {
    operationId: "shareCatalog",
    method: "POST",
    path: `${current}/shares`,
    summary: "Create or recover a workspace copy of the exact source revision",
    parameters: kind,
    body: "Share",
    response: "Record",
    status: 200,
    idempotencyKey: true,
    authority: write,
    recovery: `${retry} action=catalog.share. Review/disclose exact asset dependencies; a previously shared source revision reuses its existing copy ID.`,
  },
  {
    operationId: "reviewCatalogAssets",
    method: "GET",
    path: `${current}/assets-review`,
    summary: "Review exact dependencies before sharing or HTML publication",
    parameters: kind,
    query: catalogReviewQuerySchema,
    response: "Review",
    status: 200,
    authority:
      "Current draft.read plus draft.edit for share or graphic.publish for publication. Source access/current revision and dependency authority required; grid publication is forbidden.",
    recovery:
      "Send candidateDigest and confirmed=true with the subsequent write if dependencies require disclosure. Changed candidate requires review again.",
  },
  {
    operationId: "listSourcePublications",
    method: "GET",
    path: `${current}/publications`,
    summary: "Read all immutable HTML publications oldest first",
    parameters: html,
    response: "Publications",
    status: 200,
    authority:
      "Current draft.read. HTML publications are workspace-readable independently of the private source. kind=grid returns 404.",
    recovery:
      "Legacy complete list: at most 100 items and 28 MiB; larger lists return 413 without truncation. Use publications/page for ascending pages or html-publications/{id}/revisions for descending pages.",
  },
  {
    operationId: "listSourcePublicationsPage",
    method: "GET",
    path: `${current}/publications/page`,
    summary: "Read a bounded page of immutable HTML publications oldest first",
    parameters: html,
    query: catalogHistoryQuerySchema,
    response: "SourcePublicationsPage",
    status: 200,
    authority:
      "Current draft.read. Publications remain workspace-readable independently of the source; no history returns an empty page with throughRevision=0. kind=grid returns 404.",
    recovery:
      "Continue with nextCursor as after and the first throughRevision as through until nextCursor is null, including short pages. Newer publications are excluded by the fixed upper bound. Pages including their envelope are at most 28 MiB; an oversized individual item or look-ahead returns 413. Invalid bounds return 400.",
  },
  {
    operationId: "publishHtml",
    method: "POST",
    path: `${current}/publications`,
    summary: "Publish the exact validated HTML revision after human review",
    parameters: html,
    body: "Publish",
    response: "Publication",
    status: 200,
    idempotencyKey: true,
    authority: publication,
    recovery: `${retry} action=catalog.html.publish. Omitting validationId invokes compatibility validation; failure does not bypass validation.`,
  },
  {
    operationId: "listHtmlLibrary",
    method: "GET",
    path: library,
    summary: "Search latest active HTML publication summaries",
    query: htmlLibraryQuerySchema,
    response: "LibraryPage",
    status: 200,
    authority:
      "Current draft.read. Workspace publications only; archived resources excluded from discovery.",
    recovery:
      "nextCursor is an ID; pass it as after and preserve q/programId/programScope. This is not a snapshot of catalog revisions.",
  },
  {
    operationId: "listHtmlRevisions",
    method: "GET",
    path: `${library}/{id}/revisions`,
    summary: "Read descending immutable publication revisions",
    query: htmlRevisionsQuerySchema,
    response: "PublicationPage",
    status: 200,
    authority:
      "Current draft.read. Historical immutable publications remain addressable independently of source visibility.",
    recovery:
      "Pass numeric nextCursor as before; stop on null even when fewer than limit items are returned. Pages are byte bounded. A missing publication ID returns 404.",
  },
  {
    operationId: "getHtmlPublication",
    method: "GET",
    path: `${library}/{id}/revisions/{revision}`,
    parameters: {
      revision: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    },
    summary: "Read an exact HTML publication",
    response: "Publication",
    status: 200,
    authority: "Current draft.read; matching workspace/id/revision.",
    recovery:
      "Use the exact returned document; source changes do not mutate this publication.",
  },
  {
    operationId: "startHtmlValidation",
    summary: "Start or recover an exact HTML lifecycle validation",
    method: "POST",
    path: `${workspace}/catalog/html/{id}/validations`,
    body: "StartValidation",
    response: "Validation",
    status: 202,
    authority:
      "Current draft.read and either draft.edit or graphic.publish, source access and dependency authority. No publication is created.",
    recovery:
      "requestId in JSON is actor/workspace scoped. Persist exact source/revision/program and requestId; query html-validations/{requestId} after uncertainty. A pending worker with expired 90s lease can restart using the same request; a completed failed result needs a new deliberate validation request.",
  },
  {
    operationId: "getHtmlValidation",
    method: "GET",
    path: validations,
    parameters: { id: htmlValidationRequestSchema.shape.requestId },
    response: "Validation",
    status: 200,
    summary: "Read the caller's validation and current staleness",
    authority:
      "Current draft.read, same actor and current source access. Passed results recheck candidate/dependency authority.",
    recovery:
      "pending/passed/failed/stale are distinct. 202 alone does not mean passed. Changed revision/program/dependencies/method/runtime requires validation again.",
  },
  {
    operationId: "getHtmlValidationPreview",
    method: "GET",
    path: `${validations}/preview`,
    parameters: { id: htmlValidationRequestSchema.shape.requestId },
    status: 200,
    summary: "Read the PNG evidence of a still-valid passed check",
    authority:
      "Same actor, current draft.read/source/dependency access and passed validation with a stored preview.",
    recovery:
      "Binary image/png; unavailable, stale or missing preview returns 404 JSON. Preview is smoke-test evidence, not visual-quality or live-output approval.",
  },
];
