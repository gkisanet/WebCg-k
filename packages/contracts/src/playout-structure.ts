import {
  assertPlayoutTracksEditable,
  type PlayoutBlock,
  type PlayoutSequence,
  playoutBlockSchema,
  playoutSequenceSchema,
  validatePlayoutSequence,
} from "./playout";
import { playoutLayoutSection } from "./playout-origin";
import { copyPlayoutUsage, playoutUsageReference } from "./playout-usage";
import { canonicalJson } from "./values";

/** An explicit selection always includes its descendants, exactly once. */
export function playoutSelectedBranches(
  sequence: PlayoutSequence,
  ids: readonly string[],
) {
  const selected = new Set(ids);
  if (
    !ids.length ||
    selected.size !== ids.length ||
    ids.some((id) => !sequence.blocks.some((block) => block.id === id))
  )
    throw Error("timeline_selection_invalid");
  for (let i = 0; i < sequence.blocks.length; i++) {
    const size = selected.size;
    for (const block of sequence.blocks)
      if (block.parentBlockId && selected.has(block.parentBlockId))
        selected.add(block.id);
    if (size === selected.size) break;
  }
  return sequence.blocks.filter((block) => selected.has(block.id));
}

export function deletePlayoutBlocks(
  sequence: PlayoutSequence,
  ids: readonly string[],
) {
  const removed = new Set(
    playoutSelectedBranches(sequence, ids).map((block) => block.id),
  );
  const next = playoutSequenceSchema.parse(sequence);
  next.blocks = next.blocks.filter((block) => !removed.has(block.id));
  if (next.timePlan)
    next.timePlan = next.timePlan.filter(
      (event) => !removed.has(event.blockId),
    );
  assertPlayoutTracksEditable(sequence, next);
  validatePlayoutSequence(next);
  return next;
}

/** Copy to the first free space after the selection, retaining relative GU/track offsets.
 * A child-only selection stays under its existing parent; never resize or detach it. */
export function duplicatePlayoutBlocks(
  sequence: PlayoutSequence,
  ids: readonly string[],
  nextId: () => string,
) {
  const selected = playoutSelectedBranches(sequence, ids);
  const included = new Set(selected.map((block) => block.id));
  const start = Math.min(...selected.map((block) => block.startGu));
  let delta =
    Math.max(...selected.map((block) => block.startGu + block.widthGu)) -
    start +
    sequence.layout.gapGu;
  for (let i = 0; i <= sequence.blocks.length; i++) {
    let nextDelta = delta;
    for (const block of selected) {
      for (const obstacle of sequence.blocks) {
        if (
          block.trackId === obstacle.trackId &&
          block.startGu + delta < obstacle.startGu + obstacle.widthGu &&
          block.startGu + delta + block.widthGu > obstacle.startGu
        )
          nextDelta = Math.max(
            nextDelta,
            obstacle.startGu +
              obstacle.widthGu +
              sequence.layout.gapGu -
              block.startGu,
          );
      }
    }
    if (nextDelta === delta) break;
    delta = nextDelta;
  }
  const identities = new Map(selected.map((block) => [block.id, nextId()]));
  const copies = selected.map((block): PlayoutBlock => {
    const id = identities.get(block.id) as string;
    const parentBlockId =
      block.parentBlockId && included.has(block.parentBlockId)
        ? (identities.get(block.parentBlockId) as string)
        : block.parentBlockId;
    return {
      id,
      revision: 1,
      parentBlockId,
      trackId: block.trackId,
      startGu: block.startGu + delta,
      widthGu: block.widthGu,
      sourceItemId: null,
      sourceItemRevision: null,
      sourceSectionId: null,
      layoutSectionId: playoutLayoutSection(block),
      sourceOrigin: {
        kind: "publication",
        workspaceId: block.usage.workspaceId,
        definitionRef: playoutUsageReference(block.usage),
      },
      steps: block.steps.map((step) => ({ ...step })),
      ...(block.stepBoundariesGu
        ? { stepBoundariesGu: [...block.stepBoundariesGu] }
        : {}),
      ...(block.transitions
        ? {
            transitions: {
              in: { ...block.transitions.in },
              out: { ...block.transitions.out },
            },
          }
        : {}),
      usage: copyPlayoutUsage(block.usage, id, parentBlockId, nextId),
    };
  });
  const next = playoutSequenceSchema.parse({
    ...sequence,
    blocks: [...sequence.blocks, ...copies],
  });
  assertPlayoutTracksEditable(sequence, next);
  validatePlayoutSequence(next);
  return next;
}

type IndexedBlock = { index: number; block: PlayoutBlock };
export type PlayoutStructureChange = {
  sequenceId: string;
  before: IndexedBlock[];
  after: IndexedBlock[];
  timePlan?: {
    before: PlayoutSequence["timePlan"];
    after: PlayoutSequence["timePlan"];
  };
};
const content = (block: PlayoutBlock) => {
  const { revision: _revision, ...value } = block;
  return canonicalJson(value);
};
export function playoutStructureChange(
  before: PlayoutSequence,
  after: PlayoutSequence,
): PlayoutStructureChange {
  const changed = new Set(
    [...before.blocks, ...after.blocks]
      .filter((block) => {
        const old = before.blocks.find((item) => item.id === block.id),
          next = after.blocks.find((item) => item.id === block.id);
        return !old || !next || content(old) !== content(next);
      })
      .map((block) => block.id),
  );
  const pick = (sequence: PlayoutSequence) =>
    sequence.blocks.flatMap((block, index) =>
      changed.has(block.id)
        ? [{ index, block: playoutBlockSchema.parse(block) }]
        : [],
    );
  return {
    sequenceId: before.id,
    before: pick(before),
    after: pick(after),
    ...(canonicalJson(before.timePlan ?? []) !==
    canonicalJson(after.timePlan ?? [])
      ? { timePlan: { before: before.timePlan, after: after.timePlan } }
      : {}),
  };
}
/** Only server-recorded changes may reach this function; never accept block documents from a client. */
export function revertPlayoutStructure(
  sequence: PlayoutSequence,
  change: PlayoutStructureChange,
) {
  if (change.sequenceId !== sequence.id)
    throw Error("timeline_history_conflict");
  const after = new Map(
    change.after.map((item) => [item.block.id, item.block]),
  );
  const touched = new Set(
    [...change.before, ...change.after].map((item) => item.block.id),
  );
  for (const id of touched) {
    const current = sequence.blocks.find((block) => block.id === id),
      expected = after.get(id);
    if (
      !!current !== !!expected ||
      (current && expected && content(current) !== content(expected))
    )
      throw Error("timeline_history_conflict");
  }
  if (
    change.timePlan &&
    canonicalJson(sequence.timePlan ?? []) !==
      canonicalJson(change.timePlan.after ?? [])
  )
    throw Error("timeline_history_conflict");
  const next = playoutSequenceSchema.parse(sequence);
  next.blocks = next.blocks.filter((block) => !touched.has(block.id));
  for (const item of [...change.before].sort((a, b) => a.index - b.index))
    next.blocks.splice(item.index, 0, {
      ...playoutBlockSchema.parse(item.block),
      revision: item.block.revision + 1,
    });
  if (change.timePlan)
    next.timePlan = change.timePlan.before?.map((event) => ({ ...event }));
  assertPlayoutTracksEditable(sequence, next);
  validatePlayoutSequence(next);
  return playoutSequenceSchema.parse(next);
}
