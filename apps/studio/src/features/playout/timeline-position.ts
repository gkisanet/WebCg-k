import {
  isCuesheetHtml,
  type PlayoutSequence,
  playoutBlocksAtPosition,
  playoutStepCells,
} from "@webcg/contracts";

export const timelineTrackGutter = 100;

export function timelineEnd(sequence: PlayoutSequence, minimumEnd = 0) {
  return Math.min(
    100_000,
    Math.max(
      20,
      Math.ceil(minimumEnd),
      ...sequence.blocks
        .filter((block) => block.schedulingMode !== "manual")
        .map((block) => block.startGu + block.widthGu + 2),
      ...(sequence.markers ?? []).map((marker) => marker.gu + 2),
      (sequence.range?.inGu ?? 0) + 2,
      (sequence.range?.outGu ?? 0) + 2,
    ),
  );
}

export function clampTimelineGu(gu: number, end = 100_000) {
  return Number.isFinite(gu) ? Math.max(0, Math.min(end, Math.round(gu))) : 0;
}

/** The content rectangle already includes horizontal scrolling. GU is not time. */
export function timelineGuAtPointer(
  clientX: number,
  contentLeft: number,
  scale: number,
  end: number,
) {
  return clampTimelineGu(
    (clientX - contentLeft - timelineTrackGutter) / scale,
    end,
  );
}

export function timelineStops(sequence: PlayoutSequence) {
  return [
    ...new Set([
      0,
      ...sequence.blocks
        .filter((block) => block.schedulingMode !== "manual")
        .flatMap((block) => [
          block.startGu,
          block.startGu + block.widthGu,
          ...(isCuesheetHtml(block.usage)
            ? playoutStepCells(
                block.steps,
                block.stepBoundariesGu,
                block.widthGu,
              ).map((step) => block.startGu + step.offsetGu)
            : []),
        ]),
    ]),
  ].sort((a, b) => a - b);
}

/** Playhead navigation uses content boundaries; authoring still uses the integer GU grid. */
export function nearestTimelineStop(
  sequence: PlayoutSequence,
  gu: number,
  stops = timelineStops(sequence),
) {
  const position = clampTimelineGu(gu);
  return stops.reduce(
    (nearest, stop) =>
      Math.abs(stop - position) < Math.abs(nearest - position) ? stop : nearest,
    0,
  );
}
export function adjacentTimelineStop(
  sequence: PlayoutSequence,
  gu: number,
  direction: -1 | 1,
  count = 1,
  stops = timelineStops(sequence),
) {
  const candidates =
    direction === 1
      ? stops.filter((stop) => stop > gu)
      : stops.filter((stop) => stop < gu).reverse();
  return candidates[Math.min(count, candidates.length) - 1] ?? gu;
}

/** Build a personal position preview without changing saved inputs or execution. */
export const previewTimelinePosition = playoutBlocksAtPosition;

/** Render only visible ruler labels; distant blocks must not thin nearby ticks. */
export function timelineRuler(
  end: number,
  width: number,
  left: number,
  scale: number,
) {
  const step = Math.max(1, Math.ceil(48 / scale));
  const first = Math.max(
    0,
    Math.floor((left - timelineTrackGutter) / scale / step) * step,
  );
  const last = Math.min(
    end,
    Math.ceil((left + width - timelineTrackGutter) / scale / step) * step,
  );
  return {
    step,
    positions: Array.from(
      { length: Math.max(0, Math.floor((last - first) / step) + 1) },
      (_, index) => first + index * step,
    ),
  };
}
