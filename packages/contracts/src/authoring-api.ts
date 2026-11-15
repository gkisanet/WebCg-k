import { z } from "zod";
import { graphicDraftSchema, graphicPublicationSchema } from "./authoring";
import {
  automationApiSchemas,
  automationOperationKeySchema,
} from "./automation-api";

const id = z.string().min(1).max(160);
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const scope = z.enum(["workspace", "private"]);
const access = z.strictObject({ scope, ownerActorId: id.nullable() });
export const nativeDraftActionSchema = z.enum([
  "draft.create",
  "draft.save",
  "draft.archive",
]);
export const nativeDraftRecordSchema = z.strictObject({
  draft: graphicDraftSchema,
  archived: z.boolean(),
  access,
});
export const nativePublicationRecordSchema = z.strictObject({
  publication: graphicPublicationSchema,
  draft: graphicDraftSchema,
});
export const nativeCreateRequestSchema = z.strictObject({
  draft: graphicDraftSchema,
  access: z.strictObject({ scope }).optional(),
  source: z.strictObject({ id, revision: revision.min(1) }).optional(),
  designBinding: z
    .strictObject({
      programId: id,
      designId: id,
      expectedRevision: revision,
      slotId: id,
    })
    .optional(),
});
export const nativeSaveRequestSchema = z.strictObject({
  expectedRevision: revision,
  draft: graphicDraftSchema,
});
export const nativeRevisionRequestSchema = z.strictObject({
  expectedRevision: revision,
});
export const nativeInspectRequestSchema = z.strictObject({ revision });
export const nativePublishRequestSchema = nativeRevisionRequestSchema.extend({
  disclosure: z.strictObject({ candidateDigest: digest }).optional(),
});
const page = z.strictObject({
  after: id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const nativeDraftQuerySchema = page.extend({
  scope: z.enum(["all", "workspace", "private"]).optional(),
});
export const nativePublicationQuerySchema = page.extend({
  q: z.string().trim().max(160).optional(),
  programId: id.optional(),
});
export const nativeRevisionsQuerySchema = page.extend({
  after: z.coerce.number().int().min(2).max(Number.MAX_SAFE_INTEGER).optional(),
});
export const nativeHistoryQuerySchema = page.extend({
  after: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,18})$/)
    .pipe(z.string().refine((v) => BigInt(v) <= 9223372036854775807n))
    .default("0"),
});
const dependency = z.strictObject({
  id,
  revision,
  kind: z.enum(["image", "font"]),
  name: z.string(),
  sha256: digest,
  byteLength: z.number().int().nonnegative(),
  workspaceUsable: z.boolean(),
});
const publicationSummary = z.strictObject({
  sourceDraftAccessible: z.boolean(),
  graphicId: id,
  revision,
  metadata: graphicPublicationSchema.shape.metadata,
  sourceDraft: graphicPublicationSchema.shape.sourceDraft,
  createdAt: z.string().datetime(),
  fieldCount: z.number().int().nonnegative(),
  width: z.number().positive(),
  height: z.number().positive(),
});
export const nativeShareSettingsSchema = z
  .strictObject({
    expectedShareRevision: z
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER - 1),
    active: z.boolean(),
    allowFork: z.boolean().default(true),
    allowReshare: z.boolean().default(false),
  })
  .refine(
    (v) => !v.active || (v.allowFork && !v.allowReshare),
    "Global sharing permits imports and restricts re-sharing by policy.",
  );
export const nativeShareRequestSchema = nativeShareSettingsSchema.safeExtend({
  candidateDigest: digest.optional(),
});
export const nativeCopyRequestSchema = z.strictObject({
  title: z.string().trim().min(1).max(160),
  scope,
  programId: id.nullable(),
});
const share = z.strictObject({
  id: id.nullable(),
  graphicId: id,
  graphicRevision: revision,
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  active: z.boolean(),
  allowFork: z.boolean(),
  allowReshare: z.boolean(),
});
export const nativeResourceInfoRequestSchema = z.strictObject({
  expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  changes: z.strictObject({ description: z.string().max(1200) }),
});
const resourceInfo = z.strictObject({
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  description: z.string().max(1200),
  updatedAt: z.string().datetime().nullable(),
});
const unknownReceipt = z.strictObject({ status: z.literal("unknown") });
export const nativeAuthoringReceiptSchema = z.union([
  unknownReceipt,
  z.strictObject({
    status: z.literal("committed"),
    action: z.literal("graphic.share.update"),
    key: automationOperationKeySchema,
    result: share,
  }),
  z.strictObject({
    status: z.literal("committed"),
    action: z.literal("publication.copy"),
    key: automationOperationKeySchema,
    result: nativeDraftRecordSchema,
  }),
  z.strictObject({
    status: z.literal("committed"),
    action: z.literal("graphic.resource.metadata"),
    key: automationOperationKeySchema,
    result: resourceInfo,
  }),
  z.strictObject({
    status: z.literal("committed"),
    action: nativeDraftActionSchema,
    key: automationOperationKeySchema,
    result: nativeDraftRecordSchema,
  }),
  z.strictObject({
    status: z.literal("committed"),
    action: z.literal("publication.create"),
    key: automationOperationKeySchema,
    result: nativePublicationRecordSchema,
  }),
]);
export const authoringApiSchemas = {
  ResourceInfo: resourceInfo,
  ResourceInfoRequest: nativeResourceInfoRequestSchema,
  Create: nativeCreateRequestSchema,
  Save: nativeSaveRequestSchema,
  Revision: nativeRevisionRequestSchema,
  InspectRequest: nativeInspectRequestSchema,
  Publish: nativePublishRequestSchema,
  Draft: nativeDraftRecordSchema,
  PublicationRecord: nativePublicationRecordSchema,
  Publication: graphicPublicationSchema,
  DraftPage: z.strictObject({
    items: z
      .array(
        z.strictObject({
          access,
          id,
          graphicId: id,
          revision,
          metadata: graphicDraftSchema.shape.metadata,
          updatedAt: z.string().datetime(),
        }),
      )
      .max(100),
    nextCursor: id.nullable(),
  }),
  PublicationPage: z.strictObject({
    items: z.array(publicationSummary).max(100),
    nextCursor: id.nullable(),
  }),
  History: z.strictObject({
    items: z
      .array(
        z.strictObject({
          id: z.string().regex(/^[1-9][0-9]*$/),
          actorId: id,
          action: z.enum([
            "draft.create",
            "draft.save",
            "draft.archive",
            "publication.copy",
          ]),
          beforeRevision: revision.nullable(),
          afterRevision: revision,
          changedSections: z.array(z.string()),
          createdAt: z.string().datetime(),
        }),
      )
      .max(100),
    nextCursor: z
      .string()
      .regex(/^[1-9][0-9]*$/)
      .nullable(),
  }),
  DesignUsage: z.strictObject({
    graphicId: id,
    inUse: z.boolean(),
    programIds: z.array(id),
  }),
  Usage: z.strictObject({
    graphicId: id,
    items: z.array(
      z.strictObject({
        cuesheetId: id,
        itemId: id,
        revision,
        title: z.string(),
      }),
    ),
  }),
  Inspection: z.strictObject({
    draftId: id,
    revision,
    kind: z.literal("structural-only"),
    diagnostics: z.array(
      z.strictObject({
        code: z.enum([
          "definition_invalid",
          "form_invalid",
          "element_metadata_invalid",
          "bound_formatting",
          "unbound_field",
        ]),
        severity: z.enum(["error", "warning"]),
        path: z.array(z.union([z.string(), z.number()])),
        message: z.string(),
      }),
    ),
  }),
  AssetInspection: z.strictObject({
    draftId: id,
    revision,
    kind: z.literal("asset-integrity-only"),
    status: z.enum(["blocked", "ready"]),
    diagnostics: z.array(
      z.strictObject({
        code: z.string(),
        path: z.array(z.union([z.string(), z.number()])),
      }),
    ),
  }),
  Preparation: z.strictObject({
    draftId: id,
    draftRevision: revision,
    title: z.string(),
    publicationRevision: revision,
    candidateDigest: digest,
    assets: z.array(dependency),
    motionCandidate: graphicPublicationSchema.optional(),
  }),
  ShareSettings: nativeShareSettingsSchema,
  ShareRequest: nativeShareRequestSchema,
  Copy: nativeCopyRequestSchema,
  Share: share,
  SharePreparation: z.strictObject({
    current: share,
    settings: nativeShareSettingsSchema,
    candidateDigest: digest.nullable(),
    assets: z.array(
      dependency.extend({
        permission: z.strictObject({
          revision,
          sha256: digest,
          allowPreview: z.boolean(),
          allowTransfer: z.boolean(),
          allowReshare: z.boolean(),
        }),
      }),
    ),
    disclosure: z
      .strictObject({
        title: z.string(),
        definition: graphicPublicationSchema.shape.definition,
        form: graphicPublicationSchema.shape.form,
        elementMetadata: graphicPublicationSchema.shape.elementMetadata,
      })
      .nullable(),
  }),
  Receipt: nativeAuthoringReceiptSchema,
  ApiError: automationApiSchemas.ApiError,
};
export type AuthoringApiSchemaName = keyof typeof authoringApiSchemas;
export type AuthoringApiOperation = {
  operationId: string;
  method: "GET" | "POST" | "PUT";
  path: string;
  summary: string;
  status: 200 | 201;
  body?: AuthoringApiSchemaName;
  response: AuthoringApiSchemaName;
  query?: z.ZodObject;
  parameters?: Record<string, z.ZodType>;
  idempotencyKey?: boolean;
  authority: string;
  recovery: string;
};
const base = "/workspaces/{workspaceId}";
const drafts = `${base}/drafts`,
  draft = `${drafts}/{draftId}`,
  pubs = `${base}/publications`,
  pub = `${pubs}/{graphicId}`,
  exact = `${pub}/revisions/{graphicRevision}`;
const read =
  "Current draft.read and source access. Private drafts are owner-only; workspace publications remain independently readable.";
const edit =
  "Current draft.read + draft.edit and accessible source; exact revision and identity are enforced.";
const publish =
  "Current draft.read + graphic.publish; private/static dependencies require asset.use. Exact source and candidate are checked transactionally.";
const retry =
  "Keep the original actor/workspace/action/key/path/body. Recover through operations/{action}/{key}; unknown does not exclude an in-flight commit. Historical receipt is not current revision.";
const rows: AuthoringApiOperation[] = [
  {
    operationId: "listNativeDrafts",
    method: "GET",
    path: drafts,
    summary: "List accessible native drafts",
    query: nativeDraftQuerySchema,
    response: "DraftPage",
    status: 200,
    authority: read,
    recovery:
      "Continue with nextCursor as after; revisions are not frozen across pages.",
  },
  {
    operationId: "createNativeDraft",
    method: "POST",
    path: drafts,
    summary: "Create a native draft",
    body: "Create",
    response: "Draft",
    status: 201,
    idempotencyKey: true,
    authority: edit,
    recovery: retry,
  },
  {
    operationId: "getNativeDraft",
    method: "GET",
    path: draft,
    summary: "Read current native draft",
    response: "Draft",
    status: 200,
    authority: read,
    recovery: "Read current revision before edits.",
  },
  {
    operationId: "saveNativeDraft",
    method: "PUT",
    path: draft,
    summary: "Save an exact native draft revision",
    body: "Save",
    response: "Draft",
    status: 200,
    idempotencyKey: true,
    authority: edit,
    recovery: retry,
  },
  {
    operationId: "archiveNativeDraft",
    method: "POST",
    path: `${draft}/archive`,
    summary: "Archive a native draft",
    body: "Revision",
    response: "Draft",
    status: 200,
    idempotencyKey: true,
    authority: edit,
    recovery: retry,
  },
  {
    operationId: "inspectNativeDraft",
    method: "POST",
    path: `${draft}/inspect`,
    summary: "Inspect source structure",
    body: "InspectRequest",
    response: "Inspection",
    status: 200,
    authority: read,
    recovery:
      "Structural diagnostics only; this is not rendering or publication.",
  },
  {
    operationId: "inspectNativeAssets",
    method: "POST",
    path: `${draft}/assets/inspect`,
    summary: "Inspect native asset dependencies",
    body: "InspectRequest",
    response: "AssetInspection",
    status: 200,
    authority: `${read} asset.use required.`,
    recovery:
      "Asset integrity only; rerun after fixing dependencies. No browser quality check.",
  },
  {
    operationId: "prepareNativePublication",
    method: "POST",
    path: `${draft}/publish/prepare`,
    summary: "Review native publication candidate",
    body: "Revision",
    response: "Preparation",
    status: 200,
    authority: `${publish} asset.use required.`,
    recovery:
      "Only private drafts or native motion drafts. No write. Reprepare after a revision/candidate conflict; private publish binds the reviewed digest.",
  },
  {
    operationId: "publishNativeDraft",
    method: "POST",
    path: `${draft}/publish`,
    summary: "Publish immutable native graphic",
    body: "Publish",
    response: "PublicationRecord",
    status: 201,
    idempotencyKey: true,
    authority: publish,
    recovery: `${retry} action=publication.create. Publication advances the draft revision and baseline atomically; existing usages stay pinned.`,
  },
  {
    operationId: "nativeDraftDesignUsage",
    method: "GET",
    path: `${draft}/design-usage`,
    summary: "Read current and historical theme usage",
    response: "DesignUsage",
    status: 200,
    authority: read,
    recovery: "Includes pending/current/historical program design references.",
  },
  {
    operationId: "nativeDraftHistory",
    method: "GET",
    path: `${draft}/history`,
    summary: "Read draft audit history",
    response: "History",
    query: nativeHistoryQuerySchema,
    status: 200,
    authority: read,
    recovery:
      "Ascending audit ID cursor; publication events belong to the graphic, not this draft history.",
  },
  {
    operationId: "listNativePublications",
    method: "GET",
    path: pubs,
    summary: "List latest native publications",
    response: "PublicationPage",
    query: nativePublicationQuerySchema,
    status: 200,
    authority: read,
    recovery:
      "ID cursor; archived source releases are excluded from this list.",
  },
  {
    operationId: "getNativePublication",
    method: "GET",
    path: pub,
    summary: "Read latest native publication",
    response: "Publication",
    status: 200,
    authority: read,
    recovery:
      "Latest can move. Pin definition.id/revision for reproducible use.",
  },
  {
    operationId: "nativePublicationRevisions",
    method: "GET",
    path: `${pub}/revisions`,
    summary: "List native publication revisions",
    response: "PublicationPage",
    query: nativeRevisionsQuerySchema,
    status: 200,
    authority: read,
    recovery:
      "Descending revisions: pass nextCursor as after. Missing initial list returns 404; end page is empty.",
  },
  {
    operationId: "getExactNativePublication",
    method: "GET",
    path: exact,
    summary: "Read immutable native publication revision",
    response: "Publication",
    status: 200,
    authority: read,
    recovery: "Pinned immutable revision; source access is independent.",
  },
  {
    operationId: "nativePublicationUsage",
    method: "GET",
    path: `${pub}/usage`,
    summary: "Read native graphic cuesheet references",
    response: "Usage",
    status: 200,
    authority: read,
    recovery:
      "Legacy unpaginated list; empty does not prove the graphic exists.",
  },
];
const sharing =
  "Current draft.read + graphic.share; activating/reviewing active sharing also requires asset.use and explicit external asset permissions.";
rows.push(
  {
    operationId: "getNativeResourceInfo",
    method: "GET",
    path: `${draft}/resource-info`,
    summary: "Read library description",
    response: "ResourceInfo",
    status: 200,
    authority: read,
    recovery:
      "Metadata revision starts at 0 and is independent of draft revision.",
  },
  {
    operationId: "updateNativeResourceInfo",
    method: "PUT",
    path: `${draft}/resource-info`,
    summary: "Update library description",
    body: "ResourceInfoRequest",
    response: "ResourceInfo",
    status: 200,
    idempotencyKey: true,
    authority: edit,
    recovery: `${retry} action=graphic.resource.metadata. Identical description keeps metadata revision unchanged.`,
  },

  {
    operationId: "getNativeShare",
    method: "GET",
    path: `${exact}/share`,
    summary: "Read native external sharing settings",
    response: "Share",
    status: 200,
    authority: sharing,
    recovery: "Unconfigured share has null id and revision 0.",
  },
  {
    operationId: "prepareNativeShare",
    method: "POST",
    path: `${exact}/share/prepare`,
    summary: "Review native sharing candidate",
    body: "ShareSettings",
    response: "SharePreparation",
    status: 200,
    authority: sharing,
    recovery:
      "Review settings and dependency permission digest; this is not external transport.",
  },
  {
    operationId: "updateNativeShare",
    method: "PUT",
    path: `${exact}/share`,
    summary: "Update native sharing settings",
    body: "ShareRequest",
    response: "Share",
    status: 200,
    idempotencyKey: true,
    authority: sharing,
    recovery: `${retry} action=graphic.share.update.`,
  },
  {
    operationId: "copyNativePublication",
    method: "POST",
    path: `${exact}/copies`,
    summary: "Copy a native publication into a new draft",
    body: "Copy",
    response: "Draft",
    status: 201,
    idempotencyKey: true,
    authority:
      "Current draft.read + draft.edit and asset.use; asset usage and provenance are checked.",
    recovery: `${retry} action=publication.copy. Copy retains immutable source provenance.`,
  },
);
export const authoringApiOperations: readonly AuthoringApiOperation[] =
  rows.map((op) => ({
    ...op,
    ...(op.path.includes("{graphicRevision}")
      ? { parameters: { graphicRevision: z.coerce.number().pipe(revision) } }
      : {}),
  }));
