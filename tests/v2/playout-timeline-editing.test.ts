import {
  copyPlayoutSequence,
  createPlayoutSequence,
  type GraphicUsage,
  placePlayoutBlocks,
  playoutLayoutSchema,
  playoutTimePlanSchema,
  sharePlayoutCursorSchema,
  validatePlayoutSequence,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  closeTimelineGaps,
  insertTimelineGap,
  moveTimelineSelection,
  removeTimelineGap,
  selectedBranches,
  snapTimelineDelta,
  timelineGaps,
  timelinePlacements,
} from "../../apps/studio/src/features/playout/timeline-editing";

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
    definitionRef: { id: "g", revision: 1 },
    variantId: null,
    overrides: {},
  },
  data: { revision: 1, values: {} },
});
const fixture = () => {
  let id = 0;
  return createPlayoutSequence(
    [
      usage("parent"),
      usage("first", "parent"),
      usage("second", "parent"),
      usage("last"),
    ],
    playoutLayoutSchema.parse({ gapGu: 2 }),
    () => `id-${++id}`,
  );
};
describe("atomic timeline editing", () => {
  const flat = () => {
    let id = 0;
    const sequence = createPlayoutSequence(
      [usage("a"), usage("b"), usage("c")],
      playoutLayoutSchema.parse({ gapGu: 1 }),
      () => `flat-${++id}`,
    );
    sequence.blocks.forEach((block, index) => {
      block.startGu = 1 + index * 2;
    });
    return sequence;
  };
  it("selects complete bounded gaps without leading padding, trailing space or touching blocks", () => {
    const sequence = flat();
    expect(timelineGaps(sequence)).toEqual([]);
    const [a, b, c] = sequence.blocks;
    if (!a || !b || !c) throw Error("fixture");
    b.startGu += 3;
    c.startGu += 5;
    expect(timelineGaps(sequence)).toEqual([
      {
        trackId: a.trackId,
        leftBlockId: a.id,
        rightBlockId: b.id,
        startGu: 3,
        endGu: 6,
      },
      {
        trackId: a.trackId,
        leftBlockId: b.id,
        rightBlockId: c.id,
        startGu: 8,
        endGu: 10,
      },
    ]);
  });
  it("removes only the selected empty span, retains all graphics and later gaps, and shifts every later block on that track", () => {
    const sequence = flat();
    const [a, b, c] = sequence.blocks;
    if (!a || !b || !c) throw Error("fixture");
    b.startGu += 3;
    c.startGu += 5;
    c.layoutSectionId = "later-section";
    sequence.tracks.push({ id: "independent", title: "별도", locked: true });
    const other = structuredClone(a);
    other.id = "independent-block";
    other.usage.id = other.id;
    other.trackId = "independent";
    sequence.blocks.push(other);
    const gap = timelineGaps(sequence)[0];
    if (!gap) throw Error("fixture");
    const before = structuredClone(sequence);
    const next = placePlayoutBlocks(sequence, removeTimelineGap(sequence, gap));
    expect(next.blocks.map((block) => block.startGu)).toEqual([1, 3, 7, 1]);
    expect(
      next.blocks.map((block) => [
        block.id,
        block.widthGu,
        block.usage,
        block.transitions,
        block.steps,
      ]),
    ).toEqual(
      sequence.blocks.map((block) => [
        block.id,
        block.widthGu,
        block.usage,
        block.transitions,
        block.steps,
      ]),
    );
    expect(
      timelineGaps(next).map((item) => [item.startGu, item.endGu]),
    ).toEqual([[5, 7]]);
    expect(sequence).toEqual(before);
    expect(() => removeTimelineGap(next, gap)).toThrow("다시 선택");
  });
  it("moves later branches with descendants and rejects locked descendants atomically", () => {
    let id = 0;
    const sequence = createPlayoutSequence(
      [usage("a"), usage("b"), usage("child", "b"), usage("c")],
      playoutLayoutSchema.parse({}),
      () => `gap-${++id}`,
    );
    const gap = timelineGaps(sequence)[0];
    if (!gap) throw Error("fixture");
    const placements = removeTimelineGap(sequence, gap);
    expect(placements).toHaveLength(3);
    for (const p of placements)
      expect(p.startGu).toBe(
        (sequence.blocks.find((block) => block.id === p.blockId)?.startGu ??
          0) -
          (gap.endGu - gap.startGu),
      );
    const childTrack = sequence.tracks[1];
    if (!childTrack) throw Error("fixture");
    childTrack.locked = true;
    const before = structuredClone(sequence);
    expect(() => removeTimelineGap(sequence, gap)).toThrow(
      "timeline_track_locked",
    );
    expect(sequence).toEqual(before);
  });
  it("rejects stale selections and movement outside a later child's parent instead of moving part of a track", () => {
    let id = 0;
    const sequence = createPlayoutSequence(
      [
        usage("p"),
        usage("a", "p"),
        usage("b", "p"),
        usage("q"),
        usage("c", "q"),
      ],
      playoutLayoutSchema.parse({ gapGu: 2 }),
      () => `gap-${++id}`,
    );
    const childTrack = sequence.tracks[1];
    const gap = timelineGaps(sequence).find(
      (item) => item.trackId === childTrack?.id,
    );
    if (!gap) throw Error("fixture");
    expect(() =>
      removeTimelineGap(sequence, { ...gap, endGu: gap.endGu + 1 }),
    ).toThrow("다시 선택");
    expect(() => removeTimelineGap(sequence, gap)).toThrow(
      "timeline_parent_range",
    );
  });
  it("inserts one GU at a touching boundary and shifts all later siblings while retaining existing gaps", () => {
    const sequence = flat();
    const [a, b, c] = sequence.blocks;
    if (!a || !b || !c) throw Error("fixture");
    c.startGu += 3;
    const before = structuredClone(sequence);
    const placements = insertTimelineGap(sequence, b.startGu);
    const next = placePlayoutBlocks(sequence, placements);
    expect(next.blocks.map((block) => block.startGu)).toEqual([
      a.startGu,
      b.startGu + 1,
      c.startGu + 1,
    ]);
    expect(next.blocks[1]?.startGu).toBe(a.startGu + a.widthGu + 1);
    expect(next.blocks.map((block) => block.widthGu)).toEqual(
      sequence.blocks.map((block) => block.widthGu),
    );
    expect(next.blocks.map((block) => block.usage)).toEqual(
      sequence.blocks.map((block) => block.usage),
    );
    expect(sequence).toEqual(before);
    expect(() => insertTimelineGap(next, b.startGu)).toThrow("맞붙은 그래픽");
    expect(() => insertTimelineGap(sequence, 0)).toThrow("맞붙은 그래픽");
    expect(() => insertTimelineGap(sequence, b.startGu + 0.5)).toThrow(
      "맞붙은 그래픽",
    );
  });
  it("selects the intended track when multiple touching boundaries share a playhead and leaves other tracks unchanged", () => {
    const sequence = flat();
    const [a, b] = sequence.blocks;
    if (!a || !b) throw Error("fixture");
    const track = { id: "other-track", title: "트랙 2" };
    sequence.tracks.push(track);
    sequence.blocks.push(
      ...[a, b].map((block) => {
        const copy = structuredClone(block);
        copy.id = `${block.id}-other`;
        copy.usage.id = copy.id;
        copy.trackId = track.id;
        return copy;
      }),
    );
    expect(() => insertTimelineGap(sequence, b.startGu)).toThrow("여러 트랙");
    const next = placePlayoutBlocks(
      sequence,
      insertTimelineGap(sequence, b.startGu, a.trackId),
    );
    expect(next.blocks.filter((block) => block.trackId === track.id)).toEqual(
      sequence.blocks.filter((block) => block.trackId === track.id),
    );
    expect(next.blocks.find((block) => block.id === b.id)?.startGu).toBe(
      b.startGu + 1,
    );
  });
  it("includes descendants of every later sibling and rejects locked descendants without partial changes", () => {
    let id = 0;
    const sequence = createPlayoutSequence(
      [usage("a"), usage("b"), usage("child", "b")],
      playoutLayoutSchema.parse({ gapGu: 1 }),
      () => `branch-${++id}`,
    );
    const b = sequence.blocks.find((block) => block.sourceItemId === "b");
    const child = sequence.blocks.find(
      (block) => block.parentBlockId === b?.id,
    );
    if (!b || !child) throw Error("fixture");
    b.startGu--;
    child.startGu--;
    const next = placePlayoutBlocks(
      sequence,
      insertTimelineGap(sequence, b.startGu),
    );
    expect(next.blocks.find((block) => block.id === child.id)?.startGu).toBe(
      child.startGu + 1,
    );
    const childTrack = sequence.tracks.find(
      (track) => track.id === child.trackId,
    );
    if (!childTrack) throw Error("fixture");
    childTrack.locked = true;
    const before = structuredClone(sequence);
    expect(() => insertTimelineGap(sequence, b.startGu)).toThrow(
      "timeline_track_locked",
    );
    expect(sequence).toEqual(before);
  });
  it("rejects gap insertion when a child would exceed its parent or a block would exceed the timeline limit", () => {
    let id = 0;
    const sequence = createPlayoutSequence(
      [usage("parent"), usage("a", "parent"), usage("b", "parent")],
      playoutLayoutSchema.parse({ gapGu: 1 }),
      () => `range-${++id}`,
    );
    const child = sequence.blocks.at(-1);
    if (!child) throw Error("fixture");
    child.startGu--;
    const parent = sequence.blocks[0];
    if (!parent) throw Error("fixture");
    parent.widthGu = child.startGu + child.widthGu - parent.startGu;
    expect(() =>
      insertTimelineGap(sequence, child.startGu, child.trackId),
    ).toThrow("timeline_parent_range");
    const end = flat();
    end.blocks = end.blocks.slice(0, 2);
    end.blocks.forEach((block, index) => {
      block.startGu = 99_996 + index * 2;
    });
    expect(() => insertTimelineGap(end, 99_998)).toThrow();
  });
  it("moves across tracks atomically and rejects a partially out-of-range group", () => {
    const sequence = fixture();
    const last = sequence.blocks.at(-1);
    const parent = sequence.blocks[0];
    if (!last || !parent) throw new Error("fixture");
    const before = structuredClone(sequence);
    const placements = moveTimelineSelection(sequence, [last.id], 0, 1);
    expect(placements[0]?.trackId).toBe(sequence.tracks[1]?.id);
    expect(() =>
      moveTimelineSelection(
        sequence,
        selectedBranches(sequence, [parent.id]),
        0,
        1,
      ),
    ).toThrow();
    expect(sequence).toEqual(before);
  });
  it.each([10, 25, 50, 150])(
    "snaps both edges within eight pixels at scale %s and excludes the moving group",
    (scale) => {
      const sequence = fixture();
      const last = sequence.blocks.at(-1);
      if (!last) throw new Error("fixture");
      sequence.markers = [
        { id: "marker", label: "목표", note: "", color: "#112233", gu: 30 },
      ];
      const delta = 30 - last.startGu - last.widthGu;
      expect(
        snapTimelineDelta(sequence, [last.id], delta + 7 / scale, scale, 100),
      ).toEqual({ delta, guide: 30 });
      expect(
        snapTimelineDelta(sequence, [last.id], delta + 9 / scale, scale, 100)
          .guide,
      ).toBeNull();
      expect(
        snapTimelineDelta(
          sequence,
          sequence.blocks.map((block) => block.id),
          0.1,
          scale,
          100,
          "end",
        ).guide,
      ).toBeNull();
      expect(
        snapTimelineDelta(
          sequence,
          [last.id],
          100 - last.startGu + 4 / scale,
          scale,
          100,
          "start",
        ).guide,
      ).toBe(100);
    },
  );
  it("moves an explicitly selected branch once and preserves inputs and motion steps", () => {
    const sequence = fixture(),
      before = structuredClone(sequence),
      parent = sequence.blocks[0];
    if (!parent) throw new Error("fixture");
    const ids = selectedBranches(sequence, [parent.id]);
    const placements = moveTimelineSelection(sequence, ids, 1);
    const next = placePlayoutBlocks(sequence, placements);
    expect(sequence).toEqual(before);
    for (const block of next.blocks) {
      const old = before.blocks.find((item) => item.id === block.id);
      expect(block.usage).toEqual(old?.usage);
      expect(block.steps).toEqual(old?.steps);
      expect(block.startGu).toBe(
        (old?.startGu ?? 0) + (ids.includes(block.id) ? 1 : 0),
      );
    }
  });
  it("rejects negative coordinates, duplicate targets and partial branch moves without mutation", () => {
    const sequence = fixture(),
      before = structuredClone(sequence),
      parent = sequence.blocks[0];
    if (!parent) throw new Error("fixture");
    expect(() =>
      moveTimelineSelection(sequence, [parent.id], -parent.startGu - 1),
    ).toThrow();
    expect(() => moveTimelineSelection(sequence, [parent.id], 3)).toThrow();
    const placement = timelinePlacements(sequence)[0];
    if (!placement) throw new Error("fixture");
    expect(() =>
      placePlayoutBlocks(sequence, [placement, placement]),
    ).toThrow();
    expect(sequence).toEqual(before);
  });
  it("closes only reviewed sibling gaps, rejects unrelated tracks and keeps original references", () => {
    const sequence = fixture(),
      children = sequence.blocks.filter((block) => !!block.parentBlockId);
    const placements = closeTimelineGaps(
      sequence,
      children.map((block) => block.id),
    );
    const next = placePlayoutBlocks(sequence, placements);
    const first = next.blocks.find((block) => block.id === children[0]?.id),
      second = next.blocks.find((block) => block.id === children[1]?.id);
    expect(second?.startGu).toBe((first?.startGu ?? 0) + (first?.widthGu ?? 0));
    expect(next.blocks[0]).toEqual(sequence.blocks[0]);
    expect(() =>
      closeTimelineGaps(
        sequence,
        sequence.blocks.map((block) => block.id),
      ),
    ).toThrow();
  });
  it("restores saved geometry as a new validated edit without overwriting inputs", () => {
    const sequence = fixture(),
      old = timelinePlacements(sequence),
      moved = placePlayoutBlocks(
        sequence,
        old.map((item) => ({ ...item, startGu: item.startGu + 5 })),
      );
    const restored = placePlayoutBlocks(moved, old);
    expect(timelinePlacements(restored)).toEqual(old);
    expect(restored.blocks.map((block) => block.usage)).toEqual(
      sequence.blocks.map((block) => block.usage),
    );
    expect(restored.blocks[0]?.revision).toBe(
      (sequence.blocks[0]?.revision ?? 0) + 2,
    );
  });
});
describe("explicit time plans and shared cursors", () => {
  it("keeps delays independent of GU geometry and remaps copied event identities", () => {
    const sequence = fixture(),
      block = sequence.blocks[0];
    if (!block) throw new Error("fixture");
    sequence.timePlan = [
      { id: "event", blockId: block.id, action: "take", delayMs: 1250 },
    ];
    const moved = placePlayoutBlocks(
      sequence,
      timelinePlacements(sequence).map((item) => ({
        ...item,
        startGu: item.startGu + 5,
      })),
    );
    expect(moved.timePlan).toEqual(sequence.timePlan);
    let id = 0;
    const copy = copyPlayoutSequence(moved, "copy", () => `copy-${++id}`);
    expect(copy.timePlan?.[0]?.delayMs).toBe(1250);
    expect(copy.timePlan?.[0]?.id).not.toBe("event");
    expect(copy.timePlan?.[0]?.blockId).toBe(copy.blocks[0]?.id);
    validatePlayoutSequence(copy);
  });
  it("rejects missing targets, NEXT on native graphics, duplicate event IDs and invalid delays", () => {
    const sequence = fixture();
    sequence.timePlan = [
      { id: "event", blockId: "missing", action: "take", delayMs: 1000 },
    ];
    expect(() => validatePlayoutSequence(sequence)).toThrow();
    const block = sequence.blocks[0];
    if (!block) throw new Error("fixture");
    sequence.timePlan = [
      { id: "event", blockId: block.id, action: "next", delayMs: 1000 },
    ];
    expect(() => validatePlayoutSequence(sequence)).toThrow();
    expect(
      playoutTimePlanSchema.safeParse([
        ...sequence.timePlan,
        ...sequence.timePlan,
      ]).success,
    ).toBe(false);
    expect(
      playoutTimePlanSchema.safeParse([
        { ...sequence.timePlan[0], delayMs: -1 },
      ]).success,
    ).toBe(false);
  });
  it("requires the expected cursor revision, epoch and integer GU", () => {
    const cursor = {
      controllerId: "controller",
      epoch: 1,
      expectedCursorRevision: 0,
      expectedRevision: 1,
      sequenceId: "sequence",
      gu: 5,
    };
    expect(sharePlayoutCursorSchema.safeParse(cursor).success).toBe(true);
    expect(
      sharePlayoutCursorSchema.safeParse({ ...cursor, gu: 1.5 }).success,
    ).toBe(false);
    expect(
      sharePlayoutCursorSchema.safeParse({ ...cursor, epoch: 0 }).success,
    ).toBe(false);
  });
});
