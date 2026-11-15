import { z } from "zod";
import { automationApiSchemas } from "./automation-api";
import { OPERATION_RESULT_CHUNK_BYTES } from "./operation-api";

const id = z.string().min(1).max(160);
const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const documentIdentitySchema = z.strictObject({
  workspaceId: id,
  kind: z.enum(["playout-project", "native-publication"]),
  id,
  revision,
});
export type DocumentIdentity = z.infer<typeof documentIdentitySchema>;
export const documentParamsSchema = documentIdentitySchema.extend({
  revision: z.coerce.number().pipe(revision),
});
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const size = z
  .number()
  .int()
  .positive()
  .max(128 * 1024 * 1024);
export const documentManifestSchema = documentIdentitySchema.extend({
  encoding: z.literal("canonical-json-utf8"),
  sha256: digest,
  byteLength: size,
  chunkBytes: z.literal(OPERATION_RESULT_CHUNK_BYTES),
});
export const documentChunkSchema = documentIdentitySchema.extend({
  encoding: z.literal("base64"),
  sha256: digest,
  byteLength: size,
  offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  nextOffset: size.nullable(),
  data: z
    .string()
    .min(4)
    .max(Math.ceil(OPERATION_RESULT_CHUNK_BYTES / 3) * 4)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
export const documentApiSchemas = {
  ApiError: automationApiSchemas.ApiError,
  Manifest: documentManifestSchema,
  Chunk: documentChunkSchema,
};
const path =
  "/workspaces/{workspaceId}/document-transfers/{kind}/{id}/{revision}";
export const documentApiOperations = [
  {
    operationId: "getDocumentManifest",
    method: "GET" as const,
    path,
    response: "Manifest" as const,
  },
  {
    operationId: "getDocumentChunk",
    method: "GET" as const,
    path: `${path}/chunks`,
    response: "Chunk" as const,
  },
];
