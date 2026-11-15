import { gridDocumentSchema } from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  createGrid,
  createUniformGrid,
  gridLayout,
  gridPixels,
  gridSplitPreview,
  splitGridArea,
} from "../../apps/studio/src/features/grid/grid-model";

describe("커서 위치 빠른 분할", () => {
  it.each(["x", "y"] as const)(
    "%s축의 다른 영역 분할선으로 스냅하며 해제하면 커서 픽셀을 사용한다",
    (axis) => {
      let doc = createGrid("empty", 1919, 1079);
      doc = splitGridArea(doc, "root", axis === "x" ? "y" : "x");
      doc = splitGridArea(doc, "root", axis, 0.35);
      const extent = axis === "x" ? doc.width : doc.height;
      const point = { x: 0.75, y: 0.75, [axis]: 0.35 + 6 / extent };
      const preview = gridSplitPreview(doc, point, axis, 8);
      expect(preview).toMatchObject({
        valid: true,
        snapped: true,
        coordinate: 0.35,
      });
      if (!preview) throw new Error("Missing preview");
      const next = splitGridArea(doc, preview.area.id, axis, preview.ratio);
      const areas = gridLayout(next.root).areas;
      // Fractional document pixels must remain exactly aligned after saving.
      expect(areas[1]?.[axis]).toBe(areas[3]?.[axis]);
      expect(gridDocumentSchema.safeParse(next).success).toBe(true);
      const free = gridSplitPreview(doc, point, axis, 0);
      expect(free?.snapped).toBe(false);
      expect(free?.position).toBe(Math.round(0.35 * extent + 6));
      expect(gridSplitPreview(doc, point, axis, 5)?.snapped).toBe(false);
    },
  );

  it("최소 크기를 지키는 가장 가까운 평행선만 선택한다", () => {
    let doc = createGrid("empty", 1920, 1080);
    doc = splitGridArea(doc, "root", "y", 0.25);
    const bottom = gridLayout(doc.root).areas[1]?.node.id;
    if (!bottom) throw new Error("Missing bottom");
    doc = splitGridArea(doc, bottom, "y", 1 / 3);
    doc = splitGridArea(doc, "root", "x", 600 / 1920);
    doc = splitGridArea(doc, bottom, "x", 610 / 1920);
    expect(
      gridSplitPreview(doc, { x: 606 / 1920, y: 0.75 }, "x", 8),
    ).toMatchObject({ snapped: true, position: 610 });
    expect(
      gridSplitPreview(doc, { x: 605 / 1920, y: 0.75 }, "x", 8),
    ).toMatchObject({ snapped: true, position: 600 });
    // An existing edge coincident with this cell's border cannot create a sliver.
    expect(
      gridSplitPreview(doc, { x: 606 / 1920, y: 0.1 }, "x", 8),
    ).toMatchObject({ snapped: false, valid: false });
    expect(
      gridSplitPreview(doc, { x: 4 / 1920, y: 0.75 }, "x", 8)?.snapped,
    ).toBe(false);
  });

  it.each(["x", "y"] as const)(
    "%s축을 문서 픽셀에 맞추고 다른 영역을 보존한다",
    (axis) => {
      const doc = createGrid("four", 1919, 1079);
      const point = { x: 0.731, y: 0.712 };
      const preview = gridSplitPreview(doc, point, axis);
      expect(preview?.valid).toBe(true);
      if (!preview) throw new Error("Preview missing");
      expect(preview.area.id).toBe("d");
      const next = splitGridArea(doc, preview.area.id, axis, preview.ratio);
      const old = gridLayout(doc.root).areas;
      const areas = gridLayout(next.root).areas;
      expect(areas).toHaveLength(5);
      expect(areas.slice(0, 3).map((a) => a.node)).toEqual(
        old.slice(0, 3).map((a) => a.node),
      );
      const boxes = areas.map((area) => gridPixels(area, next));
      expect(boxes.reduce((sum, r) => sum + r.width * r.height, 0)).toBe(
        doc.width * doc.height,
      );
      const first = boxes[3],
        second = boxes[4];
      if (!first || !second) throw new Error("Split cells missing");
      expect(
        axis === "x" ? first.x + first.width : first.y + first.height,
      ).toBe(preview.position);
      expect(axis === "x" ? second.x : second.y).toBe(preview.position);
      expect(gridDocumentSchema.safeParse(next).success).toBe(true);
      expect(gridLayout(doc.root).areas).toHaveLength(4);
    },
  );

  it("세로형 문서의 연속 T자 분할도 빈틈이나 겹침 없이 유지한다", () => {
    let doc = createGrid("empty", 1080, 1920);
    for (const [x, y, axis] of [
      [0.3, 0.7, "x"],
      [0.7, 0.4, "y"],
      [0.6, 0.7, "x"],
    ] as const) {
      const p = gridSplitPreview(doc, { x, y }, axis);
      if (!p?.valid) throw new Error("Invalid preview");
      doc = splitGridArea(doc, p.area.id, axis, p.ratio);
    }
    const boxes = gridLayout(doc.root).areas.map((a) => gridPixels(a, doc));
    expect(boxes).toHaveLength(4);
    expect(boxes.reduce((sum, b) => sum + b.width * b.height, 0)).toBe(
      1080 * 1920,
    );
    for (let a = 0; a < boxes.length; a++)
      for (let b = a + 1; b < boxes.length; b++) {
        const first = boxes[a],
          second = boxes[b];
        if (!first || !second) continue;
        expect(
          first.x + first.width <= second.x ||
            second.x + second.width <= first.x ||
            first.y + first.height <= second.y ||
            second.y + second.height <= first.y,
        ).toBe(true);
      }
    expect(gridDocumentSchema.safeParse(doc).success).toBe(true);
  });

  it("한쪽이 48px보다 작으면 미리보기와 실행이 모두 거부한다", () => {
    const doc = createGrid("empty");
    for (const position of [0, 47, 1873, 1919]) {
      const p = gridSplitPreview(doc, { x: position / 1920, y: 0.5 }, "x");
      expect(p?.valid).toBe(false);
      expect(splitGridArea(doc, "root", "x", position / 1920)).toBe(doc);
    }
    for (const position of [48, 1872]) {
      const p = gridSplitPreview(doc, { x: position / 1920, y: 0.5 }, "x");
      expect(p?.valid).toBe(true);
      expect(
        gridLayout(splitGridArea(doc, "root", "x", position / 1920).root).areas,
      ).toHaveLength(2);
    }
  });

  it("바깥/비정상 좌표, 같은 경계 재클릭, 최대 영역 수를 보호한다", () => {
    const doc = createGrid("columns");
    for (const x of [-0.1, 1, NaN, Infinity])
      expect(gridSplitPreview(doc, { x, y: 0.5 }, "x")).toBeNull();
    expect(gridSplitPreview(doc, { x: 0.5, y: NaN }, "y")).toBeNull();
    expect(gridSplitPreview(doc, { x: 0.5, y: 0.5 }, "x")?.valid).toBe(false);
    for (const ratio of [-1, 0, 1, 2, NaN, Infinity])
      expect(splitGridArea(doc, "left", "x", ratio)).toBe(doc);
    const full = createUniformGrid(64, 64, 8192, 8192);
    if (!full) throw new Error("Missing grid");
    expect(gridSplitPreview(full, { x: 1 / 128, y: 1 / 128 }, "x")?.valid).toBe(
      false,
    );
    expect(splitGridArea(full, "cell-1-1", "x")).toBe(full);
  });
});
