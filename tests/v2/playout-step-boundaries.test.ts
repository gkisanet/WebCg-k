import {
  buildPlayoutOutputCandidate,
  duplicatePlayoutBlocks,
  minimumPlayoutWidth,
  placePlayoutBlocks,
  playoutBlockSchema,
  playoutStepCells,
  playoutStructureChange,
  revertPlayoutStructure,
  validatePlayoutSequence,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import {
  previewTimelinePosition,
  timelineStops,
} from "../../apps/studio/src/features/playout/timeline-position";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

it("preserves old serialized blocks and fills extended final cells without moving default dividers", () => {
  const { block } = htmlTransitionFixture();
  expect(playoutBlockSchema.parse(block)).not.toHaveProperty(
    "stepBoundariesGu",
  );
  expect(
    playoutStepCells(block.steps, undefined, 9).map((s) => [
      s.offsetGu,
      s.widthGu,
    ]),
  ).toEqual([
    [0, 2],
    [2, 7],
  ]);
});

it.each([[0], [1.5], [8], [], [2, 3], [NaN]].map((boundaries) => [boundaries]))(
  "rejects invalid boundaries %j",
  (boundaries) => {
    const { project, block } = htmlTransitionFixture();
    block.widthGu = 8;
    block.stepBoundariesGu = boundaries;
    expect(playoutBlockSchema.safeParse(block).success).toBe(false);
    expect(() =>
      validatePlayoutSequence(required(project.sequences[0])),
    ).toThrow();
  },
);

it("rejects adjacent collisions and reversed boundaries while accepting one GU per step", () => {
  const { block } = htmlTransitionFixture();
  block.steps.push({ id: "third", label: "셋째" });
  block.widthGu = 5;
  for (const boundaries of [
    [2, 2],
    [3, 2],
  ]) {
    block.stepBoundariesGu = boundaries;
    expect(playoutBlockSchema.safeParse(block).success).toBe(false);
  }
  block.stepBoundariesGu = [1, 2];
  block.widthGu = 3;
  expect(playoutBlockSchema.safeParse(block).success).toBe(true);
});

it("uses saved dividers identically for navigation, PVW and prepared PGM at both sides of the boundary", () => {
  const f = htmlTransitionFixture();
  const sequence = required(f.project.sequences[0]);
  f.block.widthGu = 8;
  f.block.stepBoundariesGu = [5];
  expect(timelineStops(sequence)).toEqual([
    0,
    f.block.startGu,
    f.block.startGu + 5,
    f.block.startGu + 8,
  ]);
  const { blockId: _, ...request } = f.request;
  for (const [offset, step] of [
    [4, "first"],
    [5, "second"],
    [7, "second"],
  ] as const) {
    const positionGu = f.block.startGu + offset;
    const preview = previewTimelinePosition(sequence, positionGu);
    const candidate = buildPlayoutOutputCandidate(
      f.project,
      { ...request, positionGu },
      f.materials,
    );
    expect(preview[0]?.usage).toMatchObject({ htmlStep: step });
    expect(candidate.layers[0]?.input).toMatchObject({ step });
    expect(candidate.layers[0]?.block).toEqual(preview[0]);
  }
  expect(previewTimelinePosition(sequence, f.block.startGu + 8)).toEqual([]);
  expect(f.block.usage).toMatchObject({ htmlStep: "first" });
});

it("keeps offsets when extending/moving, rejects trimming through the last step, and restores edits with structural undo", () => {
  const f = htmlTransitionFixture();
  const before = structuredClone(required(f.project.sequences[0]));
  f.block.widthGu = 8;
  f.block.stepBoundariesGu = [5];
  const sequence = required(f.project.sequences[0]);
  const placement = {
    blockId: f.block.id,
    trackId: f.block.trackId,
    startGu: 10,
    widthGu: 12,
  };
  const extended = placePlayoutBlocks(sequence, [placement]);
  expect(extended.blocks[0]?.stepBoundariesGu).toEqual([5]);
  expect(timelineStops(extended)).toEqual([0, 10, 15, 22]);
  expect(minimumPlayoutWidth(f.block.steps, f.block.stepBoundariesGu)).toBe(6);
  expect(() =>
    placePlayoutBlocks(sequence, [{ ...placement, widthGu: 5 }]),
  ).toThrow();
  expect(
    placePlayoutBlocks(sequence, [{ ...placement, widthGu: 6 }]).blocks[0]
      ?.widthGu,
  ).toBe(6);
  const change = playoutStructureChange(before, sequence);
  const undone = revertPlayoutStructure(sequence, change);
  expect(undone.blocks[0]).not.toHaveProperty("stepBoundariesGu");
  const redone = revertPlayoutStructure(
    undone,
    playoutStructureChange(sequence, undone),
  );
  expect(redone.blocks[0]?.stepBoundariesGu).toEqual([5]);
  let n = 0;
  const copy = required(
    duplicatePlayoutBlocks(
      sequence,
      [f.block.id],
      () => `copy-${++n}`,
    ).blocks.at(-1),
  );
  expect(copy.stepBoundariesGu).toEqual([5]);
  expect(copy.stepBoundariesGu).not.toBe(f.block.stepBoundariesGu);
});

function required<T>(value: T | undefined): T {
  if (value === undefined) throw Error("Missing fixture");
  return value;
}
