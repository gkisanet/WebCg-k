import { createHash } from "node:crypto";
import {
  buildPlayoutOutputCandidate,
  copyPlayoutSequence,
  deletePlayoutBlocks,
  insertPlayoutUrgentEntry,
  isCuesheetHtml,
  isIndependentHtmlPlayoutChange,
  outPlayoutOutputSnapshot,
  parsePlayoutOutputPreparation,
  playoutBlocksAtPosition,
  playoutOutputPreparationPayload,
  positionPlayoutOutputSnapshot,
  takePlayoutOutputSnapshot,
  timelinePlayoutSequence,
  validatePlayoutSequence,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import { timelineStops } from "../../apps/studio/src/features/playout/timeline-position";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

function fixture() {
  const f = htmlTransitionFixture();
  let serial = 0;
  const sequence = f.project.sequences[0];
  if (!sequence) throw Error("missing sequence");
  sequence.tracks.forEach((track) => {
    track.locked = true;
  });
  const result = insertPlayoutUrgentEntry(
    f.project,
    {
      expectedRevision: f.project.revision,
      sequenceId: sequence.id,
      placement: {
        schedulingMode: "manual",
        afterBlockId: null,
        parentBlockId: null,
        trackId: null,
      },
      material: {
        usage: f.block.usage,
        steps: f.block.steps,
        sourceItemId: null,
        sourceItemRevision: null,
        sourceSectionId: null,
        sourceOrigin: {
          kind: "publication",
          workspaceId: f.project.workspaceId,
          definitionRef: {
            id: f.publication.id,
            revision: f.publication.revision,
          },
        },
      },
    },
    () => `card-${++serial}`,
  );
  f.project = result.project;
  const next = f.project.sequences[0];
  const card = next?.blocks.find((block) => block.id === result.entryId);
  if (!next || !card) throw Error("missing card");
  const prepare = (target: { blockId: string } | { positionGu: number }) => {
    const candidate = buildPlayoutOutputCandidate(
      f.project,
      {
        expectedRevision: f.project.revision,
        sequenceId: next.id,
        profile: "hd",
        ...target,
      },
      f.materials,
    );
    const payload = { candidate, assets: [] };
    return parsePlayoutOutputPreparation({
      ...payload,
      id: `prepared-${++serial}`,
      status: "candidate",
      createdAt: f.project.createdAt,
      digest: createHash("sha256")
        .update(playoutOutputPreparationPayload(payload))
        .digest("hex"),
    });
  };
  return { ...f, sequence: next, card, prepare };
}

it("stores cards independently of locked timeline tracks and excludes them from every GU position and stop", () => {
  const f = fixture();
  expect(f.card.schedulingMode).toBe("manual");
  expect(f.sequence.blocks[0]).toEqual(f.block);
  expect(() => validatePlayoutSequence(f.sequence)).not.toThrow();
  expect(timelinePlayoutSequence(f.sequence).blocks).toEqual([f.block]);
  expect(timelineStops(f.sequence)).toEqual(
    timelineStops(timelinePlayoutSequence(f.sequence)),
  );
  for (const gu of [
    0,
    1,
    f.block.startGu,
    f.block.startGu + f.block.widthGu,
    100_000,
  ])
    expect(
      playoutBlocksAtPosition(f.sequence, gu).some(
        (block) => block.id === f.card.id,
      ),
    ).toBe(false);
  expect(
    f
      .prepare({ blockId: f.card.id })
      .candidate.layers.map((layer) => layer.block.id),
  ).toEqual([f.card.id]);
});
it("preserves a running manual card and its exact input across timeline TAKEs and empty positions, and ends only that card explicitly", () => {
  const f = fixture();
  const manual = takePlayoutOutputSnapshot(
    f.blank,
    f.prepare({ blockId: f.card.id }),
  );
  const position = positionPlayoutOutputSnapshot(
    manual,
    f.prepare({ positionGu: f.block.startGu }),
  );
  expect(position.layers).toHaveLength(2);
  expect(position.layers.find((layer) => layer.blockId === f.card.id)).toEqual(
    manual.layers[0],
  );
  const empty = positionPlayoutOutputSnapshot(
    position,
    f.prepare({ positionGu: 99_999 }),
  );
  expect(empty).toEqual(manual);
  expect(deletePlayoutBlocks(f.sequence, [f.card.id]).blocks).toEqual([
    f.block,
  ]);
});
it("copies card identities and inputs with a sequence while retaining their independent scheduling", () => {
  const f = fixture();
  let serial = 0;
  const copied = copyPlayoutSequence(
    f.sequence,
    "복제",
    () => `copy-${++serial}`,
  );
  expect(() => validatePlayoutSequence(copied)).not.toThrow();
  const card = copied.blocks.find((block) => block.schedulingMode === "manual");
  expect(card?.id).not.toBe(f.card.id);
  expect(card?.trackId).toBe("manual-html");
  expect(card?.usage).toMatchObject({
    htmlInputs: isCuesheetHtml(f.card.usage) ? f.card.usage.htmlInputs : {},
  });
  const invalid = structuredClone(f.sequence);
  const child = invalid.blocks[0];
  if (!child) throw Error("missing child");
  child.parentBlockId = f.card.id;
  child.usage.parentId = f.card.id;
  expect(() => validatePlayoutSequence(invalid)).toThrow();
});

it("limits lease-independent HTML commands to their own layer and preserves other output state", () => {
  const f = fixture();
  const before = positionPlayoutOutputSnapshot(
    f.blank,
    f.prepare({ positionGu: f.block.startGu }),
  );
  const prepared = f.prepare({ blockId: f.card.id });
  const after = takePlayoutOutputSnapshot(before, prepared);
  const action = {
    kind: "take" as const,
    targetBlockId: f.card.id,
    preparationId: prepared.id,
    digest: prepared.digest,
  };
  expect(isIndependentHtmlPlayoutChange(before, after, action)).toBe(true);
  const changedOther = structuredClone(after);
  const other = changedOther.layers.find(
    (layer) => layer.blockId !== f.card.id,
  );
  if (!other) throw Error("Other layer missing");
  other.block.usage.title = "Changed another layer";
  expect(isIndependentHtmlPlayoutChange(before, changedOther, action)).toBe(
    false,
  );
  expect(
    isIndependentHtmlPlayoutChange(
      after,
      outPlayoutOutputSnapshot(after, f.card.id),
      { kind: "out", blockId: f.card.id },
    ),
  ).toBe(true);
  expect(isIndependentHtmlPlayoutChange(after, f.blank, { kind: "cut" })).toBe(
    false,
  );
});
