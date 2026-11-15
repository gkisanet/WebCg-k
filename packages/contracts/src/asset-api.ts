import { z } from "zod";
import {
  automationApiSchemas,
  automationOperationKeySchema,
} from "./automation-api";
import {
  imageAssetMetadataPatchSchema,
  imageDerivativeRequestSchema,
  imageSourceRegionSchema,
} from "./image-asset-metadata";
import { sceneDocumentStructureSchema } from "./scene-v3";
import { svgSourceSchema } from "./svg";

const id = z.string().min(1).max(160),
  revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const digest = z.string().regex(/^[0-9a-f]{64}$/),
  scope = z.enum(["private", "workspace"]);
const size = z.number().int().positive();
const pixels = z.strictObject({ width: size, height: size });
const reference = z.strictObject({ id, revision });
export const assetWriteActionSchema = z.enum([
  "asset.image.upload",
  "asset.font.register",
  "asset.font.upload",
  "asset.image.derivative",
]);
export const assetFontInfoSchema = z.strictObject({
  family: z.string().min(1).max(160),
  subfamily: z.string().max(160),
  postscript: z.string().max(160),
  weight: z.number().int().min(100).max(900),
  style: z.enum(["normal", "italic"]),
  variable: z.boolean(),
});
export const assetFontUploadQuerySchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  license: z.string().trim().min(1).max(2000),
  source: z
    .union([z.literal(""), z.url().refine((v) => v.startsWith("https://"))])
    .default(""),
  rightsConfirmed: z.preprocess(
    (v) => (v === "true" ? true : v),
    z.literal(true),
  ),
  scope: scope.default("workspace"),
});
export const assetImageUploadMetadataSchema = z.strictObject({
  fileName: z
    .string()
    .min(1)
    .max(255)
    .refine((name) =>
      [...name].every(
        (letter) =>
          letter !== "/" &&
          letter !== "\\" &&
          letter.charCodeAt(0) >= 32 &&
          letter.charCodeAt(0) !== 127,
      ),
    )
    .optional(),
  programId: z.string().trim().min(1).max(160).nullable().optional(),
  description: z.string().max(1200).optional(),
});
// Route parsing precedes the existing service's stricter filename/program validation.
export const assetImageUploadQuerySchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  scope: scope.optional(),
  fileName: z.string().min(1).max(255).optional(),
  programId: id.nullable().optional(),
  description: z.string().max(1200).optional(),
});
export const assetPageQuerySchema = z.strictObject({
  kind: z.enum(["image", "font"]).optional(),
  after: id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  scope: z.enum(["all", "workspace", "private"]).optional(),
});
export const assetResolveRequestSchema = z.strictObject({
  images: z.array(reference).max(128),
  fonts: z.array(reference).max(64),
  usage: z.enum(["personal", "workspace"]).optional(),
});
export const assetRegisterFontRequestSchema = z.strictObject({
  registeredKey: z.string().max(100),
});
export const assetOriginalSchema = z.strictObject({
  fileName: z.string().min(1).max(255),
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp", "image/svg+xml"]),
  byteLength: size.max(20 * 1024 * 1024),
  sha256: digest,
  width: size,
  height: size,
  url: z.string().min(1),
});
export const assetMetadataSchema = z.strictObject({
  revision,
  title: z.string().min(1).max(120),
  programId: id.nullable(),
  description: z.string().max(1200),
  scope,
  updatedAt: z.string().datetime({ offset: true }),
});
const base = z.strictObject({
  workspaceId: id,
  id,
  revision: z.literal(1),
  name: z.string().min(1).max(160),
  sha256: digest,
  byteLength: size,
});
export const storedImageAssetSchema = base.extend({
  kind: z.literal("image"),
  mimeType: z.literal("image/png"),
  width: size,
  height: size,
  descriptor: sceneDocumentStructureSchema.shape.assets.element,
  original: assetOriginalSchema.optional(),
  vector: svgSourceSchema.optional(),
  derivedFrom: z
    .strictObject({
      asset: reference,
      sourceRegion: imageSourceRegionSchema,
      originalPixels: pixels,
    })
    .optional(),
});
export const storedFontAssetSchema = base.extend({
  kind: z.literal("font"),
  mimeType: z.enum(["font/woff2", "font/woff", "font/ttf", "font/otf"]),
  registeredKey: z.string().max(100).optional(),
  fontInfo: assetFontInfoSchema.optional(),
  license: z.string().min(1).max(2000),
  source: z.string(),
  descriptor: sceneDocumentStructureSchema.shape.fonts.element,
});
export const storedAssetSchema = z.discriminatedUnion("kind", [
  storedImageAssetSchema,
  storedFontAssetSchema,
]);
const access = z.strictObject({
  scope: z.enum(["workspace", "private"]),
  ownerActorId: id.nullable(),
  workspaceUsable: z.boolean(),
});
export const imageAssetRecordSchema = storedImageAssetSchema.extend({
  access,
  metadata: assetMetadataSchema.optional(),
});
export const fontAssetRecordSchema = storedFontAssetSchema.extend({ access });
export const assetRecordSchema = z.discriminatedUnion("kind", [
  imageAssetRecordSchema,
  fontAssetRecordSchema,
]);
export const assetDerivativeResultSchema = z.strictObject({
  asset: imageAssetRecordSchema.required({ derivedFrom: true }),
  sourceRegion: imageSourceRegionSchema,
  pixels,
  originalPixels: pixels,
});
export const assetRegisteredFontKeySchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,99}$/);
const registeredFont = z.strictObject({
  key: assetRegisteredFontKeySchema,
  name: z.string().min(1).max(160),
  weight: z.number().int().min(100).max(900),
  style: z.enum(["normal", "italic"]),
  license: z.string().min(1).max(2000),
  source: z.url(),
  sha256: digest,
  editorFace: z
    .strictObject({
      family: z.string(),
      weight: z.number().int().min(100).max(900),
    })
    .optional(),
  registration: z
    .strictObject({
      assetId: id,
      archivedAt: z.string().datetime({ offset: true }).nullable(),
    })
    .optional(),
});
export const assetReceiptSchema = z.union([
  z.strictObject({ status: z.literal("unknown") }),
  z.strictObject({
    status: z.literal("committed"),
    action: z.enum(["asset.image.upload", "asset.image.metadata"]),
    key: automationOperationKeySchema,
    result: imageAssetRecordSchema,
  }),
  z.strictObject({
    status: z.literal("committed"),
    action: z.enum(["asset.font.register", "asset.font.upload"]),
    key: automationOperationKeySchema,
    result: fontAssetRecordSchema,
  }),
  z.strictObject({
    status: z.literal("committed"),
    action: z.literal("asset.image.derivative"),
    key: automationOperationKeySchema,
    result: assetDerivativeResultSchema,
  }),
]);
export const assetApiSchemas = {
  Record: assetRecordSchema,
  Image: imageAssetRecordSchema,
  Font: fontAssetRecordSchema,
  Page: z.strictObject({
    items: z.array(assetRecordSchema).max(100),
    nextCursor: id.nullable(),
  }),
  RegisteredFonts: z.strictObject({ items: z.array(registeredFont).max(256) }),
  RegisterFont: assetRegisterFontRequestSchema,
  Resolve: assetResolveRequestSchema,
  Resolved: z.strictObject({
    images: z.array(imageAssetRecordSchema).max(128),
    fonts: z.array(fontAssetRecordSchema).max(64),
  }),
  MetadataPatch: imageAssetMetadataPatchSchema,
  DerivativeRequest: imageDerivativeRequestSchema,
  Derivative: assetDerivativeResultSchema,
  Receipt: assetReceiptSchema,
  ApiError: automationApiSchemas.ApiError,
};
export type AssetApiSchemaName = keyof typeof assetApiSchemas;
export type AssetApiOperation = {
  operationId: string;
  method: "GET" | "POST" | "PATCH";
  path: string;
  summary: string;
  status: 200 | 201;
  body?: AssetApiSchemaName;
  response?: AssetApiSchemaName;
  query?: z.ZodObject;
  inputMime?: readonly string[];
  outputMime?: readonly string[];
  attachment?: boolean;
  idempotencyKey?: boolean;
  bodyLimit?: number;
  authority: string;
  recovery: string;
};
const workspace = "/workspaces/{workspaceId}",
  assets = `${workspace}/assets`,
  current = `${assets}/{assetId}/revisions/{assetRevision}`;
const read =
  "Current asset.use and workspace membership; original/private and workspace output access are checked separately.";
const write =
  "Current asset.use + asset.upload and workspace membership; current source access required for derivatives/metadata.";
const retry =
  "Retain original actor/workspace/action/key, exact bytes and all metadata. Query operations/{action}/{key}. unknown does not exclude an in-flight commit. Never replace the key solely after a lost response.";
export const assetApiOperations: readonly AssetApiOperation[] = [
  {
    operationId: "listAssets",
    method: "GET",
    path: assets,
    summary: "List accessible image/font assets",
    status: 200,
    query: assetPageQuerySchema,
    response: "Page",
    authority: read,
    recovery:
      "ID cursor; derivatives are excluded. workspaceUsable may result from a publication grant without access to raw originals.",
  },
  {
    operationId: "uploadImage",
    method: "POST",
    path: `${assets}/images`,
    summary: "Upload image bytes and retain original",
    status: 201,
    query: assetImageUploadQuerySchema,
    response: "Image",
    inputMime: ["image/png", "image/jpeg", "image/webp", "image/svg+xml"],
    bodyLimit: 20 * 1024 * 1024,
    idempotencyKey: true,
    authority: write,
    recovery: `${retry} action=asset.image.upload. Output is normalized PNG; original bytes remain separate.`,
  },
  {
    operationId: "listRegisteredFonts",
    method: "GET",
    path: `${workspace}/registered-fonts`,
    summary: "List operator-approved fonts without filesystem paths",
    status: 200,
    response: "RegisteredFonts",
    authority: read,
    recovery: "Allowlist only. Refresh after operator catalog changes.",
  },
  {
    operationId: "getRegisteredFontContent",
    method: "GET",
    path: `${workspace}/registered-fonts/{registeredKey}/content`,
    summary: "Preview approved font bytes before workspace registration",
    status: 200,
    outputMime: ["font/woff2"],
    authority:
      "Current asset.use and workspace membership; font.register is not required.",
    recovery:
      "Read-only catalog preview; no workspace asset or receipt is created. Only exact approved bytes are returned. Retry the same key after a failed download.",
  },
  {
    operationId: "registerFont",
    method: "POST",
    path: `${assets}/fonts`,
    summary: "Register an approved font in this workspace",
    status: 201,
    body: "RegisterFont",
    response: "Font",
    idempotencyKey: true,
    authority: "Current asset.use + font.register.",
    recovery: `${retry} action=asset.font.register. A new key cannot register the same catalog key twice; archived registration must be restored/purged through resource lifecycle.`,
  },
  {
    operationId: "uploadFont",
    method: "POST",
    path: `${assets}/fonts/upload`,
    summary: "Upload and inspect font bytes",
    status: 201,
    query: assetFontUploadQuerySchema,
    response: "Font",
    inputMime: [
      "application/octet-stream",
      "font/woff2",
      "font/woff",
      "font/ttf",
      "font/otf",
      "image/png",
      "image/jpeg",
      "image/webp",
    ],
    bodyLimit: 8 * 1024 * 1024,
    idempotencyKey: true,
    authority:
      "Current asset.use + font.register + asset.upload and explicit rightsConfirmed=true.",
    recovery: `${retry} action=asset.font.upload. Recommended Content-Type is application/octet-stream; actual font format is detected from bytes, not the request MIME label.`,
  },
  {
    operationId: "resolveAssets",
    method: "POST",
    path: `${assets}/resolve`,
    summary: "Resolve exact image/font references under usage authority",
    status: 200,
    body: "Resolve",
    response: "Resolved",
    authority: read,
    recovery:
      "Duplicate IDs per kind return 400. Missing/wrong-kind/inaccessible reference returns 404 for the whole request.",
  },
  {
    operationId: "getAsset",
    method: "GET",
    path: current,
    summary: "Read accessible exact asset metadata",
    status: 200,
    response: "Record",
    authority: read,
    recovery:
      "Content revision is immutable; metadata revision and access can change.",
  },
  {
    operationId: "getAssetContent",
    method: "GET",
    path: `${current}/content`,
    summary: "Read immutable output bytes",
    status: 200,
    outputMime: [
      "image/png",
      "font/woff2",
      "font/woff",
      "font/ttf",
      "font/otf",
    ],
    authority: read,
    recovery:
      "Receive the full verified binary stream and validate byteLength/SHA-256. A disconnect or failed chunk requires retrying the same immutable URL under current access; no Range/resume contract. Failure must not be interpreted as empty content.",
  },
  {
    operationId: "updateImageMetadata",
    method: "PATCH",
    path: `${current}/metadata`,
    summary: "Update image title/program/description or grant workspace access",
    status: 200,
    body: "MetadataPatch",
    response: "Image",
    idempotencyKey: true,
    authority: write,
    recovery: `${retry} action=asset.image.metadata. expectedRevision is metadata revision, not content revision. Workspace sharing cannot be reverted to private here. Receipt is the historical patch result.`,
  },
  {
    operationId: "getImageOriginal",
    method: "GET",
    path: `${current}/original`,
    summary: "Download original image bytes with separate source authority",
    status: 200,
    outputMime: ["image/png", "image/jpeg", "image/webp", "image/svg+xml"],
    attachment: true,
    authority: read,
    recovery:
      "Publication output grants alone are insufficient. No original or no original authority returns 404. Filename is encoded attachment metadata; never a filesystem path.",
  },
  {
    operationId: "createImageDerivative",
    method: "POST",
    path: `${current}/derivatives`,
    summary: "Create immutable cropped/scaled output from oriented original",
    status: 201,
    body: "DerivativeRequest",
    response: "Derivative",
    idempotencyKey: true,
    authority: write,
    recovery: `${retry} action=asset.image.derivative. Requires original access; source remains unchanged. Actual output pixels may be smaller than the requested maximum.`,
  },
];
