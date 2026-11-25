import type {
  PlayoutExecutionCommand,
  PlayoutExecutionSession,
} from "@webcg/contracts";
import { playoutOutputSnapshotKey } from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  LocalPgm,
  type LocalPgmFrame,
} from "../../apps/studio/src/features/playout/local-pgm";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

const f = htmlTransitionFixture();
const frame: LocalPgmFrame = {
  key: playoutOutputSnapshotKey(f.snapshot),
  snapshot: f.snapshot,
  sessionId: "run-a",
  epoch: 1,
  progress: 0,
};
const observation = (
  progress: number,
  snapshot = f.blank,
  sessionId = "run-a",
  pendingCommandId: string | null = null,
) =>
  ({
    identity: { sessionId },
    progress,
    pendingCommandId,
    observed: { snapshot },
  }) as PlayoutExecutionSession;
describe("local PGM intent and asynchronous output confirmation", () => {
  it("publishes TAKE synchronously without a server result", () => {
    const local = new LocalPgm();
    let called = false;
    local.subscribe(() => {
      called = true;
    });
    local.start(frame, "request-a");
    expect(called).toBe(true);
    expect(local.snapshot().active).toBe(frame);
    expect(local.snapshot().status).toBe("pending");
  });
  it("retains local display after old observations and an ambiguous failure", () => {
    const local = new LocalPgm();
    local.start(frame, "request-a");
    local.result("request-a", false);
    local.observe(observation(0));
    expect(local.snapshot().active).toBe(frame);
    expect(local.snapshot().status).toBe("uncertain");
    local.observe(observation(1, f.snapshot));
    expect(local.snapshot().status).toBe("confirmed");
  });
  it("rolls back a definite rejection but ignores an older request failure", () => {
    const local = new LocalPgm();
    local.start(frame, "request-b");
    local.result("request-a", true);
    expect(local.snapshot().active).toBe(frame);
    local.result("request-b", true);
    expect(local.snapshot().active).toBeNull();
  });
  it("only reacts to failures for the bound output command", () => {
    const local = new LocalPgm();
    local.start(frame, "request-a");
    local.bind("request-a", {
      id: "command-a",
      status: "accepted",
    } as PlayoutExecutionCommand);
    local.command({
      id: "command-old",
      status: "failed",
    } as PlayoutExecutionCommand);
    expect(local.snapshot().status).toBe("pending");
    local.command({
      id: "command-a",
      status: "unconfirmed",
    } as PlayoutExecutionCommand);
    expect(local.snapshot().active).toBe(frame);
    expect(local.snapshot().status).toBe("uncertain");
    local.command({
      id: "command-a",
      status: "failed",
    } as PlayoutExecutionCommand);
    expect(local.snapshot().active).toBeNull();
  });
  it("reconciles a newer different observed output and fences replacement sessions", () => {
    const local = new LocalPgm();
    local.start(frame, "request-a");
    local.observe(observation(1));
    expect(local.snapshot().active).toBeNull();
    local.start(frame, "request-b");
    local.observe(observation(0, f.blank, "run-b"));
    expect(local.snapshot().status).toBe("idle");
    expect(local.snapshot().active).toBeNull();
  });
  it("keeps optimistic blank CUT active across an intermediate observation while CUT is still pending", () => {
    const local = new LocalPgm();
    const blankFrame: LocalPgmFrame = {
      key: playoutOutputSnapshotKey(f.blank),
      snapshot: f.blank,
      sessionId: "run-a",
      epoch: 1,
      progress: 0,
    };
    local.start(blankFrame, "cut-req");
    local.bind("cut-req", {
      id: "cut-cmd",
      status: "accepted",
    } as PlayoutExecutionCommand);
    // An immediately preceding TAKE finished at progress=1 while cut-cmd is still pending.
    local.observe(observation(1, f.snapshot, "run-a", "cut-cmd"));
    expect(local.snapshot().active).toBe(blankFrame);
    expect(local.snapshot().status).toBe("pending");
    // Once CUT is applied at progress=2 with blank snapshot and no pending command, it confirms.
    local.observe(observation(2, f.blank, "run-a", null));
    expect(local.snapshot().active).toBe(blankFrame);
    expect(local.snapshot().status).toBe("confirmed");
  });
});
