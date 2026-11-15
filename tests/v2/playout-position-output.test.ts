import { createHash } from "node:crypto";
import {
  buildPlayoutOutputCandidate,
  createPlayoutSequence,
  duplicatePlayoutBlocks,
  editWhiteboardOutput,
  isCuesheetHtml,
  parsePlayoutOutputPreparation,
  playoutBlocksAtPosition,
  playoutLayoutSchema,
  playoutOutputPreparationPayload,
  positionPlayoutOutputSnapshot,
  preparePlayoutOutputSchema,
  takePlayoutOutputSnapshot,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

function fixture() {
  const f = htmlTransitionFixture();
  let serial = 0;
  const prepare = (positionGu: number) => {
    const { blockId: _, ...request } = f.request;
    const candidate = buildPlayoutOutputCandidate(
      f.project,
      { ...request, positionGu },
      f.materials,
    );
    const payload = { candidate, assets: [] };
    return parsePlayoutOutputPreparation({
      ...payload,
      id: `position-${++serial}`,
      status: "candidate",
      createdAt: f.project.createdAt,
      digest: createHash("sha256")
        .update(playoutOutputPreparationPayload(payload))
        .digest("hex"),
    });
  };
  return { ...f, prepare };
}
it("reserves identical HTML activation identities for preparation and TAKE, retaining live layers and fencing reentry", () => {
  const f = fixture();
  const prepared = f.prepare(f.block.startGu);
  const activation = { sessionId: "run-a", sequence: 1 };
  const warm = positionPlayoutOutputSnapshot(f.blank, prepared, activation);
  const take = positionPlayoutOutputSnapshot(f.blank, prepared, activation);
  expect(take).toEqual(warm);
  expect(warm.layers[0]?.executionId).toBe("run-a:1:0");
  const retained = positionPlayoutOutputSnapshot(
    warm,
    f.prepare(f.block.startGu),
    { ...activation, sequence: 2 },
  );
  expect(retained.layers[0]?.executionId).toBe(warm.layers[0]?.executionId);
  const reentry = positionPlayoutOutputSnapshot(f.blank, prepared, {
    ...activation,
    sequence: 3,
  });
  expect(reentry.layers[0]?.executionId).not.toBe(warm.layers[0]?.executionId);
  expect(
    positionPlayoutOutputSnapshot(f.blank, prepared, {
      sessionId: "run-b",
      sequence: 1,
    }).layers[0]?.executionId,
  ).not.toBe(warm.layers[0]?.executionId);
  expect(() =>
    positionPlayoutOutputSnapshot(f.blank, prepared, {
      ...activation,
      sequence: Number.NaN,
    }),
  ).toThrow();
});
it("includes the current whiteboard in both the prepared and accepted position frame", () => {
  const f = fixture();
  const uuid = "11111111-1111-4111-8111-111111111111";
  const current = {
    ...f.blank,
    whiteboard: editWhiteboardOutput(
      undefined,
      {
        operation: "on",
        boardId: uuid,
        content: { name: "판서", width: 1920, height: 1080, strokes: [] },
      },
      uuid,
    ),
  };
  const snapshot = positionPlayoutOutputSnapshot(
    current,
    f.prepare(f.block.startGu),
    { sessionId: "run-board", sequence: 1 },
  );
  expect(snapshot.whiteboard).toEqual(current.whiteboard);
});
it("resolves the same full track composition for PVW and frozen output, without editing HTML starting steps", () => {
  const f = fixture();
  const sequence = f.project.sequences[0];
  if (!sequence) throw Error("missing sequence");
  let n = 0;
  const copied = duplicatePlayoutBlocks(
    sequence,
    [f.block.id],
    () => `copy-${++n}`,
  );
  copied.tracks.push({ id: "overlay", title: "독립 오버레이" });
  const copy = copied.blocks.find((block) => block.id !== f.block.id);
  if (!copy) throw Error("missing copy");
  copy.startGu = f.block.startGu;
  copy.trackId = "overlay";
  f.project.sequences[0] = copied;
  const before = structuredClone(f.project);
  const gu = f.block.startGu + 2;
  const prepared = f.prepare(gu);
  expect(prepared.candidate.layers.map((layer) => layer.block)).toEqual(
    playoutBlocksAtPosition(copied, gu),
  );
  expect(prepared.candidate.layers).toHaveLength(2);
  const activated = positionPlayoutOutputSnapshot(f.blank, prepared, {
    sessionId: "run-layers",
    sequence: 1,
  });
  expect(new Set(activated.layers.map((layer) => layer.executionId)).size).toBe(
    2,
  );
  expect(
    prepared.candidate.layers.every(
      (layer) => "step" in layer.input && layer.input.step === "second",
    ),
  ).toBe(true);
  expect(f.project).toEqual(before);
});
it("repeated position keeps the exact existing layer and hash provenance, and moving step only changes the step", () => {
  const f = fixture();
  const first = positionPlayoutOutputSnapshot(
    f.blank,
    f.prepare(f.block.startGu),
  );
  const repeat = positionPlayoutOutputSnapshot(
    first,
    f.prepare(f.block.startGu + 1),
  );
  expect(repeat).toEqual(first);
  const second = positionPlayoutOutputSnapshot(
    repeat,
    f.prepare(f.block.startGu + 2),
  );
  expect(second.layers[0]?.input).toMatchObject({
    kind: "html",
    step: "second",
  });
  expect(second.layers[0]?.blockId).toBe(first.layers[0]?.blockId);
  const backwards = positionPlayoutOutputSnapshot(
    second,
    f.prepare(f.block.startGu),
  );
  expect(backwards.layers[0]?.input).toMatchObject({ step: "first" });
});
it("blank position plans a normal empty composition, preserving the source output and its OUT settings", () => {
  const f = fixture();
  const active = positionPlayoutOutputSnapshot(
    f.blank,
    f.prepare(f.block.startGu),
  );
  const before = structuredClone(active);
  const prepared = f.prepare(f.block.startGu + f.block.widthGu);
  expect(prepared.candidate.targetBlockId).toBeNull();
  expect(prepared.candidate.layers).toEqual([]);
  expect(positionPlayoutOutputSnapshot(active, prepared)).toEqual(f.blank);
  expect(active).toEqual(before);
  expect(active.layers[0]?.block.transitions?.out).toEqual({
    kind: "fade",
    durationMs: 120,
  });
});
it("position output cannot be sent through legacy selected-block TAKE or a different project", () => {
  const f = fixture();
  const prepared = f.prepare(f.block.startGu);
  expect(() => takePlayoutOutputSnapshot(f.blank, prepared)).toThrow(
    "playout_position_action_required",
  );
  expect(() =>
    positionPlayoutOutputSnapshot({ ...f.blank, projectId: "other" }, prepared),
  ).toThrow("playout_output_scope_mismatch");
  expect(() => positionPlayoutOutputSnapshot(f.blank, f.preparation)).toThrow();
});
it("requires exactly one finite integer position or selected block", () => {
  const f = fixture();
  expect(
    preparePlayoutOutputSchema.safeParse({ ...f.request, positionGu: 0 })
      .success,
  ).toBe(false);
  const { blockId: _, ...request } = f.request;
  for (const positionGu of [-1, 0.5, Infinity, 100001, undefined])
    expect(
      preparePlayoutOutputSchema.safeParse({ ...request, positionGu }).success,
    ).toBe(false);
  expect(
    preparePlayoutOutputSchema.safeParse({ ...request, positionGu: 0 }).success,
  ).toBe(true);
});

it("hides only the selected track, rebases a visible child and keeps authoring relationships unchanged", () => {
  const f = fixture();
  const usage = f.project.source.items[0];
  if (!usage || !isCuesheetHtml(usage)) throw Error("fixture");
  const child = { ...usage, id: "child", parentId: usage.id };
  let n = 0;
  const sequence = createPlayoutSequence(
    [usage, child],
    playoutLayoutSchema.parse({}),
    () => `track-${++n}`,
    () => f.block.steps,
  );
  sequence.id = f.request.sequenceId;
  f.project.sequences = [sequence];
  f.project.source.items = [usage, child];
  const parentBlock = sequence.blocks[0],
    childBlock = sequence.blocks[1],
    parentTrack = sequence.tracks[0],
    childTrack = sequence.tracks[1];
  if (!parentBlock || !childBlock || !parentTrack || !childTrack)
    throw Error("fixture");
  const gu = childBlock.startGu;
  const full = positionPlayoutOutputSnapshot(f.blank, f.prepare(gu));
  expect(full.layers).toHaveLength(2);
  parentTrack.locked = true;
  expect(playoutBlocksAtPosition(sequence, gu)).toHaveLength(2);
  parentTrack.hidden = true;
  const prepared = f.prepare(gu);
  expect(prepared.candidate.layers.map((layer) => layer.block)).toEqual(
    playoutBlocksAtPosition(sequence, gu),
  );
  const hidden = positionPlayoutOutputSnapshot(full, prepared);
  expect(hidden.layers).toHaveLength(1);
  expect(hidden.layers[0]).toMatchObject({
    blockId: childBlock.id,
    parentBlockId: null,
  });
  expect(childBlock.parentBlockId).toBe(parentBlock.id);
  expect(childBlock.usage.parentId).toBe(parentBlock.id);
  expect(full.layers).toHaveLength(2);
  childTrack.hidden = true;
  expect(f.prepare(gu).candidate.layers).toEqual([]);
  parentTrack.hidden = false;
  expect(f.prepare(gu).candidate.layers.map((layer) => layer.block.id)).toEqual(
    [parentBlock.id],
  );
});

it("changes frozen event provenance even when correction leaves the rendered input unchanged", () => {
  const f = fixture();
  const initial = f.prepare(f.block.startGu);
  const pin = {
    actorId: "owner",
    runId: "run-1",
    version: 1,
    expiresAt: "2026-10-16T12:00:00.000Z",
  };
  const layer = initial.candidate.layers[0];
  if (!layer) throw Error("missing event layer");
  layer.alert = pin;
  initial.digest = createHash("sha256")
    .update(playoutOutputPreparationPayload(initial))
    .digest("hex");
  const active = positionPlayoutOutputSnapshot(f.blank, initial);
  const corrected = f.prepare(f.block.startGu);
  const next = corrected.candidate.layers[0];
  if (!next) throw Error("missing event layer");
  next.alert = { ...pin, runId: "run-2", version: 2 };
  corrected.digest = createHash("sha256")
    .update(playoutOutputPreparationPayload(corrected))
    .digest("hex");
  const output = positionPlayoutOutputSnapshot(active, corrected);
  expect(output.layers[0]?.input).toEqual(active.layers[0]?.input);
  expect(output.layers[0]?.alert).toEqual(next.alert);
  expect(output.layers[0]?.preparationId).toBe(corrected.id);
  expect(active.layers[0]?.alert).toEqual(pin);
});
