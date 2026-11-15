import { z } from "zod";

const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const id = z.string().trim().min(1).max(160);
const scope = z.enum(["private", "workspace"]);
export const imageSourceRegionSchema = z
  .strictObject({
    x: z.number().finite().min(0).max(1),
    y: z.number().finite().min(0).max(1),
    width: z.number().finite().positive().max(1),
    height: z.number().finite().positive().max(1),
  })
  .refine((r) => r.x + r.width <= 1 && r.y + r.height <= 1, {
    message: "사진 영역은 원본 범위 안에 있어야 합니다.",
  });
export type ImageSourceRegion = z.infer<typeof imageSourceRegionSchema>;

export const imageAssetMetadataPatchSchema = z.strictObject({
  expectedRevision: revision,
  changes: z
    .strictObject({
      title: z.string().trim().min(1).max(120).optional(),
      programId: id.nullable().optional(),
      description: z.string().max(1200).optional(),
      scope: scope.optional(),
    })
    .refine((changes) => Object.keys(changes).length > 0, {
      message: "변경할 이미지 정보가 필요합니다.",
    }),
});
export type ImageAssetMetadata = {
  revision: number;
  title: string;
  programId: string | null;
  description: string;
  scope: "private" | "workspace";
  updatedAt: string;
};
export type ImageAssetOriginal = {
  fileName: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";
  byteLength: number;
  sha256: string;
  /** Display dimensions after applying the original EXIF orientation. */
  width: number;
  height: number;
  url: string;
};

/** Creates an immutable output file. Never edits the original or an existing descriptor. */
export const imageDerivativeRequestSchema = z.strictObject({
  sourceRegion: imageSourceRegionSchema,
  pixels: z
    .strictObject({
      width: z.number().int().min(1).max(16_384),
      height: z.number().int().min(1).max(16_384),
    })
    .refine((p) => p.width * p.height <= 16_777_216, {
      message: "출력용 사진이 디코딩 한도를 넘습니다.",
    }),
});
export type ImageDerivativeRequest = z.infer<
  typeof imageDerivativeRequestSchema
>;
