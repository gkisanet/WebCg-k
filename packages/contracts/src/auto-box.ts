import { z } from "zod";

const size = z.number().finite().min(1).max(7680);
const inset = z.number().finite().min(0).max(1000);
/** An explicit two-child layout. The rectangle retains its complete paint/effects. */
export const autoBoxSchema = z
  .strictObject({
    textId: z.string().min(1).max(160),
    backgroundId: z.string().min(1).max(160),
    width: z.enum(["hug", "fixed"]),
    height: z.enum(["hug", "fixed"]),
    minWidth: size,
    maxWidth: size,
    minHeight: size,
    maxHeight: size,
    padding: z.strictObject({
      top: inset,
      right: inset,
      bottom: inset,
      left: inset,
    }),
    anchor: z.strictObject({
      x: z.union([z.literal(0), z.literal(0.5), z.literal(1)]),
      y: z.union([z.literal(0), z.literal(0.5), z.literal(1)]),
    }),
    verticalAlign: z.enum(["top", "middle", "bottom"]),
    textFit: z.enum(["none", "wrap", "shrink"]),
    minFontSize: z.number().finite().min(8).max(500),
    maxLines: z.number().int().min(1).max(10),
  })
  .superRefine((box, context) => {
    for (const [min, max, inset] of [
      [box.minWidth, box.maxWidth, box.padding.left + box.padding.right],
      [box.minHeight, box.maxHeight, box.padding.top + box.padding.bottom],
    ] as const)
      if (min > max || max <= inset)
        context.addIssue({
          code: "custom",
          message: "최소 크기와 최대 크기, 안쪽 여백을 확인하세요.",
        });
    if (box.textId === box.backgroundId)
      context.addIssue({
        code: "custom",
        message: "텍스트와 배경은 서로 다른 요소입니다.",
      });
  });
export type AutoBox = z.infer<typeof autoBoxSchema>;

export function autoBoxChildrenError(
  box: AutoBox,
  children: readonly {
    id: string;
    type: string;
    rotationDeg?: number;
    rotation?: number;
    parentTransform?: unknown;
    affineTransform?: unknown;
    compound?: unknown;
    layoutItem?: unknown;
    layoutText?: unknown;
    appearance?: { rings?: unknown };
  }[],
): string | null {
  const [background, text] = children;
  if (
    children.length !== 2 ||
    background?.id !== box.backgroundId ||
    background.type !== "rect" ||
    text?.id !== box.textId ||
    text.type !== "text"
  )
    return "자동 상자는 배경 사각형과 텍스트를 순서대로 하나씩 포함해야 합니다.";
  if (
    children.some(
      (n) =>
        (n.rotationDeg ?? n.rotation ?? 0) !== 0 ||
        n.parentTransform ||
        n.affineTransform ||
        n.compound ||
        n.layoutItem ||
        n.layoutText ||
        n.appearance?.rings,
    )
  )
    return "자동 상자 안의 요소는 회전·개별 변환·도형 결합을 사용할 수 없습니다.";
  return null;
}

/** Geometry and fitting belong to the automatic parent, including item corrections. */
export function autoBoxControlsProperty(key: string) {
  return [
    "x",
    "y",
    "width",
    "height",
    "rotation",
    "textFit",
    "minFontSize",
    "maxLines",
  ].includes(key);
}
