import { describe, expect, it } from "vitest";
import {
  createGrid,
  deleteGridBoundary,
  type GridDocument,
  gridLayout,
  gridPixels,
  moveGridBoundary,
  splitGridArea,
} from "../../apps/studio/src/features/grid/grid-model";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing grid entry");
  return value;
}

function assertTiling(doc: GridDocument) {
  const boxes = gridLayout(doc.root).areas.map((area) => gridPixels(area, doc));
  expect(boxes.every((box) => box.width > 0 && box.height > 0)).toBe(true);
  expect(boxes.reduce((sum, box) => sum + box.width * box.height, 0)).toBe(
    doc.width * doc.height,
  );
  for (const [index, box] of boxes.entries())
    for (const other of boxes.slice(index + 1))
      expect(
        Math.min(box.x + box.width, other.x + other.width) <=
          Math.max(box.x, other.x) ||
          Math.min(box.y + box.height, other.y + other.height) <=
            Math.max(box.y, other.y),
      ).toBe(true);
  const ids = gridLayout(doc.root).areas.map((area) => area.node.id);
  expect(new Set(ids).size).toBe(ids.length);
}

describe("분할선 삭제", () => {
  it.each(["x", "y"] as const)(
    "%s축의 한 줄을 지우고 전체 화면을 복원한다",
    (axis) => {
      const doc = splitGridArea(createGrid("empty", 1919, 1079), "root", axis);
      const line = required(gridLayout(doc.root).boundaries[0]);
      const next = deleteGridBoundary(doc, line.node.id);
      expect(gridLayout(next.root).boundaries).toHaveLength(0);
      expect(gridLayout(next.root).areas).toHaveLength(1);
      expect(
        gridPixels(required(gridLayout(next.root).areas[0]), next),
      ).toEqual({
        x: 0,
        y: 0,
        width: 1919,
        height: 1079,
      });
      expect(gridLayout(doc.root).areas).toHaveLength(2);
      assertTiling(next);
    },
  );

  it.each(["x", "y"] as const)(
    "4분할에서 선택한 %s축 선의 양쪽만 합친다",
    (axis) => {
      const doc = createGrid("four");
      const lines = gridLayout(doc.root).boundaries.filter(
        (line) => line.node.axis === axis,
      );
      const removed = required(lines[0]);
      const retained = required(lines[1]);
      const unaffected = gridLayout(doc.root)
        .areas.filter(
          (area) =>
            ![...removed.node.before, ...removed.node.after].includes(
              area.node.id,
            ),
        )
        .map((area) => area.node);
      const next = deleteGridBoundary(doc, removed.node.id);
      const layout = gridLayout(next.root);
      expect(layout.areas).toHaveLength(3);
      expect(
        layout.boundaries.some((line) => line.node.id === removed.node.id),
      ).toBe(false);
      expect(
        layout.boundaries.find((line) => line.node.id === retained.node.id),
      ).toEqual(retained);
      expect(
        layout.areas
          .filter((area) => unaffected.some((cell) => cell.id === area.node.id))
          .map((area) => area.node),
      ).toEqual(unaffected);
      assertTiling(next);
    },
  );

  it.each(["x", "y"] as const)(
    "T자 %s축 선을 지우면 수직으로 맞닿은 선을 이어 직사각형을 유지한다",
    (axis) => {
      const two = splitGridArea(createGrid("empty", 1919, 1079), "root", axis);
      const second = required(gridLayout(two.root).areas[1]);
      const doc = splitGridArea(two, second.node.id, axis === "x" ? "y" : "x");
      const line = required(
        gridLayout(doc.root).boundaries.find(
          (entry) => entry.node.axis === axis,
        ),
      );
      const next = deleteGridBoundary(doc, line.node.id);
      const layout = gridLayout(next.root);
      expect(layout.areas).toHaveLength(2);
      expect(layout.boundaries).toHaveLength(1);
      expect(required(layout.boundaries[0]).node.axis).not.toBe(axis);
      expect(required(layout.boundaries[0]).node.ratio).toBe(0.5);
      expect(
        axis === "x"
          ? required(layout.boundaries[0]).width
          : required(layout.boundaries[0]).height,
      ).toBe(1);
      assertTiling(next);
    },
  );

  it.each(["x", "y"] as const)(
    "엇갈린 %s축 T자 경계를 지워도 빈틈·중첩과 다른 영역 변경이 없다",
    (axis) => {
      const four = createGrid("four", 1919, 1079);
      const side = required(
        gridLayout(four.root).boundaries.find(
          (line) => line.node.axis !== axis,
        ),
      );
      const doc = moveGridBoundary(four, side.node.id, 1 / 3);
      const removed = required(
        gridLayout(doc.root).boundaries.find((line) => line.node.axis === axis),
      );
      const next = deleteGridBoundary(doc, removed.node.id);
      const layout = gridLayout(next.root);
      expect(layout.areas).toHaveLength(3);
      expect(layout.boundaries.every((line) => line.node.axis !== axis)).toBe(
        true,
      );
      expect(layout.boundaries.map((line) => line.node.ratio)).toEqual([
        1 / 3,
        0.5,
      ]);
      assertTiling(next);
    },
  );

  it("분수 좌표와 문서 설정을 유지하고 삭제할 수 없는 ID는 변경하지 않는다", () => {
    const doc = createGrid("four", 1919, 1079);
    doc.reference = {
      name: "참고",
      url: "data:image/png;base64,AA",
      visible: true,
      opacity: 30,
    };
    doc.safe = 12;
    doc.guide = 8;
    const line = required(gridLayout(doc.root).boundaries[0]);
    const moved = moveGridBoundary(doc, line.node.id, 1 / 3);
    const next = deleteGridBoundary(moved, line.node.id);
    expect(next.reference).toBe(doc.reference);
    expect(next.safe).toBe(12);
    expect(next.guide).toBe(8);
    expect(next.width).toBe(1919);
    expect(next.height).toBe(1079);
    assertTiling(next);
    expect(deleteGridBoundary(doc, "missing")).toBe(doc);
    expect(deleteGridBoundary(doc, "a")).toBe(doc);
    const empty = createGrid("empty");
    expect(deleteGridBoundary(empty, line.node.id)).toBe(empty);
  });

  it("양쪽 영역의 합이 ㄴ자여도 선택선만 제거하고 바깥 영역을 보존한다", () => {
    const two = createGrid("columns");
    const three = splitGridArea(two, "left", "y");
    const doc = splitGridArea(three, "left", "x");
    const layout = gridLayout(doc.root);
    const line = required(
      layout.boundaries.find(
        (entry) => entry.node.ratio === 0.5 && entry.node.axis === "x",
      ),
    );
    const before = required(
      layout.areas.find((area) => area.node.id === "left"),
    );
    const next = deleteGridBoundary(doc, line.node.id);
    const result = gridLayout(next.root);
    expect(result.areas).toHaveLength(3);
    expect(
      required(result.areas.find((area) => area.node.id === "left")).node,
    ).toEqual(before.node);
    expect(
      result.boundaries.some(
        (entry) => entry.node.axis === "x" && entry.node.ratio === 0.5,
      ),
    ).toBe(false);
    assertTiling(next);
  });

  it("이전 트리 형식의 저장본에서도 삭제한다", () => {
    const doc: GridDocument = {
      ...createGrid("empty"),
      root: {
        kind: "split",
        id: "old-split",
        axis: "x",
        ratio: 1 / 3,
        first: { kind: "area", id: "a", name: "왼쪽" },
        second: { kind: "area", id: "b", name: "오른쪽" },
      },
    };
    const next = deleteGridBoundary(
      doc,
      required(gridLayout(doc.root).boundaries[0]).node.id,
    );
    expect(next.root.kind).toBe("layout");
    expect(gridLayout(next.root).areas).toHaveLength(1);
    assertTiling(next);
  });
});
