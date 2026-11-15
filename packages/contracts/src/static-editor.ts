import { z } from "zod";
import {
  type AffineTransform,
  affineTransformSchema,
  multiplyAffine,
} from "./affine";
import { autoBoxChildrenError, autoBoxSchema } from "./auto-box";
import { boundedTree, MAX_SCENE_DEPTH } from "./legacy";
import { motionCurveSchema, motionKeyframesSchema } from "./motion-keyframes";
import {
  normalizedImageRegionSchema,
  staticAppearanceSchema,
  staticImageOriginalPixelsSchema,
} from "./static-appearance";
import {
  staticEditorFaceWeights,
  staticEditorFontFamilySchema,
} from "./static-editor-fonts";
import { editorTextFormattingSchema } from "./static-editor-text";
import { svgImageSourceSchema } from "./svg";

export * from "./static-editor-fonts";

import { fieldStructureSchema, sceneDocumentStructureSchema } from "./scene-v3";
import { id, revision } from "./values";

// Names and units are those of the reviewed editor. They are not Scene's pixel
// tracking, 0..1 opacity, asset URLs or transformed group coordinates.
export const staticEditorProperties = [
  "x",
  "y",
  "width",
  "height",
  "rotation",
  "opacity",
  "color",
  "fill",
  "stroke",
  "shadow",
  "fontSize",
  "textFormatting",
  "bold",
  "fontFamily",
  "fontWeight",
  "letterSpacing",
  "lineHeight",
  "align",
  "textFit",
  "minFontSize",
  "maxLines",
  "radius",
  "fit",
  "imageCrop",
  "imageAdjust",
] as const;
export const staticEditorPropertySchema = z.enum(staticEditorProperties);
export type StaticEditorProperty = z.infer<typeof staticEditorPropertySchema>;
const bounded = (min: number, max: number) =>
  z.number().finite().min(min).max(max);
const color = z.string().regex(/^#[\da-f]{6}$/i);
// Solid fills use the Scene's RGBA syntax; gradients and effects keep their separate opacity.
const alphaColor = z.string().regex(/^#[\da-f]{6}([\da-f]{2})?$/i);
const percent = bounded(0, 100);
const point = z.strictObject({ x: bounded(0, 1), y: bounded(0, 1) });
export const editorGradientSchema = z
  .strictObject({
    type: z.enum(["linear", "radial"]),
    edgeFade: bounded(1, 7680).optional(),
    start: point,
    end: point,
    stops: z
      .array(
        z.strictObject({
          id: z.string().min(1).max(100),
          offset: percent,
          color,
          opacity: percent,
        }),
      )
      .min(2)
      .max(32),
  })
  .superRefine((value, context) => {
    if (
      value.edgeFade !== undefined &&
      (value.type !== "linear" ||
        value.start.x !== 0 ||
        value.start.y !== 0.5 ||
        value.end.x !== 1 ||
        value.end.y !== 0.5)
    )
      context.addIssue({
        code: "custom",
        path: ["edgeFade"],
        message: "고정 길이 페이드는 오른쪽 수평 그라데이션에 적용합니다.",
      });
    if (new Set(value.stops.map((s) => s.id)).size !== value.stops.length)
      context.addIssue({
        code: "custom",
        path: ["stops"],
        message: "그라데이션 마커 ID 중복",
      });
    if (
      Math.hypot(value.end.x - value.start.x, value.end.y - value.start.y) <
      0.01
    )
      context.addIssue({
        code: "custom",
        path: ["end"],
        message: "그라데이션 시작과 끝을 구별하세요.",
      });
  });
export const editorStrokeSchema = z.strictObject({
  enabled: z.boolean(),
  color,
  opacity: percent,
  width: bounded(1, 100),
});
export const editorShadowSchema = z.strictObject({
  enabled: z.boolean(),
  color,
  opacity: percent,
  x: bounded(-500, 500),
  y: bounded(-500, 500),
  blur: bounded(0, 100),
});
export const editorCropSchema = z
  .strictObject({
    x: bounded(0, 1),
    y: bounded(0, 1),
    width: bounded(0.01, 1),
    height: bounded(0.01, 1),
  })
  .refine(
    (v) => v.x + v.width <= 1 + 1e-9 && v.y + v.height <= 1 + 1e-9,
    "크롭은 원본 사진의 범위 안에 있어야 합니다.",
  );
const imageAdjust = staticAppearanceSchema.shape.imageAdjust.unwrap();
export const editorPropertyValues = {
  x: bounded(-1_000_000, 1_000_000),
  y: bounded(-1_000_000, 1_000_000),
  width: bounded(1, 7680),
  height: bounded(1, 7680),
  rotation: bounded(-360, 360),
  opacity: percent,
  color: alphaColor,
  fill: editorGradientSchema.nullable(),
  stroke: editorStrokeSchema.nullable(),
  shadow: editorShadowSchema.nullable(),
  fontSize: bounded(8, 500),
  textFormatting: editorTextFormattingSchema.nullable(),
  bold: z.boolean(),
  fontFamily: staticEditorFontFamilySchema,
  fontWeight: z.number().int().min(100).max(900),
  letterSpacing: bounded(-10, 100),
  lineHeight: bounded(50, 300),
  align: z.enum(["left", "center", "right"]),
  textFit: z.enum(["none", "shrink", "wrap", "scale-x"]),
  minFontSize: bounded(8, 500),
  maxLines: z.number().int().min(1).max(10),
  radius: bounded(0, 500),
  fit: z.enum(["cover", "contain"]),
  imageCrop: editorCropSchema.nullable(),
  imageAdjust: imageAdjust.nullable(),
};
const sourceNode = z.strictObject({
  id,
  name: z.string().max(160),
  type: z.enum(["text", "rect", "image"]),
  x: editorPropertyValues.x,
  y: editorPropertyValues.y,
  width: bounded(1, 1_000_000),
  height: bounded(1, 1_000_000),
  rotation: editorPropertyValues.rotation,
  opacity: percent,
  hidden: z.boolean(),
  locked: z.boolean(),
  groupId: id.optional(),
  parentTransform: affineTransformSchema.optional(),
  fieldId: id.optional(),
  contentDefault: z.enum(["field", "node"]).optional(),
  textMetrics: z.literal("scene").optional(),
  verticalAlign: z.enum(["top", "middle", "bottom"]).optional(),
  wrap: z.enum(["none", "grapheme"]).optional(),
  imageFamily: z
    .strictObject({ id, revision, previewSource: z.string().min(1).max(2048) })
    .optional(),
  exposed: z
    .array(staticEditorPropertySchema)
    .max(staticEditorProperties.length)
    .refine((v) => new Set(v).size === v.length, "공개 속성 중복")
    .optional(),
  color: alphaColor,
  fill: editorPropertyValues.fill.optional(),
  stroke: editorPropertyValues.stroke.optional(),
  shadow: editorPropertyValues.shadow.optional(),
  text: z.string().max(4000),
  textFormatting: editorTextFormattingSchema.nullable().optional(),
  fontSize: editorPropertyValues.fontSize,
  bold: z.boolean(),
  fontFamily: editorPropertyValues.fontFamily.optional(),
  fontWeight: editorPropertyValues.fontWeight.optional(),
  letterSpacing: editorPropertyValues.letterSpacing.optional(),
  lineHeight: editorPropertyValues.lineHeight.optional(),
  align: editorPropertyValues.align,
  textFit: editorPropertyValues.textFit.optional(),
  minFontSize: editorPropertyValues.minFontSize.optional(),
  maxLines: editorPropertyValues.maxLines.optional(),
  radius: bounded(0, 1_000_000),
  // A visible image must resolve to the exact persisted catalog URL. Other node
  // kinds retain their unused source value so release/copy is lossless.
  source: z.string().max(20_000),
  fit: editorPropertyValues.fit,
  imageCrop: editorPropertyValues.imageCrop.optional(),
  imageAdjust: editorPropertyValues.imageAdjust.optional(),
  vector: svgImageSourceSchema.optional(),
});
export const editorCompoundSchema = z
  .strictObject({
    operation: z.enum(["union", "subtract", "intersect", "exclude"]),
    baseId: id,
    width: bounded(1, 1_000_000),
    height: bounded(1, 1_000_000),
    sources: z
      .array(z.strictObject({ node: sourceNode, beforeId: id.optional() }))
      .min(2)
      .max(100),
    afterId: id.optional(),
  })
  .superRefine((v, context) => {
    if (!v.sources.some((s) => s.node.id === v.baseId))
      context.addIssue({
        code: "custom",
        path: ["baseId"],
        message: "결합 기준 도형이 없습니다.",
      });
    if (v.sources.some((s) => s.node.type !== "rect" || s.node.fieldId))
      context.addIssue({
        code: "custom",
        path: ["sources"],
        message: "결합 원본은 입력에 연결되지 않은 사각형입니다.",
      });
  });
const node = sourceNode.extend({ compound: editorCompoundSchema.optional() });
export const staticEditorGroupFrameSchema = z.strictObject({
  x: editorPropertyValues.x,
  y: editorPropertyValues.y,
  width: bounded(1, 1_000_000),
  height: bounded(1, 1_000_000),
  baseX: editorPropertyValues.x,
  baseY: editorPropertyValues.y,
  baseWidth: bounded(1, 1_000_000),
  baseHeight: bounded(1, 1_000_000),
  rotation: editorPropertyValues.rotation,
  opacity: percent,
  origin: point,
});
export type StaticEditorGroupFrame = z.infer<
  typeof staticEditorGroupFrameSchema
>;
export const staticEditorGroupSchema = z.strictObject({
  id,
  name: z.string().max(160),
  groupId: id.optional(),
  frame: staticEditorGroupFrameSchema.optional(),
  parentTransform: affineTransformSchema.optional(),
  hidden: z.boolean().optional(),
  locked: z.boolean().optional(),
  autoBox: autoBoxSchema.optional(),
  flow: z
    .strictObject({
      gap: bounded(0, 1000),
      align: z.enum(["top", "middle", "bottom", "baseline"]),
    })
    .optional(),
});
export type StaticEditorGroup = z.infer<typeof staticEditorGroupSchema>;
/** Keep child source coordinates intact. Display pivot rotates after scaling the
 * authored reference box; a retained parent matrix supports lossless ungrouping. */
export function staticEditorGroupMatrix(
  group: StaticEditorGroup,
): AffineTransform {
  const f = group.frame;
  if (!f) return group.parentTransform ?? [1, 0, 0, 1, 0, 0];
  const angle = (f.rotation * Math.PI) / 180;
  const c =
    f.rotation % 90 === 0 ? Math.round(Math.cos(angle)) : Math.cos(angle);
  const s =
    f.rotation % 90 === 0 ? Math.round(Math.sin(angle)) : Math.sin(angle);
  const sx = f.width / f.baseWidth,
    sy = f.height / f.baseHeight;
  const a = c * sx,
    b = s * sx,
    cc = -s * sy,
    d = c * sy;
  const px = f.origin.x * f.width,
    py = f.origin.y * f.height;
  const bx = f.baseX + f.origin.x * f.baseWidth;
  const by = f.baseY + f.origin.y * f.baseHeight;
  const matrix: AffineTransform = [
    a,
    b,
    cc,
    d,
    f.x + px - a * bx - cc * by,
    f.y + py - b * bx - d * by,
  ];
  return group.parentTransform
    ? multiplyAffine(group.parentTransform, matrix)
    : matrix;
}
const preset = z.enum(["fade", "left", "right", "up", "down", "zoom"]);
const easing = z.enum(["linear", "easeIn", "easeOut", "easeInOut"]);
export const staticGraphicMotionSchema = z.strictObject({
  steps: z
    .array(
      z.strictObject({
        id,
        name: z
          .string()
          .min(1)
          .max(60)
          .refine((v) => !!v.trim(), "단계 이름을 입력하세요."),
        tracks: z
          .array(
            z.strictObject({
              id,
              nodeId: id,
              kind: z.enum(["enter", "change", "exit"]),
              preset,
              easing,
              curve: motionCurveSchema.optional(),
              keyframes: motionKeyframesSchema.optional(),
              delayMs: bounded(0, 10000),
              durationMs: bounded(0, 10000),
              to: z.strictObject({
                x: bounded(-7680, 7680),
                y: bounded(-7680, 7680),
                scale: bounded(0.01, 4),
                rotation: bounded(-720, 720),
                opacity: bounded(0, 1),
              }),
            }),
          )
          .max(100),
      }),
    )
    .max(20),
  out: z.strictObject({ preset, easing, durationMs: bounded(0, 10000) }),
});
export const staticEditorDocumentSchema = boundedTree
  .pipe(
    z.strictObject({
      width: bounded(240, 7680),
      height: bounded(240, 7680),
      background: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/)
        .optional(),
      elements: z.array(node).max(100),
      groups: z.array(staticEditorGroupSchema).max(100),
      fields: z
        .array(
          z.strictObject({
            id,
            label: z.string().min(1).max(160),
            type: z.enum(["text", "image"]),
            required: z.boolean().optional(),
            defaultPreviewSource: z.string().min(1).max(2048).optional(),
            default: z
              .union([
                fieldStructureSchema.options[0].shape.default.unwrap(),
                fieldStructureSchema.options[1].shape.default.unwrap(),
              ])
              .optional(),
          }),
        )
        .max(100)
        .optional(),
      motion: staticGraphicMotionSchema.optional(),
      authoring: z
        .strictObject({
          guideId: id.optional(),
          reference: z
            .strictObject({
              name: z.string().min(1).max(200),
              source: z.string().min(1).max(2_000_000),
              opacity: percent,
              visible: z.boolean(),
            })
            .optional(),
          trials: z
            .array(
              z.strictObject({
                id,
                name: z.string().trim().min(1).max(60),
                values: z.record(id, z.string().max(4000)),
              }),
            )
            .max(12)
            .optional(),
        })
        .optional(),
    }),
  )
  .superRefine((document, context) => {
    const issue = (path: (string | number)[], message: string) =>
      context.addIssue({ code: "custom", path, message });
    const ids = new Set<string>();
    let count = 0;
    const groups = new Set(document.groups.map((g) => g.id));
    if (groups.size !== document.groups.length)
      issue(["groups"], "그룹 ID 중복");
    const groupMap = new Map(document.groups.map((g) => [g.id, g]));
    if (
      document.authoring?.trials &&
      new Set(document.authoring.trials.map((c) => c.id)).size !==
        document.authoring.trials.length
    )
      issue(["authoring", "trials"], "시험 사례 ID 중복");
    for (const [index, group] of document.groups.entries()) {
      if (group.flow) {
        const children = document.elements.filter(
          (n) => n.groupId === group.id,
        );
        if (
          group.autoBox ||
          !group.frame ||
          group.frame.baseX !== 0 ||
          group.frame.baseY !== 0 ||
          children.length < 2 ||
          children.length > 12 ||
          document.groups.some((g) => g.groupId === group.id) ||
          children.some(
            (n) =>
              n.type !== "text" ||
              n.rotation !== 0 ||
              n.parentTransform ||
              n.textFormatting?.runs.length,
          )
        )
          issue(
            ["groups", index, "flow"],
            "가로 자동 배치는 회전·부분 서식 없는 텍스트 2~12개로 구성하세요.",
          );
      }
      if (group.autoBox) {
        const error = autoBoxChildrenError(group.autoBox, [
          ...document.elements.filter((n) => n.groupId === group.id),
          ...document.groups
            .filter((g) => g.groupId === group.id)
            .map((g) => ({ ...g, type: "group" })),
        ]);
        if (error) issue(["groups", index, "autoBox"], error);
        if (group.frame?.baseX !== 0 || group.frame.baseY !== 0)
          issue(
            ["groups", index, "frame"],
            "자동 상자는 로컬 원점의 기준 영역이 필요합니다.",
          );
      }
      const ancestors = new Set([group.id]);
      let current = group;
      while (current.groupId) {
        const parent = groupMap.get(current.groupId);
        if (!parent) {
          issue(["groups", index, "groupId"], "상위 그룹이 없습니다.");
          break;
        }
        if (ancestors.has(parent.id)) {
          issue(
            ["groups", index, "groupId"],
            "그룹 순환 연결은 허용하지 않습니다.",
          );
          break;
        }
        ancestors.add(parent.id);
        if (ancestors.size >= MAX_SCENE_DEPTH) {
          issue(
            ["groups", index, "groupId"],
            "요소를 포함한 그룹 깊이 한도 초과",
          );
          break;
        }
        current = parent;
      }
    }
    for (const [i, field] of (document.fields ?? []).entries()) {
      if (
        field.default !== undefined &&
        (field.type === "text"
          ? typeof field.default !== "string"
          : typeof field.default === "string")
      )
        issue(["fields", i, "default"], "입력 기본값의 종류가 다릅니다.");
      if (
        field.defaultPreviewSource !== undefined &&
        (field.type !== "image" || field.default === undefined)
      )
        issue(
          ["fields", i, "defaultPreviewSource"],
          "기본 사진의 원본과 연결해야 합니다.",
        );
    }
    const fields = new Map((document.fields ?? []).map((f) => [f.id, f.type]));
    if (fields.size !== (document.fields ?? []).length)
      issue(["fields"], "입력 ID 중복");
    document.elements.forEach((n, index) => {
      if (
        n.vector &&
        (n.type !== "image" ||
          n.fieldId ||
          n.imageFamily ||
          n.imageCrop ||
          n.imageAdjust ||
          n.fit !== "contain")
      )
        issue(
          ["elements", index, "vector"],
          "SVG는 입력 연결/사진 보정 없이 전체 맞춤으로 사용합니다.",
        );
      if (
        n.textFormatting &&
        (n.type !== "text" || n.textFormatting.sourceText !== n.text)
      )
        issue(
          ["elements", index, "textFormatting"],
          "부분 서식은 해당 텍스트의 현재 원문과 일치해야 합니다.",
        );
      const p = ["elements", index];
      for (const child of [
        n,
        ...(n.compound?.sources.map((s) => s.node) ?? []),
      ]) {
        count++;
        if (ids.has(child.id))
          issue([...p, "id"], "결합 원본을 포함한 요소 ID 중복");
        ids.add(child.id);
        if (groups.has(child.id))
          issue([...p, "id"], "요소와 그룹의 ID는 구별해야 합니다.");
        if (child === n && child.groupId && !groups.has(child.groupId))
          issue([...p, "groupId"], "그룹이 없습니다.");
      }
      if (n.fieldId && fields.get(n.fieldId) !== n.type)
        issue([...p, "fieldId"], "입력 연결의 종류가 다릅니다.");
      if (n.compound && n.type !== "rect")
        issue([...p, "compound"], "결합은 사각형 요소입니다.");
    });
    // A compound represents its source shapes; its enclosing editable node is not
    // another authoring element in the reviewed 100-element limit.
    count -= document.elements.filter((n) => n.compound).length;
    if (count > 100)
      issue(["elements"], "원본을 포함한 요소는 최대 100개입니다.");
    const tracks = new Set<string>(),
      steps = new Set<string>();
    for (const [i, step] of (document.motion?.steps ?? []).entries()) {
      if (steps.has(step.id))
        issue(["motion", "steps", i, "id"], "단계 ID 중복");
      steps.add(step.id);
      const targets = new Set<string>();
      for (const [j, track] of step.tracks.entries()) {
        if (
          tracks.has(track.id) ||
          targets.has(track.nodeId) ||
          !document.elements.some((n) => n.id === track.nodeId)
        )
          issue(
            ["motion", "steps", i, "tracks", j],
            "단계의 동작 ID 또는 대상이 잘못되었습니다.",
          );
        tracks.add(track.id);
        targets.add(track.nodeId);
      }
    }
  });
export type StaticEditorDocument = z.infer<typeof staticEditorDocumentSchema>;
export type StaticEditorNode = StaticEditorDocument["elements"][number];

export const staticEditorSourceSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    document: staticEditorDocumentSchema,
    fonts: z
      .array(
        z.strictObject({
          family: staticEditorFontFamilySchema,
          weight: z.number().int().min(100).max(900),
          font: z.strictObject({ id, revision }),
        }),
      )
      .max(64)
      .superRefine((entries, context) => {
        const keys = new Set<string>();
        entries.forEach((entry, i) => {
          const key = `${entry.family}:${entry.weight}`;
          if (
            keys.has(key) ||
            !staticEditorFaceWeights(entry.family).includes(entry.weight)
          )
            context.addIssue({
              code: "custom",
              path: [i],
              message: "등록 서체의 실제 굵기와 연결해야 합니다.",
            });
          keys.add(key);
        });
      }),
    // An explicitly empty picture remains empty in the editor and maps to the
    // workspace's persisted transparent image in output; it is never a missing URL.
    emptyImage: z.strictObject({ id, revision }).optional(),
    assetFamilies: sceneDocumentStructureSchema.shape.assetFamilies.optional(),
    imageOutputs: z
      .array(
        z.strictObject({
          nodeId: id,
          source: z.strictObject({ id, revision }),
          output: z.strictObject({ id, revision }),
          sourceRegion: normalizedImageRegionSchema,
          originalPixels: staticImageOriginalPixelsSchema.optional(),
        }),
      )
      .max(100)
      .refine(
        (values) =>
          new Set(values.map((value) => value.nodeId)).size === values.length,
        "출력 사진의 요소 ID 중복",
      )
      .optional(),
  })
  .superRefine((source, context) => {
    source.imageOutputs?.forEach((binding, i) => {
      if (
        !source.document.elements.some(
          (node) => node.id === binding.nodeId && node.type === "image",
        )
      )
        context.addIssue({
          code: "custom",
          path: ["imageOutputs", i, "nodeId"],
          message: "출력 사진은 실제 사진 요소와 연결해야 합니다.",
        });
      if (
        binding.source.id === binding.output.id &&
        binding.source.revision === binding.output.revision
      )
        context.addIssue({
          code: "custom",
          path: ["imageOutputs", i, "output"],
          message: "출력 사진과 원본 사진은 별도의 고정 자산입니다.",
        });
    });
  });
export type StaticEditorSource = z.infer<typeof staticEditorSourceSchema>;
