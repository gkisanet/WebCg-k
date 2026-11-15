import { z } from "zod";
import { affineTransformSchema } from "./affine";
import { autoBoxChildrenError, autoBoxSchema } from "./auto-box";
import {
  groupBackgroundStructureSchema,
  groupLayoutStructureSchema,
  layoutItemStructureSchema,
  textLayoutStructureSchema,
} from "./layout-v4";
import { boundedTree, MAX_SCENE_NODES } from "./legacy";
import { type SceneElement, walkElements } from "./scene";
import {
  fieldStructureSchema,
  MAX_SCENE_FIELDS,
  sceneDocumentStructureSchema,
  sceneGroupStructureSchema,
  sceneLeafStructureSchema,
} from "./scene-v3";
import {
  appearanceKindError,
  requiresImageOutputRuntime,
  staticAppearanceSchema,
} from "./static-appearance";
import { textFormattingSchema } from "./text-runs";

const [rect, text, image] = sceneLeafStructureSchema.options;
const leaf = z.discriminatedUnion("type", [
  rect.extend({
    affineTransform: affineTransformSchema.optional(),
    layoutItem: layoutItemStructureSchema,
    appearance: staticAppearanceSchema.optional(),
  }),
  text.extend({
    affineTransform: affineTransformSchema.optional(),
    layoutItem: layoutItemStructureSchema,
    layoutText: textLayoutStructureSchema,
    textFormatting: textFormattingSchema.nullable(),
    appearance: staticAppearanceSchema.optional(),
  }),
  image.extend({
    affineTransform: affineTransformSchema.optional(),
    layoutItem: layoutItemStructureSchema,
    appearance: staticAppearanceSchema.optional(),
  }),
]);
const element: z.ZodType<SceneElement> = z.lazy(() =>
  z.union([
    leaf,
    sceneGroupStructureSchema.extend({
      autoBox: autoBoxSchema.optional(),
      flowBaseline: z.literal(true).optional(),
      affineTransform: affineTransformSchema.optional(),
      layoutItem: layoutItemStructureSchema,
      layout: groupLayoutStructureSchema,
      background: groupBackgroundStructureSchema,
      children: z.array(element).max(MAX_SCENE_NODES),
    }),
  ]),
);

/** Typed, bounded work in progress. Missing references/defaults are publication diagnostics. */
export const authoringSceneSchema = boundedTree
  .pipe(
    sceneDocumentStructureSchema.extend({
      schemaVersion: z.union([
        z.literal(5),
        z.literal(6),
        z.literal(7),
        z.literal(8),
        z.literal(9),
        z.literal(10),
      ]),
      fields: z.array(fieldStructureSchema).max(MAX_SCENE_FIELDS),
      elements: z.array(element).max(MAX_SCENE_NODES),
    }),
  )
  .superRefine((document, context) => {
    for (const key of ["fonts", "assets", "fields", "assetFamilies"] as const) {
      const seen = new Set<string>();
      document[key].forEach((item, index) => {
        if (seen.has(item.id))
          context.addIssue({
            code: "custom",
            path: [key, index, "id"],
            message: "초안에서도 ID는 유일해야 합니다.",
          });
        seen.add(item.id);
      });
    }
    const seen = new Set<string>();
    for (const { node, path } of walkElements(document.elements)) {
      if (
        node.type === "group" &&
        node.flowBaseline &&
        (document.schemaVersion < 10 ||
          node.layout?.direction !== "row" ||
          node.autoBox ||
          node.children.some((n) => n.type !== "text" || !n.layoutItem))
      )
        context.addIssue({
          code: "custom",
          path: [...path, "flowBaseline"],
          message:
            "기준선 배치는 문서 형식 10의 가로 텍스트 배치에만 적용합니다.",
        });
      if (node.type === "group" && node.autoBox) {
        const error = autoBoxChildrenError(node.autoBox, node.children);
        if (
          document.schemaVersion < 9 ||
          error ||
          node.layout ||
          node.layoutItem ||
          node.background
        )
          context.addIssue({
            code: "custom",
            path: [...path, "autoBox"],
            message:
              error ?? "자동 상자는 문서 형식 9와 독립 배치가 필요합니다.",
          });
      }
      if (node.type !== "group" && node.appearance !== undefined) {
        if (
          document.schemaVersion < 10 &&
          (node.appearance.text?.mode === "scale-x" ||
            node.appearance.gradient?.edgeFade !== undefined)
        )
          context.addIssue({
            code: "custom",
            path: [...path, "appearance"],
            message: "자폭 맞춤·고정 페이드는 문서 형식 10이 필요합니다.",
          });
        if (
          document.schemaVersion < 8 &&
          requiresImageOutputRuntime(node.appearance)
        )
          context.addIssue({
            code: "custom",
            path: [...path, "appearance"],
            message: "출력 사진과 원본 문자 단위는 문서 형식 8이 필요합니다.",
          });
        const error =
          document.schemaVersion === 5
            ? "정적 표현은 문서 형식 6 이상으로 저장합니다."
            : appearanceKindError(node.type, node.appearance);
        if (error)
          context.addIssue({
            code: "custom",
            path: [...path, "appearance"],
            message: error,
          });
      }
      if (node.affineTransform !== undefined && document.schemaVersion < 7)
        context.addIssue({
          code: "custom",
          path: [...path, "affineTransform"],
          message: "그룹 변환은 문서 형식 7로 저장합니다.",
        });
      if (seen.has(node.id))
        context.addIssue({
          code: "custom",
          path: [...path, "id"],
          message: "초안에서도 요소 ID는 유일해야 합니다.",
        });
      seen.add(node.id);
    }
  });
