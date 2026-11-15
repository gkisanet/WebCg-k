import {
  parseGraphicDraft,
  parseGraphicPublication,
  parseRenderInput,
  prepareGraphicPublication,
  RUNTIME_VERSION,
  type StaticAppearance,
} from "@webcg/contracts";
import { IDENTITY, planCompositing } from "@webcg/scene";
import { describe, expect, it } from "vitest";
import { layoutDocumentSchema as oldReader } from "../../packages/contracts/src/layout";
import { adjustImagePixels } from "../../packages/scene/src/static-appearance";
import { authoringFixture } from "./fixtures/authoring";
import { compositeFixture, rect } from "./fixtures/compositing";

const gradient: NonNullable<StaticAppearance["gradient"]> = {
  type: "linear",
  start: { x: 0, y: 0.5 },
  end: { x: 1, y: 0.5 },
  stops: [
    { offset: 0, color: "#ff0000", opacity: 1 },
    { offset: 0.5, color: "#00ff00", opacity: 0.5 },
    { offset: 1, color: "#0000ff", opacity: 1 },
  ],
};
function styled() {
  const input = compositeFixture();
  input.document.schemaVersion = 6;
  input.runtimeVersion = RUNTIME_VERSION;
  const shape = rect("shape", 30, 40, 100, 80, "#ffffff");
  if (shape.type !== "rect") throw new Error("fixture kind");
  shape.appearance = {
    gradient,
    radius: 12,
    stroke: { color: "#000000", opacity: 0.7, width: 10 },
  };
  input.document.elements = [shape];
  return input;
}

describe("static appearance storage and rendering boundary", () => {
  it("preserves the complete style through draft, publication and parse without changing the source", () => {
    const { draft } = authoringFixture();
    const input = styled();
    draft.scene = input.document;
    draft.form = [];
    draft.exposedProperties = [];
    draft.elementMetadata = [
      { nodeId: "shape", label: "하단 자막판", locked: false },
    ];
    draft.scene.fields = [];
    const before = JSON.stringify(draft);
    const saved = parseGraphicDraft(JSON.parse(before));
    const published = parseGraphicPublication(
      prepareGraphicPublication(saved, saved.revision, 1),
    );
    expect(published.definition.base.elements).toEqual(draft.scene.elements);
    expect(JSON.stringify(draft)).toBe(before);
    expect(oldReader.safeParse(saved.scene).success).toBe(false);
  });

  it("keeps schema 5 readable and requires the new runtime for schema 6", () => {
    const old = compositeFixture();
    old.runtimeVersion = "scene/0.7.0";
    expect(parseRenderInput(old).document.schemaVersion).toBe(5);
    const next = styled();
    expect(parseRenderInput(next).document.elements).toEqual(
      next.document.elements,
    );
    next.runtimeVersion = "scene/0.7.0";
    expect(() => parseRenderInput(next)).toThrow(/0.8.0/);
    next.document.schemaVersion = 5;
    expect(() => parseRenderInput(next)).toThrow();
  });

  it.each([
    { gradient: { ...gradient, end: gradient.start } },
    {
      gradient: {
        ...gradient,
        stops: [{ offset: 2, color: "red", opacity: 1 }],
      },
    },
    { stroke: { color: "#ffffff", opacity: 1, width: 1000 } },
    {
      rings: [
        [
          [0, 0],
          [Number.NaN, 0],
          [0, 10],
        ],
      ],
    },
    { imageAdjust: { brightness: 0, contrast: 0, saturation: 0 } },
    { script: "arbitrary data must not survive" },
  ])(
    "rejects malformed and wrong-kind style instead of losing properties %#",
    (appearance) => {
      const input = styled();
      Object.assign(input.document.elements[0] ?? {}, { appearance });
      expect(() => parseRenderInput(input)).toThrow();
      const { draft } = authoringFixture();
      draft.scene = input.document;
      expect(() => parseGraphicDraft(draft)).toThrow();
    },
  );

  it("includes outer stroke and compound ink in effect-buffer allocation", () => {
    const input = styled();
    const node = input.document.elements[0];
    if (node?.type !== "rect") throw new Error("fixture");
    node.opacity = 0.5;
    node.appearance = {
      stroke: { color: "#000000", width: 10, opacity: 1 },
      rings: [
        [
          [-20, -10],
          [140, 0],
          [0, 100],
        ],
      ],
    };
    const plan = planCompositing(
      input.document,
      { width: 640, height: 360 },
      IDENTITY,
    );
    expect(plan.nodes.get("shape")?.localContentBounds).toEqual({
      x: -25,
      y: -15,
      width: 170,
      height: 120,
    });
    expect(plan.nodes.get("shape")?.buffer).toEqual({
      x: 4,
      y: 24,
      width: 172,
      height: 122,
    });
  });

  it("uses SVG sRGB brightness/contrast/saturation order and preserves source alpha", () => {
    const values = new Uint8ClampedArray([100, 150, 200, 128, 255, 10, 30, 0]);
    adjustImagePixels(values, { brightness: 0, contrast: 0, saturation: 0 });
    expect([...values]).toEqual([100, 150, 200, 128, 255, 10, 30, 0]);
    adjustImagePixels(values, { brightness: 0, contrast: 0, saturation: -100 });
    expect([...values.slice(0, 4)]).toEqual([143, 143, 143, 128]);
    const clipped = new Uint8ClampedArray([200, 50, 0, 255]);
    adjustImagePixels(clipped, {
      brightness: 100,
      contrast: 100,
      saturation: 0,
    });
    expect([...clipped]).toEqual([255, 72, 0, 255]);
  });
});
