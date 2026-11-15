import { boxCorners, transformPoint } from "@webcg/scene";
import { describe, expect, it } from "vitest";
import {
  combineGraphicElements,
  releaseGraphicCompound,
} from "../../apps/studio/src/features/graphic-editor/graphic-boolean";
import {
  type GraphicDocument,
  type GraphicElement,
  type GraphicGroup,
  newGraphicElement,
  selectionIds,
} from "../../apps/studio/src/features/graphic-editor/graphic-document";
import {
  alignGraphicSelection,
  cssMatrix,
  duplicateGraphicSelection,
  graphicGroupFrame,
  graphicNodeGeometry,
  groupDescendantIds,
  groupGraphicSelection,
  groupIsHidden,
  groupIsLocked,
  groupMatrix,
  groupParentMatrix,
  groupWorldMatrix,
  moveGraphicSelection,
  moveGraphicSelectionLayer,
  nodeIsHidden,
  nodeIsLocked,
  patchGraphicGroup,
  removeGraphicSelection,
  selectedGraphicGroup,
  selectedGraphicLeafIds,
  selectionWorldBounds,
  toggleGraphicSelection,
  ungroupGraphicSelection,
} from "../../apps/studio/src/features/graphic-editor/graphic-groups";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw Error("fixture reference");
  return value;
}
const node = (
  id: string,
  patch: Partial<GraphicElement> = {},
): GraphicElement => ({
  ...newGraphicElement("rect"),
  id,
  name: id,
  x: 10,
  y: 20,
  width: 40,
  height: 30,
  ...patch,
});
const document = (
  elements: GraphicElement[],
  groups: GraphicGroup[] = [],
): GraphicDocument => ({ width: 1920, height: 1080, elements, groups });
const frame = (
  patch: Partial<NonNullable<GraphicGroup["frame"]>> = {},
): NonNullable<GraphicGroup["frame"]> => ({
  x: 100,
  y: 200,
  width: 200,
  height: 150,
  baseX: 0,
  baseY: 0,
  baseWidth: 100,
  baseHeight: 100,
  rotation: 30,
  opacity: 80,
  origin: { x: 0.5, y: 0.5 },
  ...patch,
});
const nested = () =>
  document(
    [
      node("a", { groupId: "inner" }),
      node("b", { x: 80, y: 50, groupId: "inner", rotation: 15 }),
      node("c", { x: 140, groupId: "outer" }),
      node("other", { x: 800 }),
    ],
    [
      { id: "outer", name: "outer", frame: frame() },
      {
        id: "inner",
        name: "inner",
        groupId: "outer",
        frame: frame({
          x: 20,
          y: 40,
          width: 100,
          height: 100,
          rotation: -15,
          opacity: 50,
        }),
      },
    ],
  );
const corners = (doc: GraphicDocument, id: string) => {
  const item = doc.elements.find((n) => n.id === id);
  if (!item) throw Error("node");
  return boxCorners(
    { width: item.width, height: item.height },
    graphicNodeGeometry(doc, item).world,
  );
};
function samePoints(
  actual: {
    x: number;
    y: number;
  }[],
  expected: {
    x: number;
    y: number;
  }[],
) {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((point, index) => {
    expect(point.x).toBeCloseTo(required(expected[index]).x, 8);
    expect(point.y).toBeCloseTo(required(expected[index]).y, 8);
  });
}
describe("nested graphic groups preserve raw authoring and world geometry", () => {
  it("retains legacy identity groups and derives a frame without changing order or source", () => {
    const doc = document(
      [
        node("a", { groupId: "g" }),
        node("other", { x: 800 }),
        node("b", { x: 80, groupId: "g" }),
      ],
      [{ id: "g", name: "old" }],
    );
    const before = structuredClone(doc);
    expect(groupMatrix(required(doc.groups[0]))).toEqual([1, 0, 0, 1, 0, 0]);
    expect(graphicGroupFrame(doc, "g")).toMatchObject({
      x: 10,
      y: 20,
      width: 110,
      height: 30,
      baseX: 10,
      baseY: 20,
      baseWidth: 110,
      baseHeight: 30,
    });
    expect(doc).toEqual(before);
    expect(doc.elements.map((n) => n.id)).toEqual(["a", "other", "b"]);
  });
  it("composes nonuniform scale, rotation and retained parent transforms through nested groups", () => {
    const doc = nested();
    required(doc.groups[0]).parentTransform = [1, 0, 0.25, 1, 12, -9];
    const item = required(doc.elements[0]);
    item.parentTransform = [1, 0.1, 0, 1, 2, 3];
    const { world, parentWorld, box } = graphicNodeGeometry(doc, item);
    const localCorner = transformPoint(
      { x: item.x, y: item.y },
      item.parentTransform,
    );
    const inner = transformPoint(
      localCorner,
      groupMatrix(required(doc.groups[1])),
    );
    const expected = transformPoint(
      inner,
      groupMatrix(required(doc.groups[0])),
    );
    samePoints([transformPoint({ x: 0, y: 0 }, world)], [expected]);
    samePoints(
      [transformPoint({ x: item.x, y: item.y }, parentWorld)],
      [expected],
    );
    expect(box.width).toBeGreaterThan(0);
    expect(groupParentMatrix(doc, "inner")).toEqual(
      groupWorldMatrix(doc, "outer"),
    );
  });
  it("expands explicit groups to leaves and chooses the deepest identical implicit group", () => {
    const doc = nested();
    expect(groupDescendantIds(doc, "outer")).toEqual(["a", "b", "c"]);
    expect(selectedGraphicLeafIds(doc, ["inner", "c", "a"])).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(selectedGraphicGroup(doc, ["a", "b"])?.id).toBe("inner");
    expect(selectedGraphicGroup(doc, ["outer"])?.id).toBe("outer");
    expect(selectedGraphicGroup(doc, ["a"])).toBeUndefined();
    expect(selectedGraphicGroup(doc, ["inner", "c"])).toBeUndefined();
  });
  it("distinguishes direct children from group selection when only one descendant remains", () => {
    const doc = document(
      [node("a", { groupId: "inner" })],
      [
        { id: "outer", name: "outer" },
        { id: "inner", name: "inner", groupId: "outer" },
      ],
    );
    const before = JSON.stringify(doc);
    expect(selectedGraphicGroup(doc, selectionIds(doc, "a"))?.id).toBe("outer");
    expect(selectionIds(doc, "a", true)).toEqual(["a"]);
    expect(
      selectedGraphicGroup(doc, selectionIds(doc, "a", true)),
    ).toBeUndefined();
    expect(selectedGraphicGroup(doc, ["inner"])?.id).toBe("inner");
    expect(JSON.stringify(doc)).toBe(before);
  });
  it("keeps an explicit inner selection when ancestors have the exact same leaf set", () => {
    const doc = document(
      [node("a", { groupId: "inner" }), node("b", { x: 80, groupId: "inner" })],
      [
        { id: "outer", name: "outer", frame: frame() },
        {
          id: "inner",
          name: "inner",
          groupId: "outer",
          frame: frame({ rotation: -20 }),
        },
      ],
    );
    expect(selectedGraphicGroup(doc, ["a", "b"])?.id).toBe("inner");
    const moved = moveGraphicSelection(doc, ["inner"], { x: 20, y: 10 });
    expect(moved.groups.find((g) => g.id === "outer")).toEqual(doc.groups[0]);
    for (const id of ["a", "b"])
      samePoints(
        corners(moved, id),
        corners(doc, id).map((p) => ({ x: p.x + 20, y: p.y + 10 })),
      );
    const released = ungroupGraphicSelection(doc, ["inner"]);
    expect(released.groups.map((g) => g.id)).toEqual(["outer"]);
    for (const id of ["a", "b"])
      samePoints(corners(released, id), corners(doc, id));
  });
  it("toggles groups and complete descendant selections by the same leaf coverage", () => {
    const doc = nested(),
      before = structuredClone(doc);
    expect(toggleGraphicSelection(doc, ["inner"], ["a", "b"])).toEqual([]);
    expect(toggleGraphicSelection(doc, ["a", "b"], ["inner"])).toEqual([]);
    expect(toggleGraphicSelection(doc, ["outer", "a"], ["outer"])).toEqual([]);
    expect(doc).toEqual(before);
  });
  it("decomposes a selected ancestor when an additive child is removed", () => {
    const doc = nested();
    expect(toggleGraphicSelection(doc, ["outer"], ["a"])).toEqual(["b", "c"]);
    expect(toggleGraphicSelection(doc, ["outer"], ["c"])).toEqual(["inner"]);
    expect(toggleGraphicSelection(doc, ["outer"], ["inner"])).toEqual(["c"]);
    expect(toggleGraphicSelection(doc, ["inner"], ["a"])).toEqual(["b"]);
  });
  it("normalizes ancestor overlaps and retains an explicit nested root with an outside leaf", () => {
    const doc = nested();
    expect(toggleGraphicSelection(doc, [], ["outer", "inner", "a"])).toEqual([
      "outer",
    ]);
    expect(toggleGraphicSelection(doc, ["inner"], ["c"])).toEqual([
      "inner",
      "c",
    ]);
    expect(toggleGraphicSelection(doc, ["c"], ["inner"])).toEqual([
      "inner",
      "c",
    ]);
    expect(toggleGraphicSelection(doc, ["a"], ["inner"])).toEqual(["inner"]);
    expect(toggleGraphicSelection(doc, ["inner", "other"], ["inner"])).toEqual([
      "other",
    ]);
  });
  it("moves one leaf in world space under a scaled rotated parent using the local inverse", () => {
    const doc = nested(),
      before = structuredClone(doc),
      prior = corners(doc, "a");
    const next = moveGraphicSelection(doc, ["a"], { x: 24, y: -13 });
    expect(next).not.toBe(doc);
    samePoints(
      corners(next, "a"),
      prior.map((p) => ({ x: p.x + 24, y: p.y - 13 })),
    );
    samePoints(corners(next, "b"), corners(doc, "b"));
    expect(next.groups).toEqual(doc.groups);
    expect(doc).toEqual(before);
  });
  it("moves an entire selected nested group without rewriting child coordinates", () => {
    const doc = nested(),
      before = structuredClone(doc);
    const next = moveGraphicSelection(doc, ["inner"], { x: -18, y: 34 });
    expect(next.elements).toEqual(doc.elements);
    for (const id of ["a", "b"])
      samePoints(
        corners(next, id),
        corners(doc, id).map((p) => ({ x: p.x - 18, y: p.y + 34 })),
      );
    samePoints(corners(next, "c"), corners(doc, "c"));
    expect(doc).toEqual(before);
  });
  it("changes a transformed group's pivot representation without moving its artwork", () => {
    const doc = nested(),
      before = structuredClone(doc);
    const next = patchGraphicGroup(doc, "outer", {
      frame: { origin: { x: 0, y: 1 } },
    });
    expect(required(required(next.groups[0]).frame).origin).toEqual({
      x: 0,
      y: 1,
    });
    for (const id of ["a", "b", "c"])
      samePoints(corners(next, id), corners(doc, id));
    expect(next.elements).toEqual(doc.elements);
    expect(doc).toEqual(before);
  });
  it("atomizes noncontiguous legacy members only on explicit frame editing", () => {
    const doc = document(
      [
        node("a", { groupId: "g" }),
        node("other"),
        node("b", { x: 80, groupId: "g" }),
      ],
      [{ id: "g", name: "old" }],
    );
    const next = patchGraphicGroup(doc, "g", { frame: { width: 220 } });
    expect(next.elements.map((n) => n.id)).toEqual(["a", "b", "other"]);
    expect(doc.elements.map((n) => n.id)).toEqual(["a", "other", "b"]);
    expect(next.elements.find((n) => n.id === "a")).toEqual(doc.elements[0]);
  });
  it("groups existing groups and leaves while keeping nested transforms and raw values", () => {
    const doc = document(
      [
        node("a", { groupId: "g" }),
        node("other"),
        node("b", { groupId: "g", x: 80 }),
        node("c", { x: 150 }),
      ],
      [{ id: "g", name: "old", frame: undefined }],
    );
    const next = groupGraphicSelection(doc, ["g", "c"]);
    expect(next.groups).toHaveLength(2);
    const created = required(next.groups.find((g) => g.id !== "g"));
    expect(created.frame).toBeUndefined();
    expect(required(next.groups.find((g) => g.id === "g")).groupId).toBe(
      created.id,
    );
    expect(required(next.elements.find((n) => n.id === "c")).groupId).toBe(
      created.id,
    );
    expect(next.elements.map((n) => n.id)).toEqual(["a", "b", "c", "other"]);
    for (const id of ["a", "b", "c"])
      samePoints(corners(next, id), corners(doc, id));
  });
  it("rejects combining roots from different effective parents", () => {
    const doc = nested();
    expect(groupGraphicSelection(doc, ["a", "c"])).toBe(doc);
  });
  it("ungroups exact affine geometry and distributes parent opacity and hidden state", () => {
    const doc = nested();
    required(doc.groups[0]).hidden = true;
    const before = structuredClone(doc),
      next = ungroupGraphicSelection(doc, ["outer"]);
    expect(next.groups.map((g) => g.id)).toEqual(["inner"]);
    expect(required(next.groups[0]).groupId).toBeUndefined();
    expect(required(required(next.groups[0]).frame).opacity).toBe(40);
    expect(required(next.groups[0]).hidden).toBe(true);
    expect(required(next.elements.find((n) => n.id === "c")).opacity).toBe(80);
    expect(required(next.elements.find((n) => n.id === "c")).hidden).toBe(true);
    for (const id of ["a", "b", "c"])
      samePoints(corners(next, id), corners(doc, id));
    const released = ungroupGraphicSelection(next, ["inner"]);
    for (const id of ["a", "b"]) {
      samePoints(corners(released, id), corners(doc, id));
      expect(required(released.elements.find((n) => n.id === id)).opacity).toBe(
        40,
      );
    }
    expect(doc).toEqual(before);
  });
  it("releases a legacy identity group with exact raw element keys and unchanged child metadata", () => {
    const original = document([node("a"), node("b", { x: 90 }), node("other")]);
    const grouped = groupGraphicSelection(original, ["a", "b"]),
      id = required(grouped.groups[0]).id;
    expect(ungroupGraphicSelection(grouped, [id]).elements).toStrictEqual(
      original.elements,
    );
    const nestedIdentity = document(
      [node("a", { groupId: "inner" }), node("b", { groupId: "inner" })],
      [
        { id: "outer", name: "outer" },
        { id: "inner", name: "inner", groupId: "outer" },
      ],
    );
    const released = ungroupGraphicSelection(nestedIdentity, ["outer"]);
    expect(released.elements).toStrictEqual(nestedIdentity.elements);
    expect(released.groups).toStrictEqual([{ id: "inner", name: "inner" }]);
    expect(Object.hasOwn(required(released.groups[0]), "parentTransform")).toBe(
      false,
    );
  });
  it("folds a released group translation into ordinary node positions while retaining complex affines", () => {
    const original = document([
      node("a", { rotation: 25 }),
      node("b", { x: 90 }),
    ]);
    const grouped = groupGraphicSelection(original, ["a", "b"]),
      id = required(grouped.groups[0]).id,
      moved = moveGraphicSelection(grouped, [id], { x: 10, y: -6 }),
      released = ungroupGraphicSelection(moved, [id]);
    for (const old of original.elements) {
      const next = required(released.elements.find((n) => n.id === old.id));
      expect(next.x).toBeCloseTo(old.x + 10, 8);
      expect(next.y).toBeCloseTo(old.y - 6, 8);
      expect(next.rotation).toBe(old.rotation);
      expect(Object.hasOwn(next, "parentTransform")).toBe(false);
      expect(Object.hasOwn(next, "groupId")).toBe(false);
      samePoints(corners(released, old.id), corners(moved, old.id));
    }
    const retained = document(
      [node("a", { groupId: "g", parentTransform: [1, 0.2, 0, 1, 12, 14] })],
      [{ id: "g", name: "g", parentTransform: [1, 0, 0, 1, 10, -6] }],
    );
    const affine = ungroupGraphicSelection(retained, ["g"]);
    expect(affine.elements[0]).toMatchObject({
      x: 10,
      y: 20,
      parentTransform: [1, 0.2, 0, 1, 22, 8],
    });
    samePoints(corners(affine, "a"), corners(retained, "a"));
  });
  it("retains text/photo properties and distributes opacity into an identity child group", () => {
    const doc = document(
      [
        node("text", {
          groupId: "inner",
          type: "text",
          text: "방송 문구",
          fontSize: 48,
          letterSpacing: 12,
        }),
        node("photo", {
          groupId: "outer",
          type: "image",
          source: "/persisted-photo.png",
          imageCrop: { x: 0.1, y: 0.2, width: 0.6, height: 0.7 },
          imageAdjust: { brightness: 20, contrast: -5, saturation: -30 },
        }),
      ],
      [
        { id: "outer", name: "outer", frame: frame({ opacity: 25 }) },
        { id: "inner", name: "inner", groupId: "outer" },
      ],
    );
    const released = ungroupGraphicSelection(doc, ["outer"]);
    expect(released.groups.find((g) => g.id === "inner")?.frame?.opacity).toBe(
      25,
    );
    expect(released.elements.find((n) => n.id === "photo")?.opacity).toBe(25);
    const originalContent = (item: GraphicElement) => {
      const {
        groupId: _group,
        parentTransform: _transform,
        opacity: _opacity,
        hidden: _hidden,
        ...content
      } = item;
      return content;
    };
    for (const item of released.elements) {
      expect(originalContent(item)).toEqual(
        originalContent(required(doc.elements.find((n) => n.id === item.id))),
      );
      samePoints(corners(released, item.id), corners(doc, item.id));
    }
  });
  it("distributes removed group opacity to saved compound originals for a later release", () => {
    const original = document([
      node("a", { opacity: 80 }),
      node("b", { x: 35, opacity: 60, color: "#123456" }),
    ]);
    const combined = combineGraphicElements(original, ["a", "b"], "union");
    const doc: GraphicDocument = {
      ...combined.doc,
      elements: combined.doc.elements.map((n) => ({ ...n, groupId: "g" })),
      groups: [{ id: "g", name: "g", frame: frame({ opacity: 50 }) }],
    };
    const before = structuredClone(doc),
      ungrouped = ungroupGraphicSelection(doc, ["g"]),
      shape = required(ungrouped.elements[0]);
    expect(shape.opacity).toBe(40);
    expect(shape.compound?.sources.map((s) => s.node.opacity)).toEqual([
      40, 30,
    ]);
    const released = releaseGraphicCompound(ungrouped, combined.id).doc;
    expect(released.elements.find((n) => n.id === "a")?.opacity).toBe(40);
    expect(released.elements.find((n) => n.id === "b")).toMatchObject({
      opacity: 30,
      color: "#123456",
    });
    const expected = {
      ...original,
      groups: doc.groups,
      elements: original.elements.map((n) => ({ ...n, groupId: "g" })),
    };
    for (const id of ["a", "b"])
      samePoints(corners(released, id), corners(expected, id));
    expect(doc).toEqual(before);
  });
  it("inherits locks and hidden state and never mutates locked descendants through an ancestor", () => {
    const doc = nested();
    required(doc.groups[0]).locked = true;
    required(doc.groups[0]).hidden = true;
    expect(groupIsLocked(doc, "inner")).toBe(true);
    expect(groupIsHidden(doc, "inner")).toBe(true);
    expect(nodeIsLocked(doc, required(doc.elements[0]))).toBe(true);
    expect(nodeIsHidden(doc, required(doc.elements[0]))).toBe(true);
    expect(moveGraphicSelection(doc, ["inner"], { x: 10, y: 10 })).toBe(doc);
    expect(patchGraphicGroup(doc, "inner", { frame: { x: 30 } })).toBe(doc);
    expect(ungroupGraphicSelection(doc, ["outer"])).toBe(doc);
    expect(removeGraphicSelection(doc, ["outer"])).toBe(doc);
    expect(duplicateGraphicSelection(doc, ["outer"]).doc).toBe(doc);
    const unlocked = patchGraphicGroup(doc, "outer", { locked: false });
    expect(required(unlocked.groups[0]).locked).toBe(false);
    expect(required(unlocked.groups[0]).hidden).toBe(true);
  });
  it("blocks group transforms and structural edits when a leaf is locked", () => {
    const doc = nested();
    required(doc.elements[0]).locked = true;
    expect(moveGraphicSelection(doc, ["outer"], { x: 10, y: 10 })).toBe(doc);
    expect(patchGraphicGroup(doc, "outer", { frame: { rotation: 50 } })).toBe(
      doc,
    );
    expect(ungroupGraphicSelection(doc, ["outer"])).toBe(doc);
    expect(groupGraphicSelection(doc, ["inner", "c"])).toBe(doc);
  });
  it("duplicates a complete subtree with fresh group and leaf IDs and world offset", () => {
    const doc = nested(),
      before = structuredClone(doc);
    const result = duplicateGraphicSelection(doc, ["outer"]);
    expect(result.doc.elements).toHaveLength(7);
    expect(result.doc.groups).toHaveLength(4);
    expect(
      new Set(
        [...result.doc.elements, ...result.doc.groups].map((item) => item.id),
      ).size,
    ).toBe(11);
    expect(result.ids).toHaveLength(3);
    expect(result.doc.elements.slice(0, doc.elements.length)).toStrictEqual(
      doc.elements,
    );
    expect(
      result.doc.elements.slice(doc.elements.length).map((n) => n.id),
    ).toEqual(result.ids);
    for (const [index, id] of result.ids.entries()) {
      const copy = required(result.doc.elements.find((n) => n.id === id));
      const original = required(doc.elements[index]);
      expect({
        x: copy.x,
        y: copy.y,
        width: copy.width,
        rotation: copy.rotation,
      }).toEqual({
        x: original.x,
        y: original.y,
        width: original.width,
        rotation: original.rotation,
      });
      samePoints(
        corners(result.doc, id),
        corners(doc, original.id).map((p) => ({ x: p.x + 24, y: p.y + 24 })),
      );
    }
    expect(doc).toEqual(before);
  });
  it("duplicates an individual child without implicitly adding its siblings or a new group", () => {
    const doc = nested(),
      result = duplicateGraphicSelection(doc, ["a"]);
    expect(result.doc.elements).toHaveLength(5);
    expect(result.doc.groups).toEqual(doc.groups);
    expect(result.ids).toHaveLength(1);
    const id = required(result.ids[0]);
    expect(result.doc.elements.map((n) => n.id)).toEqual([
      "a",
      id,
      "b",
      "c",
      "other",
    ]);
    expect(required(result.doc.elements.find((n) => n.id === id)).groupId).toBe(
      "inner",
    );
    samePoints(
      corners(result.doc, id),
      corners(doc, "a").map((p) => ({ x: p.x + 24, y: p.y + 24 })),
    );
  });
  it("duplicates a nested group immediately after its source unit within the same parent", () => {
    const doc = nested(),
      result = duplicateGraphicSelection(doc, ["inner"]);
    expect(result.doc.elements.map((n) => n.id)).toEqual([
      "a",
      "b",
      ...result.ids,
      "c",
      "other",
    ]);
    expect(
      result.doc.groups.filter(
        (g) => g.id !== "inner" && g.groupId === "outer",
      ),
    ).toHaveLength(1);
    result.ids.forEach((id, index) => {
      const original = required(doc.elements[index]);
      samePoints(
        corners(result.doc, id),
        corners(doc, original.id).map((p) => ({
          x: p.x + 24,
          y: p.y + 24,
        })),
      );
    });
    expect(doc.elements.map((n) => n.id)).toEqual(["a", "b", "c", "other"]);
  });
  it("duplicates compound originals with distinct IDs and enforces the full source limit", () => {
    let doc = document([node("a"), node("b", { x: 30 })]);
    const combined = combineGraphicElements(doc, ["a", "b"], "union");
    doc = combined.doc;
    const result = duplicateGraphicSelection(doc, [combined.id]);
    const ids = result.doc.elements.flatMap((n) => [
      n.id,
      ...(n.compound?.sources.map((s) => s.node.id) ?? []),
    ]);
    expect(new Set(ids).size).toBe(6);
    for (const element of result.doc.elements)
      expect(
        element.compound?.sources.some(
          (s) => s.node.id === element.compound?.baseId,
        ),
      ).toBe(true);
    const many = document(
      Array.from({ length: 99 }, (_, i) => node(`many-${i}`)),
    );
    const once = duplicateGraphicSelection(many, ["many-0"]);
    expect(once.doc.elements).toHaveLength(100);
    expect(duplicateGraphicSelection(once.doc, ["many-0"]).doc).toBe(once.doc);
  });
  it("removes a selected subtree and prunes empty ancestors without removing siblings", () => {
    const doc = nested(),
      next = removeGraphicSelection(doc, ["inner"]);
    expect(next.elements.map((n) => n.id)).toEqual(["c", "other"]);
    expect(next.groups.map((g) => g.id)).toEqual(["outer"]);
    const empty = removeGraphicSelection(next, ["c"]);
    expect(empty.elements.map((n) => n.id)).toEqual(["other"]);
    expect(empty.groups).toEqual([]);
  });
  it("aligns fully selected groups as units through rotated parents", () => {
    const doc = nested();
    const before = selectionWorldBounds(doc, ["inner"]);
    const next = alignGraphicSelection(doc, ["inner"], "left");
    expect(selectionWorldBounds(next, ["inner"]).x).toBeCloseTo(0, 8);
    for (const id of ["a", "b"])
      samePoints(
        corners(next, id),
        corners(doc, id).map((p) => ({ x: p.x - before.x, y: p.y })),
      );
    samePoints(corners(next, "c"), corners(doc, "c"));
  });
  it("moves sibling layer subtrees atomically and keeps child edits inside their parent", () => {
    const doc = nested(),
      next = moveGraphicSelectionLayer(doc, ["inner"], 1);
    expect(next.elements.map((n) => n.id)).toEqual(["c", "a", "b", "other"]);
    expect(moveGraphicSelectionLayer(doc, ["a", "c"], 1)).toBe(doc);
    const child = moveGraphicSelectionLayer(doc, ["a"], 1);
    expect(child.elements.map((n) => n.id)).toEqual(["b", "a", "c", "other"]);
    for (const id of ["a", "b", "c"])
      samePoints(corners(next, id), corners(doc, id));
  });
  it("keeps the Scene depth limit including the leaf when adding nested groups", () => {
    const groups = Array.from(
      { length: 15 },
      (_, i): GraphicGroup => ({
        id: `g-${i}`,
        name: `${i}`,
        ...(i ? { groupId: `g-${i - 1}` } : {}),
      }),
    );
    const deep = document(
      [node("a", { groupId: "g-14" }), node("b", { groupId: "g-14" })],
      groups,
    );
    const moved = moveGraphicSelection(deep, ["a"], { x: 2, y: 3 });
    expect(moved).not.toBe(deep);
    expect(required(moved.elements[0]).x).toBe(12);
    expect(groupGraphicSelection(deep, ["a", "b"])).toBe(deep);
    const invalid = {
      ...deep,
      groups: [...groups, { id: "g-15", name: "16", groupId: "g-14" }],
      elements: deep.elements.map((n) => ({ ...n, groupId: "g-15" })),
    };
    expect(moveGraphicSelection(invalid, ["a"], { x: 2, y: 3 })).toBe(invalid);
  });
  it("rejects cycles, missing parents, excessive depth and group count atomically", () => {
    const doc = nested();
    expect(patchGraphicGroup(doc, "outer", { groupId: "inner" })).toBe(doc);
    expect(patchGraphicGroup(doc, "inner", { groupId: "missing" })).toBe(doc);
    const groups = Array.from(
      { length: 16 },
      (_, i): GraphicGroup => ({
        id: `g-${i}`,
        name: `${i}`,
        ...(i ? { groupId: `g-${i - 1}` } : {}),
      }),
    );
    const deep = document(
      [
        node("a", { groupId: "g-15" }),
        node("b", { groupId: "g-15" }),
        node("c", { groupId: "g-14" }),
      ],
      groups,
    );
    expect(groupGraphicSelection(deep, ["g-15", "c"])).toBe(deep);
    const many = document(
      [node("a"), node("b")],
      Array.from({ length: 100 }, (_, i) => ({ id: `g-${i}`, name: `${i}` })),
    );
    expect(groupGraphicSelection(many, ["a", "b"])).toBe(many);
    const cycle = nested();
    required(cycle.groups[0]).groupId = "inner";
    expect(() =>
      graphicNodeGeometry(cycle, required(cycle.elements[0])),
    ).toThrow(/순환/);
    expect(moveGraphicSelection(cycle, ["a"], { x: 1, y: 1 })).toBe(cycle);
    expect(moveGraphicSelection(doc, ["a", "missing"], { x: 1, y: 1 })).toBe(
      doc,
    );
    expect(patchGraphicGroup(doc, "inner", { frame: { width: 0 } })).toBe(doc);
  });
  it("scales CSS translation exactly once while retaining linear world transforms", () => {
    expect(cssMatrix([2, 0.25, -0.5, 3, 100, 200], 0.25)).toBe(
      "matrix(2,0.25,-0.5,3,25,50)",
    );
  });
});
