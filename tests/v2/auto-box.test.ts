import {
  applyEditorOverrides,
  compileStaticEditor,
  parseRenderInput,
  RUNTIME_VERSION,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import { layoutAutoBox } from "@webcg/scene";
import { layoutStaticText } from "@webcg/scene/static-text";
import { describe, expect, it } from "vitest";
import {
  createGraphicAutoBox,
  freezeGraphicAutoBox,
  patchGraphicAutoBoxFrame,
  resizeGraphicAutoBox,
  resolveGraphicAutoBoxes,
  setGraphicAutoBoxSize,
} from "../../apps/studio/src/features/graphic-editor/graphic-auto-box";
import { patchElements } from "../../apps/studio/src/features/graphic-editor/graphic-document";
import {
  alignGraphicSelection,
  duplicateGraphicSelection,
  groupMatrix,
  moveGraphicSelection,
  removeGraphicSelection,
  ungroupGraphicSelection,
} from "../../apps/studio/src/features/graphic-editor/graphic-groups";
import { resolveSceneAutoBoxes } from "../../packages/scene/src/auto-box-scene";
import {
  autoBoxFixture,
  autoBoxMeasure,
  measureAutoBoxNode,
} from "./fixtures/auto-box";

function fixture() {
  const f = autoBoxFixture();
  const group = f.source.document.groups.find((g) => g.id === f.id);
  if (!group?.autoBox || !group.frame) throw Error("auto group");
  return {
    ...f,
    group,
    rule: group.autoBox,
    frame: group.frame,
    doc: f.source.document,
  };
}
function projected(text: string) {
  const f = fixture();
  const doc = patchElements(f.doc, [f.rule.textId], { text });
  return {
    ...f,
    original: doc,
    resolved: resolveGraphicAutoBoxes(doc, measureAutoBoxNode),
  };
}
describe("text automatic box", () => {
  it("grows and shrinks without modifying source, field binding or nominal font", () => {
    const f = projected("방송 그래픽 길이"),
      before = structuredClone(f.original);
    const group = f.resolved.groups.find((g) => g.id === f.id);
    expect(group?.frame?.width).toBe(9 * 20 + 32);
    expect(
      f.resolved.elements.find((n) => n.id === f.rule.textId),
    ).toMatchObject({ fieldId: "headline", fontSize: 40, x: 16, y: 8 });
    expect(f.original).toEqual(before);
    expect(resolveGraphicAutoBoxes(f.resolved, measureAutoBoxNode)).toBe(
      f.resolved,
    );
    const short = projected("방송");
    expect(short.resolved.groups[0]?.frame?.width).toBe(72);
  });
  it("reserves an editable empty line and fits grapheme text", () => {
    const f = projected("");
    expect(f.resolved.groups[0]?.frame?.width).toBe(33);
    expect(measureAutoBoxNode(required(f.resolved.elements[1])).overflow).toBe(
      false,
    );
  });
  it.each([0, 0.5, 1] as const)(
    "holds anchor %s under group rotation and nonuniform scaling",
    (anchor) => {
      const f = fixture();
      f.group.autoBox = { ...f.rule, anchor: { x: anchor, y: anchor } };
      f.group.frame = {
        ...f.frame,
        width: f.frame.baseWidth * 1.5,
        height: f.frame.baseHeight * 2,
        rotation: 35,
        origin: { x: 0.5, y: 0.5 },
      };
      required(f.doc.elements[1]).text = "1234567890";
      const before = groupMatrix(f.group),
        resolved = resolveGraphicAutoBoxes(f.doc, measureAutoBoxNode),
        after = groupMatrix(required(resolved.groups[0]));
      const point = (m: number[], x: number, y: number) => [
        required(m[0]) * x + required(m[2]) * y + required(m[4]),
        required(m[1]) * x + required(m[3]) * y + required(m[5]),
      ];
      const a = point(
          before,
          f.frame.baseWidth * anchor,
          f.frame.baseHeight * anchor,
        ),
        b = point(
          after,
          required(required(resolved.groups[0]).frame).baseWidth * anchor,
          required(required(resolved.groups[0]).frame).baseHeight * anchor,
        );
      expect(a[0]).toBeCloseTo(required(b[0]));
      expect(a[1]).toBeCloseTo(required(b[1]));
    },
  );
  it("wraps at maximum width, then shrinks only when line count requires it", () => {
    const f = fixture(),
      rule = { ...f.rule, maxWidth: 132, maxLines: 3 };
    const result = layoutAutoBox(rule, { width: 72, height: 66 }, (area) =>
      layoutStaticText(
        { ...required(f.doc.elements[1]), ...area, text: "1234567890" },
        autoBoxMeasure,
      ),
    );
    expect(result.width).toBe(132);
    expect(result.height).toBe(116);
    expect(result.layout.fontSize).toBe(40);
    expect(result.layout.lines).toHaveLength(2);
    expect(result.overflow).toBe(false);
    const shrink = layoutAutoBox(
      { ...rule, textFit: "shrink", minFontSize: 12 },
      f.frame,
      (area) =>
        layoutStaticText(
          { ...required(f.doc.elements[1]), ...area, text: "1234567890" },
          autoBoxMeasure,
        ),
    );
    expect(shrink.layout.fontSize).toBe(20);
    expect(shrink.layout.lines).toHaveLength(1);
  });
  it("honors fixed size, min constraints, padding and vertical alignment", () => {
    const f = fixture();
    const r = layoutAutoBox(
      { ...f.rule, width: "fixed", height: "fixed", verticalAlign: "bottom" },
      { width: 300, height: 200 },
      (area) => measureAutoBoxNode({ ...required(f.doc.elements[1]), ...area }),
    );
    expect(r).toMatchObject({
      width: 300,
      height: 200,
      text: { x: 16, y: 142, width: 268, height: 50 },
    });
  });
  it("duplicates IDs together and protects individual geometry/deletion", () => {
    const f = fixture(),
      copy = duplicateGraphicSelection(f.doc, [f.id]);
    expect(copy.doc.groups).toHaveLength(2);
    const copied = required(required(copy.doc.groups[1]).autoBox);
    expect(copied.textId).not.toBe(f.rule.textId);
    expect(
      copy.doc.elements
        .filter((n) => n.groupId === required(copy.doc.groups[1]).id)
        .map((n) => n.id),
    ).toEqual([copied.backgroundId, copied.textId]);
    expect(
      staticEditorSourceSchema.safeParse({ ...f.source, document: copy.doc })
        .success,
    ).toBe(true);
    expect(removeGraphicSelection(f.doc, [f.rule.textId])).toBe(f.doc);
    expect(
      patchElements(f.doc, [f.rule.textId], { width: 5, rotation: 30 })
        .elements,
    ).toEqual(f.doc.elements);
    expect(removeGraphicSelection(f.doc, [f.id]).elements).toHaveLength(0);
    expect(
      moveGraphicSelection(f.doc, [f.id], { x: 15, y: 20 }).groups[0]?.frame?.x,
    ).toBe(f.frame.x + 15);
  });
  it("freezes displayed geometry before releasing and dragging fixes the actual background size", () => {
    const f = projected("123456789"),
      frozen = freezeGraphicAutoBox(f.original, f.id, measureAutoBoxNode);
    expect(frozen.groups[0]?.autoBox).toBeUndefined();
    expect(frozen.groups[0]?.frame).toEqual(f.resolved.groups[0]?.frame);
    expect(ungroupGraphicSelection(frozen, [f.id]).groups).toHaveLength(0);
    const resized = resizeGraphicAutoBox(
      f.original,
      f.id,
      140,
      200,
      measureAutoBoxNode,
    );
    expect(resized.groups[0]?.autoBox).toMatchObject({
      width: "fixed",
      height: "fixed",
    });
    expect(
      resolveGraphicAutoBoxes(resized, measureAutoBoxNode).groups[0]?.frame,
    ).toMatchObject({ width: 140, height: 200 });
    expect(resized.elements[1]?.fontSize).toBe(40);
  });
  it.each([
    ["자동 상자", "그룹 1"],
    ["자동 상자 2 복사 1", "그룹 1"],
    ["자동 상자 복사", "그룹 1"],
    ["자동 상자 복사 복사", "그룹 1"],
    ["뉴스 하단", "뉴스 하단"],
    ["자동 상자 뉴스", "자동 상자 뉴스"],
  ])(
    "uses a regular group label for %s while preserving authored names",
    (name, expected) => {
      const f = fixture();
      f.group.name = name;
      const frozen = freezeGraphicAutoBox(f.doc, f.id, measureAutoBoxNode);
      expect(frozen.groups.find((g) => g.id === f.id)).toMatchObject({
        name: expected,
      });
      expect(frozen.groups.find((g) => g.id === f.id)?.autoBox).toBeUndefined();
      expect(f.group.name).toBe(name);
      expect(f.group.autoBox).toBeDefined();
    },
  );
  it.each([0, 0.5, 1] as const)(
    "resizes from the displayed top-left under rotation, scale and growth anchor %s",
    (anchor) => {
      const f = fixture();
      f.group.autoBox = {
        ...f.rule,
        maxWidth: 240,
        maxHeight: 200,
        anchor: { x: anchor, y: anchor },
      };
      f.group.frame = {
        ...f.frame,
        width: f.frame.baseWidth * 1.5,
        height: f.frame.baseHeight * 2,
        rotation: 35,
        origin: { x: 0.5, y: 0.5 },
      };
      required(f.doc.elements[1]).text = "1234567890";
      const before = structuredClone(f.doc);
      const shown = required(
        resolveGraphicAutoBoxes(f.doc, measureAutoBoxNode).groups[0],
      );
      const matrix = groupMatrix(shown);
      const resized = resizeGraphicAutoBox(
        f.doc,
        f.id,
        600,
        500,
        measureAutoBoxNode,
      );
      const result = required(
        resolveGraphicAutoBoxes(resized, measureAutoBoxNode).groups[0],
      );
      expect(result.frame).toMatchObject({
        width: 600,
        height: 500,
        baseWidth: 400,
        baseHeight: 250,
      });
      expect(result.autoBox).toMatchObject({
        width: "fixed",
        height: "fixed",
        maxWidth: 400,
        maxHeight: 250,
      });
      const after = groupMatrix(result);
      expect(after[4]).toBeCloseTo(required(matrix[4]));
      expect(after[5]).toBeCloseTo(required(matrix[5]));
      expect(resized.elements).toEqual(f.doc.elements);
      expect(f.doc).toEqual(before);
      expect(() =>
        staticEditorSourceSchema.parse({ ...f.source, document: resized }),
      ).not.toThrow();
      const smaller = resizeGraphicAutoBox(
        resized,
        f.id,
        150,
        200,
        measureAutoBoxNode,
      );
      expect(
        resolveGraphicAutoBoxes(smaller, measureAutoBoxNode).groups[0]?.frame,
      ).toMatchObject({ width: 150, height: 200 });
    },
  );
  it("keeps untouched axes automatic and numeric sizes can exceed old maxima", () => {
    const f = fixture();
    const shown = required(
      resolveGraphicAutoBoxes(f.doc, measureAutoBoxNode).groups[0]?.frame,
    );
    expect(
      resizeGraphicAutoBox(
        f.doc,
        f.id,
        shown.width,
        shown.height,
        measureAutoBoxNode,
      ),
    ).toBe(f.doc);
    const resized = resizeGraphicAutoBox(
      f.doc,
      f.id,
      400,
      shown.height,
      measureAutoBoxNode,
    );
    expect(resized.groups[0]?.autoBox).toMatchObject({
      width: "fixed",
      height: "hug",
    });
    const numeric = setGraphicAutoBoxSize(f.doc, f.id, "width", 2500);
    expect(numeric.groups[0]?.autoBox).toMatchObject({
      width: "fixed",
      height: "hug",
      maxWidth: 2500,
    });
    expect(
      resolveGraphicAutoBoxes(numeric, measureAutoBoxNode).groups[0]?.frame
        ?.width,
    ).toBe(2500);
  });
  it("compiles schema 9, rejects earlier runtimes, and preserves source and render geometry parity", () => {
    const f = fixture();
    required(f.doc.elements[1]).text = "123456789";
    const scene = f.scene(),
      before = structuredClone(scene);
    expect(scene.schemaVersion).toBe(9);
    const input = {
      document: scene,
      data: { revision: 1, values: {} },
      runtimeVersion: RUNTIME_VERSION,
      output: { width: 1920, height: 1080, imageQuality: "strict" },
      timeMs: 0,
    };
    expect(() => parseRenderInput(input)).not.toThrow();
    expect(() =>
      parseRenderInput({ ...input, runtimeVersion: "scene/0.10.0" }),
    ).toThrow();
    const resolved = resolveSceneAutoBoxes(
      scene,
      new Map([[f.rule.textId, "123456789"]]),
      (_node, text, size) => autoBoxMeasure(text, size),
    );
    const editor = resolveGraphicAutoBoxes(f.doc, measureAutoBoxNode);
    expect(resolved.elements[0]?.width).toBe(
      editor.groups[0]?.frame?.baseWidth,
    );
    expect(resolved.elements[0]?.height).toBe(
      editor.groups[0]?.frame?.baseHeight,
    );
    expect(scene).toEqual(before);
  });
  it("keeps the displayed pivot when rotating and aligns the automatic visual bounds", () => {
    const f = projected("longer automatic box"),
      shown = required(f.resolved.groups[0]).frame;
    if (!shown) throw Error("frame");
    const pivoted = patchGraphicAutoBoxFrame(
      f.original,
      f.id,
      { origin: { x: 0.5, y: 0.5 } },
      measureAutoBoxNode,
    );
    const turned = patchGraphicAutoBoxFrame(
      pivoted,
      f.id,
      { rotation: 90 },
      measureAutoBoxNode,
    );
    const resolved = resolveGraphicAutoBoxes(turned, measureAutoBoxNode),
      frame = required(required(resolved.groups[0]).frame);
    expect(frame.x + frame.width / 2).toBeCloseTo(shown.x + shown.width / 2);
    expect(frame.y + frame.height / 2).toBeCloseTo(shown.y + shown.height / 2);
    const aligned = alignGraphicSelection(
      f.original,
      [f.id],
      "right",
      f.resolved,
    );
    const atRight = required(
      required(resolveGraphicAutoBoxes(aligned, measureAutoBoxNode).groups[0])
        .frame,
    );
    expect(atRight.x + atRight.width).toBeCloseTo(f.doc.width);
  });
  it("preserves a paired rectangle's paint, outline and effects", () => {
    const f = fixture();
    const text = {
      ...required(f.doc.elements[1]),
      groupId: undefined,
      x: 216,
      y: 158,
    };
    const background = {
      ...required(f.doc.elements[0]),
      groupId: undefined,
      x: 200,
      y: 150,
      width: 120,
      height: 80,
      radius: 12,
      stroke: { enabled: true, color: "#111111", opacity: 50, width: 3 },
      shadow: {
        enabled: true,
        color: "#222222",
        opacity: 50,
        blur: 4,
        x: 2,
        y: 3,
      },
    };
    const created = createGraphicAutoBox(
      { ...f.doc, groups: [], elements: [background, text] },
      [background.id, text.id],
      measureAutoBoxNode,
    );
    expect(created.document.elements[0]).toMatchObject({
      color: background.color,
      radius: 12,
      stroke: background.stroke,
      shadow: background.shadow,
    });
    expect(created.document.groups[0]?.autoBox?.padding).toEqual({
      left: 16,
      right: 64,
      top: 8,
      bottom: 22,
    });
  });
  it("applies exposed font corrections while rejecting overrides of parent-owned layout", () => {
    const f = fixture(),
      node = required(f.doc.elements[1]);
    node.exposed = ["fontSize", "width"];
    const properties = [
      { id: "font", nodeId: node.id, property: "fontSize" as const },
      { id: "size", nodeId: node.id, property: "width" as const },
    ];
    const adjusted = applyEditorOverrides(f.source, properties, { font: 60 });
    const resolved = resolveGraphicAutoBoxes(
      adjusted.document,
      measureAutoBoxNode,
    );
    expect(resolved.groups[0]?.frame?.width).toBe(92);
    expect(f.doc.elements[1]?.fontSize).toBe(40);
    expect(() =>
      applyEditorOverrides(f.source, properties, { size: 500 }),
    ).toThrow("editor_override_auto_box");
  });
  it("rejects invalid references and conflicting geometry, and fails output on overflow", () => {
    const f = fixture();
    f.group.autoBox = { ...f.rule, textId: "missing" };
    expect(() => compileStaticEditor(f.source, f.catalog)).toThrow();
    f.group.autoBox = {
      ...f.rule,
      maxWidth: 40,
      minFontSize: 40,
      textFit: "none",
    };
    expect(() =>
      resolveSceneAutoBoxes(
        f.scene(),
        new Map([[f.rule.textId, "very long"]]),
        (_node, text, size) => autoBoxMeasure(text, size),
      ),
    ).toThrow("layout_overflow");
    f.group.autoBox = f.rule;
    required(f.doc.elements[1]).rotation = 15;
    expect(staticEditorSourceSchema.safeParse(f.source).success).toBe(false);
  });
});

function required<T>(value: T | undefined): T {
  if (value === undefined) throw Error("Missing test fixture");
  return value;
}
