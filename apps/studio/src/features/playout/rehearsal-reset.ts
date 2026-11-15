import type {
  PlayoutExecutionCommand,
  PlayoutExecutionSession,
} from "@webcg/contracts";

/** A successful HTTP receipt alone does not prove the output is blank. */
export function rehearsalResetConfirmed(
  session: PlayoutExecutionSession | null,
  command: PlayoutExecutionCommand | null,
  sessionId: string,
  commandId: string,
  nowMs: number,
) {
  return !!(
    session &&
    command &&
    session.identity.kind === "rehearsal" &&
    session.identity.sessionId === sessionId &&
    command.id === commandId &&
    command.action.kind === "cut" &&
    command.action.resetRehearsal === true &&
    session.rehearsalStartSequence === command.sequence &&
    command.status === "applied" &&
    command.snapshot.layers.length === 0 &&
    session.observed.snapshot.layers.length === 0 &&
    session.observed.hash === command.snapshotHash &&
    session.observed.sequence === command.sequence &&
    session.observed.confirmedAtMs !== null &&
    nowMs - session.observed.confirmedAtMs <= 10_000 &&
    session.renderer?.restored &&
    nowMs - session.renderer.lastSeenAtMs <= 5_000 &&
    session.observed.bootId === session.renderer.bootId &&
    !session.pendingCommandId &&
    !session.reconciliationRequired
  );
}
