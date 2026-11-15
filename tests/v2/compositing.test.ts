import { IDENTITY, planCompositing, RenderBuffers } from "@webcg/scene";
import { afterEach, expect, it, vi } from "vitest";
import { compositeFixture, rect } from "./fixtures/compositing";
import { group } from "./fixtures/nested";

afterEach(() => vi.unstubAllGlobals());

it("separates child ink from group selection box and gives integer padding at fractional camera/DPR", () => {
  const input = compositeFixture();
  input.document.elements = [
    group("small-box", [rect("overflow", 10, 20, 100, 50, "#fff")], {
      x: 30,
      y: 40,
      width: 1,
      height: 1,
      opacity: 0.5,
    }),
  ];
  const plan = planCompositing(
    input.document,
    { width: 640, height: 360 },
    [1.25, 0, 0, 1.25, 0.3, -0.4],
  );
  expect(plan.nodes.get("small-box")).toMatchObject({
    contentBounds: { x: 40, y: 60, width: 100, height: 50 },
    buffer: { x: 49, y: 73, width: 128, height: 66 },
  });
  expect(plan.peakPixels).toBe(640 * 360 + 128 * 66);
});

it("isolates immediate blending children, but preserves associative normal paths", () => {
  const input = compositeFixture();
  input.document.elements = [
    group("normal-wrapper", [
      group("blend-parent", [
        rect("blend", 0, 0, 20, 10, "#fff", { blendMode: "multiply" }),
      ]),
    ]),
  ];
  const plan = planCompositing(
    input.document,
    { width: 640, height: 360 },
    IDENTITY,
  );
  expect(plan.nodes.get("normal-wrapper")?.isolated).toBe(false);
  expect(plan.nodes.get("blend-parent")?.isolated).toBe(true);
  expect(plan.nodes.get("blend")?.isolated).toBe(true);
  expect(plan.peakPixels).toBe(640 * 360 + 2 * 22 * 12);
});

it("budgets concurrent ancestry and reuses sibling budget instead of summing all buffers", () => {
  const input = compositeFixture();
  input.document.elements = [
    group(
      "a",
      [group("b", [rect("r", 0, 0, 100, 50, "#fff")], { opacity: 0.5 })],
      { opacity: 0.5 },
    ),
    group("sibling", [rect("s", 0, 0, 100, 50, "#fff")], { opacity: 0.5 }),
  ];
  const plan = planCompositing(
    input.document,
    { width: 640, height: 360 },
    IDENTITY,
  );
  expect(plan.peakPixels).toBe(640 * 360 + 2 * 102 * 52);
});

it("plans rotated ink and keeps own content before final clip separate from output bounds", () => {
  const input = compositeFixture();
  input.document.elements = [
    group("rotated", [rect("child", 0, 0, 100, 40, "#fff")], {
      x: 200,
      y: 100,
      rotationDeg: 90,
      opacity: 0.5,
      clip: { type: "rect", x: 0, y: 0, width: 50, height: 20 },
    }),
  ];
  const plan = planCompositing(
    input.document,
    { width: 640, height: 360 },
    IDENTITY,
  );
  expect(plan.nodes.get("rotated")).toMatchObject({
    contentBounds: { x: 160, y: 100, width: 40, height: 100 },
    outputBounds: { x: 180, y: 100, width: 20, height: 50 },
    buffer: { x: 159, y: 99, width: 42, height: 102 },
  });
});

it("guards exact frame/side bounds and nested peak before allocation", () => {
  const input = compositeFixture();
  input.document.elements = [];
  expect(
    planCompositing(input.document, { width: 8192, height: 8192 }, IDENTITY)
      .peakPixels,
  ).toBe(67_108_864);
  expect(() =>
    planCompositing(input.document, { width: 8192, height: 8193 }, IDENTITY),
  ).toThrow("render_budget_exceeded");
  expect(() =>
    planCompositing(input.document, { width: 16385, height: 1 }, IDENTITY),
  ).toThrow("render_budget_exceeded");
  input.document.elements = [
    rect("wide", 0, 0, 16382, 1, "#fff", { opacity: 0.5 }),
  ];
  expect(
    planCompositing(
      input.document,
      { width: 1, height: 1 },
      IDENTITY,
    ).nodes.get("wide")?.buffer?.width,
  ).toBe(16384);
  const wide = input.document.elements[0];
  if (!wide) throw new Error("fixture missing");
  wide.width++;
  expect(() =>
    planCompositing(input.document, { width: 1, height: 1 }, IDENTITY),
  ).toThrow("document.elements.0");
  input.document.elements = [
    group("parent", [rect("big", 0, 0, 6000, 6000, "#fff", { opacity: 0.5 })], {
      opacity: 0.5,
    }),
  ];
  expect(() =>
    planCompositing(input.document, { width: 640, height: 360 }, IDENTITY),
  ).toThrow("동시 요구량");
});

it("releases each allocation on success/failure/dispose and refuses an unplanned live peak", () => {
  const canvases: { width: number; height: number }[] = [];
  const factory = vi.fn(() => {
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ isContextLost: () => false }),
    };
    canvases.push(canvas);
    return canvas;
  });
  vi.stubGlobal("document", { createElement: factory });
  const buffers = new RenderBuffers(200);
  const a = buffers.allocate({ width: 10, height: 10 }, "a");
  const b = buffers.allocate({ width: 10, height: 10 }, "b");
  expect(() => buffers.allocate({ width: 1, height: 1 }, "extra")).toThrow(
    "render_budget_exceeded",
  );
  expect(factory).toHaveBeenCalledTimes(2);
  buffers.release(b);
  buffers.release(b);
  expect(buffers.livePixels).toBe(100);
  buffers.release(a);
  buffers.dispose();
  expect(buffers.peakPixels).toBe(200);
  expect(buffers.livePixels).toBe(0);
  for (const canvas of canvases)
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
  factory.mockImplementationOnce(() => {
    throw new Error("allocation unavailable");
  });
  expect(() => buffers.allocate({ width: 10, height: 10 }, "broken")).toThrow(
    "100 pixels",
  );
  expect(buffers.livePixels).toBe(0);
});
