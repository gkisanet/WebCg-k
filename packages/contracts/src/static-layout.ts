import { z } from "zod";
import { type AffineTransform, affineTransformSchema } from "./affine";
import { type AutoBox, autoBoxChildrenError, autoBoxSchema } from "./auto-box";
import {
  type LayoutDocument,
  type LayoutElement,
  type LayoutGroup,
  type LayoutText,
  layoutDocumentSchema,
} from "./layout";
import { boundedTree } from "./legacy";
import {
  appearanceKindError,
  requiresImageOutputRuntime,
  type StaticAppearance,
  staticAppearanceSchema,
} from "./static-appearance";
import { imageOutputMetadataError } from "./static-image-output";

export type StaticText = LayoutText & {
  appearance?: StaticAppearance;
  affineTransform?: AffineTransform;
};
export type StaticGroup = Omit<LayoutGroup, "children"> & {
  autoBox?: AutoBox;
  flowBaseline?: boolean;
  children: StaticElement[];
  affineTransform?: AffineTransform;
};
export type StaticElement =
  | StaticGroup
  | StaticText
  | (Exclude<LayoutElement, LayoutGroup | LayoutText> & {
      appearance?: StaticAppearance;
      affineTransform?: AffineTransform;
    });
export type StaticDocument = Omit<
  LayoutDocument,
  "schemaVersion" | "elements"
> & { schemaVersion: 5 | 6 | 7 | 8 | 9 | 10; elements: StaticElement[] };
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Old readers reject new appearance/affine versions instead of dropping them. */
export const staticDocumentSchema = boundedTree.transform(
  (raw, context): StaticDocument => {
    if (
      !record(raw) ||
      (raw.schemaVersion !== 6 &&
        raw.schemaVersion !== 7 &&
        raw.schemaVersion !== 8 &&
        raw.schemaVersion !== 9 &&
        raw.schemaVersion !== 10)
    ) {
      const old = layoutDocumentSchema.safeParse(raw);
      if (old.success) return old.data;
      for (const issue of old.error.issues) context.addIssue({ ...issue });
      return z.NEVER;
    }
    const appearances = new Map<string, StaticAppearance>();
    const transforms = new Map<string, AffineTransform>();
    const autoBoxes = new Map<string, AutoBox>();
    const baselineRows = new Set<string>();
    const schemaVersion = raw.schemaVersion;
    function strip(value: unknown, path: (string | number)[]): unknown {
      if (!record(value)) return value;
      const base = { ...value };
      if (
        schemaVersion >= 10 &&
        value.type === "group" &&
        Object.hasOwn(value, "flowBaseline")
      ) {
        if (value.flowBaseline !== true || typeof value.id !== "string")
          context.addIssue({
            code: "custom",
            path: [...path, "flowBaseline"],
            message: "기준선 배치 값을 확인하세요.",
          });
        else baselineRows.add(value.id);
        delete base.flowBaseline;
      }
      if (
        schemaVersion >= 9 &&
        value.type === "group" &&
        Object.hasOwn(value, "autoBox")
      ) {
        const parsed = autoBoxSchema.safeParse(value.autoBox);
        if (!parsed.success)
          for (const issue of parsed.error.issues)
            context.addIssue({
              ...issue,
              path: [...path, "autoBox", ...issue.path],
            });
        else if (typeof value.id === "string")
          autoBoxes.set(value.id, parsed.data);
        delete base.autoBox;
      }
      if (schemaVersion >= 7 && Object.hasOwn(value, "affineTransform")) {
        const parsed = affineTransformSchema.safeParse(value.affineTransform);
        if (!parsed.success) {
          for (const issue of parsed.error.issues)
            context.addIssue({
              ...issue,
              path: [...path, "affineTransform", ...issue.path],
            });
        } else if (typeof value.id === "string")
          transforms.set(value.id, parsed.data);
        delete base.affineTransform;
      }
      if (Object.hasOwn(value, "appearance")) {
        const parsed = staticAppearanceSchema.safeParse(value.appearance);
        if (!parsed.success) {
          for (const issue of parsed.error.issues)
            context.addIssue({
              ...issue,
              path: [...path, "appearance", ...issue.path],
            });
        } else {
          if (
            schemaVersion < 10 &&
            (parsed.data.text?.mode === "scale-x" ||
              parsed.data.gradient?.edgeFade !== undefined)
          )
            context.addIssue({
              code: "custom",
              path: [...path, "appearance"],
              message: "자폭 맞춤·고정 페이드는 문서 형식 10이 필요합니다.",
            });
          if (schemaVersion < 8 && requiresImageOutputRuntime(parsed.data))
            context.addIssue({
              code: "custom",
              path: [...path, "appearance"],
              message: "출력 사진과 원본 문자 단위는 문서 형식 8이 필요합니다.",
            });
          const error = appearanceKindError(String(value.type), parsed.data);
          if (error)
            context.addIssue({
              code: "custom",
              path: [...path, "appearance"],
              message: error,
            });
          if (typeof value.id === "string")
            appearances.set(value.id, parsed.data);
        }
        delete base.appearance;
      }
      if (Array.isArray(value.children))
        base.children = value.children.map((child, index) =>
          strip(child, [...path, "children", index]),
        );
      return base;
    }
    const parsed = layoutDocumentSchema.safeParse({
      ...raw,
      schemaVersion: 5,
      elements: Array.isArray(raw.elements)
        ? raw.elements.map((node, index) => strip(node, ["elements", index]))
        : raw.elements,
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) context.addIssue({ ...issue });
      return z.NEVER;
    }
    if (context.issues.length) return z.NEVER;
    const assets = parsed.data.assets;
    const assetFamilies = parsed.data.assetFamilies;
    function restore(
      node: LayoutElement,
      path: (string | number)[],
    ): StaticElement {
      const transform = transforms.get(node.id);
      if (node.type === "group") {
        const children = node.children.map((child, index) =>
          restore(child, [...path, "children", index]),
        );
        const autoBox = autoBoxes.get(node.id);
        const flowBaseline = baselineRows.has(node.id);
        if (
          flowBaseline &&
          (node.layout?.direction !== "row" ||
            autoBox ||
            children.some((n) => n.type !== "text" || !n.layoutItem))
        )
          context.addIssue({
            code: "custom",
            path: [...path, "flowBaseline"],
            message: "기준선 배치는 가로 흐름의 텍스트에만 적용합니다.",
          });
        if (autoBox) {
          const error = autoBoxChildrenError(autoBox, children);
          if (error || node.layout || node.layoutItem || node.background)
            context.addIssue({
              code: "custom",
              path: [...path, "autoBox"],
              message:
                error ??
                "자동 상자에는 다른 자동 배치 규칙을 함께 사용할 수 없습니다.",
            });
        }
        return {
          ...node,
          ...(autoBox ? { autoBox } : {}),
          ...(flowBaseline ? { flowBaseline: true } : {}),
          ...(transform ? { affineTransform: transform } : {}),
          children,
        };
      }
      const common = transform ? { ...node, affineTransform: transform } : node;
      const appearance = appearances.get(node.id);
      if (
        appearance?.emptyImage &&
        !assets.some(
          (a) =>
            a.id === appearance.emptyImage?.id &&
            a.revision === appearance.emptyImage.revision,
        )
      )
        context.addIssue({
          code: "custom",
          path: [...path, "appearance", "emptyImage"],
          message: "빈 사진은 문서에 고정된 자산을 참조해야 합니다.",
        });
      if (appearance?.imageOutput) {
        const prepared = appearance.imageOutput;
        const originalSource = prepared.source;
        const original =
          originalSource.type === "asset"
            ? assets.some(
                (a) =>
                  a.id === originalSource.asset.id &&
                  a.revision === originalSource.asset.revision,
              )
            : assetFamilies.some(
                (f) =>
                  f.id === originalSource.family.id &&
                  f.revision === originalSource.family.revision,
              );
        if (
          !original ||
          !assets.some(
            (a) =>
              a.id === prepared.output.id &&
              a.revision === prepared.output.revision,
          )
        )
          context.addIssue({
            code: "custom",
            path: [...path, "appearance", "imageOutput"],
            message: "출력 사진과 원본은 문서의 고정 자산을 참조해야 합니다.",
          });
      }
      const restored = appearance ? { ...common, appearance } : common;
      if (restored.type === "image") {
        const error = imageOutputMetadataError(restored);
        if (error)
          context.addIssue({
            code: "custom",
            path: [...path, "appearance", "imageOutput"],
            message: error,
          });
      }
      return restored;
    }
    const elements = parsed.data.elements.map((node, index) =>
      restore(node, ["elements", index]),
    );
    if (context.issues.length) return z.NEVER;
    return {
      ...parsed.data,
      schemaVersion,
      elements,
    };
  },
);
