import {
  type PlayoutPlacement,
  type PlayoutSequence,
  placePlayoutBlocks,
  playoutLayoutSection,
} from "@webcg/contracts";

export type TimelineGap = {
  trackId: string;
  leftBlockId: string;
  rightBlockId: string;
  startGu: number;
  endGu: number;
};

/** Only bounded spaces between graphics are selectable; leading/trailing padding stays empty. */
export function timelineGaps(sequence: PlayoutSequence): TimelineGap[] {
  return sequence.tracks.flatMap((track) => {
    const blocks = sequence.blocks
      .filter((block) => block.trackId === track.id)
      .sort((a, b) => a.startGu - b.startGu);
    return blocks.flatMap((right, index) => {
      const left = blocks[index - 1];
      if (!left || left.startGu + left.widthGu >= right.startGu) return [];
      return [
        {
          trackId: track.id,
          leftBlockId: left.id,
          rightBlockId: right.id,
          startGu: left.startGu + left.widthGu,
          endGu: right.startGu,
        },
      ];
    });
  });
}

/** Remove empty space, keeping every graphic and shifting all later branches on this track. */
export function removeTimelineGap(
  sequence: PlayoutSequence,
  gap: TimelineGap,
): PlayoutPlacement[] {
  if (
    !timelineGaps(sequence).some(
      (current) =>
        current.trackId === gap.trackId &&
        current.leftBlockId === gap.leftBlockId &&
        current.rightBlockId === gap.rightBlockId &&
        current.startGu === gap.startGu &&
        current.endGu === gap.endGu,
    )
  )
    throw Error("선택한 빈 공간이 변경되었습니다. 다시 선택하세요.");
  const ids = selectedBranches(
    sequence,
    sequence.blocks
      .filter(
        (block) => block.trackId === gap.trackId && block.startGu >= gap.endGu,
      )
      .map((block) => block.id),
  );
  return moveTimelineSelection(sequence, ids, gap.startGu - gap.endGu);
}

export function timelinePlacements(
  sequence: PlayoutSequence,
): PlayoutPlacement[] {
  return sequence.blocks.map(({ id, startGu, widthGu, trackId }) => ({
    blockId: id,
    startGu,
    widthGu,
    trackId,
  }));
}
export function selectedBranches(
  sequence: PlayoutSequence,
  ids: readonly string[],
) {
  const chosen = new Set(ids);
  for (let pass = 0; pass < sequence.blocks.length; pass++) {
    let added = false;
    for (const block of sequence.blocks)
      if (
        block.parentBlockId &&
        chosen.has(block.parentBlockId) &&
        !chosen.has(block.id)
      ) {
        chosen.add(block.id);
        added = true;
      }
    if (!added) break;
  }
  return [...chosen];
}
export function moveTimelineSelection(
  sequence: PlayoutSequence,
  ids: readonly string[],
  deltaGu: number,
  deltaTrack = 0,
): PlayoutPlacement[] {
  const placements = timelinePlacements(sequence)
    .filter((item) => ids.includes(item.blockId))
    .map((item) => {
      const track =
        sequence.tracks[
          sequence.tracks.findIndex((track) => track.id === item.trackId) +
            deltaTrack
        ];
      if (!track) throw new Error("트랙 범위를 벗어납니다.");
      return { ...item, startGu: item.startGu + deltaGu, trackId: track.id };
    });
  placePlayoutBlocks(sequence, placements);
  return placements;
}

/** Snap in screen pixels, before rounding to integer GU. Both moving edges participate. */
export function snapTimelineDelta(
  sequence: PlayoutSequence,
  ids: readonly string[],
  delta: number,
  scale: number,
  playheadGu: number,
  edge?: "start" | "end",
) {
  const targets = new Set([
    0,
    playheadGu,
    ...(sequence.markers ?? []).map((marker) => marker.gu),
    ...sequence.blocks
      .filter((block) => !ids.includes(block.id))
      .flatMap((block) => [block.startGu, block.startGu + block.widthGu]),
  ]);
  let distance = 8 / scale;
  let snapped = Math.round(delta);
  let guide: number | null = null;
  for (const block of sequence.blocks.filter((block) =>
    ids.includes(block.id),
  )) {
    const edges =
      edge === "start"
        ? [block.startGu]
        : edge === "end"
          ? [block.startGu + block.widthGu]
          : [block.startGu, block.startGu + block.widthGu];
    for (const position of edges)
      for (const target of targets) {
        const difference = Math.abs(target - position - delta);
        if (
          difference <= distance &&
          (guide === null || difference < distance)
        ) {
          distance = difference;
          snapped = target - position;
          guide = target;
        }
      }
  }
  return { delta: snapped, guide };
}
/** Close only the selected sibling gaps. Descendants are explicitly included in the review. */
export function closeTimelineGaps(
  sequence: PlayoutSequence,
  ids: readonly string[],
): PlayoutPlacement[] {
  const blocks = sequence.blocks
    .filter((block) => ids.includes(block.id))
    .sort((a, b) => a.startGu - b.startGu);
  const first = blocks[0];
  if (
    !first ||
    blocks.length < 2 ||
    blocks.some(
      (block) =>
        block.trackId !== first.trackId ||
        block.parentBlockId !== first.parentBlockId ||
        playoutLayoutSection(block) !== playoutLayoutSection(first),
    )
  )
    throw new Error("같은 트랙·부모의 블록을 두 개 이상 선택하세요.");
  let end = first.startGu + first.widthGu;
  const deltas = new Map<string, number>();
  for (const block of blocks.slice(1)) {
    const delta = end - block.startGu;
    for (const child of selectedBranches(sequence, [block.id]))
      deltas.set(child, delta);
    end += block.widthGu;
  }
  const placements = timelinePlacements(sequence)
    .filter((item) => (deltas.get(item.blockId) ?? 0) !== 0)
    .map((item) => ({
      ...item,
      startGu: item.startGu + (deltas.get(item.blockId) ?? 0),
    }));
  if (placements.length) placePlayoutBlocks(sequence, placements);
  return placements;
}

/** Insert one GU at a touching sibling boundary, keeping later branches together. */
export function insertTimelineGap(
  sequence: PlayoutSequence,
  gu: number,
  preferredTrackId?: string,
): PlayoutPlacement[] {
  if (!Number.isInteger(gu) || gu <= 0)
    throw Error("맞붙은 그래픽의 경계에 플레이헤드를 놓으세요.");
  const candidates = sequence.blocks.filter(
    (right) =>
      right.startGu === gu &&
      sequence.blocks.some(
        (left) =>
          left.id !== right.id &&
          left.startGu + left.widthGu === gu &&
          left.trackId === right.trackId &&
          left.parentBlockId === right.parentBlockId &&
          playoutLayoutSection(left) === playoutLayoutSection(right),
      ),
  );
  const right =
    candidates.find((block) => block.trackId === preferredTrackId) ??
    (candidates.length === 1 ? candidates[0] : undefined);
  if (!right)
    throw Error(
      candidates.length > 1
        ? "여러 트랙이 맞붙어 있습니다. 한 칸 띄울 트랙의 그래픽을 선택하세요."
        : "맞붙은 그래픽의 경계에 플레이헤드를 놓으세요.",
    );
  const ids = selectedBranches(
    sequence,
    sequence.blocks
      .filter(
        (block) =>
          block.trackId === right.trackId &&
          block.parentBlockId === right.parentBlockId &&
          playoutLayoutSection(block) === playoutLayoutSection(right) &&
          block.startGu >= gu,
      )
      .map((block) => block.id),
  );
  return moveTimelineSelection(sequence, ids, 1);
}
