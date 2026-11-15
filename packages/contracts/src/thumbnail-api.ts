import { z } from "zod";
import { automationApiSchemas } from "./automation-api";
import { thumbnailSchema, thumbnailSizeSchema } from "./thumbnails";
import { id } from "./values";

export const thumbnailParamsSchema = z.object({
  workspaceId: id,
  kind: z.enum(["native", "html"]),
  id,
  revision: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
export const thumbnailMediaQuerySchema = thumbnailSizeSchema.extend({
  key: z.string().regex(/^[a-f0-9]{64}$/),
});
export const thumbnailApiSchemas = {
  ApiError: automationApiSchemas.ApiError,
  Thumbnail: thumbnailSchema,
};
export type ThumbnailApiOperation = {
  operationId: string;
  method: "GET";
  path: string;
  summary: string;
  response?: keyof typeof thumbnailApiSchemas;
  outputMime?: "image/png" | "video/webm";
  query: typeof thumbnailSizeSchema | typeof thumbnailMediaQuerySchema;
  status: 200;
  bodyLimit: number;
  authority: string;
  recovery: string;
};
const base =
  "/workspaces/{workspaceId}/thumbnails/{kind}/{id}/revisions/{revision}";
export const thumbnailApiOperations: readonly ThumbnailApiOperation[] = [
  {
    operationId: "getPublicationThumbnail",
    path: base,
    response: "Thumbnail",
    query: thumbnailSizeSchema,
    summary: "Generate or read a pinned publication thumbnail",
    recovery:
      "Synchronous GET may capture and cache derived media. Retry metadata after unavailable/busy; no authoring write or operation receipt is created. No pending/202 status. Keep the exact kind, ID, revision and requested dimensions.",
  },
  {
    operationId: "getThumbnailPoster",
    path: `${base}/poster`,
    outputMime: "image/png",
    query: thumbnailMediaQuerySchema,
    summary: "Read verified PNG thumbnail bytes",
    recovery:
      "Use the metadata key and the same width/height. No capture is started. On 404 (missing/invalid cache or stale key), fetch metadata again; do not substitute another revision.",
  },
  {
    operationId: "getThumbnailMotion",
    path: `${base}/motion`,
    outputMime: "video/webm",
    query: thumbnailMediaQuerySchema,
    summary: "Read verified WebM thumbnail bytes",
    recovery:
      "Only request when metadata.motion is non-null. Use the same key and dimensions. Static captures or evicted cache return 404. Re-fetch metadata before retrying missing media.",
  },
].map(
  (op) =>
    ({
      ...op,
      method: "GET",
      status: 200,
      bodyLimit: 2 * 1024 * 1024,
      authority:
        "Current draft.read and asset.use; publication and every dependency are checked before and after cache/capture access. Cache keys are not access credentials.",
    }) as ThumbnailApiOperation,
);
