import { z } from "zod";
import { boundedTree } from "./legacy";
import {
  type SceneDocument,
  type SceneElement,
  type SceneGroup,
  type SceneLeaf,
  sceneDocumentSchema,
} from "./scene-v3";

/** Preserved schema-4 parser. Rich text must not be silently accepted here. */
export const LAYOUT_RUNTIME_VERSION = "scene/0.6.0" as const;
const distance = z.number().finite().min(0).max(1_000_000);
export const axisSizeSchema = z
  .strictObject({
    mode: z.enum(["fixed", "hug", "fill"]),
    min: z.number().positive().max(1_000_000),
    max: z.number().positive().max(1_000_000),
  })
  .refine((axis) => axis.min <= axis.max, {
    path: ["max"],
    message: "min ≤ max여야 합니다.",
  });
export type AxisSize = z.infer<typeof axisSizeSchema>;
const itemSchema = z
  .strictObject({ width: axisSizeSchema, height: axisSizeSchema })
  .nullable();
const groupSchema = z
  .strictObject({
    direction: z.enum(["row", "column"]),
    gap: distance,
    padding: z.strictObject({
      top: distance,
      right: distance,
      bottom: distance,
      left: distance,
    }),
    align: z.enum(["start", "center", "end", "stretch"]),
  })
  .nullable();
const textSchema = z
  .strictObject({
    overflow: z.literal("error"),
    maxLines: z.number().int().min(1).max(1000),
  })
  .nullable();
const backgroundSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/)
  .nullable();

// Shared structural rules; authoring still needs the full scene validator before rendering.
export {
  backgroundSchema as groupBackgroundStructureSchema,
  groupSchema as groupLayoutStructureSchema,
  itemSchema as layoutItemStructureSchema,
  textSchema as textLayoutStructureSchema,
};
export type LayoutItem = z.infer<typeof itemSchema>;
export type GroupLayout = z.infer<typeof groupSchema>;
export type LayoutText = Extract<SceneLeaf, { type: "text" }> & {
  layoutItem: LayoutItem;
  layoutText: z.infer<typeof textSchema>;
};
export type LayoutGroup = Omit<SceneGroup, "children"> & {
  layoutItem: LayoutItem;
  layout: GroupLayout;
  background: z.infer<typeof backgroundSchema>;
  children: LayoutElement[];
};
export type LayoutElement =
  | LayoutText
  | LayoutGroup
  | (Exclude<SceneLeaf, { type: "text" }> & { layoutItem: LayoutItem });
export type LayoutDocument = Omit<
  SceneDocument,
  "schemaVersion" | "elements"
> & { schemaVersion: 4; elements: LayoutElement[] };
type Path = (string | number)[];
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Validate additions separately, then reuse the strict scene catalog/paint contract.
 * Only the declared additions are removed; unknown and wrong-kind keys still fail.
 * This projection is private and is never a renderable downgrade API.
 */
export const layoutDocumentSchema = boundedTree.transform(
  (raw, context): LayoutDocument => {
    const additions = new Map<string, Record<string, unknown>>();
    const isV4 = record(raw) && raw.schemaVersion === 4;
    function strip(value: unknown, path: Path): unknown {
      if (!record(value)) return value;
      const base = { ...value };
      const extra: Record<string, unknown> = {};
      const fields: Record<string, z.ZodType> = { layoutItem: itemSchema };
      if (value.type === "group")
        Object.assign(fields, {
          layout: groupSchema,
          background: backgroundSchema,
        });
      if (value.type === "text") fields.layoutText = textSchema;
      for (const [key, schema] of Object.entries(fields)) {
        const parsed = schema.safeParse(value[key]);
        if (parsed.success) extra[key] = parsed.data;
        else
          for (const error of parsed.error.issues)
            context.addIssue({ ...error, path: [...path, key, ...error.path] });
        delete base[key];
      }
      if (typeof value.id === "string") additions.set(value.id, extra);
      if (Array.isArray(value.children))
        base.children = value.children.map((child, index) =>
          strip(child, [...path, "children", index]),
        );
      return base;
    }
    const candidate = isV4
      ? {
          ...raw,
          schemaVersion: 3,
          elements: Array.isArray(raw.elements)
            ? raw.elements.map((node, index) =>
                strip(node, ["elements", index]),
              )
            : raw.elements,
        }
      : raw;
    const parsed = sceneDocumentSchema.safeParse(candidate);
    if (!parsed.success) {
      for (const error of parsed.error.issues) context.addIssue({ ...error });
      return z.NEVER;
    }
    if (context.issues.length) return z.NEVER;
    function upgrade(node: SceneElement): LayoutElement {
      const extra = additions.get(node.id);
      const layoutItem = (extra?.layoutItem ?? null) as LayoutItem;
      if (node.type === "group")
        return {
          ...node,
          layoutItem,
          layout: (extra?.layout ?? null) as GroupLayout,
          background: (extra?.background ?? null) as string | null,
          children: node.children.map(upgrade),
        };
      if (node.type === "text")
        return {
          ...node,
          layoutItem,
          layoutText: (extra?.layoutText ?? null) as LayoutText["layoutText"],
        };
      return { ...node, layoutItem };
    }
    const document: LayoutDocument = {
      ...parsed.data,
      schemaVersion: 4,
      elements: parsed.data.elements.map(upgrade),
    };
    function visit(
      nodes: LayoutElement[],
      parent: LayoutGroup | null,
      path: Path,
    ) {
      for (const [index, node] of nodes.entries()) {
        const at = [...path, index];
        const fail = (key: Path, message: string) =>
          context.addIssue({ code: "custom", path: [...at, ...key], message });
        if (node.layoutItem) {
          if (!parent?.layout)
            fail(
              ["layoutItem"],
              "자동 배치 그룹의 직접 자식만 흐름 항목을 지정할 수 있습니다.",
            );
          for (const key of ["x", "y", "rotationDeg"] as const)
            if (node[key] !== 0)
              fail([key], "흐름 항목의 저장 위치와 회전은 0이어야 합니다.");
          for (const axis of ["width", "height"] as const) {
            const policy = node.layoutItem[axis];
            if (
              policy.mode === "fixed" &&
              (node[axis] < policy.min || node[axis] > policy.max)
            )
              fail(
                ["layoutItem", axis],
                "fixed 크기가 min/max 범위를 벗어났습니다.",
              );
            if (
              policy.mode === "hug" &&
              (node.type === "rect" || node.type === "image")
            )
              fail(
                ["layoutItem", axis],
                "rect/image는 hug를 지원하지 않습니다.",
              );
            if (
              node.type === "group" &&
              !node.layout &&
              policy.mode !== "fixed"
            )
              fail(
                ["layoutItem", axis],
                "자유 배치 그룹은 fixed만 지원합니다.",
              );
          }
          if (node.type === "text" && !node.layoutText)
            fail(["layoutText"], "흐름 텍스트에는 초과 정책이 필요합니다.");
        }
        if (node.type === "group")
          visit(node.children, node, [...at, "children"]);
      }
    }
    visit(document.elements, null, ["elements"]);
    return document;
  },
);

export function parseLayoutDocument(value: unknown): LayoutDocument {
  return layoutDocumentSchema.parse(value);
}
