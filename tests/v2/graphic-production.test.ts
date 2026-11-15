import {
  compileStaticEditor,
  parseRenderInput,
  RUNTIME_VERSION,
  rightFadeStops,
  sceneDocumentSchema,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  freezeGraphicAutoBox,
  patchGraphicAutoBoxFrame,
  resolveGraphicAutoBoxes,
} from "../../apps/studio/src/features/graphic-editor/graphic-auto-box";
import {
  type GraphicDocument,
  newGraphicElement,
} from "../../apps/studio/src/features/graphic-editor/graphic-document";
import {
  applyBroadcastPreset,
  averageImageColor,
  copyGraphicStyle,
  createGraphicFlow,
  pasteGraphicStyle,
  rightFade,
} from "../../apps/studio/src/features/graphic-editor/graphic-production";
import { solveLayout } from "../../packages/scene/src/layout";
import { layoutStaticRichText } from "../../packages/scene/src/static-rich-text";
import { layoutStaticText } from "../../packages/scene/src/static-text";
import { staticEditorFixture } from "./fixtures/static-editor";

function required<T>(value: T | null | undefined): T {
  if (value == null) throw Error("missing fixture");
  return value;
}

function fixture() {
  const fixture = staticEditorFixture();
  const doc: GraphicDocument = {
    width: 1920,
    height: 1080,
    groups: [],
    elements: [
      {
        ...newGraphicElement("text"),
        id: "topic",
        fieldId: "topic",
        name: "주제",
        x: 210,
        y: 850,
        width: 650,
        height: 120,
        text: "대청호",
        fontSize: 60,
        fontFamily: "suit",
        fontWeight: 700,
        letterSpacing: 0,
      },
      {
        ...newGraphicElement("text"),
        id: "role",
        fieldId: "role",
        name: "설명",
        x: 900,
        y: 865,
        width: 600,
        height: 100,
        text: "조류 경보",
        fontSize: 40,
        fontFamily: "suit",
        fontWeight: 700,
        letterSpacing: 0,
      },
    ],
    fields: [
      { id: "topic", label: "주제", type: "text" },
      { id: "role", label: "설명", type: "text" },
    ],
  };
  return { ...fixture, doc, source: { ...fixture.source, document: doc } };
}
const measure = (text: string, size: number) => ({
  width: Array.from(text).length * size * 0.5,
  ascent: size * 1.2,
  descent: size * 0.2,
});
const layout = (node: GraphicDocument["elements"][number]) =>
  layoutStaticText(node, (text, size) => measure(text, size));

describe("reference-driven broadcast authoring", () => {
  it("keeps a growing row and group height controls consistent between editor and output", () => {
    const { doc, source, draft } = fixture();
    const flow = createGraphicFlow(doc, ["topic", "role"]);
    source.document = flow.document;
    const text = source.document.elements[0];
    if (!text) throw Error("fixture");
    text.fontSize = 120;
    const shown = resolveGraphicAutoBoxes(source.document, layout),
      scene = compileStaticEditor(source, draft.scene),
      group = scene.elements[0];
    if (group?.type !== "group") throw Error("group");
    expect(group.height).toBe(shown.groups[0]?.frame?.baseHeight);
    const resized = patchGraphicAutoBoxFrame(
      source.document,
      flow.id,
      { height: 300 },
      layout,
    );
    expect(
      resolveGraphicAutoBoxes(resized, layout).groups[0]?.frame?.height,
    ).toBeCloseTo(300);
  });
  it("retains reference, guide and trial cases through JSON while producing identical output", () => {
    const { source, draft } = fixture();
    const before = compileStaticEditor(source, draft.scene);
    source.document.authoring = {
      guideId: "n7-grid",
      reference: {
        name: "reference.png",
        source: "/api/v2/workspaces/a/assets/ref",
        opacity: 45,
        visible: true,
      },
      trials: [
        { id: "long", name: "긴 이름", values: { topic: "청주취재팀" } },
      ],
    };
    const restored = staticEditorSourceSchema.parse(
      JSON.parse(JSON.stringify(source)),
    );
    expect(restored.document.authoring).toEqual(source.document.authoring);
    expect(compileStaticEditor(restored, draft.scene)).toEqual(before);
    expect(JSON.stringify(before)).not.toContain("reference.png");
  });
  it("bounds saved cases and rejects invalid names or non-text case data", () => {
    const { source } = fixture();
    source.document.authoring = {
      trials: [{ id: "case", name: " ", values: { topic: "test" } }],
    };
    expect(() => staticEditorSourceSchema.parse(source)).toThrow();
    source.document.authoring = {
      trials: Array.from({ length: 13 }, (_, i) => ({
        id: `case-${i}`,
        name: "case",
        values: {},
      })),
    };
    expect(() => staticEditorSourceSchema.parse(source)).toThrow();
  });
  it("keeps nominal size/baseline while fitting only width and still reports height/minimum overflow", () => {
    const { doc } = fixture();
    const node = {
      ...required(doc.elements[0]),
      text: "1234567890",
      width: 180,
      height: 120,
      fontSize: 60,
      textFit: "scale-x" as const,
      minFontSize: 30,
    };
    const result = layout(node);
    expect(result.fontSize).toBe(60);
    expect(result.scaleX).toBeCloseTo(0.6);
    expect(result.overflow).toBe(false);
    expect(result.lines[0]?.y).toBe(72);
    expect(layout({ ...node, width: 50 }).overflow).toBe(true);
    expect(layout({ ...node, height: 50 }).reason).toBe("height");
    const rich = layoutStaticRichText(
      {
        ...node,
        textFormatting: {
          sourceText: node.text,
          runs: [{ start: 0, end: 4, style: { color: "#0088ff" } }],
        },
      },
      (text, size) => measure(text, size),
    );
    expect(rich.scaleX).toBeCloseTo(0.6);
    expect(rich.lines[0]?.runs[0]?.style.color).toBe("#0088ff");
  });
  it("freezes new output semantics in version 10 and rejects older runtime or forged older document version", () => {
    const { source, draft } = fixture();
    required(source.document.elements[0]).textFit = "scale-x";
    required(source.document.elements[0]).fill = rightFade("#ffffff");
    const document = compileStaticEditor(source, draft.scene);
    expect(document.schemaVersion).toBe(10);
    const input = {
      document,
      data: { revision: 1, values: {} },
      output: { width: 1920, height: 1080, imageQuality: "allow-upscale" },
      timeMs: 0,
      runtimeVersion: RUNTIME_VERSION,
    };
    expect(() => parseRenderInput(input)).not.toThrow();
    expect(() =>
      parseRenderInput({ ...input, runtimeVersion: "scene/0.11.0" }),
    ).toThrow();
    expect(() =>
      sceneDocumentSchema.parse({ ...document, schemaVersion: 9 }),
    ).toThrow();
  });
  it("keeps the same pixel fade length as a background grows, including alpha and distinct UI stop ids", () => {
    const fill = rightFade("#ffffff80");
    for (const width of [400, 1000]) {
      const stops = rightFadeStops(fill.stops, width, fill.edgeFade, 100);
      expect(width * (1 - required(stops[1]).offset / 100)).toBeCloseTo(280);
      expect(stops[0]?.opacity).toBe(50);
      expect(stops[2]?.opacity).toBe(0);
      expect(new Set(stops.map((s) => s.id)).size).toBe(3);
    }
  });
  it("moves the following field with actual content length and aligns different font sizes in both projections", () => {
    const { doc, source, draft } = fixture();
    const flow = createGraphicFlow(doc, ["topic", "role"]);
    source.document = flow.document;
    const scene = compileStaticEditor(source, draft.scene);
    const values = new Map([
      ["topic", "대청호"],
      ["role", "조류 경보"],
    ]);
    const first = solveLayout(
      scene,
      (n, t) => measure(t, n.fontSize).width,
      values,
      (n) => n.fontSize * 1.2,
    );
    const long = solveLayout(
      scene,
      (n, t) => measure(t, n.fontSize).width,
      new Map([...values, ["topic", "아주 긴 대청호 제목"]]),
      (n) => n.fontSize * 1.2,
    );
    const root = first.tree[0],
      changed = long.tree[0];
    if (root?.type !== "group" || changed?.type !== "group")
      throw Error("missing flow");
    const a = root.children[0],
      b = root.children[1];
    if (a?.type !== "text" || b?.type !== "text") throw Error("missing text");
    expect(b.x - a.width).toBe(16);
    expect(required(changed.children[1]).x).toBeGreaterThan(b.x);
    expect(a.y + a.fontSize * 1.2).toBe(b.y + b.fontSize * 1.2);
    const shown = resolveGraphicAutoBoxes(flow.document, layout);
    expect(shown.elements[0]?.x).toBe(a.x);
    expect(shown.elements[1]?.x).toBe(b.x);
    expect(shown.elements[1]?.y).toBe(b.y);
    const frozen = freezeGraphicAutoBox(flow.document, flow.id, layout);
    expect(frozen.groups[0]?.flow).toBeUndefined();
    expect(frozen.elements[1]?.x).toBe(b.x);
    expect(doc.elements[0]?.groupId).toBeUndefined();
  });
  it("preserves identities, text, fields, geometry and other elements when pasting appearance", () => {
    const { doc } = fixture();
    const a = required(doc.elements[0]),
      b = required(doc.elements[1]);
    a.color = "#0088ff";
    a.fontSize = 88;
    const next = pasteGraphicStyle(doc, ["role"], copyGraphicStyle(a));
    const after = required(next.elements[1]);
    expect(after.color).toBe("#0088ff");
    expect(after.fontSize).toBe(88);
    for (const key of [
      "id",
      "fieldId",
      "text",
      "x",
      "y",
      "width",
      "height",
    ] as const)
      expect(after[key]).toBe(b[key]);
    expect(next.elements[0]).toEqual(a);
    expect(doc.elements[1]?.fontSize).toBe(40);
  });
  it("retains explicit two-line input in the interview preset and permits font-safe native compilation", () => {
    const { doc, source, draft } = fixture();
    required(doc.elements[0]).text = "첫 번째 줄\n두 번째 줄";
    const result = applyBroadcastPreset(doc, ["topic"], "interview", layout);
    source.document = result;
    expect(() => compileStaticEditor(source, draft.scene)).not.toThrow();
    const shown = resolveGraphicAutoBoxes(result, layout);
    const text = required(shown.elements.find((n) => n.id === "topic"));
    expect(layout(text).lines).toHaveLength(2);
    expect(result.elements.find((n) => n.id === "topic")?.fieldId).toBe(
      "topic",
    );
  });
  it("samples averaged image pixels without allowing transparent pixels to blacken the sample", () => {
    expect(
      averageImageColor(
        new Uint8ClampedArray([
          254, 252, 255, 255, 254, 252, 255, 255, 0, 0, 0, 0,
        ]),
      ),
    ).toBe("#FEFCFF");
    expect(() =>
      averageImageColor(new Uint8ClampedArray([0, 0, 0, 0])),
    ).toThrow();
  });
});
