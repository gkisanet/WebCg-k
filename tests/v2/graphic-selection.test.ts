import { inverse, localMatrix, multiply, transformPoint } from "@webcg/scene";
import { describe, expect, it } from "vitest";
import {
  newGraphicElement,
  resizeGraphicElement,
} from "../../apps/studio/src/features/graphic-editor/graphic-document";
import {
  graphicSelectionBox,
  graphicSelectionMatrix,
  graphicTextResizeOffset,
} from "../../apps/studio/src/features/graphic-editor/graphic-selection";

describe("rendered text selection", () => {
  it("uses local rendered bounds while preserving the layout area", () => {
    const node = newGraphicElement("text");
    const before = structuredClone(node);
    const measured = { x: 90, y: 12, width: 180, height: 50 };
    expect(graphicSelectionBox(node, measured)).toEqual(measured);
    expect(node).toEqual(before);
    expect(graphicSelectionBox({ ...node, type: "rect" }, measured)).toEqual({
      x: 0,
      y: 0,
      width: node.width,
      height: node.height,
    });
  });

  it("intersects overflowing text with its clip and includes an enabled outline", () => {
    const node = { ...newGraphicElement("text"), width: 100, height: 80 };
    const measured = { x: -10, y: -4, width: 130, height: 100 };
    expect(graphicSelectionBox(node, measured)).toEqual({
      x: 0,
      y: 0,
      width: 100,
      height: 80,
    });
    expect(
      graphicSelectionBox(
        {
          ...node,
          stroke: { enabled: true, width: 6, color: "#ffffff", opacity: 100 },
        },
        { x: 10, y: 8, width: 40, height: 50 },
      ),
    ).toEqual({ x: 7, y: 5, width: 46, height: 56 });
  });

  it("keeps empty, unmeasurable and fully clipped text selectable", () => {
    const node = newGraphicElement("text");
    const fallback = { x: 0, y: 0, width: node.width, height: node.height };
    expect(graphicSelectionBox({ ...node, text: " \n " })).toEqual(fallback);
    for (const measured of [
      undefined,
      { x: 0, y: 0, width: 0, height: 0 },
      { x: NaN, y: 0, width: 20, height: 20 },
      { x: node.width + 1, y: 0, width: 20, height: 20 },
    ])
      expect(graphicSelectionBox(node, measured)).toEqual(fallback);
  });

  it("transforms the fitted offset through rotated and scaled ancestors", () => {
    const world = multiply(
      [1.5, 0, 0, 0.75, 300, 120],
      localMatrix({
        x: 10,
        y: 20,
        width: 600,
        height: 100,
        rotationDeg: 30,
        origin: { x: 0.5, y: 0.5 },
      }),
    );
    const box = { x: 200, y: 12, width: 180, height: 50 };
    const fitted = graphicSelectionMatrix(world, box);
    for (const corner of [
      { x: 0, y: 0 },
      { x: box.width, y: box.height },
    ]) {
      const expected = transformPoint(
        { x: corner.x + box.x, y: corner.y + box.y },
        world,
      );
      const actual = transformPoint(corner, fitted);
      expect(actual.x).toBeCloseTo(expected.x, 8);
      expect(actual.y).toBeCloseTo(expected.y, 8);
    }
  });

  it.each([0, 30, 90, -45])(
    "resizing a fitted text handle at %s degrees starts from the authored dimensions",
    (rotation) => {
      const node = { ...newGraphicElement("text"), rotation };
      const parent = [1.2, 0, 0, 0.8, 300, 100] as const;
      const world = multiply(
        [...parent],
        localMatrix({
          ...node,
          rotationDeg: rotation,
          origin: { x: 0.5, y: 0.5 },
        }),
      );
      const pointer = transformPoint({ x: 200, y: 70 }, world);
      const offset = graphicTextResizeOffset(node, world, pointer);
      for (const delta of [0, 20]) {
        const moved = transformPoint({ x: 200 + delta, y: 70 + delta }, world);
        const resized = resizeGraphicElement(
          node,
          transformPoint(
            { x: moved.x + offset.x, y: moved.y + offset.y },
            inverse([...parent]),
          ),
          false,
        );
        expect(resized.width).toBe(node.width + delta);
        expect(resized.height).toBe(node.height + delta);
      }
    },
  );
});
