import { whiteboardContentSchema } from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { boardPoint } from "../../apps/studio/src/features/whiteboards/ink";

const stroke = {
  id: "11111111-1111-4111-8111-111111111111",
  tool: "pen",
  color: "#ffffff",
  width: 9,
  points: [{ x: 960, y: 540, pressure: 0.5 }],
} as const;
const doc = { name: "보드", width: 1920, height: 1080, strokes: [stroke] };
describe("whiteboard document boundary", () => {
  it("maps actual letterboxed drawing bounds consistently in HD/UHD", () => {
    const rect = { left: 100, top: 50, width: 960, height: 540 };
    expect(boardPoint(580, 320, rect, 1920, 1080)).toEqual({
      x: 960,
      y: 540,
      pressure: 0.5,
    });
    expect(boardPoint(580, 320, rect, 3840, 2160)).toEqual({
      x: 1920,
      y: 1080,
      pressure: 0.5,
    });
    expect(boardPoint(-1, 900, rect, 1920, 1080)).toEqual({
      x: 0,
      y: 1080,
      pressure: 0.5,
    });
  });
  it("validates resolution, pressure, color and bounds", () => {
    expect(whiteboardContentSchema.safeParse(doc).success).toBe(true);
    for (const value of [
      { ...doc, height: 2160 },
      { ...doc, strokes: [{ ...stroke, color: "url(x)" }] },
      {
        ...doc,
        strokes: [{ ...stroke, points: [{ x: 1921, y: 0, pressure: 0.5 }] }],
      },
      {
        ...doc,
        strokes: [{ ...stroke, points: [{ x: 0, y: 0, pressure: 2 }] }],
      },
    ])
      expect(whiteboardContentSchema.safeParse(value).success).toBe(false);
  });
  it("rejects duplicate IDs and excessive point budgets", () => {
    expect(
      whiteboardContentSchema.safeParse({ ...doc, strokes: [stroke, stroke] })
        .success,
    ).toBe(false);
    expect(
      whiteboardContentSchema.safeParse({
        ...doc,
        strokes: Array.from({ length: 6 }, () => ({
          ...stroke,
          id: crypto.randomUUID(),
          points: Array.from({ length: 4000 }, () => stroke.points[0]),
        })),
      }).success,
    ).toBe(false);
  });
});
