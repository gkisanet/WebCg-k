import {
  compileStaticEditor,
  type GraphicDraft,
  type StaticEditorSource,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import { createGraphicDocument } from "../../../apps/studio/src/features/graphic-editor/graphic-document";
import { createGradient } from "../../../apps/studio/src/features/graphic-editor/graphic-paint";
import { authoringFixture } from "./authoring";

export function staticEditorFixture() {
  const { draft } = authoringFixture();
  const document = createGraphicDocument("person");
  const regular = draft.scene.fonts.find((f) => f.weight === 400);
  if (!regular) throw new Error("missing fixture font");
  const bold = {
    ...regular,
    id: "suit-bold",
    weight: 700,
    url: "/SUIT-Bold.woff2",
  };
  draft.scene.fonts.push(bold);
  const image = draft.scene.assets[0];
  if (!regular || !bold || !image)
    throw new Error("missing editor fixture assets");
  const group = { id: "identity-group", name: "인물 소개" };
  document.groups.push(group);
  for (const node of document.elements) {
    if (node.type === "image") {
      node.source = image.url;
      node.imageCrop = { x: 0.1, y: 0.05, width: 0.8, height: 0.9 };
      node.imageAdjust = { brightness: 12, contrast: 8, saturation: -20 };
    }
    if (node.type === "text") {
      node.fontFamily = "suit";
      node.letterSpacing = 8;
      node.lineHeight = 155;
      node.groupId = group.id;
    }
    if (node.id === "name") {
      node.fill = createGradient(node.color, "linear");
      node.stroke = { enabled: true, width: 3, color: "#101010", opacity: 70 };
      node.shadow = {
        enabled: true,
        color: "#202020",
        opacity: 40,
        x: 4,
        y: 6,
        blur: 10,
      };
    }
    if (node.id === "rule") {
      node.hidden = true;
      node.locked = true;
    }
  }
  const source: StaticEditorSource = staticEditorSourceSchema.parse({
    schemaVersion: 1,
    document,
    fonts: [
      {
        family: "suit",
        weight: 400,
        font: { id: regular.id, revision: regular.revision },
      },
      {
        family: "suit",
        weight: 700,
        font: { id: bold.id, revision: bold.revision },
      },
    ],
  });
  const scene = compileStaticEditor(source, draft.scene);
  const next: GraphicDraft = {
    ...draft,
    editorSource: source,
    scene,
    form: scene.fields.map((f) => ({
      fieldId: f.id,
      help: "",
      semanticId: null,
    })),
    elementMetadata: document.elements.map((n) => ({
      nodeId: n.id,
      label: n.name,
      locked: n.locked,
    })),
    exposedProperties: [],
  };
  return { draft: next, source };
}
