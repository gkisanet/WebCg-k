import { createHash } from "node:crypto";
import {
  armPlayoutSequenceSchema,
  createPlayoutLease,
  createPlayoutOutputSnapshot,
  type PlayoutExecutionSession,
  playoutExecuteSchema,
  playoutExecutionLeaseRequestSchema,
  playoutExecutionSessionSchema,
  playoutOutputSnapshotKey,
  playoutRendererAppliedSchema,
  playoutRendererReportSchema,
  takePlayoutOutputSnapshot,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { nativeMotionSessionFixture } from "./fixtures/native-motion-session";

function fixture(): PlayoutExecutionSession {
  const snapshot = createPlayoutOutputSnapshot({
    workspaceId: "space",
    projectId: "project",
    profile: "hd",
  });
  const hash = createHash("sha256")
    .update(playoutOutputSnapshotKey(snapshot))
    .digest("hex");
  return {
    identity: {
      workspaceId: "space",
      projectId: "project",
      runId: "run",
      sessionId: "session",
      outputId: "output",
      kind: "rehearsal",
      profile: "hd",
      bindingRevision: 1,
    },
    revision: 1,
    sequence: 0,
    progress: 0,
    lease: createPlayoutLease(),
    armedSequence: { id: "sequence", revision: 1, projectRevision: 1 },
    desired: { hash, snapshot },
    observed: {
      hash,
      snapshot: structuredClone(snapshot),
      sequence: 0,
      bootId: null,
      confirmedAtMs: null,
    },
    renderer: null,
    pendingCommandId: null,
    reconciliationRequired: false,
    createdAtMs: 1,
  };
}

describe("durable rehearsal execution contract", () => {
  it("validates the server timestamp separately from complete, bounded motion poses", () => {
    const f = nativeMotionSessionFixture();
    const session = fixture();
    session.identity.workspaceId = f.project.workspaceId;
    const snapshot = takePlayoutOutputSnapshot(
      createPlayoutOutputSnapshot({
        workspaceId: f.project.workspaceId,
        projectId: f.project.id,
        profile: "hd",
      }),
      f.prepare(),
    );
    session.desired.snapshot = snapshot;
    session.observed.snapshot = snapshot;
    session.observed.motion = [
      {
        blockId: f.block().id,
        step: "intro",
        timeMs: 150,
        playing: true,
        sampledAtMs: 123,
      },
    ];
    expect(playoutExecutionSessionSchema.safeParse(session).success).toBe(true);
    const sample = session.observed.motion[0];
    if (!sample) throw Error("motion sample missing");
    sample.timeMs = 301;
    expect(playoutExecutionSessionSchema.safeParse(session).success).toBe(
      false,
    );
    delete session.observed.motion;
    expect(playoutExecutionSessionSchema.safeParse(session).success).toBe(
      false,
    );
  });
  it("keeps an unobserved empty desired state distinct from renderer confirmation", () => {
    const result = playoutExecutionSessionSchema.parse(fixture());
    expect(result.observed.confirmedAtMs).toBeNull();
    expect(result.renderer).toBeNull();
    expect(result.identity.kind).toBe("rehearsal");
  });
  it("does not infer applied progress from the largest accepted command", () => {
    const session = fixture();
    session.sequence = 20;
    expect(playoutExecutionSessionSchema.parse(session).progress).toBe(0);
    session.progress = 20;
    expect(() => playoutExecutionSessionSchema.parse(session)).toThrow();
  });
  it.each(["workspaceId", "projectId", "profile"] as const)(
    "rejects a desired snapshot with different %s",
    (key) => {
      const session = fixture();
      if (key === "profile") session.desired.snapshot.profile = "uhd";
      else session.desired.snapshot[key] = "other";
      expect(() => playoutExecutionSessionSchema.parse(session)).toThrow();
    },
  );
  it("rejects confirmed progress ahead of the durable command ledger", () => {
    const session = fixture();
    session.progress = session.observed.sequence = 1;
    expect(() => playoutExecutionSessionSchema.parse(session)).toThrow();
  });
  it("contains neither renderer credentials nor caller supplied approval", () => {
    expect(() =>
      playoutExecutionSessionSchema.parse({
        ...fixture(),
        rendererToken: "secret",
      }),
    ).toThrow();
    expect(() =>
      playoutExecutionSessionSchema.parse({ ...fixture(), approved: true }),
    ).toThrow();
  });
  it("allows a new boot to be unconfirmed while retaining the previous committed snapshot", () => {
    const session = fixture();
    session.observed.bootId = "old-boot";
    session.observed.confirmedAtMs = 10;
    session.renderer = {
      bootId: "new-boot",
      generation: 2,
      lastSeenAtMs: 11,
      restored: false,
    };
    const parsed = playoutExecutionSessionSchema.parse(session);
    expect(parsed.observed.bootId).toBe("old-boot");
    expect(parsed.renderer?.restored).toBe(false);
  });
  it("requires target controller only for a transfer and current epoch outside initial join", () => {
    expect(
      playoutExecutionLeaseRequestSchema.parse({
        kind: "join",
        controllerId: "tab",
      }).kind,
    ).toBe("join");
    expect(() =>
      playoutExecutionLeaseRequestSchema.parse({
        kind: "takeover",
        controllerId: "tab",
      }),
    ).toThrow();
    expect(() =>
      playoutExecutionLeaseRequestSchema.parse({
        kind: "transfer",
        controllerId: "tab",
        expectedEpoch: 1,
      }),
    ).toThrow();
    expect(() =>
      playoutExecutionLeaseRequestSchema.parse({
        kind: "renew",
        controllerId: "tab",
        expectedEpoch: 1,
        targetControllerId: "other",
      }),
    ).toThrow();
  });
  it("binds TAKE to the fixed preparation, expected actual progress and observed hash", () => {
    const request = {
      controllerId: "tab",
      epoch: 1,
      expectedProgress: 3,
      expectedObservedHash: "1".repeat(64),
      expiresAtMs: 100,
      command: {
        kind: "take",
        preparationId: "preparation",
        digest: "2".repeat(64),
        retireBlockIds: ["previous-root"],
      },
    };
    expect(playoutExecuteSchema.parse(request).command.kind).toBe("take");
    expect(() =>
      playoutExecuteSchema.parse({ ...request, approved: true }),
    ).toThrow();
    expect(() =>
      playoutExecuteSchema.parse({ ...request, expectedObservedHash: "" }),
    ).toThrow();
    expect(() =>
      playoutExecuteSchema.parse({
        ...request,
        command: { kind: "take", preparationId: "preparation" },
      }),
    ).toThrow();
  });
  it.each(["out", "cut"] as const)(
    "rejects an implicit cross-project %s scope",
    (kind) => {
      const request = {
        controllerId: "tab",
        epoch: 1,
        expectedProgress: 0,
        expectedObservedHash: "1".repeat(64),
        expiresAtMs: 100,
        command: kind === "cut" ? { kind } : { kind, blockId: "block" },
      };
      expect(playoutExecuteSchema.parse(request).command.kind).toBe(kind);
      expect(() =>
        playoutExecuteSchema.parse({
          ...request,
          command: { ...request.command, allProjects: true },
        }),
      ).toThrow();
    },
  );
  it("requires explicit expected project revision and progress to arm a copied sequence", () => {
    const request = {
      controllerId: "tab",
      epoch: 1,
      expectedProgress: 0,
      expectedRevision: 5,
      sequenceId: "copy",
    };
    expect(armPlayoutSequenceSchema.parse(request).sequenceId).toBe("copy");
    expect(() =>
      armPlayoutSequenceSchema.parse({ ...request, approved: true }),
    ).toThrow();
    expect(() =>
      armPlayoutSequenceSchema.parse({ ...request, expectedRevision: 0 }),
    ).toThrow();
  });
  it("distinguishes restoring an empty state from applying a new command", () => {
    const restore = {
      kind: "restore",
      bootId: "boot",
      generation: 1,
      sequence: 0,
      snapshotHash: "1".repeat(64),
    };
    expect(playoutRendererAppliedSchema.parse(restore).kind).toBe("restore");
    expect(() =>
      playoutRendererAppliedSchema.parse({ ...restore, kind: "command" }),
    ).toThrow();
    expect(() =>
      playoutRendererAppliedSchema.parse({
        ...restore,
        commandId: "new-command",
      }),
    ).toThrow();
  });
  it("does not accept a renderer report without exact boot, generation and snapshot hash", () => {
    const report = {
      bootId: "boot",
      generation: 1,
      commandId: "command",
      sequence: 1,
      snapshotHash: "1".repeat(64),
    };
    expect(playoutRendererReportSchema.parse(report).sequence).toBe(1);
    expect(() =>
      playoutRendererReportSchema.parse({ ...report, generation: 0 }),
    ).toThrow();
    expect(() =>
      playoutRendererReportSchema.parse({ ...report, snapshotHash: "state" }),
    ).toThrow();
    expect(() =>
      playoutRendererReportSchema.parse({ ...report, approved: true }),
    ).toThrow();
  });
});
