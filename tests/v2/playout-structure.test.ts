import {
  createPlayoutSequence,
  deletePlayoutBlocks,
  duplicatePlayoutBlocks,
  isCuesheetHtml,
  placePlayoutBlocks,
  playoutLayoutSchema,
  playoutStructureChange,
  revertPlayoutStructure,
  validatePlayoutSequence,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import {
  anchoredTimelineScroll,
  clampTimelineZoom,
} from "../../apps/studio/src/features/playout/timeline-viewport";
import { authoringFixture } from "./fixtures/authoring";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

function fixture() {
  const { usage } = authoringFixture();
  let id = 0;
  return createPlayoutSequence(
    [
      { ...usage, id: "parent", parentId: null },
      { ...usage, id: "child", parentId: "parent" },
      { ...usage, id: "last", parentId: null },
    ],
    playoutLayoutSchema.parse({}),
    () => `base-${++id}`,
  );
}
it("copies a selected parent/child once, preserving values and transitions with independent identities and publication origin", () => {
  const original = fixture();
  const parent = original.blocks[0],
    child = original.blocks[1];
  if (!parent || !child) throw Error("fixture");
  let id = 0;
  const copied = duplicatePlayoutBlocks(
    original,
    [parent.id, child.id],
    () => `copy-${++id}`,
  );
  const added = copied.blocks.slice(original.blocks.length);
  expect(added).toHaveLength(2);
  expect(added[1]?.parentBlockId).toBe(added[0]?.id);
  expect((added[1]?.startGu ?? 0) - (added[0]?.startGu ?? 0)).toBe(
    child.startGu - parent.startGu,
  );
  for (const [i, block] of added.entries()) {
    expect(block.sourceOrigin?.kind).toBe("publication");
    expect(block.sourceItemId).toBeNull();
    expect(block.sourceCheckpoint).toBeUndefined();
    expect(block.transitions).toEqual(original.blocks[i]?.transitions);
    if (isCuesheetHtml(block.usage)) throw Error("fixture");
    expect(block.usage.instance.id).not.toBe(
      authoringFixture().usage.instance.id,
    );
  }
  expect(copied.blocks.slice(0, original.blocks.length)).toEqual(
    original.blocks,
  );
  expect(() => validatePlayoutSequence(copied)).not.toThrow();
});
it("copies HTML values, chosen step and built-in motion without sharing mutable objects", () => {
  const f = htmlTransitionFixture({
    in: { kind: "builtin" },
    out: { kind: "cut" },
  });
  const sequence = f.project.sequences[0];
  if (!sequence) throw Error("fixture");
  const copied = duplicatePlayoutBlocks(sequence, [f.block.id], () => "copied");
  const block = copied.blocks.at(-1);
  if (!block || !isCuesheetHtml(block.usage)) throw Error("fixture");
  expect(block.usage.htmlStep).toBe("first");
  expect(block.transitions).toEqual(f.block.transitions);
  block.usage.htmlInputs.headline = "changed";
  expect(f.publication.document.values.headline).toBe("HTML 자체 모션");
});
it("rejects child-only copies beyond the parent and duplicate/unknown selection IDs", () => {
  const sequence = fixture(),
    child = sequence.blocks[1];
  if (!child) throw Error("fixture");
  expect(() =>
    duplicatePlayoutBlocks(sequence, [child.id], () => "copy"),
  ).toThrow("timeline_parent_range");
  expect(() => deletePlayoutBlocks(sequence, [child.id, child.id])).toThrow();
  expect(() => deletePlayoutBlocks(sequence, ["unknown"])).toThrow();
});
it("deletes descendants and only their time-plan events, undo/redo restores order without rolling back unrelated data", () => {
  const sequence = fixture(),
    parent = sequence.blocks[0],
    child = sequence.blocks[1],
    last = sequence.blocks[2];
  if (!parent || !child || !last) throw Error("fixture");
  sequence.timePlan = [
    { id: "a", blockId: child.id, action: "take", delayMs: 0 },
    { id: "b", blockId: last.id, action: "take", delayMs: 200 },
  ];
  const removed = deletePlayoutBlocks(sequence, [parent.id]);
  expect(removed.blocks).toEqual([last]);
  expect(removed.timePlan?.map((e) => e.id)).toEqual(["b"]);
  const delta = playoutStructureChange(sequence, removed);
  removed.title = "unrelated title";
  const restored = revertPlayoutStructure(removed, delta);
  expect(restored.title).toBe("unrelated title");
  expect(restored.blocks.map((b) => b.id)).toEqual(
    sequence.blocks.map((b) => b.id),
  );
  expect(restored.timePlan).toEqual(sequence.timePlan);
  expect(
    revertPlayoutStructure(restored, playoutStructureChange(removed, restored))
      .blocks,
  ).toEqual(removed.blocks);
  expect(() => revertPlayoutStructure(restored, delta)).toThrow(
    "timeline_history_conflict",
  );
});
it("rejects undo when a touched block or timing changed, allows revision-only geometry undo", () => {
  const sequence = fixture(),
    parent = sequence.blocks[0];
  if (!parent) throw Error("fixture");
  let id = 0;
  const copied = duplicatePlayoutBlocks(
    sequence,
    [parent.id],
    () => `copy-${++id}`,
  );
  const delta = playoutStructureChange(sequence, copied),
    added = copied.blocks.at(-1);
  if (!added) throw Error("fixture");
  added.revision += 2;
  expect(revertPlayoutStructure(copied, delta).blocks).toEqual(sequence.blocks);
  added.usage.title = "another edit";
  expect(() => revertPlayoutStructure(copied, delta)).toThrow(
    "timeline_history_conflict",
  );
});
it.each([0.5, 1, 2, 3])(
  "preserves the GU under the zoom anchor at zoom %s",
  (zoom) => {
    const scroll = 800,
      offset = 400,
      gutter = 100,
      next = clampTimelineZoom(zoom * 1.2);
    expect(
      (anchoredTimelineScroll(scroll, zoom, next, offset, gutter) +
        offset -
        gutter) /
        (50 * next),
    ).toBeCloseTo((scroll + offset - gutter) / (50 * zoom));
    expect(anchoredTimelineScroll(0, 1, 0.02, 10, gutter)).toBe(0);
  },
);

it("closing a gap cuts only newly touching faces and restores both geometry and motion", () => {
  const seq = fixture();
  const left = seq.blocks[0],
    right = seq.blocks[2],
    track = seq.tracks[0];
  if (!left || !right || !track) throw Error("fixture");
  right.startGu = left.startGu + left.widthGu + 4;
  right.transitions = {
    in: { kind: "builtin" },
    out: { kind: "fade", durationMs: 700 },
  };
  const placements = [
    {
      blockId: right.id,
      trackId: right.trackId,
      startGu: left.startGu + left.widthGu,
      widthGu: right.widthGu,
    },
  ];
  const ordinary = placePlayoutBlocks(seq, placements);
  expect(ordinary.blocks[0]?.transitions).toEqual(left.transitions);
  expect(ordinary.blocks[2]?.transitions).toEqual(right.transitions);
  const joined = placePlayoutBlocks(seq, placements, true);
  expect(joined.blocks[0]?.transitions).toEqual({
    in: left.transitions?.in,
    out: { kind: "cut" },
  });
  expect(joined.blocks[2]?.transitions).toEqual({
    in: { kind: "cut" },
    out: right.transitions.out,
  });
  expect(joined.blocks[1]).toEqual(seq.blocks[1]);
  expect(joined.blocks[0]?.revision).toBe(left.revision + 1);
  const undone = revertPlayoutStructure(
    joined,
    playoutStructureChange(seq, joined),
  );
  expect(undone.blocks[0]?.transitions).toEqual(left.transitions);
  expect(undone.blocks[2]?.transitions).toEqual(right.transitions);
  expect(undone.blocks[2]?.startGu).toBe(right.startGu);
  track.locked = true;
  expect(() => placePlayoutBlocks(seq, placements, true)).toThrow(
    "timeline_track_locked",
  );
});
