import {
  applyEditorOverrides,
  canonicalJson,
  compileStaticEditor,
  findElement,
  parseGraphicDraft,
  parseRenderInput,
  prepareGraphicPublication,
  RUNTIME_VERSION,
  type StaticEditorGroupFrame,
  sceneDocumentSchema,
  staticEditorGroupMatrix,
  staticEditorNodeLocked,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import {
  hitTest,
  imageGeometry,
  imageOutputScales,
  localMatrix,
  multiply,
  planCompositing,
  sceneGeometry,
  transformPoint,
} from "@webcg/scene";
import { describe, expect, it } from "vitest";
import { authoringSceneSchema } from "../../packages/contracts/src/authoring-scene";
import { staticEditorFixture } from "./fixtures/static-editor";

function present<T>(value: T | undefined | null): T {
  if (value == null) throw new Error("missing fixture value");
  return value;
}

const frame: StaticEditorGroupFrame = {
  x: 200,
  y: 100,
  width: 400,
  height: 200,
  baseX: 20,
  baseY: 10,
  baseWidth: 200,
  baseHeight: 100,
  rotation: 90,
  opacity: 50,
  origin: { x: 0.5, y: 0.5 },
};
function grouped() {
  const { source, draft } = staticEditorFixture();
  const rect = source.document.elements.find((n) => n.type === "rect");
  if (!rect) throw new Error("fixture rect missing");
  source.document.elements = [
    {
      ...rect,
      id: "a",
      groupId: "inner",
      locked: false,
      hidden: false,
      x: 20,
      y: 10,
      width: 100,
      height: 100,
      rotation: 0,
      opacity: 80,
      shadow: null,
    },
    {
      ...rect,
      id: "b",
      groupId: "inner",
      locked: false,
      hidden: false,
      x: 120,
      y: 10,
      width: 100,
      height: 100,
      rotation: 0,
      opacity: 100,
      shadow: null,
    },
  ];
  source.document.fields = [];
  source.document.motion = undefined;
  source.document.groups = [
    {
      id: "outer",
      name: "상위",
      frame: {
        ...frame,
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
        baseX: 0,
        baseY: 0,
        baseWidth: 1920,
        baseHeight: 1080,
        rotation: 0,
        opacity: 60,
      },
    },
    { id: "inner", name: "내부", groupId: "outer", frame: { ...frame } },
  ];
  return {
    source,
    draft,
    scene: () => compileStaticEditor(source, draft.scene),
  };
}

describe("static editor nested and transformed groups", () => {
  it("keeps old flat metadata-only groups byte-equivalent schema 6", () => {
    const { source, draft } = staticEditorFixture();
    expect(compileStaticEditor(source, draft.scene)).toEqual(draft.scene);
    expect(draft.scene.schemaVersion).toBe(6);
    expect(draft.scene.elements.some((n) => n.type === "group")).toBe(false);
    for (const runtimeVersion of ["scene/0.8.0", RUNTIME_VERSION])
      expect(
        parseRenderInput({
          document: draft.scene,
          data: { revision: 1, values: {} },
          output: { width: 1920, height: 1080, imageQuality: "allow-upscale" },
          timeMs: 0,
          runtimeVersion,
        }).document,
      ).toEqual(draft.scene);
  });
  it("preserves local source attributes and isolates nested group opacity", () => {
    const { source, scene } = grouped();
    const before = canonicalJson(source);
    const compiled = scene();
    expect(compiled.schemaVersion).toBe(7);
    expect(canonicalJson(source)).toBe(before);
    const root = compiled.elements[0];
    if (root?.type !== "group") throw new Error("missing root");
    expect(root.opacity).toBe(0.6);
    expect(root.children[0]?.opacity).toBe(0.5);
    const a = findElement(compiled.elements, "a");
    expect(a).toMatchObject({
      x: 20,
      y: 10,
      width: 100,
      height: 100,
      opacity: 0.8,
    });
    const plan = planCompositing(
      compiled,
      { width: 1920, height: 1080 },
      [1, 0, 0, 1, 0, 0],
    );
    expect(plan.nodes.get("outer")?.isolated).toBe(true);
    expect(plan.nodes.get("inner")?.isolated).toBe(true);
    expect(plan.nodes.get("a")?.world).toEqual([0, 2, -2, 0, 500, 0]);
    const geometry = sceneGeometry(compiled);
    expect(hitTest({ x: 450, y: 100 }, geometry)).toBe("a");
    expect(hitTest({ x: 450, y: 300 }, geometry)).toBe("b");
  });
  it("preserves world geometry when a group matrix is retained after ungrouping", () => {
    const { source, scene } = grouped();
    const before = sceneGeometry(scene()).filter((n) => n.type !== "group");
    const inner = source.document.groups[1];
    if (!inner) throw new Error("missing group");
    for (const n of source.document.elements) {
      n.groupId = "outer";
      n.parentTransform = staticEditorGroupMatrix(inner);
    }
    source.document.groups.splice(1, 1);
    const after = sceneGeometry(scene()).filter((n) => n.type !== "group");
    expect(after.map((n) => n.world)).toEqual(before.map((n) => n.world));
    expect(after.map((n) => n.corners)).toEqual(before.map((n) => n.corners));
  });
  it("composes retained affine before each node's own rotation and pivot", () => {
    const { source, scene } = grouped();
    const a = source.document.elements[0];
    if (!a) throw new Error("missing node");
    a.parentTransform = [1, 0.2, 0.4, 2, 30, 40];
    a.rotation = 30;
    const output = findElement(scene().elements, "a");
    if (!output) throw new Error("missing output");
    const expected = multiply(
      a.parentTransform,
      localMatrix({ ...output, affineTransform: undefined }),
    );
    expect(localMatrix(output)).toEqual(expected);
  });
  it("requires schema 7 and the new runtime while preserving old schema 5/6 readers", () => {
    const { scene } = grouped();
    const document = scene();
    expect(sceneDocumentSchema.parse(document)).toEqual(document);
    expect(authoringSceneSchema.parse(document)).toEqual(document);
    for (const schemaVersion of [5, 6]) {
      expect(() =>
        sceneDocumentSchema.parse({ ...document, schemaVersion }),
      ).toThrow();
      expect(() =>
        authoringSceneSchema.parse({ ...document, schemaVersion }),
      ).toThrow();
    }
    const input = {
      document,
      data: { revision: 1, values: {} },
      output: { width: 1920, height: 1080, imageQuality: "allow-upscale" },
      timeMs: 0,
    };
    for (const runtimeVersion of ["scene/0.7.0", "scene/0.8.0"])
      expect(() => parseRenderInput({ ...input, runtimeVersion })).toThrow(
        /0.9.0/,
      );
    expect(
      parseRenderInput({ ...input, runtimeVersion: RUNTIME_VERSION }).document,
    ).toEqual(document);
  });
  it("freezes transformed source and projection together in publication", () => {
    const { source, draft, scene } = grouped();
    const saved = parseGraphicDraft({
      ...draft,
      editorSource: source,
      scene: scene(),
      form: [],
      elementMetadata: source.document.elements.map((n) => ({
        nodeId: n.id,
        label: n.name,
        locked: staticEditorNodeLocked(source.document, n),
      })),
    });
    const publication = prepareGraphicPublication(saved, 1, 1);
    expect(publication.definition.base.schemaVersion).toBe(7);
    expect(publication.definition.editorSource).toEqual(source);
    const g = source.document.groups[0];
    if (!g?.frame) throw new Error("missing frame");
    g.frame.rotation = 22;
    expect(
      publication.definition.editorSource?.document.groups[0]?.frame?.rotation,
    ).toBe(0);
  });
  it("rejects ancestor-locked item overrides without mutating the source", () => {
    const { source } = grouped();
    const g = source.document.groups[0],
      a = source.document.elements[0];
    if (!g || !a) throw new Error("missing fixture");
    g.locked = true;
    a.exposed = ["x"];
    const before = canonicalJson(source);
    expect(staticEditorNodeLocked(source.document, a)).toBe(true);
    expect(() =>
      applyEditorOverrides(
        source,
        [{ id: "move", nodeId: "a", property: "x" }],
        { move: 99 },
      ),
    ).toThrow(/locked/);
    expect(canonicalJson(source)).toBe(before);
  });
  it.each(["cycle", "dangling", "collision", "depth", "singular", "nonfinite"])(
    "rejects invalid %s group source",
    (kind) => {
      const { source } = grouped();
      if (kind === "cycle")
        present(source.document.groups[0]).groupId = "inner";
      if (kind === "dangling")
        present(source.document.groups[1]).groupId = "missing";
      if (kind === "collision") present(source.document.groups[0]).id = "a";
      if (kind === "depth") {
        source.document.groups = Array.from({ length: 16 }, (_, i) => ({
          id: `g${i}`,
          name: "g",
          ...(i ? { groupId: `g${i - 1}` } : {}),
        }));
        source.document.elements.forEach((n) => {
          n.groupId = "g15";
        });
      }
      if (kind === "singular")
        present(source.document.elements[0]).parentTransform = [
          1, 2, 2, 4, 0, 0,
        ];
      if (kind === "nonfinite")
        present(source.document.groups[0]).parentTransform = [
          1,
          0,
          0,
          1,
          Infinity,
          0,
        ];
      expect(() => staticEditorSourceSchema.parse(source)).toThrow();
    },
  );
  it("places group stacking atoms at the earliest member and retains member order", () => {
    const { source, scene } = grouped();
    const a = present(source.document.elements[0]);
    source.document.elements.splice(1, 0, {
      ...a,
      id: "outside",
      groupId: undefined,
    });
    const compiled = scene();
    expect(compiled.elements.map((n) => n.id)).toEqual(["outer", "outside"]);
    const inner = findElement(compiled.elements, "inner");
    if (inner?.type !== "group") throw new Error("missing inner");
    expect(inner.children.map((n) => n.id)).toEqual(["a", "b"]);
  });
  it("uses nested affine axis scales for photo/mask demand at HD and UHD", () => {
    const { source, draft, scene } = grouped();
    const node = present(source.document.elements[0]);
    source.document.elements = [
      {
        ...node,
        type: "image",
        source: present(draft.scene.assets[0]).url,
        fit: "contain",
        imageCrop: null,
      },
    ];
    const document = scene();
    const image = findElement(document.elements, "a");
    if (image?.type !== "image") throw new Error("missing photo");
    for (const factor of [1, 2]) {
      const input = parseRenderInput({
        document,
        data: { revision: 1, values: {} },
        timeMs: 0,
        runtimeVersion: RUNTIME_VERSION,
        output: {
          width: 1920 * factor,
          height: 1080 * factor,
          imageQuality: "allow-upscale",
        },
      });
      const scale = present(imageOutputScales(input).get("a"));
      expect(scale).toEqual({ width: factor * 2, height: factor * 2 });
      expect(
        imageGeometry({ width: 100, height: 100 }, image, scale).sufficient,
      ).toBe(false);
      expect(
        imageGeometry({ width: 100, height: 100 }, image, scale).requiredPixels,
      ).toEqual({ width: 200 * factor, height: 200 * factor });
    }
  });
  it("keeps reflected affine hit testing visible inside document clips", () => {
    const { source, scene } = grouped();
    source.document.groups = [];
    source.document.elements = [
      {
        ...present(source.document.elements[0]),
        groupId: undefined,
        x: 0,
        y: 0,
        parentTransform: [-1, 0, 0, 1, 300, 50],
      },
    ];
    const geometry = sceneGeometry(scene());
    expect(geometry[0]?.visiblePolygon.length).toBe(4);
    expect(hitTest({ x: 250, y: 100 }, geometry)).toBe("a");
    expect(
      transformPoint({ x: 50, y: 50 }, present(geometry[0]).world),
    ).toEqual({
      x: 250,
      y: 100,
    });
  });
});
