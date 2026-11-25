import {
  type PlayoutExecutionCommand,
  type PlayoutExecutionSession,
  type PlayoutOutputPreparation,
  type PlayoutOutputSnapshot,
  playoutOutputSnapshotKey,
  positionPlayoutOutputSnapshot,
} from "@webcg/contracts";

export type LocalPgmFrame = {
  key: string;
  snapshot: PlayoutOutputSnapshot;
  sessionId: string;
  epoch: number;
  progress: number;
};
export type LocalPgmState = {
  candidate: LocalPgmFrame | null;
  active: LocalPgmFrame | null;
  requestId: string | null;
  status: "idle" | "pending" | "uncertain" | "confirmed" | "rejected";
};
/** Local display intent only. Never grants permission to an output renderer. */
export class LocalPgm {
  private state: LocalPgmState = {
    candidate: null,
    active: null,
    requestId: null,
    status: "idle",
  };
  private commandId: string | null = null;
  private listeners = new Set<() => void>();
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(next: LocalPgmState) {
    this.state = next;
    for (const listener of this.listeners) listener();
  }
  stage(
    session: PlayoutExecutionSession,
    preparation: PlayoutOutputPreparation,
  ) {
    const snapshot = positionPlayoutOutputSnapshot(
      session.observed.snapshot,
      preparation,
      { sessionId: session.identity.sessionId, sequence: session.sequence + 1 },
    );
    const candidate: LocalPgmFrame = {
      key: playoutOutputSnapshotKey(snapshot),
      snapshot,
      sessionId: session.identity.sessionId,
      epoch: session.lease.epoch,
      progress: session.progress,
    };
    this.publish({ ...this.state, candidate });
    return candidate;
  }
  start(frame: LocalPgmFrame, requestId: string) {
    this.commandId = null;
    this.publish({
      ...this.state,
      active: frame,
      requestId,
      status: "pending",
    });
  }
  result(requestId: string, definitive: boolean) {
    if (this.state.requestId !== requestId) return;
    this.publish({
      ...this.state,
      status: definitive ? "rejected" : "uncertain",
      active: definitive ? null : this.state.active,
    });
  }
  bind(requestId: string, command: PlayoutExecutionCommand) {
    if (this.state.requestId !== requestId) return;
    this.commandId = command.id;
    this.command(command);
  }
  command(command: PlayoutExecutionCommand) {
    if (command.id !== this.commandId || !this.state.requestId) return;
    if (command.status === "failed") this.result(this.state.requestId, true);
    if (
      command.status === "unconfirmed" &&
      command.reason !== "superseded_by_command"
    )
      this.result(this.state.requestId, false);
  }
  observe(session: PlayoutExecutionSession) {
    const active = this.state.active;
    if (!active) return;
    if (active.sessionId !== session.identity.sessionId) {
      this.reset();
      return;
    }
    // Older observations and a lost HTTP response must not undo local TAKE.
    if (session.progress <= active.progress) return;
    // Do not reject an optimistic frame while its bound command is still the active pending command
    // (e.g. an immediately preceding TAKE finished on the server right before CUT was accepted).
    if (this.commandId && session.pendingCommandId === this.commandId) return;
    const matches =
      playoutOutputSnapshotKey(session.observed.snapshot) === active.key;
    if (matches && this.state.status === "confirmed") return;
    this.publish({
      ...this.state,
      active: matches ? active : null,
      status: matches
        ? "confirmed"
        : this.state.status === "confirmed"
          ? "idle"
          : "rejected",
    });
  }
  reset() {
    this.commandId = null;
    this.publish({
      candidate: null,
      active: null,
      requestId: null,
      status: "idle",
    });
  }
}
