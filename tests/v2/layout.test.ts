import { imagePlacement, layoutText } from "@webcg/scene";
import { expect, it } from "vitest";
import { fixture } from "./fixtures/scene";

it("preserves newlines and graphemes while reporting clipping and vertical alignment", () => {
  const element = fixture().document.elements.find((el) => el.type === "text");
  if (element?.type !== "text") throw new Error("text fixture missing");
  const layout = layoutText(
    {
      ...element,
      x: 0,
      y: 0,
      width: 30,
      height: 100,
      lineHeight: 20,
      align: "right",
      verticalAlign: "bottom",
    },
    "가나다라\nAB",
    (text) => Array.from(text).length * 10,
  );
  expect(layout.lines).toEqual([
    { text: "가나다", x: 30, y: 50, width: 30 },
    { text: "라", x: 30, y: 70, width: 10 },
    { text: "AB", x: 30, y: 90, width: 20 },
  ]);
  expect(layout.overflow).toBe(false);
  expect(layoutText({ ...element, height: 1 }, "long", () => 10).overflow).toBe(
    true,
  );
});
it("contains, covers and stretches a non-square image using the same center", () => {
  expect(
    imagePlacement(
      { width: 600, height: 300 },
      { width: 300, height: 300 },
      "contain",
    ),
  ).toEqual({ x: 0, y: 75, width: 300, height: 150 });
  expect(
    imagePlacement(
      { width: 600, height: 300 },
      { width: 300, height: 300 },
      "cover",
    ),
  ).toEqual({ x: -150, y: 0, width: 600, height: 300 });
  expect(
    imagePlacement(
      { width: 600, height: 300 },
      { width: 300, height: 300 },
      "stretch",
    ),
  ).toEqual({ x: 0, y: 0, width: 300, height: 300 });
});
