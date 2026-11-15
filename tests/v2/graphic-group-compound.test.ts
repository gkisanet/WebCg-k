import {
  compoundGeometry,
  shapePolygon,
  transformShapePoint,
} from "@webcg/contracts";
import { IDENTITY, type Matrix, transformPoint } from "@webcg/scene";
import { describe, expect, it } from "vitest";
import {
  booleanSelectionError,
  combineGraphicElements,
  editCompoundSource,
  releaseGraphicCompound,
} from "../../apps/studio/src/features/graphic-editor/graphic-boolean";
import {
  type GraphicDocument,
  type GraphicElement,
  newGraphicElement,
  patchElements,
} from "../../apps/studio/src/features/graphic-editor/graphic-document";
import {
  groupWorldMatrix,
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
  x: id === "a" ? 10 : 80,
  y: id === "a" ? 20 : 35,
  width: 110,
  height: 70,
  radius: 12,
  color: id === "a" ? "#103354" : "#65a812",
  ...patch,
});

function fixture(): GraphicDocument {
  return {
    width: 1920,
    height: 1080,
    elements: [
      node("a", { groupId: "g", rotation: 17 }),
      node("b", { groupId: "g" }),
    ],
    groups: [
      {
        id: "g",
        name: "g",
        frame: {
          x: 180,
          y: 270,
          width: 340,
          height: 135,
          baseX: 0,
          baseY: 0,
          baseWidth: 170,
          baseHeight: 150,
          rotation: 31,
          opacity: 100,
          origin: { x: 0.5, y: 0.5 },
        },
      },
    ],
  };
}

type Point = [number, number];
function inWorld(points: Point[], parent: Matrix): Point[] {
  return points.map(([x, y]) => {
    const point = transformPoint({ x, y }, parent);
    return [point.x, point.y];
  });
}

function parent(doc: GraphicDocument, item: GraphicElement) {
  return item.groupId ? groupWorldMatrix(doc, item.groupId) : IDENTITY;
}

function shapePoints(doc: GraphicDocument, id: string) {
  const item = required(doc.elements.find((element) => element.id === id));
  return inWorld(shapePolygon(item).flat(2), parent(doc, item));
}

function compoundPoints(doc: GraphicDocument, id: string) {
  const item = required(doc.elements.find((element) => element.id === id));
  const compound = required(item.compound);
  return inWorld(
    compoundGeometry(compound)
      .flat(2)
      .map(([x, y]) =>
        transformShapePoint(
          [
            (x * item.width) / compound.width,
            (y * item.height) / compound.height,
          ],
          item,
        ),
      ),
    parent(doc, item),
  );
}

function closePoints(actual: Point[], expected: Point[]) {
  expect(actual).toHaveLength(expected.length);
  const sort = (points: Point[]) =>
    points
      .map(([x, y]) => [x, y] as Point)
      .sort((a, b) => Math.round((a[0] - b[0]) * 1e6) || a[1] - b[1]);
  const left = sort(actual),
    right = sort(expected);
  for (let i = 0; i < left.length; i++) {
    expect(required(left[i])[0]).toBeCloseTo(required(right[i])[0], 6);
    expect(required(left[i])[1]).toBeCloseTo(required(right[i])[1], 6);
  }
}

describe("compound shapes with retained group transforms", () => {
  it("normalizes each affine outside local translation and applies the result once", () => {
    const grouped = fixture();
    const before = structuredClone(grouped);
    const doc = ungroupGraphicSelection(grouped, ["g"]);
    const expected = compoundGeometry({
      operation: "union",
      baseId: "a",
      sources: doc.elements.map((node) => ({ node })),
    }).flat(2);
    const combined = combineGraphicElements(doc, ["a", "b"], "union");
    expect(combined.doc.elements[0]?.parentTransform).toBeUndefined();
    closePoints(compoundPoints(combined.doc, combined.id), expected);
    expect(grouped).toEqual(before);
  });

  it("restores rounded rectangles after a non-uniform group is removed", () => {
    const original = fixture();
    const combined = combineGraphicElements(original, ["a", "b"], "union");
    const ungrouped = ungroupGraphicSelection(combined.doc, ["g"]);
    const released = releaseGraphicCompound(ungrouped, combined.id).doc;
    for (const id of ["a", "b"]) {
      closePoints(shapePoints(released, id), shapePoints(original, id));
      const restored = required(released.elements.find((n) => n.id === id));
      const source = required(original.elements.find((n) => n.id === id));
      expect(restored).toMatchObject({
        width: source.width,
        height: source.height,
        radius: source.radius,
        color: source.color,
        rotation: source.rotation,
      });
      expect(restored.parentTransform).toBeDefined();
    }
  });

  it("preserves a sibling shape while editing a source of an affine compound", () => {
    const ungrouped = ungroupGraphicSelection(fixture(), ["g"]);
    const combined = combineGraphicElements(ungrouped, ["a", "b"], "union");
    const source = required(combined.doc.elements[0]);
    const edited = editCompoundSource(source, "a", { x: -35, radius: 20 });
    const released = releaseGraphicCompound(
      { ...combined.doc, elements: [edited] },
      edited.id,
    ).doc;
    closePoints(shapePoints(released, "b"), shapePoints(ungrouped, "b"));
    expect(released.elements.find((n) => n.id === "a")?.radius).toBe(20);
  });

  it("keeps compound motion and source edits in the retained parent's coordinates", () => {
    const combined = combineGraphicElements(fixture(), ["a", "b"], "union");
    const ungrouped = ungroupGraphicSelection(combined.doc, ["g"]);
    const item = required(ungrouped.elements[0]);
    const moved = patchElements(ungrouped, [item.id], {
      x: item.x + 30,
      y: item.y - 18,
      rotation: 28,
      width: item.width * 1.5,
    });
    const before = releaseGraphicCompound(moved, item.id).doc;
    const edited = editCompoundSource(required(moved.elements[0]), "a", {
      y: -22,
    });
    const after = releaseGraphicCompound(
      { ...moved, elements: [edited] },
      item.id,
    ).doc;
    closePoints(shapePoints(after, "b"), shapePoints(before, "b"));
  });

  it("retains reflection and skew instead of approximating them as a rotation", () => {
    const doc: GraphicDocument = {
      width: 1920,
      height: 1080,
      groups: [],
      elements: [
        node("a", { parentTransform: [-1.2, 0.2, 0.4, 1.1, 450, 60] }),
        node("b"),
      ],
    };
    const combined = combineGraphicElements(doc, ["a", "b"], "union");
    const released = releaseGraphicCompound(combined.doc, combined.id).doc;
    closePoints(shapePoints(released, "a"), shapePoints(doc, "a"));
    closePoints(shapePoints(released, "b"), shapePoints(doc, "b"));
    expect(
      released.elements.find((n) => n.id === "a")?.parentTransform,
    ).toBeDefined();
  });

  it("keeps ordinary legacy group release directly editable", () => {
    const doc = fixture();
    doc.groups = [{ id: "g", name: "legacy" }];
    const combined = combineGraphicElements(doc, ["a", "b"], "union");
    const ungrouped = ungroupGraphicSelection(combined.doc, ["g"]);
    const released = releaseGraphicCompound(ungrouped, combined.id).doc;
    for (const id of ["a", "b"]) {
      const item = required(released.elements.find((n) => n.id === id));
      const expected = required(doc.elements.find((n) => n.id === id));
      expect(item.parentTransform).toBeUndefined();
      for (const key of [
        "x",
        "y",
        "width",
        "height",
        "rotation",
        "radius",
      ] as const)
        expect(item[key]).toBeCloseTo(expected[key], 7);
    }
  });

  it("rejects hidden and locked ancestors when combining descendants", () => {
    const doc = fixture();
    doc.groups = [
      { ...required(doc.groups[0]), groupId: "outer" },
      { id: "outer", name: "outer", locked: true },
    ];
    expect(booleanSelectionError(doc, ["a", "b"])).toContain("잠근");
    expect(() => combineGraphicElements(doc, ["a", "b"], "union")).toThrow(
      /잠근/,
    );
    doc.groups[1] = { id: "outer", name: "outer", hidden: true };
    expect(booleanSelectionError(doc, ["a", "b"])).toContain("숨기");
  });

  it("rejects release of a compound underneath a locked ancestor", () => {
    const combined = combineGraphicElements(fixture(), ["a", "b"], "union");
    const locked = {
      ...combined.doc,
      groups: combined.doc.groups.map((g) => ({ ...g, locked: true })),
    };
    expect(() => releaseGraphicCompound(locked, combined.id)).toThrow(/잠기지/);
  });
});
