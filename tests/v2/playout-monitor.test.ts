import { createHash } from "node:crypto";
import {
  buildPlayoutMonitorSummary,
  canonicalJson,
  createPlayoutLease,
  createPlayoutOutputSnapshot,
  createPlayoutSequence,
  PLAYOUT_OBSERVATION_TTL_MS,
  type PlayoutExecutionCommand,
  type PlayoutExecutionSession,
  type PlayoutMonitorDetail,
  type PlayoutMonitorPage,
  type PlayoutProject,
  playoutLayoutSchema,
  playoutMonitorDetailSchema,
  playoutMonitorPageSchema,
  playoutMonitorSummarySchema,
  playoutOutputSnapshotKey,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { authoringFixture } from "./fixtures/authoring";

const NOW = 50_000;
function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("fixture value missing");
  return value;
}
function fixture() {
  const { usage } = authoringFixture();
  usage.data.values["title-field"] = "private manuscript";
  let next = 0;
  const sequence = createPlayoutSequence(
    [usage],
    playoutLayoutSchema.parse({}),
    () => `generated-${++next}`,
    undefined,
    "방송 순서",
  );
  const project: PlayoutProject = {
    schemaVersion: 2,
    workspaceId: usage.workspaceId,
    id: "project-a",
    programId: null,
    title: "프로젝트 A",
    revision: 1,
    outlet: "1TV",
    airDate: null,
    status: "preparing",
    createdAt: "2026-10-03T00:00:00.000Z",
    updatedAt: "2026-10-03T00:00:00.000Z",
    source: {
      cuesheetId: usage.cuesheetId,
      title: "private source title",
      revision: 1,
      capturedAt: "2026-10-03T00:00:00.000Z",
      items: [usage],
    },
    sequences: [sequence],
  };
  const snapshot = createPlayoutOutputSnapshot({
    workspaceId: usage.workspaceId,
    projectId: project.id,
    profile: "hd",
  });
  const hash = createHash("sha256")
    .update(playoutOutputSnapshotKey(snapshot))
    .digest("hex");
  const session: PlayoutExecutionSession = {
    identity: {
      workspaceId: project.workspaceId,
      projectId: project.id,
      sessionId: "session-a",
      runId: "run-a",
      outputId: "output-a",
      profile: "hd",
      kind: "rehearsal",
      bindingRevision: 1,
    },
    revision: 1,
    sequence: 1,
    progress: 1,
    lease: {
      ...createPlayoutLease(),
      epoch: 1,
      claimed: true,
      holder: { actorId: "private actor", controllerId: "private controller" },
      expiresAtMs: NOW - 1,
    },
    armedSequence: { id: sequence.id, revision: 1, projectRevision: 1 },
    desired: { hash, snapshot: structuredClone(snapshot) },
    observed: {
      hash,
      snapshot,
      sequence: 1,
      bootId: "boot-a",
      confirmedAtMs: NOW,
    },
    pendingCommandId: null,
    reconciliationRequired: false,
    renderer: {
      bootId: "boot-a",
      generation: 1,
      restored: true,
      lastSeenAtMs: NOW,
    },
    createdAtMs: NOW,
  };
  return {
    project,
    session,
    pendingCommand: null,
    serverNowMs: NOW,
    rendererAuthorized: true,
  };
}
function page(): PlayoutMonitorPage {
  const input = fixture();
  return {
    workspaceId: input.project.workspaceId,
    outlet: "1TV",
    serverNowMs: NOW,
    items: [buildPlayoutMonitorSummary(input)],
    nextCursor: null,
  };
}
function detail(): PlayoutMonitorDetail {
  const input = fixture();
  return {
    workspaceId: input.project.workspaceId,
    serverNowMs: NOW,
    observation: buildPlayoutMonitorSummary(input),
    snapshot: input.session.observed.snapshot,
  };
}

describe("private PGM observation contract", () => {
  it("does not disclose source text, frozen inputs, assets or execution authority in the watch directory", () => {
    const input = fixture();
    const before = canonicalJson(input);
    const summary = buildPlayoutMonitorSummary(input);
    const serialized = canonicalJson(summary);
    for (const value of [
      "private manuscript",
      "private source title",
      "private actor",
      "private controller",
      '"snapshot"',
      '"input"',
      '"assets"',
      '"lease"',
      '"renderer"',
      '"data"',
    ])
      expect(serialized).not.toContain(value);
    expect(canonicalJson(input)).toBe(before);
    expect(summary.confirmation.state).toBe("confirmed");
    expect(summary.identity).toEqual(input.session.identity);
  });
  it("keeps observed progress while a newer CUT is accepted, without making receipt acceptance into an applied output", () => {
    const input = fixture();
    const pending: PlayoutExecutionCommand = {
      id: "pending-cut",
      sequence: 2,
      actorId: "private actor",
      controllerId: "private controller",
      epoch: 1,
      authorityRevision: 0,
      action: { kind: "cut" },
      status: "accepted",
      acceptedAtMs: NOW,
      expiresAtMs: NOW + 1_000,
      snapshotHash: input.session.observed.hash,
      snapshot: structuredClone(input.session.observed.snapshot),
      rendererBootId: null,
      rendererGeneration: null,
      readyAtMs: null,
      applyUntilMs: null,
      appliedAtMs: null,
      failedAtMs: null,
      reason: null,
    };
    input.session.sequence = 2;
    input.session.pendingCommandId = pending.id;
    const summary = buildPlayoutMonitorSummary({
      ...input,
      pendingCommand: pending,
    });
    expect(summary.progress).toBe(1);
    expect(summary.observed.sequence).toBe(1);
    expect(summary.issuedSequence).toBe(2);
    expect(summary.pending).toEqual({
      id: pending.id,
      sequence: 2,
      status: "accepted",
      kind: "cut",
      acceptedAtMs: NOW,
    });
    expect(canonicalJson(summary)).not.toContain('"snapshot"');
  });
  it.each([
    [PLAYOUT_OBSERVATION_TTL_MS, "confirmed", null],
    [PLAYOUT_OBSERVATION_TTL_MS + 1, "unconfirmed", "stale"],
    [-1, "unconfirmed", "clock_mismatch"],
  ])(
    "checks the actual receipt clock boundary at %dms",
    (elapsed, state, reason) => {
      const summary = buildPlayoutMonitorSummary({
        ...fixture(),
        serverNowMs: NOW + elapsed,
      });
      expect(summary.confirmation).toEqual({
        state,
        reason,
        lastConfirmedAtMs: NOW,
      });
    },
  );
  it("preserves last observed identity while invalid renderer authority makes it unconfirmed", () => {
    const input = fixture();
    const summary = buildPlayoutMonitorSummary({
      ...input,
      rendererAuthorized: false,
    });
    expect(summary.observed.hash).toBe(input.session.observed.hash);
    expect(summary.confirmation.reason).toBe("renderer_authority_unavailable");
    expect(summary.confirmation.state).toBe("unconfirmed");
  });
  it("treats a new unrestored boot as unconfirmed rather than deleting the last observation", () => {
    const input = fixture();
    input.session.renderer = {
      bootId: "boot-new",
      generation: 2,
      restored: false,
      lastSeenAtMs: NOW,
    };
    const summary = buildPlayoutMonitorSummary(input);
    expect(summary.observed.bootId).toBe("boot-a");
    expect(summary.confirmation.reason).toBe("restoring");
  });
  it("never manufactures output from an edited project label or sequence", () => {
    const input = fixture();
    input.project.title = "수정한 프로젝트 이름";
    input.project.revision = 2;
    required(required(input.project.sequences[0]).blocks[0]).startGu += 5;
    const summary = buildPlayoutMonitorSummary(input);
    expect(summary.project.title).toBe(input.project.title);
    expect(summary.observed.layerCount).toBe(0);
    expect(summary.observed.hash).toBe(input.session.observed.hash);
  });
  it("rejects a project/session identity mismatch instead of labeling a foreign output", () => {
    const input = fixture();
    input.project.id = "foreign-project";
    expect(() => buildPlayoutMonitorSummary(input)).toThrow(
      "playout_monitor_identity_mismatch",
    );
  });
  it("rejects a missing pending ledger", () => {
    const input = fixture();
    input.session.pendingCommandId = "missing";
    expect(() => buildPlayoutMonitorSummary(input)).toThrow(
      "playout_monitor_pending_mismatch",
    );
  });
  it.each(["workspace", "outlet", "duplicate"] as const)(
    "fences directory %s mixing",
    (kind) => {
      const value = page();
      if (kind === "workspace") value.workspaceId = "foreign-space";
      if (kind === "outlet") value.outlet = "2TV";
      if (kind === "duplicate")
        value.items.push(structuredClone(required(value.items[0])));
      expect(playoutMonitorPageSchema.safeParse(value).success).toBe(false);
    },
  );
  it("rejects a forged current confirmation from an earlier response clock", () => {
    const value = page();
    value.serverNowMs = NOW + PLAYOUT_OBSERVATION_TTL_MS + 1;
    expect(playoutMonitorPageSchema.safeParse(value).success).toBe(false);
    required(value.items[0]).confirmation = {
      state: "unconfirmed",
      reason: "stale",
      lastConfirmedAtMs: NOW,
    };
    expect(playoutMonitorPageSchema.safeParse(value).success).toBe(true);
  });
  it("rejects partial-page cursors and accepts a bounded complete page with an exact next position", () => {
    const value = page();
    value.nextCursor = "session-a";
    expect(playoutMonitorPageSchema.safeParse(value).success).toBe(false);
    value.items = Array.from({ length: 25 }, (_, n) => ({
      ...structuredClone(required(value.items[0])),
      identity: {
        ...required(value.items[0]).identity,
        sessionId: `session-${n}`,
      },
    }));
    value.nextCursor = "session-24";
    expect(playoutMonitorPageSchema.safeParse(value).success).toBe(true);
  });
  it.each(["workspace", "project", "profile", "count"] as const)(
    "rejects detail %s mismatches before reconstruction",
    (kind) => {
      const value = detail();
      if (kind === "workspace") value.workspaceId = "foreign-space";
      if (kind === "project")
        value.observation.identity.projectId = value.observation.project.id =
          "foreign-project";
      if (kind === "profile") value.observation.identity.profile = "uhd";
      if (kind === "count") value.observation.observed.layerCount = 1;
      expect(playoutMonitorDetailSchema.safeParse(value).success).toBe(false);
    },
  );
  it("rejects falsely advanced progress and injected execution secrets in watch metadata", () => {
    const summary = buildPlayoutMonitorSummary(fixture());
    expect(
      playoutMonitorSummarySchema.safeParse({ ...summary, progress: 2 })
        .success,
    ).toBe(false);
    expect(
      playoutMonitorSummarySchema.safeParse({
        ...summary,
        rendererToken: "private secret",
      }).success,
    ).toBe(false);
    expect(
      playoutMonitorDetailSchema.safeParse({
        ...detail(),
        desired: { snapshot: {} },
      }).success,
    ).toBe(false);
  });
});
