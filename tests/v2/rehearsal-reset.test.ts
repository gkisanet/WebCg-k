import type {
  PlayoutExecutionCommand,
  PlayoutExecutionSession,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { rehearsalResetConfirmed } from "../../apps/studio/src/features/playout/rehearsal-reset";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

const f = htmlTransitionFixture();
function fixture() {
  const session = {
    identity: { kind: "rehearsal", sessionId: "session" },
    rehearsalStartSequence: 4,
    observed: {
      snapshot: f.blank,
      hash: "blank",
      sequence: 4,
      confirmedAtMs: 100,
      bootId: "boot",
    },
    renderer: { restored: true, bootId: "boot", lastSeenAtMs: 100 },
    pendingCommandId: null,
    reconciliationRequired: false,
  } as PlayoutExecutionSession;
  const command = {
    id: "cut",
    sequence: 4,
    action: { kind: "cut", resetRehearsal: true },
    status: "applied",
    snapshot: f.blank,
    snapshotHash: "blank",
  } as PlayoutExecutionCommand;
  return { session, command };
}
describe("rehearsal reset output confirmation", () => {
  it("does not mistake an old successful receipt for a currently connected output", () => {
    const { session, command } = fixture();
    expect(
      rehearsalResetConfirmed(session, command, "session", "cut", 20_000),
    ).toBe(false);
  });
  it("requires the exact applied CUT and matching restored blank output", () => {
    const { session, command } = fixture();
    expect(
      rehearsalResetConfirmed(session, command, "session", "cut", 100),
    ).toBe(true);
    expect(
      rehearsalResetConfirmed(session, command, "other-session", "cut", 100),
    ).toBe(false);
    expect(
      rehearsalResetConfirmed(session, command, "session", "other-cut", 100),
    ).toBe(false);
  });
  it.each(["accepted", "preparing", "unconfirmed", "failed"] as const)(
    "does not complete for %s",
    (status) => {
      const { session, command } = fixture();
      command.status = status;
      expect(
        rehearsalResetConfirmed(session, command, "session", "cut", 100),
      ).toBe(false);
    },
  );
  it.each([
    (s: PlayoutExecutionSession) => {
      s.rehearsalStartSequence = undefined;
    },
    (s: PlayoutExecutionSession) => {
      s.identity.kind = "live";
    },
    (s: PlayoutExecutionSession) => {
      s.observed.sequence++;
    },
    (s: PlayoutExecutionSession) => {
      s.observed.sequence--;
    },
    (s: PlayoutExecutionSession) => {
      s.observed.bootId = "old-boot";
    },
    (s: PlayoutExecutionSession) => {
      s.renderer = null;
    },
    (s: PlayoutExecutionSession) => {
      s.observed.confirmedAtMs = null;
    },
    (s: PlayoutExecutionSession) => {
      s.observed.snapshot = f.snapshot;
    },
    (s: PlayoutExecutionSession) => {
      s.pendingCommandId = "new-command";
    },
    (s: PlayoutExecutionSession) => {
      s.reconciliationRequired = true;
    },
  ])(
    "rejects live, stale, superseded or unverified observations %#",
    (change) => {
      const { session, command } = fixture();
      change(session);
      expect(
        rehearsalResetConfirmed(session, command, "session", "cut", 100),
      ).toBe(false);
    },
  );
});
