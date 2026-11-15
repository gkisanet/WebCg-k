import type { PlayoutExecutionSession } from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { outputControlState } from "../../apps/studio/src/features/playout/output-control-state";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

const f = htmlTransitionFixture();
function fixture() {
  const session = {
    identity: { kind: "rehearsal", sessionId: "session" },
    sequence: 4,
    progress: 4,
    observed: {
      snapshot: f.blank,
      hash: "blank",
      sequence: 4,
      confirmedAtMs: 100,
      bootId: "boot",
    },
    desired: { snapshot: f.blank, hash: "blank" },
    renderer: { restored: true, bootId: "boot", lastSeenAtMs: 100 },
    pendingCommandId: null,
    reconciliationRequired: false,
  } as PlayoutExecutionSession;
  const command = {
    id: "cut",
    sequence: 4,
    action: { kind: "cut" as const },
    status: "applied" as const,
  };
  return {
    mode: "rehearsal" as const,
    session,
    command,
    cutBusy: false,
    uncertain: false,
  };
}
describe("unified output control state", () => {
  it("keeps the observed output visible for only this tab's exact reservation", () => {
    const input = fixture();
    input.session.pendingCommandId = "reserved";
    input.session.desired.hash = "next";
    expect(
      outputControlState({ ...input, reservedCommandId: "reserved" }, 100)
        .label,
    ).toBe("출력 없음");
    expect(
      outputControlState({ ...input, reservedCommandId: "different" }, 100)
        .label,
    ).toBe("출력 확인 중");
    input.session.pendingCommandId = null;
    expect(
      outputControlState({ ...input, reservedCommandId: null }, 100).label,
    ).toBe("출력 확인 중");
  });
  it("reports administrative termination without claiming renderer confirmation", () => {
    const input = fixture();
    input.session.forcedStop = { atMs: 200, actorId: "operator" };
    input.session.renderer = null;
    expect(outputControlState(input, 300)).toMatchObject({
      tone: "stopped",
      label: "강제 종료됨",
    });
    expect(input.session.observed.confirmedAtMs).toBe(100);
  });
  it("confirms stopped from applied CUT and current empty output", () => {
    expect(outputControlState(fixture(), 100)).toMatchObject({
      tone: "stopped",
      label: "중단됨",
      cutPending: false,
    });
  });
  it.each(["accepted", "preparing"] as const)(
    "does not claim stopped for a %s CUT even with an empty observation",
    (status) => {
      const input = fixture();
      input.session.pendingCommandId = "cut";
      expect(
        outputControlState(
          { ...input, command: { ...input.command, status } },
          100,
        ),
      ).toMatchObject({ label: "중단 확인 중", cutPending: true });
    },
  );
  it.each(["failed", "unconfirmed"] as const)(
    "does not hide a %s CUT behind previously empty output",
    (status) => {
      const input = fixture();
      input.session.progress = 3;
      expect(
        outputControlState(
          { ...input, command: { ...input.command, status } },
          100,
        ),
      ).toMatchObject({
        tone: "warning",
        label: status === "failed" ? "중단 실패" : "중단 미확인",
      });
    },
  );
  it.each([
    [
      (s: PlayoutExecutionSession) => {
        s.observed.bootId = "old-boot";
      },
      "출력 확인 중",
    ],
    [
      (s: PlayoutExecutionSession) => {
        s.observed.confirmedAtMs = null;
      },
      "출력 확인 중",
    ],
    [
      (s: PlayoutExecutionSession) => {
        s.renderer = null;
      },
      "연결 대기",
    ],
    [
      (s: PlayoutExecutionSession) => {
        s.reconciliationRequired = true;
      },
      "출력 미확인",
    ],
    [
      (s: PlayoutExecutionSession) => {
        s.desired.hash = "different";
      },
      "출력 확인 중",
    ],
  ] as const)(
    "rejects stale or mismatched completion evidence %#",
    (change, label) => {
      const input = fixture();
      change(input.session);
      expect(outputControlState(input, 100).label).toBe(label);
    },
  );
  it("shows the selected mode and actual graphic count, never the prepared candidate", () => {
    const input = fixture();
    input.session.observed.snapshot = f.snapshot;
    expect(outputControlState(input, 100).label).toBe("리허설 중 · 1개");
    input.session.identity.kind = "live";
    expect(outputControlState({ ...input, mode: "live" }, 100).label).toBe(
      "본방 송출 중 · 1개",
    );
    expect(outputControlState(input, 100).label).toBe("전환 확인 중");
  });
  it("shows an idle connected output independently from a stopped command", () => {
    expect(outputControlState({ ...fixture(), command: null }, 100).label).toBe(
      "출력 없음",
    );
    expect(
      outputControlState({ ...fixture(), session: null, command: null }, 100)
        .label,
    ).toBe("출력 대기");
  });
  it("shows uncertainty, lost connection and pending request without claiming completion", () => {
    expect(
      outputControlState({ ...fixture(), uncertain: true }, 100).label,
    ).toBe("출력 미확인");
    expect(outputControlState({ ...fixture(), cutBusy: true }, 100).label).toBe(
      "중단 요청 중",
    );
    expect(outputControlState(fixture(), 6100).label).toBe("연결 끊김");
  });
});
