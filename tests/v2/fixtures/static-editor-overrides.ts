import {
  compileStaticEditor,
  type EditorExposedProperty,
  type EditorOverrideValue,
  type GraphicRenderRequest,
  RUNTIME_VERSION,
  staticEditorProperties,
  supportsEditorProperty,
} from "@webcg/contracts";
import { staticEditorFixture } from "./static-editor";

export function staticEditorOverrideFixture() {
  const { draft, source } = staticEditorFixture();
  const original = draft.scene.fonts[0];
  if (!original) throw Error("font");
  for (const weight of [400, 700] as const) {
    const font = {
      ...original,
      id: `gowun-${weight}`,
      weight,
      url: `/GowunBatang-${weight === 400 ? "Regular" : "Bold"}.woff2`,
    };
    draft.scene.fonts.push(font);
    source.fonts.push({
      family: "gowun",
      weight,
      font: { id: font.id, revision: font.revision },
    });
  }
  const nodes = [
    source.document.elements.find((n) => n.type === "rect" && !n.locked),
    source.document.elements.find((n) => n.id === "name"),
    source.document.elements.find((n) => n.type === "image"),
  ];
  for (const node of nodes) {
    if (!node) throw Error("node");
    node.exposed = staticEditorProperties.filter((key) =>
      supportsEditorProperty(node, key),
    );
  }
  const properties: EditorExposedProperty[] = source.document.elements.flatMap(
    (node) =>
      (node.exposed ?? []).map((property) => ({
        id: `${node.id}.${property}`,
        nodeId: node.id,
        property,
      })),
  );
  draft.scene = compileStaticEditor(source, draft.scene);
  draft.editorExposedProperties = properties;
  const request: GraphicRenderRequest = {
    definition: {
      schemaVersion: 1,
      id: draft.graphicId,
      revision: 1,
      base: draft.scene,
      editorSource: source,
      exposedProperties: [],
      editorExposedProperties: properties,
      variants: [],
    },
    instance: {
      id: "editor-instance",
      revision: 1,
      definitionRef: { id: draft.graphicId, revision: 1 },
      variantId: null,
      overrides: {},
    },
    data: { revision: 1, values: {} },
    output: { width: 1920, height: 1080, imageQuality: "allow-upscale" },
    runtimeVersion: RUNTIME_VERSION,
    timeMs: 0,
  };
  return { draft, source, request };
}

export const staticOverrideValues: Record<
  (typeof staticEditorProperties)[number],
  EditorOverrideValue
> = {
  x: 80,
  y: 50,
  width: 960,
  height: 540,
  rotation: 12,
  opacity: 70,
  color: "#2356ab",
  fill: {
    type: "linear",
    start: { x: 0, y: 0 },
    end: { x: 1, y: 0 },
    stops: [
      { id: "a", offset: 0, color: "#ff0000", opacity: 100 },
      { id: "b", offset: 100, color: "#0000ff", opacity: 60 },
    ],
  },
  stroke: { enabled: true, color: "#010203", opacity: 50, width: 4 },
  shadow: {
    enabled: true,
    color: "#102030",
    opacity: 40,
    x: 5,
    y: 7,
    blur: 12,
  },
  fontSize: 92,
  textFormatting: {
    sourceText: "김민서",
    runs: [{ start: 0, end: 1, style: { color: "#ff0000" } }],
  },
  bold: false,
  fontFamily: "gowun",
  fontWeight: 400,
  letterSpacing: 18,
  lineHeight: 166,
  align: "right",
  textFit: "wrap",
  minFontSize: 24,
  maxLines: 3,
  radius: 18,
  fit: "contain",
  imageCrop: { x: 0.2, y: 0.1, width: 0.6, height: 0.7 },
  imageAdjust: { brightness: -5, contrast: 15, saturation: -25 },
};
