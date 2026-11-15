import {
  type AxisSize,
  LAYOUT_RUNTIME_VERSION,
  type LayoutDocument,
  type LayoutElement,
  type LayoutGroup,
  type LayoutText,
  layoutDocumentSchema,
  parseLayoutDocument,
} from "@webcg/contracts";
import { LayoutError, solveLayout } from "@webcg/scene";
import { describe, expect, it, vi } from "vitest";
import {
  RUNTIME_VERSION as PREVIOUS_RUNTIME_VERSION,
  parseRenderInput,
} from "../../packages/contracts/src/scene-v3";
import { fixture, legacyFixture } from "./fixtures/scene";

const axis = (
  mode: AxisSize["mode"] = "fixed",
  min = 1,
  max = 1_000_000,
): AxisSize => ({ mode, min, max });
function text(
  id: string,
  value: string,
  width = axis("hug"),
  height = axis("hug"),
): LayoutText {
  const sample = parseLayoutDocument(fixture().document)
    .elements[1] as LayoutText;
  return {
    ...sample,
    id,
    x: 0,
    y: 0,
    width: 200,
    height: 40,
    fontSize: 20,
    lineHeight: 20,
    letterSpacing: 0,
    verticalAlign: "top",
    text: value,
    fieldId: null,
    wrap: "none",
    layoutText: { overflow: "error", maxLines: 1000 },
    layoutItem: { width, height },
  };
}
function rect(id: string, width = 100, height = 40): LayoutElement {
  const sample = parseLayoutDocument(fixture().document)
    .elements[0] as LayoutElement;
  return {
    ...sample,
    id,
    x: 0,
    y: 0,
    width,
    height,
    layoutItem: { width: axis(), height: axis() },
  };
}
function group(
  id: string,
  children: LayoutElement[],
  width = 900,
  height = 200,
): LayoutGroup {
  const { fill: _fill, ...base } = rect(id, width, height) as Extract<
    LayoutElement,
    { type: "rect" }
  >;
  return {
    ...base,
    type: "group",
    layoutItem: null,
    layout: {
      direction: "row",
      gap: 16,
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      align: "start",
    },
    background: null,
    children,
  };
}
function document(...elements: LayoutElement[]): LayoutDocument {
  return { ...parseLayoutDocument(fixture().document), elements };
}
// Deliberately independent 10-unit graphemes. This is arithmetic evidence,
// not a claim about actual font metrics (the Runtime integration is 05-b).
const measure = (_node: LayoutText, value: string) =>
  Array.from(
    new Intl.Segmenter("ko", { granularity: "grapheme" }).segment(value),
  ).length * 10;
function solve(root: LayoutGroup) {
  return solveLayout(document(root), measure);
}
function boxes(result: ReturnType<typeof solve>) {
  return result.receipts.slice(1).map((receipt) => receipt.resolved);
}
function diagnostic(run: () => unknown) {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(LayoutError);
    return (error as LayoutError).diagnostics;
  }
  throw new Error("Expected layout failure");
}

describe("schema 4 layout boundary", () => {
  it.each([1, 2, 3])(
    "upgrades schema %s without changing free geometry or clipping",
    (version) => {
      const v3 = parseRenderInput({
        ...legacyFixture(),
        runtimeVersion: PREVIOUS_RUNTIME_VERSION,
      }).document;
      const raw =
        version === 1
          ? legacyFixture().document
          : version === 3
            ? v3
            : {
                ...legacyFixture().document,
                schemaVersion: 2,
                elements: legacyFixture().document.elements.map((node) => ({
                  ...node,
                  rotationDeg: 0,
                  origin: { x: 0, y: 0 },
                  clip: null,
                })),
              };
      const upgraded = parseLayoutDocument(raw);
      expect(upgraded.schemaVersion).toBe(5);
      expect(parseLayoutDocument(upgraded)).toEqual(upgraded);
      expect(
        upgraded.elements.map(({ x, y, width, height, clip, layoutItem }) => ({
          x,
          y,
          width,
          height,
          clip,
          layoutItem,
        })),
      ).toEqual(
        v3.elements.map(({ x, y, width, height, clip }) => ({
          x,
          y,
          width,
          height,
          clip,
          layoutItem: null,
        })),
      );
      const result = solveLayout(upgraded, () => {
        throw new Error("Free text must keep clipping");
      });
      expect(result.tree).toEqual(upgraded.elements);
    },
  );
  it("keeps the current schema and runtime out of the old Runtime", () => {
    const input = parseRenderInput({
      ...legacyFixture(),
      runtimeVersion: PREVIOUS_RUNTIME_VERSION,
    });
    expect(() =>
      parseRenderInput({
        ...input,
        document: parseLayoutDocument(input.document),
      }),
    ).toThrow();
    expect(() =>
      parseRenderInput({ ...input, runtimeVersion: LAYOUT_RUNTIME_VERSION }),
    ).toThrow();
    expect(() =>
      parseRenderInput({
        ...input,
        runtimeVersion: LAYOUT_RUNTIME_VERSION,
        document: parseLayoutDocument(input.document),
      }),
    ).toThrow();
  });
  it.each([
    (root: LayoutGroup) => {
      root.layoutItem = { width: axis(), height: axis() };
    },
    (root: LayoutGroup) => {
      root.layout = null;
    },
    (root: LayoutGroup) => {
      (root.children[0] as LayoutText).x = 1;
    },
    (root: LayoutGroup) => {
      (root.children[0] as LayoutText).y = 1;
    },
    (root: LayoutGroup) => {
      (root.children[0] as LayoutText).rotationDeg = 1;
    },
    (root: LayoutGroup) => {
      (root.children[0] as LayoutText).layoutText = null;
    },
    (root: LayoutGroup) => {
      Object.assign(root.layout ?? {}, { gap: -1 });
    },
    (root: LayoutGroup) => {
      Object.assign(root.layout ?? {}, { direction: "grid" });
    },
    (root: LayoutGroup) => {
      Object.assign(root.layout ?? {}, { wrap: true });
    },
    (root: LayoutGroup) => {
      Object.assign(root.layout?.padding ?? {}, { left: Infinity });
    },
    (root: LayoutGroup) => {
      Object.assign(root.layout?.padding ?? {}, { right: 1_000_001 });
    },
    (root: LayoutGroup) => {
      (root.children[0] as LayoutText).layoutItem = {
        width: axis("hug", 100, 99),
        height: axis(),
      };
    },
    (root: LayoutGroup) => {
      (root.children[0] as LayoutText).layoutItem = {
        width: axis("fixed", 201),
        height: axis(),
      };
    },
    (root: LayoutGroup) => {
      Object.assign((root.children[0] as LayoutText).layoutText ?? {}, {
        maxLines: 0,
      });
    },
    (root: LayoutGroup) => {
      Object.assign((root.children[0] as LayoutText).layoutText ?? {}, {
        maxLines: 1001,
      });
    },
    (root: LayoutGroup) => {
      Object.assign((root.children[0] as LayoutText).layoutText ?? {}, {
        overflow: "ellipsis",
      });
    },
    (root: LayoutGroup) => {
      Object.assign(root.children[0] ?? {}, { background: "#ffffff" });
    },
    (root: LayoutGroup) => {
      Object.assign(root, { background: "red" });
    },
    (root: LayoutGroup) => {
      Object.assign(root, { layout: undefined });
    },
  ])("rejects unsupported values and flow combinations %#", (mutate) => {
    const root = group("row", [text("name", "이름")]);
    mutate(root);
    expect(layoutDocumentSchema.safeParse(document(root)).success).toBe(false);
  });
  it("rejects hug on rect/image and non-fixed free groups", () => {
    const image = parseLayoutDocument(fixture().document)
      .elements[3] as LayoutElement;
    for (const node of [
      rect("rect"),
      { ...image, x: 0, y: 0 },
      { ...group("free", []), layout: null },
    ]) {
      for (const mode of node.type === "group"
        ? (["hug", "fill"] as const)
        : (["hug"] as const)) {
        node.layoutItem = { width: axis(mode), height: axis() };
        expect(
          layoutDocumentSchema.safeParse(document(group("row", [node])))
            .success,
        ).toBe(false);
      }
    }
  });
  it("preserves references, duplicate-ID checks and strict unknown keys", () => {
    const doc = document(group("row", [text("name", "이름")]));
    expect(layoutDocumentSchema.safeParse({ ...doc, fonts: [] }).success).toBe(
      false,
    );
    const duplicate = group("row", [text("same", "A"), text("same", "B")]);
    expect(layoutDocumentSchema.safeParse(document(duplicate)).success).toBe(
      false,
    );
    expect(
      layoutDocumentSchema.safeParse({ ...doc, rogue: true }).success,
    ).toBe(false);
  });
  it("rejects excessive depth/count and in-memory cycles before recursive parsing", () => {
    expect(
      layoutDocumentSchema.safeParse(
        document(
          ...Array.from({ length: 1001 }, (_, i) => ({
            ...rect(`r${i}`),
            layoutItem: null,
          })),
        ),
      ).success,
    ).toBe(false);
    let root = group("leaf", []);
    for (let i = 0; i < 16; i++) root = group(`g${i}`, [root]);
    expect(layoutDocumentSchema.safeParse(document(root)).success).toBe(false);
    const cycle = group("cycle", []);
    cycle.children.push(cycle);
    expect(layoutDocumentSchema.safeParse(document(cycle)).success).toBe(false);
  });
});

describe("pure automatic layout", () => {
  it("matches an independent monotone-search allocation oracle across mixed bounds", () => {
    for (let sample = 0; sample < 60; sample++) {
      const policies = Array.from({ length: 7 }, (_, i) => {
        const min = 1 + ((sample * 19 + i * 37) % 200);
        return axis("fill", min, min + ((sample * 31 + i * 43) % 250));
      });
      const minimum = policies.reduce((sum, p) => sum + p.min, 0);
      const available = minimum + sample * 17;
      const expectedTotal = Math.min(
        available,
        policies.reduce((sum, p) => sum + p.max, 0),
      );
      let low = 0;
      let high = 1_000_000;
      for (let iteration = 0; iteration < 80; iteration++) {
        const middle = (low + high) / 2;
        const sum = policies.reduce(
          (total, p) => total + Math.max(p.min, Math.min(p.max, middle)),
          0,
        );
        if (sum < expectedTotal) low = middle;
        else high = middle;
      }
      const root = group(
        "row",
        policies.map((policy, i) => text(`n${i}`, "", policy)),
        available,
      );
      if (root.layout) root.layout.gap = 0;
      const result = solve(root);
      for (const [index, actual] of boxes(result).entries()) {
        const p = policies[index] as AxisSize;
        expect(
          Math.abs(actual.width - Math.max(p.min, Math.min(p.max, high))),
        ).toBeLessThan(1e-8);
      }
      expect(result.stats.fillRounds).toBeLessThanOrEqual(8);
    }
  });
  it("keeps excluded text clipping and fixed free groups outside intrinsic measurement", () => {
    const label = text("excluded", "long".repeat(100));
    label.layoutItem = null;
    label.layoutText = null;
    label.x = 37;
    const free = group("free", [label], 60, 40);
    free.layout = null;
    free.layoutItem = { width: axis(), height: axis() };
    const result = solveLayout(document(group("row", [free])), () => {
      throw new Error("Excluded text is clipped by drawing");
    });
    expect(result.receipts[2]?.resolved.x).toBe(37);
    expect(result.receipts[2]?.lines).toBeNull();
  });
  it("distributes the column main axis and fills its cross axis", () => {
    const a = text("a", "A", axis("fill"), axis("fill", 20, 40));
    const b = text("b", "B", axis("fill"), axis("fill", 20, 200));
    const root = group("column", [a, b], 80, 200);
    if (root.layout)
      Object.assign(root.layout, { direction: "column", gap: 8 });
    expect(boxes(solve(root))).toEqual([
      { x: 0, y: 0, width: 80, height: 40 },
      { x: 0, y: 48, width: 80, height: 152 },
    ]);
  });
  it.each([
    [20, 16, 216, 684],
    [36, 16, 376, 524],
    [20, 0, 200, 700],
  ])("solves independent name/title arithmetic %#", (count, gap, x, width) => {
    const root = group("row", [
      text("name", "N".repeat(count), axis("hug", 1, 360)),
      text("title", "직책", axis("fill", 360)),
    ]);
    if (root.layout) root.layout.gap = gap;
    expect(boxes(solve(root))).toEqual([
      { x: 0, y: 0, width: count * 10, height: 20 },
      { x, y: 0, width, height: 20 },
    ]);
  });
  it("reports the independent 36-unit shortage at the group path", () => {
    const errors = diagnostic(() =>
      solve(
        group(
          "row",
          [
            text("name", "N".repeat(36)),
            text("title", "직책", axis("fill", 360)),
          ],
          700,
        ),
      ),
    );
    expect(errors[0]).toMatchObject({
      code: "layout_overflow",
      nodeId: "row",
      path: ["elements", 0, "width"],
      required: 736,
      available: 700,
      unit: "width",
    });
  });
  it.each([
    [100, 200, 100, 500, 200, 380],
    [450, 800, 1, 100, 480, 100],
    [450, 800, 1, 200, 450, 130],
    [1, 100, 1, 200, 100, 200],
  ])(
    "water-fills min/max and leaves max-bound surplus at the end %#",
    (min1, max1, min2, max2, a, b) => {
      const root = group(
        "row",
        [
          text("a", "", axis("fill", min1, max1)),
          text("b", "", axis("fill", min2, max2)),
        ],
        600,
      );
      if (root.layout) root.layout.gap = 20;
      const result = solve(root);
      expect(boxes(result).map((box) => [box.x, box.width])).toEqual([
        [0, a],
        [a + 20, b],
      ]);
      expect(result.stats.fillRounds).toBeLessThanOrEqual(3);
    },
  );
  it("solves column positions and preserves fractional equal shares", () => {
    const column = group("column", [rect("a", 100, 40), rect("b", 100, 60)]);
    if (column.layout)
      Object.assign(column.layout, { direction: "column", gap: 8 });
    expect(boxes(solve(column)).map((box) => [box.y, box.height])).toEqual([
      [0, 40],
      [48, 60],
    ]);
    const row = group(
      "row",
      [
        text("a", "", axis("fill")),
        text("b", "", axis("fill")),
        text("c", "", axis("fill")),
      ],
      100,
    );
    if (row.layout) row.layout.gap = 0;
    const result = boxes(solve(row));
    expect(result.map((box) => box.width)).toEqual([100 / 3, 100 / 3, 100 / 3]);
    expect(result[2]?.x).toBe(200 / 3);
  });
  it.each(["start", "center", "end", "stretch"] as const)(
    "applies padding and cross alignment %s",
    (align) => {
      const root = group(
        "row",
        [rect("a", 100, 40), text("b", "", axis("fill"), axis("fill", 1, 80))],
        400,
        120,
      );
      if (root.layout)
        Object.assign(root.layout, {
          align,
          padding: { left: 7.5, right: 12.5, top: 10, bottom: 10 },
        });
      const [a, b] = boxes(solve(root));
      expect(a).toEqual({
        x: 7.5,
        y: align === "center" ? 40 : align === "end" ? 70 : 10,
        width: 100,
        height: 40,
      });
      expect(b).toEqual({
        x: 123.5,
        y: align === "center" ? 20 : align === "end" ? 30 : 10,
        width: 264,
        height: 80,
      });
    },
  );
  it("hugs nested content/background, excludes decoration and does not mutate authored boxes", () => {
    const decoration = {
      ...rect("decoration", 5000, 5000),
      x: -200,
      y: 30,
      layoutItem: null,
    };
    const card = group("card", [text("name", "이름"), decoration]);
    card.layoutItem = { width: axis("hug"), height: axis("hug") };
    card.background = "#334455ff";
    if (card.layout)
      card.layout.padding = { top: 2, right: 5, bottom: 3, left: 5 };
    const root = group("row", [card]);
    const before = JSON.stringify(root);
    const result = solve(root);
    expect(JSON.stringify(root)).toBe(before);
    expect(result.receipts.find((r) => r.nodeId === "card")).toMatchObject({
      authored: { width: 900, height: 200 },
      resolved: { width: 30, height: 25 },
    });
    expect(
      result.receipts.find((r) => r.nodeId === "decoration")?.resolved,
    ).toEqual({ x: -200, y: 30, width: 5000, height: 5000 });
    expect((result.tree[0] as LayoutGroup).children[0]).toMatchObject({
      background: "#334455ff",
    });
  });
  it("clamps empty groups and preserves rotated free roots and absolute clips", () => {
    const empty = group("empty", []);
    empty.layoutItem = { width: axis("hug", 7), height: axis("hug", 9) };
    empty.clip = { type: "rect", x: 0, y: 0, width: 100, height: 100 };
    const root = group("row", [empty]);
    root.rotationDeg = 30;
    const result = solve(root);
    expect(boxes(result)[0]).toEqual({ x: 0, y: 0, width: 7, height: 9 });
    expect((result.tree[0] as LayoutGroup).children[0]?.clip).toEqual(
      empty.clip,
    );
    expect(result.tree[0]?.rotationDeg).toBe(30);
  });
  it("shares grapheme/newline semantics and resolves bound data without changing text", () => {
    const label = text("name", "original", axis("hug", 1, 20));
    label.wrap = "grapheme";
    label.fieldId = "subtitle";
    const result = solveLayout(
      document(group("row", [label])),
      measure,
      new Map([["name", "가A👩‍💻\r\n\r끝\n"]]),
    );
    const receipt = result.receipts[1];
    expect(receipt?.lines?.map((line) => line.text)).toEqual([
      "가A",
      "👩‍💻",
      "",
      "끝",
      "",
    ]);
    expect(receipt?.resolved).toMatchObject({ width: 20, height: 100 });
    expect((result.tree[0] as LayoutGroup).children[0]).toMatchObject({
      text: "original",
    });
    expect(diagnostic(() => solve(group("row", [label])))[0]?.code).toBe(
      "layout_measurement",
    );
  });
  it.each(["width", "height", "lines"] as const)(
    "rejects text %s overflow after max clamping",
    (kind) => {
      const label = text(
        "name",
        "ABCDE",
        axis("hug", 1, 20),
        axis("hug", 1, kind === "height" ? 40 : 200),
      );
      if (kind !== "width") label.wrap = "grapheme";
      if (kind === "lines")
        label.layoutText = { overflow: "error", maxLines: 2 };
      expect(diagnostic(() => solve(group("row", [label])))[0]).toMatchObject({
        code: "layout_overflow",
        nodeId: "name",
        unit: kind,
      });
    },
  );
  it("rejects cross-axis overflow, undersized padding and clamped group content", () => {
    expect(
      diagnostic(() => solve(group("row", [rect("a", 100, 201)])))[0]?.unit,
    ).toBe("height");
    const root = group("row", []);
    if (root.layout) root.layout.padding.top = 201;
    expect(diagnostic(() => solve(root))[0]?.code).toBe("layout_overflow");
    const nested = group("nested", [rect("a", 101, 40)]);
    nested.layoutItem = { width: axis("hug", 1, 100), height: axis("hug") };
    expect(diagnostic(() => solve(group("row", [nested])))[0]).toMatchObject({
      nodeId: "nested",
      required: 101,
      available: 100,
    });
  });
  it.each(["width", "height"] as const)(
    "rejects nested hug/fill cycles on %s before measuring",
    (axisName) => {
      const label = text("label", "A");
      label.layoutItem = { width: axis(), height: axis() };
      label.layoutItem[axisName] = axis("fill");
      const nested = group("nested", [label]);
      nested.layoutItem = { width: axis(), height: axis() };
      nested.layoutItem[axisName] = axis("hug");
      const measurement = vi.fn(measure);
      const errors = diagnostic(() =>
        solveLayout(document(group("root", [nested])), measurement),
      );
      expect(
        errors.some(
          (error) =>
            error.nodeId === "nested" && error.path.at(-1) === axisName,
        ),
      ).toBe(true);
      expect(errors.every((error) => error.code === "layout_cycle")).toBe(true);
      expect(measurement).not.toHaveBeenCalled();
    },
  );
  it.each([NaN, Infinity, -1])("rejects invalid measured width %s", (width) => {
    expect(
      diagnostic(() =>
        solveLayout(document(group("row", [text("name", "N")])), () => width),
      )[0]?.code,
    ).toBe("layout_measurement");
  });
  it("uses 1e-8 comparison tolerance without rounding coordinates", () => {
    const child = rect("a", 100 + 5e-9);
    expect(boxes(solve(group("row", [child], 100)))[0]?.width).toBe(100 + 5e-9);
    child.width = 100 + 2e-8;
    expect(diagnostic(() => solve(group("row", [child], 100)))[0]?.code).toBe(
      "layout_overflow",
    );
  });
  it("bounds DAG visits and redistribution at 1000 nodes and depth 16", () => {
    const children = Array.from({ length: 999 }, (_, i) => {
      const node = rect(`r${i}`, 1, 1);
      node.layoutItem = {
        width: axis("fill", 1, i % 2 ? 2 : 20),
        height: axis(),
      };
      return node;
    });
    const root = group("root", children, 9990);
    if (root.layout) root.layout.gap = 0;
    const { stats } = solve(root);
    expect(stats.nodes).toBe(1000);
    expect(stats.tasks).toBeLessThanOrEqual(5 * stats.nodes);
    expect(stats.evaluatedTasks).toBe(stats.tasks);
    expect(stats.visitedEdges).toBe(stats.edges);
    expect(stats.fillRounds).toBeLessThanOrEqual(stats.fillRoundLimit);
    let deep = group("g0", []);
    for (let i = 1; i < 16; i++) {
      deep.layoutItem = { width: axis("hug"), height: axis("hug") };
      deep = group(`g${i}`, [deep]);
    }
    expect(solve(deep).stats.nodes).toBe(16);
  });
});
