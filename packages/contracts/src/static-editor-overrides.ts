import { z } from "zod";
import { autoBoxControlsProperty } from "./auto-box";
import {
  editorCropSchema,
  editorGradientSchema,
  editorPropertyValues,
  editorShadowSchema,
  editorStrokeSchema,
  type StaticEditorNode,
  type StaticEditorProperty,
  type StaticEditorSource,
  staticEditorProperties,
  staticEditorPropertySchema,
  staticEditorSourceSchema,
} from "./static-editor";
import { staticEditorNodeLocked } from "./static-editor-compile";
import { rebaseEditorTextFormatting } from "./static-editor-text";
import { id } from "./values";

// The reviewed document allows 100 source elements and the supported properties per element.
// Preserve the legacy 64-property limit in its own namespace.
export const MAX_EDITOR_PROPERTIES = 100 * staticEditorProperties.length;
export const editorExposedPropertySchema = z.strictObject({
  id,
  nodeId: id,
  property: staticEditorPropertySchema,
});
export type EditorExposedProperty = z.infer<typeof editorExposedPropertySchema>;
const value = z.union([
  z.number().finite(),
  z.string().max(160),
  z.boolean(),
  z.null(),
  editorGradientSchema,
  editorStrokeSchema,
  editorShadowSchema,
  editorCropSchema,
  editorPropertyValues.imageAdjust.unwrap(),
  editorPropertyValues.textFormatting.unwrap(),
]);
export type EditorOverrideValue = z.infer<typeof value>;
// z.record silently drops the own __proto__ key. Public IDs are arbitrary;
// validate entries explicitly and preserve them, as the native overrides do.
export const editorOverridesSchema = z.unknown().transform((raw, context) => {
  if (
    typeof raw !== "object" ||
    raw === null ||
    Array.isArray(raw) ||
    Object.prototype.toString.call(raw) !== "[object Object]"
  ) {
    context.addIssue({
      code: "custom",
      message: "정적 보정 값은 공개 ID를 키로 갖는 객체여야 합니다.",
    });
    return z.NEVER;
  }
  const entries = Object.entries(raw);
  if (entries.length > MAX_EDITOR_PROPERTIES) {
    context.addIssue({ code: "custom", message: "정적 보정 속성 한도 초과" });
    return z.NEVER;
  }
  const parsed: [string, EditorOverrideValue][] = [];
  for (const [key, entry] of entries) {
    const result = z.tuple([id, value]).safeParse([key, entry]);
    if (result.success) parsed.push(result.data);
    else
      for (const issue of result.error.issues)
        context.addIssue({ ...issue, path: [key, ...issue.path.slice(1)] });
  }
  return Object.fromEntries(parsed);
});

const textProperties = new Set<StaticEditorProperty>([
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
]);

export function supportsEditorProperty(
  node: StaticEditorNode,
  key: StaticEditorProperty,
) {
  if (textProperties.has(key)) return node.type === "text";
  if (key === "radius") return node.type === "rect";
  if (["fit", "imageCrop", "imageAdjust"].includes(key))
    return node.type === "image";
  if (["color", "fill", "stroke"].includes(key)) return node.type !== "image";
  return true;
}

export function editorPropertyExposed(
  node: StaticEditorNode,
  key: StaticEditorProperty,
) {
  return (
    supportsEditorProperty(node, key) &&
    (node.exposed?.includes(key) ||
      (key === "color" && node.exposed?.includes("fill")) ||
      (key === "fontWeight" && node.exposed?.includes("bold")))
  );
}

/** Apply reviewed editor units to a private source copy. No URLs, bindings,
 * layer order or hidden/locked metadata can be changed by an item correction. */
export function applyEditorOverrides(
  source: StaticEditorSource,
  exposed: EditorExposedProperty[],
  overrides: Record<string, EditorOverrideValue>,
  inputs: Record<string, unknown> = {},
): StaticEditorSource {
  const next = staticEditorSourceSchema.parse(source);
  const targets = new Map(exposed.map((property) => [property.id, property]));
  const nodes = new Map(next.document.elements.map((node) => [node.id, node]));
  const changed = new Set<string>();
  const weightChanges = new Map<
    string,
    { bold?: boolean; fontWeight?: number }
  >();
  for (const [publicId, raw] of Object.entries(
    editorOverridesSchema.parse(overrides),
  )) {
    const target = targets.get(publicId);
    const node = target && nodes.get(target.nodeId);
    if (!target || !node || !editorPropertyExposed(node, target.property))
      throw new Error(`editor_override_unknown: ${publicId}`);
    if (staticEditorNodeLocked(next.document, node))
      throw new Error(`editor_override_locked: ${node.id}`);
    if (
      node.compound &&
      (target.property === "radius" ||
        (["width", "height"].includes(target.property) &&
          !(
            node.exposed?.includes("width") && node.exposed.includes("height")
          )))
    )
      throw new Error(`editor_override_compound: ${node.id}`);
    if (
      autoBoxControlsProperty(target.property) &&
      next.document.groups.some(
        (group) => group.id === node.groupId && (group.autoBox || group.flow),
      )
    )
      throw new Error(`editor_override_auto_box: ${node.id}`);
    if (
      target.property === "textFormatting" &&
      next.document.groups.some(
        (group) => group.id === node.groupId && group.flow,
      )
    )
      throw new Error(`editor_override_auto_box: ${node.id}`);
    const parsed = editorPropertyValues[target.property].parse(raw);
    if (target.property === "textFormatting" && parsed) {
      const formatting = editorPropertyValues.textFormatting.parse(parsed);
      for (const run of formatting?.runs ?? []) {
        const face = run.style.font;
        if (
          face &&
          !source.fonts.some(
            (font) =>
              font.family === face.family && font.weight === face.weight,
          )
        )
          throw new Error(
            `editor_font_unresolved: ${face.family}:${face.weight}`,
          );
      }
      const entered = node.fieldId ? inputs[node.fieldId] : undefined;
      const fallback =
        node.contentDefault === "field"
          ? source.document.fields?.find((field) => field.id === node.fieldId)
              ?.default
          : undefined;
      const text =
        typeof entered === "string"
          ? entered
          : typeof fallback === "string"
            ? fallback
            : node.text;
      // Work on this instance's displayed input; the pinned source stays intact.
      node.text = text;
      node.textFormatting = formatting
        ? rebaseEditorTextFormatting(formatting.sourceText, text, formatting)
        : null;
    } else Object.assign(node, { [target.property]: parsed });
    if (target.property === "bold" || target.property === "fontWeight") {
      const weights = weightChanges.get(node.id) ?? {};
      if (target.property === "bold") weights.bold = parsed as boolean;
      else weights.fontWeight = parsed as number;
      weightChanges.set(node.id, weights);
    }
    changed.add(node.id);
  }
  for (const nodeId of changed) {
    const node = nodes.get(nodeId);
    if (!node) continue;
    const weights = weightChanges.get(nodeId);
    if (weights?.bold !== undefined) {
      const weight = weights.bold ? 700 : 400;
      if (weights.fontWeight !== undefined && weights.fontWeight !== weight)
        throw new Error(`editor_override_font_weight: ${node.id}`);
      // A fixed numeric weight in the source must not silently swallow a
      // public boolean correction. Explicit corrections share one value.
      node.fontWeight = weight;
    }
    if (
      node.compound &&
      Math.abs(
        node.width / node.compound.width - node.height / node.compound.height,
      ) > 0.00001
    )
      throw new Error(`editor_override_compound: ${node.id}`);
    if (
      node.type === "text" &&
      node.textFit &&
      node.textFit !== "none" &&
      (node.minFontSize ?? Math.min(24, node.fontSize)) > node.fontSize
    )
      throw new Error(`editor_override_text_fit: ${node.id}`);
  }
  return staticEditorSourceSchema.parse(next);
}

export { value as editorOverrideValueSchema };
