import { z } from "zod";

/** Changing capture timing, encoding or Runtime versions requires a new method. */
export const THUMBNAIL_METHOD = "chromium-png-webm-v1";
export const thumbnailSizeSchema = z.strictObject({
  width: z.coerce.number().int().min(64).max(512).default(384),
  height: z.coerce.number().int().min(64).max(512).default(216),
});
const mediaSchema = z.strictObject({
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  byteLength: z
    .number()
    .int()
    .positive()
    .max(8 * 1024 * 1024),
  mimeType: z.enum(["image/png", "video/webm"]),
});
export const thumbnailSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    workspaceId: z.string().min(1).max(160),
    kind: z.enum(["native", "html"]),
    id: z.string().min(1).max(160),
    revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    key: z.string().regex(/^[a-f0-9]{64}$/),
    method: z.literal(THUMBNAIL_METHOD),
    width: z.number().int().min(64).max(512),
    height: z.number().int().min(64).max(512),
    durationMs: z.number().int().min(0).max(3000),
    poster: mediaSchema.extend({ mimeType: z.literal("image/png") }),
    motion: mediaSchema
      .extend({ mimeType: z.literal("video/webm") })
      .nullable(),
  })
  .refine(
    (value) =>
      value.motion === null ? value.durationMs === 0 : value.durationMs > 0,
    "thumbnail_motion_duration_mismatch",
  );
export type Thumbnail = z.infer<typeof thumbnailSchema>;
