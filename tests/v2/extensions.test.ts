import {
  findElement,
  inputKey,
  parseRenderInput,
  RUNTIME_VERSION,
  type SceneElement,
  sceneDocumentSchema,
  upgradeSceneDocumentV1,
  walkElements,
} from "@webcg/contracts";
import {
  boxCorners,
  hitTest,
  IDENTITY,
  inverse,
  localMatrix,
  multiply,
  sceneGeometry,
  toScene,
  toViewport,
  transformDelta,
  transformPoint,
  viewportTransform,
} from "@webcg/scene";
import { describe, expect, it } from "vitest";
import { group, nestedFixture } from "./fixtures/nested";
import { fixture, legacyFixture } from "./fixtures/scene";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("fixture entry missing");
  return value;
}
function rect(id = "marker"): SceneElement {
  return {
    type: "rect",
    layoutItem: null,
    id,
    x: 0,
    y: 0,
    width: 100,
    height: 60,
    rotationDeg: 0,
    origin: { x: 0, y: 0 },
    clip: null,
    opacity: 1,
    blendMode: "normal",
    mask: null,
    effects: [],
    fill: "#ff0000",
  };
}
function legacy() {
  return legacyFixture();
}
describe("versioned scene tree", () => {
  it("normalizes valid schema 1 without changing IDs, order, revisions or the frame key", () => {
    const old = legacy(),
      normalized = parseRenderInput(old);
    expect(normalized).toEqual(fixture());
    expect(upgradeSceneDocumentV1(old.document)).toEqual(normalized.document);
    expect(inputKey(old)).toBe(inputKey(normalized));
    expect(normalized.runtimeVersion).toBe(RUNTIME_VERSION);
    Object.assign(old.document.elements[0] ?? {}, { rotationDeg: 0 });
    expect(() => parseRenderInput(old)).toThrow();
  });
  it("round-trips nested input and changes keys for every spatial/tree/data/resource mutation", () => {
    const original = nestedFixture(),
      key = inputKey(original);
    expect(parseRenderInput(JSON.parse(JSON.stringify(original)))).toEqual(
      original,
    );
    const changes: ((input: ReturnType<typeof nestedFixture>) => void)[] = [
      (i) => {
        required(i.document.elements[1]).rotationDeg++;
      },
      (i) => {
        required(i.document.elements[1]).origin.x = 0;
      },
      (i) => {
        required(i.document.elements[1]).clip = {
          type: "rect",
          x: 1,
          y: 2,
          width: 50,
          height: 40,
        };
      },
      (i) => {
        i.document.elements.reverse();
      },
      (i) => {
        i.data.values.subtitle = "변경";
      },
      (i) => {
        required(i.document.assets[0]).url = "/pattern-2.png";
      },
      (i) => {
        required(i.document.fonts[0]).url = "/SUIT-Regular.woff2?next";
      },
      (i) => {
        const g = i.document.elements[1];
        if (g?.type === "group") g.children.push(rect("another"));
      },
    ];
    for (const change of changes) {
      const next = structuredClone(original);
      change(next);
      expect(inputKey(next)).not.toBe(key);
    }
  });
  it("reports nested duplicate ID, missing exact resource revision and missing data paths", () => {
    for (const kind of ["duplicate", "font", "image", "data"]) {
      const input = nestedFixture();
      const node = findElement(
        input.document.elements,
        kind === "image" ? "pattern" : "title",
      );
      if (!node) throw new Error("missing");
      if (kind === "duplicate") node.id = "reference";
      if (kind === "font" && node.type === "text") node.font.revision++;
      if (
        kind === "image" &&
        node.type === "image" &&
        node.source.type === "asset"
      )
        node.source.asset.revision++;
      if (kind === "data" && node.type === "text") node.fieldId = "missing";
      expect(() => parseRenderInput(input)).toThrow(/children/);
    }
  });
  it.each([
    { rotationDeg: Number.NaN },
    { rotationDeg: 361 },
    { origin: { x: 1.1, y: 0 } },
    { clip: { type: "rect", x: 0, y: 0, width: 0, height: 10 } },
    { clip: { type: "path", path: "M0 0" } },
    { scale: 2 },
    { children: [] },
  ])("rejects unsupported leaf fields %j", (mutation) => {
    const input = nestedFixture();
    Object.assign(
      findElement(input.document.elements, "title") ?? {},
      mutation,
    );
    expect(() => parseRenderInput(input)).toThrow();
  });
  it("rejects missing schema 2 fields, group paint, unknown schema and old runtime", () => {
    for (const field of ["rotationDeg", "origin", "clip"]) {
      const input = fixture();
      Reflect.deleteProperty(required(input.document.elements[0]), field);
      expect(() => parseRenderInput(input)).toThrow();
    }
    const input = nestedFixture();
    Object.assign(required(input.document.elements[1]), { fill: "#ff0000" });
    expect(() => parseRenderInput(input)).toThrow();
    expect(() =>
      parseRenderInput({ ...fixture(), runtimeVersion: "scene/0.1.0" }),
    ).toThrow();
    expect(() =>
      sceneDocumentSchema.parse({ ...fixture().document, schemaVersion: 99 }),
    ).toThrow();
  });
  it("accepts exactly 1000 total nodes and depth 16; rejects excess, cycles and shared objects before recursive parsing", () => {
    const doc = fixture().document;
    doc.elements = Array.from({ length: 1000 }, (_, i) => rect(String(i)));
    expect(sceneDocumentSchema.parse(doc).elements).toHaveLength(1000);
    doc.elements.push(rect("excess"));
    expect(() => sceneDocumentSchema.parse(doc)).toThrow(/1000/);
    let node = rect();
    for (let i = 0; i < 15; i++) node = group(`g${i}`, [node]);
    doc.elements = [node];
    expect(() => sceneDocumentSchema.parse(doc)).not.toThrow();
    doc.elements = [group("too-deep", [node])];
    expect(() => sceneDocumentSchema.parse(doc)).toThrow(/16/);
    const cyclic = group("cycle", []);
    cyclic.children.push(cyclic);
    doc.elements = [cyclic];
    expect(() => sceneDocumentSchema.parse(doc)).toThrow(/순환/);
    const shared = rect();
    doc.elements = [group("one", [shared]), group("two", [shared])];
    expect(() => sceneDocumentSchema.parse(doc)).toThrow(/공유/);
    doc.elements = [group("empty", [])];
    expect(() => sceneDocumentSchema.parse(doc)).not.toThrow();
  });
});

describe("local transforms and visible geometry", () => {
  it("uses independent pivot and parent/child composition examples", () => {
    const m = localMatrix({
      ...rect(),
      x: 100,
      y: 50,
      width: 80,
      height: 40,
      origin: { x: 0.5, y: 0.5 },
      rotationDeg: 90,
    });
    expect(boxCorners({ width: 80, height: 40 }, m)).toEqual([
      { x: 160, y: 30 },
      { x: 160, y: 110 },
      { x: 120, y: 110 },
      { x: 120, y: 30 },
    ]);
    expect(transformPoint({ x: 40, y: 20 }, m)).toEqual({ x: 140, y: 70 });
    const parent = localMatrix(
      group("parent", [], { x: 300, y: 200, rotationDeg: 90 }),
    );
    const child = localMatrix({ ...rect(), x: 40, y: 20, rotationDeg: -90 });
    expect(transformPoint({ x: 10, y: 5 }, multiply(parent, child))).toEqual({
      x: 290,
      y: 245,
    });
    expect(transformDelta({ x: 10, y: 0 }, inverse(parent))).toEqual({
      x: 0,
      y: -10,
    });
  });
  it("round-trips fractions, off-centre pivots, 16 levels, pan/zoom and DPR without stored rounding", () => {
    const input = fixture();
    let node: SceneElement = { ...rect(), x: 639.936, y: -32.125 };
    for (let i = 0; i < 15; i++)
      node = group(`g${i}`, [node], {
        x: 10.333,
        y: -40.15,
        rotationDeg: [0, 90, -90, 180, 360, 33.333][i % 6],
        origin: { x: 0.3, y: 0.7 },
      });
    input.document.elements = [node];
    const geometry = sceneGeometry(parseRenderInput(input).document);
    const last = geometry.at(-1);
    if (!last) throw new Error("missing");
    for (const dpr of [1, 1.25, 2])
      for (const zoom of [0.25, 1, 1.75, 4]) {
        const v = viewportTransform(
          input.document,
          { width: 1000, height: 1000, left: 143.375, top: 82.125, dpr },
          { zoom, panX: 33.3, panY: -147.2 },
        );
        const point = { x: 33.333, y: 23.75 };
        const restored = transformPoint(
          toScene(toViewport(transformPoint(point, last.world), v), v),
          last.inverse,
        );
        expect(Math.abs(restored.x - point.x)).toBeLessThan(1e-8);
        expect(Math.abs(restored.y - point.y)).toBeLessThan(1e-8);
      }
    expect(() => inverse([0, 0, 0, 0, 0, 0])).toThrow();
    expect(() => multiply(IDENTITY, [Infinity, 0, 0, 1, 0, 0])).toThrow();
  });
  it("intersects transformed ancestor clips, preserves sibling order and does not implicitly clip groups", () => {
    const doc = fixture().document;
    const marker = { ...rect(), x: 60, y: 20, width: 80, height: 40 };
    const parent = group("parent", [marker], {
      x: 300,
      y: 200,
      width: 10,
      height: 10,
      rotationDeg: 90,
      clip: { type: "rect", x: 0, y: 0, width: 100, height: 80 },
    });
    doc.elements = [parent];
    expect(hitTest({ x: 260, y: 280 }, sceneGeometry(doc))).toBe("marker");
    expect(hitTest({ x: 260, y: 320 }, sceneGeometry(doc))).toBeNull();
    doc.elements.push({
      ...rect("sibling"),
      x: 250,
      y: 310,
      width: 20,
      height: 20,
    });
    expect(hitTest({ x: 260, y: 320 }, sceneGeometry(doc))).toBe("sibling");
    parent.children = [
      group("sub", [{ ...rect(), width: 80, height: 40 }], {
        x: 60,
        y: 20,
        clip: { type: "rect", x: 0, y: 0, width: 20, height: 40 },
      }),
    ];
    expect(hitTest({ x: 260, y: 270 }, sceneGeometry(doc))).toBe("marker");
    expect(hitTest({ x: 260, y: 290 }, sceneGeometry(doc))).toBeNull();
    parent.clip = null;
    parent.children = [marker];
    expect(hitTest({ x: 260, y: 280 }, sceneGeometry(doc))).toBe("marker");
    doc.elements.reverse();
    expect(hitTest({ x: 260, y: 320 }, sceneGeometry(doc))).toBe("marker");
  });
  it("uses half-open local boxes, rejects AABB-only hits and yields empty clipped outlines", () => {
    const doc = fixture().document;
    doc.elements = [
      { ...rect(), x: 200, y: 200, width: 100, height: 100, rotationDeg: 45 },
    ];
    expect(hitTest({ x: 260, y: 210 }, sceneGeometry(doc))).toBeNull();
    expect(hitTest({ x: 200, y: 250 }, sceneGeometry(doc))).toBe("marker");
    doc.elements = [rect()];
    expect(hitTest({ x: 0, y: 0 }, sceneGeometry(doc))).toBe("marker");
    expect(hitTest({ x: 100, y: 20 }, sceneGeometry(doc))).toBeNull();
    required(doc.elements[0]).clip = {
      type: "rect",
      x: 200,
      y: 200,
      width: 10,
      height: 10,
    };
    expect(sceneGeometry(doc)[0]?.visiblePolygon).toEqual([]);
    expect(
      Array.from(walkElements(nestedFixture().document.elements)).find(
        (x) => x.node.id === "title",
      )?.depth,
    ).toBe(3);
  });
});
