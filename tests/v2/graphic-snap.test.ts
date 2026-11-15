import { describe, expect, it } from "vitest";
import {
  collectGraphicSnapLines,
  snapGraphicMove,
  snapGraphicResize,
} from "../../apps/studio/src/features/graphic-editor/graphic-snap";

describe("reviewed graphic canvas automatic snapping", () => {
  it("collects the canvas center without inventing outer edges or element centers", () => {
    expect(
      collectGraphicSnapLines({
        elements: [],
        excludedIds: [],
        zones: [],
        width: 1920,
        height: 1080,
      }),
    ).toEqual({ vertical: [960], horizontal: [540] });
    const lines = collectGraphicSnapLines({
      elements: [{ id: "other", x: 10, y: 20, width: 40, height: 60 }],
      excludedIds: [],
      zones: [],
      width: 1920,
      height: 1080,
    });
    expect(lines).toEqual({
      vertical: [10, 50, 960],
      horizontal: [20, 80, 540],
    });
  });

  it("collects zone boundaries, deduplicates and retains fractional document positions", () => {
    const zone = { x: 0, y: 0, width: 1920, height: 1080 };
    const zones = [zone, { x: 100.5, y: 25.25, width: 50, height: 200 }];
    const elements = [{ id: "other", x: 960, y: 540, width: 40, height: 60 }];
    const before = structuredClone({ zones, elements });
    expect(
      collectGraphicSnapLines({
        elements,
        excludedIds: [],
        zones,
        width: 1920,
        height: 1080,
      }),
    ).toEqual({
      vertical: [0, 100.5, 150.5, 960, 1000, 1920],
      horizontal: [0, 25.25, 225.25, 540, 600, 1080],
    });
    expect({ zones, elements }).toEqual(before);
  });

  it("excludes every member of a simultaneous selection from snap targets", () => {
    const elements = [
      { id: "a", x: 10, y: 20, width: 30, height: 40 },
      { id: "b", x: 45, y: 65, width: 30, height: 40 },
      { id: "other", x: 100, y: 120, width: 30, height: 40 },
    ];
    expect(
      collectGraphicSnapLines({
        elements,
        excludedIds: ["a", "b"],
        zones: [],
        width: 1920,
        height: 1080,
      }),
    ).toEqual({ vertical: [100, 130, 960], horizontal: [120, 160, 540] });
  });

  it("moves a world selection box by one delta while displaying agreeing edges", () => {
    const box = { x: 95, y: 196, width: 100, height: 80 };
    const lines = { vertical: [100, 200], horizontal: [200, 280] };
    const before = structuredClone({ box, lines });
    expect(snapGraphicMove(box, lines)).toEqual({
      delta: { x: 5, y: 4 },
      guides: { vertical: [100, 200], horizontal: [200, 280] },
    });
    expect({ box, lines }).toEqual(before);
  });

  it("can align the right and bottom edges without changing the box size", () => {
    expect(
      snapGraphicMove(
        { x: 11, y: 22, width: 85, height: 72 },
        { vertical: [100], horizontal: [100] },
      ),
    ).toEqual({
      delta: { x: 4, y: 6 },
      guides: { vertical: [100], horizontal: [100] },
    });
  });

  it.each([-8, 8])(
    "does not snap at the strict %s pixel boundary",
    (distance) => {
      expect(
        snapGraphicMove(
          { x: 100 + distance, y: 100 + distance, width: 30, height: 30 },
          { vertical: [100], horizontal: [100] },
        ),
      ).toEqual({
        delta: { x: 0, y: 0 },
        guides: { vertical: [], horizontal: [] },
      });
    },
  );

  it.each([-7.999, 7.999])("snaps inside the %s pixel boundary", (distance) => {
    const result = snapGraphicMove(
      { x: 100 + distance, y: 100 + distance, width: 30, height: 30 },
      { vertical: [100], horizontal: [100] },
    );
    expect(result.delta.x).toBeCloseTo(-distance, 8);
    expect(result.delta.y).toBeCloseTo(-distance, 8);
    expect(result.guides).toEqual({ vertical: [100], horizontal: [100] });
  });

  it("selects the closest candidate across both edges rather than the last target", () => {
    expect(
      snapGraphicMove(
        { x: 95, y: 50, width: 10, height: 20 },
        { vertical: [102, 100], horizontal: [] },
      ),
    ).toEqual({
      delta: { x: -3, y: 0 },
      guides: { vertical: [102], horizontal: [] },
    });
  });

  it("resolves equally close targets by their coordinate independent of input order", () => {
    const box = { x: 95, y: 95, width: 100, height: 100 };
    const targets = [100, 200, 90];
    const result = {
      delta: { x: -5, y: -5 },
      guides: { vertical: [90], horizontal: [90] },
    };
    expect(
      snapGraphicMove(box, { vertical: targets, horizontal: targets }),
    ).toEqual(result);
    expect(
      snapGraphicMove(box, {
        vertical: [...targets].reverse(),
        horizontal: [...targets].reverse(),
      }),
    ).toEqual(result);
  });

  it("does not snap the selection center and shows no unrelated nearby guides", () => {
    expect(
      snapGraphicMove(
        { x: 45, y: 45, width: 110, height: 110 },
        { vertical: [100], horizontal: [100] },
      ),
    ).toEqual({
      delta: { x: 0, y: 0 },
      guides: { vertical: [], horizontal: [] },
    });
    expect(
      snapGraphicMove(
        { x: 95, y: 45, width: 110, height: 110 },
        { vertical: [100, 102], horizontal: [] },
      ),
    ).toEqual({
      delta: { x: 5, y: 0 },
      guides: { vertical: [100], horizontal: [] },
    });
  });

  it.each([0.25, 1, 2])("uses document tolerance at %s canvas zoom", (zoom) => {
    const screen = { x: 107 * zoom, y: 193 * zoom };
    const documentPoint = { x: screen.x / zoom, y: screen.y / zoom };
    expect(
      snapGraphicMove(
        { ...documentPoint, width: 50, height: 50 },
        { vertical: [100], horizontal: [200] },
      ),
    ).toEqual({
      delta: { x: -7, y: 7 },
      guides: { vertical: [100], horizontal: [200] },
    });
  });

  it("snaps only the moving resize point and selects the nearest edge target", () => {
    const point = { x: 203, y: 99 };
    expect(
      snapGraphicResize(point, { vertical: [200, 204], horizontal: [100] }),
    ).toEqual({
      point: { x: 204, y: 100 },
      guides: { vertical: [204], horizontal: [100] },
    });
    expect(point).toEqual({ x: 203, y: 99 });
  });

  it("leaves an inactive resize axis untouched and observes the same strict tolerance", () => {
    expect(
      snapGraphicResize(
        { x: 203, y: 108 },
        { vertical: [], horizontal: [100] },
      ),
    ).toEqual({
      point: { x: 203, y: 108 },
      guides: { vertical: [], horizontal: [] },
    });
    expect(
      snapGraphicResize(
        { x: 203, y: 107 },
        { vertical: [], horizontal: [100] },
      ),
    ).toEqual({
      point: { x: 203, y: 100 },
      guides: { vertical: [], horizontal: [100] },
    });
  });
});
