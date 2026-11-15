import {
  partitionEdges,
  percentToUnits,
  toScene,
  toViewport,
  viewportTransform,
} from "@webcg/scene";
import { describe, expect, it } from "vitest";

describe("document coordinates", () => {
  const scene = { width: 1920, height: 1080 };
  const viewport = { width: 1000, height: 1000, left: 0, top: 0, dpr: 1 };
  it("contains a 16:9 scene in a square with the correct origin", () => {
    const transform = viewportTransform(scene, viewport);
    const screen = toViewport({ x: 192, y: 108 }, transform);
    expect(screen.x).toBeCloseTo(100, 8);
    expect(screen.y).toBeCloseTo(275, 8);
    const restored = toScene({ x: 100, y: 275 }, transform);
    expect(restored.x).toBeCloseTo(192, 8);
    expect(restored.y).toBeCloseTo(108, 8);
  });
  it("round-trips pan, zoom and viewport offsets without applying DPR to stored units", () => {
    for (const [width, height] of [
      [1366, 768],
      [2560, 1440],
      [1000, 1000],
    ] as const)
      for (const dpr of [1, 1.25, 2])
        for (const zoom of [0.25, 1, 1.75, 4]) {
          const transform = viewportTransform(
            scene,
            { width, height, dpr, left: 143.375, top: 82.125 },
            { zoom, panX: 33.3, panY: -147.2 },
          );
          for (const point of [
            { x: 639.936, y: 359.964 },
            { x: -2.5, y: 1400.25 },
            { x: 1920, y: 1080 },
          ]) {
            const restored = toScene(toViewport(point, transform), transform);
            expect(Math.abs(restored.x - point.x)).toBeLessThan(1e-8);
            expect(Math.abs(restored.y - point.y)).toBeLessThan(1e-8);
          }
        }
  });
  it("distinguishes 33.33 percent from exact thirds and shares rounded boundaries", () => {
    expect(percentToUnits(33.33, 1920)).toBeCloseTo(639.936, 10);
    expect(partitionEdges(1920, 3)).toEqual([0, 640, 1280, 1920]);
    const edges = partitionEdges(1000, 3, 1);
    expect(edges).toEqual([0, 333, 667, 1000]);
    expect(
      edges
        .slice(1)
        .reduce((sum, edge, index) => sum + edge - (edges[index] ?? 0), 0),
    ).toBe(1000);
  });
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects invalid viewport, DPR and zoom %s",
    (value) => {
      expect(() =>
        viewportTransform(scene, { ...viewport, width: value }),
      ).toThrow();
      expect(() =>
        viewportTransform(scene, { ...viewport, dpr: value }),
      ).toThrow();
      expect(() =>
        viewportTransform(scene, viewport, { zoom: value, panX: 0, panY: 0 }),
      ).toThrow();
    },
  );
});
