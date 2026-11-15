import { gridDocumentSchema } from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  createUniformGrid,
  gridAreaLimit,
  gridLayout,
  gridPixels,
  splitGridArea,
} from "../../apps/studio/src/features/grid/grid-model";

describe("가로 × 세로 직접 분할", () => {
  it.each([
    [1, 1],
    [3, 2],
    [2, 3],
    [4, 4],
    [8, 8],
    [64, 64],
  ])("%s × %s의 공유 픽셀 경계와 저장 계약을 유지한다", (columns, rows) => {
    const doc = createUniformGrid(columns, rows, 1919, 1079);
    if (!doc) throw new Error("Missing uniform grid");
    const { areas } = gridLayout(doc.root);
    expect(areas).toHaveLength(columns * rows);
    expect(new Set(areas.map((area) => area.node.id)).size).toBe(areas.length);
    const boxes = areas.map((area) => gridPixels(area, doc));
    expect(boxes.reduce((sum, box) => sum + box.width * box.height, 0)).toBe(
      1919 * 1079,
    );
    for (const [index, box] of boxes.entries()) {
      expect(box.width).toBeGreaterThan(0);
      expect(box.height).toBeGreaterThan(0);
      const right = boxes[index + 1];
      if (index % columns !== columns - 1 && right)
        expect(box.x + box.width).toBe(right.x);
      const below = boxes[index + columns];
      if (below) expect(box.y + box.height).toBe(below.y);
    }
    expect(gridDocumentSchema.safeParse(doc).success).toBe(true);
  });

  it("정수 범위를 벗어난 입력을 거부한다", () => {
    for (const invalid of [0, -1, 65, 1.5, NaN, Infinity]) {
      expect(createUniformGrid(invalid, 2)).toBeNull();
      expect(createUniformGrid(2, invalid)).toBeNull();
    }
  });

  it("16개를 넘는 직접 분할도 추가로 나눌 수 있고 저장 계약의 최댓값을 넘지 않는다", () => {
    const doc = createUniformGrid(5, 4);
    if (!doc) throw new Error("Missing uniform grid");
    const first = gridLayout(doc.root).areas[0];
    if (!first) throw new Error("Missing first cell");
    const next = splitGridArea(doc, first.node.id, "x");
    expect(gridLayout(next.root).areas).toHaveLength(21);
    const maximum = createUniformGrid(64, 64);
    if (!maximum) throw new Error("Missing maximum grid");
    expect(maximum.root.kind === "layout" && maximum.root.cells.length).toBe(
      gridAreaLimit,
    );
    expect(splitGridArea(maximum, "cell-1-1", "x")).toBe(maximum);
  });
});
