import { z } from "zod";
import {
  type LayoutDocument as PreviousDocument,
  type LayoutElement as PreviousElement,
  type LayoutGroup as PreviousGroup,
  type LayoutText as PreviousText,
  layoutDocumentSchema as previousSchema,
} from "./layout-v4";
import { boundedTree } from "./legacy";
import { type TextFormatting, textFormattingSchema } from "./text-runs";

export {
  type AxisSize,
  axisSizeSchema,
  type GroupLayout,
  type LayoutItem,
} from "./layout-v4";
export const LAYOUT_RUNTIME_VERSION = "scene/0.7.0" as const;
export type LayoutText = PreviousText & {
  textFormatting: TextFormatting | null;
};
export type LayoutGroup = Omit<PreviousGroup, "children"> & {
  children: LayoutElement[];
};
export type LayoutElement =
  | LayoutText
  | LayoutGroup
  | Exclude<PreviousElement, PreviousText | PreviousGroup>;
export type LayoutDocument = Omit<
  PreviousDocument,
  "schemaVersion" | "elements"
> & { schemaVersion: 5; elements: LayoutElement[] };
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** A new schema keeps old readers fail-closed. Only schema 5 can carry runs. */
export const layoutDocumentSchema = boundedTree.transform(
  (raw, context): LayoutDocument => {
    const additions = new Map<string, TextFormatting | null>();
    const isV5 = record(raw) && raw.schemaVersion === 5;
    function strip(value: unknown, path: (string | number)[]): unknown {
      if (!record(value)) return value;
      const base = { ...value };
      if (value.type === "text") {
        const parsed = textFormattingSchema
          .nullable()
          .safeParse(value.textFormatting);
        if (parsed.success && typeof value.id === "string")
          additions.set(value.id, parsed.data);
        else if (!parsed.success)
          for (const error of parsed.error.issues)
            context.addIssue({
              ...error,
              path: [...path, "textFormatting", ...error.path],
            });
        delete base.textFormatting;
      }
      if (Array.isArray(value.children))
        base.children = value.children.map((node, index) =>
          strip(node, [...path, "children", index]),
        );
      return base;
    }
    const candidate = isV5
      ? {
          ...raw,
          schemaVersion: 4,
          elements: Array.isArray(raw.elements)
            ? raw.elements.map((node, index) =>
                strip(node, ["elements", index]),
              )
            : raw.elements,
        }
      : raw;
    const parsed = previousSchema.safeParse(candidate);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) context.addIssue({ ...issue });
      return z.NEVER;
    }
    if (context.issues.length) return z.NEVER;
    const catalog = parsed.data.fonts;
    function upgrade(
      node: PreviousElement,
      path: (string | number)[],
    ): LayoutElement {
      if (node.type === "group")
        return {
          ...node,
          children: node.children.map((child, index) =>
            upgrade(child, [...path, "children", index]),
          ),
        };
      if (node.type !== "text") return node;
      const textFormatting = additions.get(node.id) ?? null;
      for (const [index, run] of (textFormatting?.runs ?? []).entries()) {
        if (
          run.style.font &&
          !catalog.some(
            (font) =>
              font.id === run.style.font?.id &&
              font.revision === run.style.font.revision,
          )
        )
          context.addIssue({
            code: "custom",
            path: [...path, "textFormatting", "runs", index, "style", "font"],
            message: "등록되지 않은 부분 서식 폰트입니다.",
          });
      }
      if (
        textFormatting &&
        node.fieldId === null &&
        node.text !== textFormatting.sourceText
      )
        context.addIssue({
          code: "custom",
          path: [...path, "textFormatting"],
          message:
            "서식 원문과 텍스트가 다릅니다. 서식 범위를 다시 확인하세요.",
        });
      return { ...node, textFormatting };
    }
    return {
      ...parsed.data,
      schemaVersion: 5,
      elements: parsed.data.elements.map((node, index) =>
        upgrade(node, ["elements", index]),
      ),
    };
  },
);
export function parseLayoutDocument(value: unknown): LayoutDocument {
  return layoutDocumentSchema.parse(value);
}
