import { compositeFixture, rect } from "./compositing";
import { group } from "./nested";
export function effectsFixture() {
  const input = compositeFixture();
  input.document.id = "static-effects-fixture";
  input.document.assets = [{ id: "mask", revision: 1, url: "/alpha-mask.png" }];
  input.document.elements = [
    group(
      "feather",
      [
        rect("red", 0, 0, 50, 80, "#ff0000"),
        rect("green", 50, 0, 50, 80, "#00ff00"),
      ],
      {
        x: 20.5,
        y: 20.5,
        width: 100,
        height: 80,
        mask: { type: "rect", x: 0, y: 0, width: 100, height: 80, feather: 10 },
      },
    ),
    rect("alpha", 160, 20, 100, 80, "#ff000080", {
      mask: {
        type: "alpha-image",
        x: 0,
        y: 0,
        width: 100,
        height: 80,
        source: { type: "asset", asset: { id: "mask", revision: 1 } },
      },
    }),
    rect("blur", 300, 20, 100, 80, "#0000ff", {
      effects: [{ id: "blur-1", type: "blur", enabled: true, sigma: 4 }],
    }),
    rect("shadow", 450, 20, 80, 80, "#ffffff", {
      effects: [
        {
          id: "shadow-1",
          type: "dropShadow",
          enabled: true,
          sigma: 0,
          offsetX: 10,
          offsetY: 0,
          color: "#ff0000",
        },
      ],
    }),
    rect("ordered", 20, 160, 40, 40, "#ffffff", {
      effects: [
        {
          id: "first",
          type: "dropShadow",
          enabled: true,
          sigma: 0,
          offsetX: 50,
          offsetY: 0,
          color: "#ff0000",
        },
        {
          id: "second",
          type: "dropShadow",
          enabled: true,
          sigma: 0,
          offsetX: 50,
          offsetY: 0,
          color: "#0000ff",
        },
      ],
    }),
  ];
  return input;
}
