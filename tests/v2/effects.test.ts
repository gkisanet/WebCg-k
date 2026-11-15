import {
  effectBounds,
  featherAlpha,
  gaussianPlane,
  hitTest,
  IDENTITY,
  planCompositing,
  sceneGeometry,
} from "@webcg/scene";
import { expect, it } from "vitest";
import { compositeFixture, rect } from "./fixtures/compositing";
import { group } from "./fixtures/nested";

it("expands finite blur/shadow bounds in ordered local units, including zero and disabled effects", () => {
  const box = { x: 0, y: 0, width: 100, height: 80 };
  const blurred = effectBounds(box, {
    id: "blur",
    type: "blur",
    enabled: true,
    sigma: 5,
  });
  expect(blurred).toEqual({ x: -20, y: -20, width: 140, height: 120 });
  expect(
    effectBounds(box, {
      id: "shadow",
      type: "dropShadow",
      enabled: true,
      sigma: 0,
      offsetX: 10,
      offsetY: 0,
      color: "#000000",
    }),
  ).toEqual({ x: 0, y: 0, width: 110, height: 80 });
  expect(
    effectBounds(blurred, {
      id: "shadow",
      type: "dropShadow",
      enabled: true,
      sigma: 2,
      offsetX: -30,
      offsetY: 10,
      color: "#000000",
    }),
  ).toEqual({ x: -58, y: -20, width: 178, height: 138 });
  expect(
    effectBounds(box, { id: "zero", type: "blur", enabled: true, sigma: 0 }),
  ).toEqual(box);
  expect(
    effectBounds(box, { id: "off", type: "blur", enabled: false, sigma: 64 }),
  ).toEqual(box);
});

it("uses linear inward feather distance from all four edges without changing geometry", () => {
  const mask = {
    type: "rect" as const,
    x: 0,
    y: 0,
    width: 100,
    height: 80,
    feather: 10,
  };
  for (const [x, y, expected] of [
    [5, 40, 0.5],
    [10, 40, 1],
    [-1, 40, 0],
    [95, 40, 0.5],
    [50, 5, 0.5],
    [50, 75, 0.5],
    [5, 5, 0.5],
    [0, 40, 0],
  ])
    expect(featherAlpha(mask, x ?? 0, y ?? 0)).toBe(expected);
  expect(featherAlpha({ ...mask, feather: 0 }, 0, 0)).toBe(1);
});

it("Gaussian approximation matches an independent half-plane CDF, symmetry and transparent exterior", () => {
  const width = 201,
    height = 1;
  for (const sigma of [0.5, 1, 4, 16]) {
    const a = new Float32Array(width),
      b = new Float32Array(width);
    for (let i = 0; i < 100; i++) a[i] = 1;
    gaussianPlane(a, b, width, height, sigma, 0);
    expect((a[99] ?? 0) + (a[100] ?? 0)).toBeCloseTo(1, 5);
    if (sigma >= 4) {
      expect(a[100 - sigma] ?? 0).toBeCloseTo(0.8413, 1);
      expect(a[100 + sigma - 1] ?? 0).toBeCloseTo(0.1587, 1);
    }
    expect(a[100] ?? 0).toBeGreaterThan(0);
    expect(a[0] ?? 0).toBeLessThan(1);
  }
});

it("separable Gaussian preserves impulse mass, supports anisotropic backing and exact zero", () => {
  const a = new Float32Array(101 * 101),
    b = new Float32Array(a.length);
  a[50 * 101 + 50] = 1;
  const original = a.slice();
  gaussianPlane(a, b, 101, 101, 0, 0);
  expect(a).toEqual(original);
  gaussianPlane(a, b, 101, 101, 4, 8);
  expect(a.reduce((x, y) => x + y, 0)).toBeCloseTo(1, 5);
  expect(a[50 * 101 + 54]).toBeCloseTo(a[50 * 101 + 46] ?? 0, 6);
  expect(a[54 * 101 + 50] ?? 0).toBeGreaterThan(a[50 * 101 + 54] ?? 0);
});

it("plans post-mask/filter ink before own clip and includes typed convolution memory in peak", () => {
  const input = compositeFixture();
  input.document.elements = [
    rect("filtered", 0, 0, 100, 80, "#fff", {
      mask: { type: "rect", x: 10, y: 10, width: 80, height: 60, feather: 0 },
      effects: [{ id: "blur", type: "blur", enabled: true, sigma: 5 }],
      clip: { type: "rect", x: 0, y: 0, width: 100, height: 80 },
    }),
  ];
  const plan = planCompositing(
    input.document,
    { width: 640, height: 360 },
    IDENTITY,
  );
  expect(plan.nodes.get("filtered")).toMatchObject({
    effectStages: [
      { id: "blur", bounds: { x: -10, y: -10, width: 120, height: 100 } },
    ],
    outputBounds: { x: 0, y: 0, width: 100, height: 80 },
    buffer: { x: -11, y: -11, width: 122, height: 102 },
  });
  expect(plan.peakPixels).toBe(640 * 360 + 5 * 122 * 102);
});

it("child clip remains effect input while parent blur expands it; masks affect hit bounds, effects do not", () => {
  const input = compositeFixture();
  input.document.elements = [
    group(
      "parent",
      [
        rect("child", 0, 0, 100, 80, "#fff", {
          clip: { type: "rect", x: 0, y: 0, width: 50, height: 80 },
        }),
      ],
      {
        mask: { type: "rect", x: 0, y: 0, width: 100, height: 80, feather: 10 },
        effects: [{ id: "blur", type: "blur", enabled: true, sigma: 5 }],
      },
    ),
  ];
  const plan = planCompositing(
    input.document,
    { width: 640, height: 360 },
    IDENTITY,
  );
  expect(plan.nodes.get("parent")?.effectStages[0]?.bounds).toEqual({
    x: -20,
    y: -20,
    width: 90,
    height: 120,
  });
  const geometry = sceneGeometry(input.document);
  expect(hitTest({ x: 5, y: 5 }, geometry)).toBe("child");
  expect(hitTest({ x: 55, y: 5 }, geometry)).toBe(null);
});

it("extreme positive sigma stays finite and does not erase a pixel", () => {
  const a = new Float32Array([0, 1, 0]),
    b = new Float32Array(3);
  gaussianPlane(a, b, 3, 1, Number.MIN_VALUE, 0);
  expect([...a]).toEqual([0, 1, 0]);
});
it("a group's own rotation does not inflate its local filter bounds", () => {
  const input = compositeFixture();
  input.document.elements = [
    group("rotated", [rect("child", 0, 0, 100, 80, "#fff")], {
      rotationDeg: 45,
      effects: [{ id: "blur", type: "blur", enabled: true, sigma: 5 }],
    }),
  ];
  const plan = planCompositing(
    input.document,
    { width: 640, height: 360 },
    IDENTITY,
  );
  expect(plan.nodes.get("rotated")?.effectStages[0]?.bounds).toEqual({
    x: -20,
    y: -20,
    width: 140,
    height: 120,
  });
});
