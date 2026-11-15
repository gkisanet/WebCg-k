import { rebaseEditorTextFormatting } from "@webcg/contracts";
import type {
  GraphicAdjustments,
  GraphicDocument,
  GraphicField,
  GraphicInputs,
} from "./graphic-document";

/** The form's initial value follows the same field-default policy as trial
 * output, without writing that value into the document or entered inputs. */
export function graphicInputValue(
  doc: GraphicDocument,
  field: GraphicField,
  inputs: GraphicInputs = {},
): GraphicInputs[string] {
  const entered = inputs[field.id];
  if (Object.hasOwn(inputs, field.id) && entered !== undefined) return entered;
  const node = doc.elements.find((node) => node.fieldId === field.id);
  if (node?.contentDefault === "field") {
    if (field.type === "text" && typeof field.default === "string")
      return field.default;
    if (field.type === "image" && field.defaultPreviewSource !== undefined)
      return { name: field.label, source: field.defaultPreviewSource };
  }
  return field.type === "text"
    ? (node?.text ?? "")
    : { name: "원본 사진", source: node?.source ?? "" };
}

/** Authoring keeps a node's seed. Trial output honors immutable Scene defaults;
 * an explicit empty string/picture remains an explicit input, never a fallback. */
export function resolveGraphic(
  doc: GraphicDocument,
  inputs: GraphicInputs = {},
  adjustments: GraphicAdjustments = {},
  options: { mode?: "trial" | "design" } = {},
): GraphicDocument {
  return {
    ...doc,
    elements: doc.elements.map((node) => {
      const entered = !!node.fieldId && Object.hasOwn(inputs, node.fieldId);
      const field =
        !entered && node.contentDefault === "field" && options.mode !== "design"
          ? doc.fields?.find((field) => field.id === node.fieldId)
          : undefined;
      const value =
        entered && node.fieldId
          ? inputs[node.fieldId]
          : field?.type === "text"
            ? field.default
            : field?.defaultPreviewSource !== undefined
              ? { source: field.defaultPreviewSource, name: field.label }
              : undefined;
      const formatting = adjustments[node.id]?.textFormatting;
      return {
        ...node,
        ...adjustments[node.id],
        ...(formatting
          ? {
              textFormatting: rebaseEditorTextFormatting(
                formatting.sourceText,
                typeof value === "string" ? value : node.text,
                formatting,
              ),
            }
          : {}),
        ...(node.type === "text" && typeof value === "string"
          ? { text: value }
          : node.type === "image" &&
              value &&
              typeof value === "object" &&
              "source" in value
            ? {
                source: value.source,
                ...(entered ? { imageFamily: undefined } : {}),
              }
            : {}),
      };
    }),
  };
}
