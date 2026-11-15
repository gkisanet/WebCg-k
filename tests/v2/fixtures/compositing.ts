import type { SceneLeaf } from "@webcg/contracts";
import { group } from "./nested";
import { fixture } from "./scene";

export function rect(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  fill: string,
  extra: Partial<Extract<SceneLeaf, { type: "rect" }>> = {},
): Extract<SceneLeaf, { type: "rect" }> {
  return {
    type: "rect",
    layoutItem: null,
    id,
    x,
    y,
    width,
    height,
    fill,
    rotationDeg: 0,
    origin: { x: 0, y: 0 },
    clip: null,
    opacity: 1,
    blendMode: "normal",
    mask: null,
    effects: [],
    ...extra,
  };
}
export function compositeFixture() {
  const input = fixture();
  input.document.id = "compositing-fixture";
  input.document.width = 640;
  input.document.height = 360;
  input.document.background = "#00000000";
  input.document.fonts = [];
  input.document.assets = [];
  input.document.fields = [];
  input.data.values = {};
  input.output = { width: 640, height: 360, imageQuality: "strict" };
  input.document.elements = [
    group(
      "half",
      [
        rect("red", 0, 0, 100, 80, "#ff0000"),
        rect("blue", 50, 0, 100, 80, "#0000ff"),
      ],
      { x: 20, y: 20, width: 10, height: 10, opacity: 0.5 },
    ),
    group(
      "outer-quarter",
      [
        group(
          "inner-half",
          [
            rect("nested-red", 0, 0, 100, 80, "#ff0000"),
            rect("nested-blue", 50, 0, 100, 80, "#0000ff"),
          ],
          { opacity: 0.5 },
        ),
      ],
      { x: 220, y: 20, opacity: 0.5 },
    ),
    rect("last-sibling", 450, 20, 80, 80, "#00ff00"),
    rect("backdrop", 20, 150, 600, 160, "#cc6633"),
    rect("root-multiply", 30, 160, 80, 60, "#8040ff", {
      blendMode: "multiply",
    }),
    rect("root-screen", 130, 160, 80, 60, "#8040ff", { blendMode: "screen" }),
    group(
      "isolated-multiply",
      [
        rect("first-multiply", 0, 0, 80, 60, "#8040ff", {
          blendMode: "multiply",
        }),
      ],
      { x: 230, y: 160 },
    ),
    group("outside-blend", [rect("group-color", 0, 0, 80, 60, "#8040ff")], {
      x: 330,
      y: 160,
      blendMode: "multiply",
    }),
    group(
      "inner-backdrop",
      [
        rect("inside-bg", 0, 0, 80, 60, "#cc6633"),
        rect("inside-screen", 0, 0, 80, 60, "#8040ff", { blendMode: "screen" }),
      ],
      { x: 430, y: 160 },
    ),
  ];
  return input;
}
