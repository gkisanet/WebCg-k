import type { PlayoutExecutionCommand } from "@webcg/contracts";

/** Only applied output is history; a playhead position or attempted TAKE is not. */
export function collectAiredBlocks(
  ids: Set<string>,
  commands: readonly PlayoutExecutionCommand[],
  afterSequence = 0,
) {
  for (const command of commands) {
    if (command.status !== "applied" || command.sequence <= afterSequence)
      continue;
    for (const layer of command.snapshot.layers) ids.add(layer.blockId);
  }
  return ids;
}

export function broadcastBlockLabel(
  active: boolean,
  aired: boolean,
  historyKnown: boolean,
) {
  return active
    ? "PGM"
    : aired
      ? "송출 완료"
      : historyKnown
        ? "미송출"
        : "이력 확인 중";
}
