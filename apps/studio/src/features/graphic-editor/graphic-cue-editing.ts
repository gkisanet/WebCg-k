import {
  autoBoxControlsProperty,
  supportsEditorProperty,
} from "@webcg/contracts";
import {
  type GraphicDocument,
  type GraphicElement,
  graphicProperties,
} from "./graphic-document";

export function graphicInputConnected(
  doc: GraphicDocument,
  node: GraphicElement,
) {
  return (
    node.type !== "rect" &&
    !!node.fieldId &&
    !!doc.fields?.some(
      (field) => field.id === node.fieldId && field.type === node.type,
    )
  );
}

/** Authoring only: freeze the connected elements' corrections at save/publish.
 * Never run on a publication or usage: their existing catalog stays immutable. */
export function withLinkedCueEditing(doc: GraphicDocument): GraphicDocument {
  return {
    ...doc,
    elements: doc.elements.map((node) => {
      const automatic = doc.groups.some(
        (group) => group.id === node.groupId && (group.autoBox || group.flow),
      );
      const flow = doc.groups.some(
        (group) => group.id === node.groupId && group.flow,
      );
      const exposed = graphicInputConnected(doc, node)
        ? graphicProperties.filter(
            (key) =>
              key !== "bold" &&
              supportsEditorProperty(node, key) &&
              !(automatic && autoBoxControlsProperty(key)) &&
              !(flow && key === "textFormatting"),
          )
        : [];
      return { ...node, exposed };
    }),
  };
}
