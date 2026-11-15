import {
  assertPlayoutTracksEditable,
  copyPlayoutSequence,
  deletePlayoutBlocks,
  duplicatePlayoutBlocks,
  placePlayoutBlocks,
  playoutSequenceSchema,
  proposePlayoutUrgentPlacement,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

function fixture() {
  const f = htmlTransitionFixture();
  const sequence = f.project.sequences[0];
  const track = sequence?.tracks[0];
  if (!sequence || !track) throw Error("fixture");
  return { ...f, sequence, track };
}
it("leaves legacy track serialization unchanged and copies explicit track states", () => {
  const f = fixture();
  expect(playoutSequenceSchema.parse(f.sequence).tracks[0]).not.toHaveProperty(
    "locked",
  );
  f.track.locked = true;
  f.track.hidden = true;
  let n = 0;
  expect(
    copyPlayoutSequence(f.sequence, "copy", () => `copy-${++n}`).tracks[0],
  ).toMatchObject({ locked: true, hidden: true });
});
it("locks source and destination tracks and rejects copy/delete/indirect edits without mutating the source", () => {
  const f = fixture();
  f.track.locked = true;
  const before = structuredClone(f.sequence);
  const placement = {
    blockId: f.block.id,
    startGu: 10,
    widthGu: 3,
    trackId: f.track.id,
  };
  expect(() => placePlayoutBlocks(f.sequence, [placement])).toThrow(
    "timeline_track_locked",
  );
  expect(() =>
    duplicatePlayoutBlocks(f.sequence, [f.block.id], () => "copy"),
  ).toThrow("timeline_track_locked");
  expect(() => deletePlayoutBlocks(f.sequence, [f.block.id])).toThrow(
    "timeline_track_locked",
  );
  const content = structuredClone(f.sequence);
  const block = content.blocks[0];
  if (!block) throw Error("fixture");
  block.usage.title = "edited";
  expect(() => assertPlayoutTracksEditable(f.sequence, content)).toThrow(
    "timeline_track_locked",
  );
  expect(f.sequence).toEqual(before);
  f.track.locked = false;
  f.sequence.tracks.push({ id: "locked", title: "잠금", locked: true });
  expect(() =>
    placePlayoutBlocks(f.sequence, [{ ...placement, trackId: "locked" }]),
  ).toThrow("timeline_track_locked");
  expect(() =>
    proposePlayoutUrgentPlacement(f.sequence, {
      placement: { trackId: "locked", parentBlockId: null, afterBlockId: null },
      steps: [],
    }),
  ).toThrow("timeline_track_locked");
});
it("allows lock/visibility controls without changing protected contents", () => {
  const f = fixture();
  f.track.locked = true;
  const next = structuredClone(f.sequence);
  const track = next.tracks[0];
  if (!track) throw Error("fixture");
  track.hidden = true;
  track.locked = false;
  expect(() => assertPlayoutTracksEditable(f.sequence, next)).not.toThrow();
});
