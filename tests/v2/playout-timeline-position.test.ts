import {
  createPlayoutSequence,
  type GraphicUsage,
  type HtmlCuesheetUsage,
  playoutLayoutSchema,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  adjacentTimelineStop,
  clampTimelineGu,
  nearestTimelineStop,
  previewTimelinePosition,
  timelineEnd,
  timelineGuAtPointer,
  timelineRuler,
  timelineStops,
} from "../../apps/studio/src/features/playout/timeline-position";

const usage = (id: string, parentId: string | null = null): GraphicUsage => ({
  schemaVersion: 1,
  id,
  workspaceId: "w",
  cuesheetId: "c",
  revision: 1,
  title: id,
  parentId,
  instance: {
    id: `instance-${id}`,
    revision: 1,
    definitionRef: { id: "graphic", revision: 1 },
    variantId: null,
    overrides: {},
  },
  data: { revision: 1, values: { title: id } },
});

const sequence = () => {
  let id = 0;
  return createPlayoutSequence(
    [
      usage("parent"),
      usage("child", "parent"),
      usage("next", "parent"),
      usage("independent"),
    ],
    playoutLayoutSchema.parse({}),
    () => `timeline-${++id}`,
  );
};

describe("personal GU playhead", () => {
  it("stops at every block end without inventing an internal stop for a plain 2 GU block", () => {
    const seq = sequence();
    const block = seq.blocks.at(-1);
    if (!block) throw new Error("fixture");
    seq.blocks = [block];
    block.startGu = 10;
    block.widthGu = 2;
    expect(timelineStops(seq)).toEqual([0, 10, 12]);
  });
  it("starts new projects with one empty GU and navigates only every track boundary and HTML step", () => {
    const seq = sequence();
    expect(Math.min(...seq.blocks.map((b) => b.startGu))).toBe(1);
    expect(previewTimelinePosition(seq, 0)).toEqual([]);
    const first = seq.blocks[0];
    if (!first) throw Error("fixture");
    seq.blocks = [first];
    first.startGu = 1;
    first.widthGu = 8;
    first.steps = [
      { id: "one", label: "첫" },
      { id: "two", label: "둘" },
    ];
    expect(timelineStops(seq)).toEqual([0, 1, 9]);
    first.usage = {
      schemaVersion: 1,
      kind: "html",
      workspaceId: "w",
      cuesheetId: "c",
      id: "html",
      revision: 1,
      title: "HTML",
      parentId: null,
      ref: { id: "html", revision: 1 },
      htmlInputs: {},
      htmlStep: "one",
    };
    first.stepBoundariesGu = [5];
    expect(timelineStops(seq)).toEqual([0, 1, 6, 9]);
    expect(adjacentTimelineStop(seq, 1, 1)).toBe(6);
    expect(adjacentTimelineStop(seq, 6, -1)).toBe(1);
    expect(nearestTimelineStop(seq, 3)).toBe(1);
    expect(nearestTimelineStop(seq, 5)).toBe(6);
    expect(adjacentTimelineStop(seq, 0, 1, 5)).toBe(9);
    expect(adjacentTimelineStop(seq, 9, 1)).toBe(9);
  });
  it.each([0.5, 1, 1.5, 2, 3])(
    "maps pointer coordinates at zoom %s including horizontal scrolling",
    (zoom) => {
      const scale = 50 * zoom;
      for (const contentLeft of [16, -400]) {
        expect(
          timelineGuAtPointer(
            contentLeft + 100 + 7 * scale,
            contentLeft,
            scale,
            20,
          ),
        ).toBe(7);
        expect(
          timelineGuAtPointer(
            contentLeft + 100 + 2.6 * scale,
            contentLeft,
            scale,
            20,
          ),
        ).toBe(3);
      }
    },
  );
  it("clamps off-grid coordinates and malformed numeric inputs", () => {
    expect(clampTimelineGu(-1, 20)).toBe(0);
    expect(clampTimelineGu(25, 20)).toBe(20);
    expect(clampTimelineGu(Number.NaN, 20)).toBe(0);
    expect(clampTimelineGu(Infinity, 20)).toBe(0);
    expect(timelineGuAtPointer(0, 50, 50, 20)).toBe(0);
  });
  it("previews overlapping parent/child layers, gaps and exclusive OUT boundaries without changing the sequence", () => {
    const seq = sequence();
    const before = structuredClone(seq);
    const child = seq.blocks.find((block) => block.usage.title === "child");
    if (!child) throw new Error("Missing fixture child");
    expect(
      previewTimelinePosition(seq, child.startGu).map(
        (block) => block.usage.title,
      ),
    ).toEqual(["parent", "child"]);
    expect(
      previewTimelinePosition(seq, child.startGu + child.widthGu).map(
        (block) => block.usage.title,
      ),
    ).toEqual(["parent"]);
    expect(previewTimelinePosition(seq, timelineEnd(seq))).toEqual([]);
    expect(seq).toEqual(before);
  });
  it("ignores non-HTML internal steps and removes duplicated block boundaries", () => {
    const seq = sequence();
    const first = seq.blocks[0];
    if (!first) throw new Error("Missing fixture block");
    first.steps = [
      { id: "one", label: "첫 단계" },
      { id: "two", label: "다음 단계" },
    ];
    const stops = timelineStops(seq);
    expect(stops).not.toContain(first.startGu + 2);
    expect(stops[0]).toBe(0);
    expect(stops).toEqual([...new Set(stops)].sort((a, b) => a - b));
  });
  it("resolves HTML step cells only in the preview and holds the last step through the remaining block width", () => {
    const seq = sequence();
    const first = seq.blocks[0];
    if (!first) throw new Error("Missing fixture block");
    first.usage = {
      schemaVersion: 1,
      kind: "html",
      id: "html",
      workspaceId: "w",
      cuesheetId: "c",
      revision: 1,
      title: "단계",
      parentId: null,
      ref: { id: "html", revision: 1 },
      htmlInputs: {},
      htmlStep: "one",
    } satisfies HtmlCuesheetUsage;
    first.steps = [
      { id: "one", label: "첫 단계" },
      { id: "two", label: "다음 단계" },
    ];
    first.widthGu = 5;
    const before = structuredClone(seq);
    for (const [gu, step] of [
      [0, "one"],
      [1, "one"],
      [2, "two"],
      [4, "two"],
    ] as const) {
      const block = previewTimelinePosition(seq, first.startGu + gu).find(
        (block) => block.id === first.id,
      );
      expect(block?.usage).toMatchObject({ htmlStep: step });
    }
    expect(seq).toEqual(before);
  });
  it("keeps markers/ranges in the visible extent and stays within the GU contract limit", () => {
    const seq = sequence();
    seq.markers = [
      { id: "marker", label: "멀리", note: "", color: "#112233", gu: 300 },
    ];
    expect(timelineEnd(seq)).toBe(302);
    seq.range = { inGu: 0, outGu: 100_000 };
    expect(timelineEnd(seq)).toBe(100_000);
  });
});

describe("viewport ruler extent", () => {
  it("fills the viewport past 20 at each zoom without changing saved blocks", () => {
    const seq = sequence(),
      before = structuredClone(seq);
    for (const scale of [25, 50, 100]) {
      const end = timelineEnd(seq, (1920 - 100) / scale);
      expect(end * scale + 100).toBeGreaterThanOrEqual(1920);
      const ruler = timelineRuler(end, 1920, 0, scale);
      expect(ruler.positions.at(-1)).toBeGreaterThanOrEqual(
        Math.floor((1920 - 100) / scale / ruler.step) * ruler.step,
      );
    }
    expect(clampTimelineGu(27)).toBe(27);
    expect(previewTimelinePosition(seq, 27)).toEqual([]);
    expect(timelineEnd(seq, 1_000_000)).toBe(100_000);
    expect(seq).toEqual(before);
  });
  it("keeps nearby labels dense on long sequences and updates labels when scrolling", () => {
    const start = timelineRuler(100_000, 1440, 0, 50);
    expect(start.step).toBe(1);
    expect(start.positions).toContain(21);
    const scrolled = timelineRuler(100_000, 1440, 5000, 50);
    expect(scrolled.positions).toContain(100);
    expect(scrolled.positions).not.toContain(0);
    expect(scrolled.positions.length).toBeLessThan(32);
    const end = timelineRuler(100_000, 1440, 4_999_000, 50);
    expect(end.positions.at(-1)).toBeLessThanOrEqual(100_000);
  });
});
