import {
  compileStaticEditor,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import { createGraphicAutoBox } from "../../../apps/studio/src/features/graphic-editor/graphic-auto-box";
import type { GraphicElement } from "../../../apps/studio/src/features/graphic-editor/graphic-document";
import { layoutGraphicText } from "../../../apps/studio/src/features/graphic-editor/graphic-text";
import { staticEditorFixture } from "./static-editor";

export const autoBoxMeasure = (text: string, size: number) => ({
  width: (Array.from(text).length * size) / 2,
  ascent: size,
  descent: size / 4,
});
export const measureAutoBoxNode = (node: GraphicElement) =>
  layoutGraphicText(node, autoBoxMeasure);
export function autoBoxFixture() {
  const { draft, source } = staticEditorFixture();
  const name = source.document.elements.find((n) => n.id === "name");
  if (!name) throw Error("text fixture");
  source.document.elements = [
    {
      ...name,
      groupId: undefined,
      x: 200,
      y: 150,
      text: "방송",
      fontSize: 40,
      letterSpacing: 0,
      lineHeight: 125,
      fill: null,
      stroke: null,
      shadow: null,
      color: "#ffffff",
      textFormatting: null,
    },
  ];
  source.document.groups = [];
  source.document.fields = source.document.fields?.filter(
    (f) => f.id === "headline",
  );
  const created = createGraphicAutoBox(
    source.document,
    [name.id],
    measureAutoBoxNode,
  );
  source.document = staticEditorSourceSchema.parse({
    ...source,
    document: created.document,
  }).document;
  return {
    source,
    id: created.id,
    catalog: draft.scene,
    scene: () => compileStaticEditor(source, draft.scene),
  };
}
