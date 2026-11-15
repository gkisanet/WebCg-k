import { z } from "zod";
import { fieldStructureSchema } from "./scene-v3";
import { id, revision } from "./values";

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const ratio = z.number().finite().min(0).max(1);
const point = z.strictObject({ x: ratio, y: ratio });
const coordinate = z.number().finite().min(-1_000_000).max(1_000_000);
const pair = z.tuple([coordinate, coordinate]);
export const normalizedImageRegionSchema = z
  .strictObject({
    x: ratio,
    y: ratio,
    width: ratio.positive(),
    height: ratio.positive(),
  })
  .refine(
    (region) =>
      region.x + region.width <= 1 + 1e-9 &&
      region.y + region.height <= 1 + 1e-9,
    "사진 영역은 원본 범위 안에 있어야 합니다.",
  );
export type NormalizedImageRegion = z.infer<typeof normalizedImageRegionSchema>;
export const staticImageOriginalPixelsSchema = z
  .strictObject({
    width: z.number().int().min(1).max(40_000_000),
    height: z.number().int().min(1).max(40_000_000),
  })
  .refine(
    (size) => size.width * size.height <= 40_000_000,
    "원본 사진은 최대 40 MP입니다.",
  );
export const staticAppearanceSchema = z.strictObject({
  // Unentered trial data preserves each connected node's authoring seed. Once
  // a field is entered, every node linked to it receives that one explicit value.
  contentDefault: z.literal("node").optional(),
  // A persisted one-pixel transparent asset represents an explicitly cleared
  // image field. Other field values still undergo normal resolution checks.
  emptyImage: z.strictObject({ id, revision }).optional(),
  imageOutput: z
    .strictObject({
      source: fieldStructureSchema.options[1].shape.default.unwrap(),
      output: z.strictObject({ id, revision }),
      sourceRegion: normalizedImageRegionSchema,
      crop: normalizedImageRegionSchema,
      originalPixels: staticImageOriginalPixelsSchema.optional(),
    })
    .optional(),
  gradient: z
    .strictObject({
      type: z.enum(["linear", "radial"]),
      edgeFade: z.number().finite().min(1).max(7680).optional(),
      start: point,
      end: point,
      stops: z
        .array(z.strictObject({ offset: ratio, color, opacity: ratio }))
        .min(2)
        .max(32),
    })
    .refine(
      (value) =>
        Math.hypot(value.end.x - value.start.x, value.end.y - value.start.y) >=
        0.01,
      "그라데이션 시작과 끝을 구별하세요.",
    )
    .refine(
      (value) =>
        value.edgeFade === undefined ||
        (value.type === "linear" &&
          value.start.x === 0 &&
          value.start.y === 0.5 &&
          value.end.x === 1 &&
          value.end.y === 0.5),
      "고정 길이 페이드는 오른쪽 수평 그라데이션에 적용합니다.",
    )
    .nullable()
    .optional(),
  stroke: z
    .strictObject({
      color,
      opacity: ratio,
      width: z.number().finite().min(1).max(100),
    })
    .nullable()
    .optional(),
  radius: z.number().finite().min(0).max(1_000_000).optional(),
  // Explicit closed polygon rings, never executable SVG markup or an external URL.
  rings: z
    .array(z.array(pair).min(3).max(4096))
    .min(1)
    .max(128)
    .refine(
      (rings) => rings.reduce((n, ring) => n + ring.length, 0) <= 16384,
      "도형 꼭짓점 한도 초과",
    )
    .optional(),
  text: z
    .strictObject({
      mode: z.enum(["none", "shrink", "wrap", "scale-x"]),
      minimum: z.number().finite().min(8).max(500),
      maxLines: z.number().int().min(1).max(1000),
      trackingPercent: z.number().finite().min(-10).max(100),
      leadingPercent: z.number().finite().min(50).max(300),
      // Imported Scene exposes tracking/leading in pixels. Read the current node
      // metrics after item overrides instead of freezing another unit system.
      metrics: z.literal("node").optional(),
    })
    .optional(),
  imageAdjust: z
    .strictObject({
      brightness: z.number().finite().min(-100).max(100),
      contrast: z.number().finite().min(-100).max(100),
      saturation: z.number().finite().min(-100).max(100),
    })
    .optional(),
});
export type StaticAppearance = z.infer<typeof staticAppearanceSchema>;

export function appearanceKindError(
  kind: string,
  value: StaticAppearance,
): string | null {
  if (kind === "group") return "그룹에는 정적 요소 표현을 지정할 수 없습니다.";
  if (kind === "rect" && value.contentDefault !== undefined)
    return "입력 기본값은 문자와 이미지에만 지정합니다.";
  if (
    kind !== "rect" &&
    (value.radius !== undefined || value.rings !== undefined)
  )
    return "도형 경로와 모서리는 사각형 요소에만 지정합니다.";
  if (kind !== "text" && value.text !== undefined)
    return "문자 배치는 텍스트 요소에만 지정합니다.";
  if (kind !== "image" && value.imageAdjust !== undefined)
    return "사진 보정은 이미지 요소에만 지정합니다.";
  if (kind !== "image" && value.imageOutput !== undefined)
    return "출력 사진의 영역 정보는 이미지에만 지정합니다.";
  if (kind !== "image" && value.emptyImage !== undefined)
    return "빈 사진 참조는 이미지 요소에만 지정합니다.";
  if (kind === "image" && (value.gradient || value.stroke))
    return "이미지의 채우기와 외곽선은 지원하지 않습니다.";
  return null;
}

export const requiresImageOutputRuntime = (
  appearance: StaticAppearance | undefined,
) =>
  appearance?.text?.metrics === "node" || appearance?.imageOutput !== undefined;
