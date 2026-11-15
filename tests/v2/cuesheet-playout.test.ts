import { createHash } from "node:crypto";
import {
  buildCuesheetPlayoutSession,
  buildPlayoutOutputCandidate,
  type CuesheetItem,
  copyPlayoutSequence,
  createPlayoutLease,
  createPlayoutOutputSnapshot,
  createPlayoutSequence,
  cuesheetPlayoutSessionSummarySchema,
  cuesheetPlayoutStatusSchema,
  type GraphicUsage,
  isCuesheetGraphic,
  outPlayoutOutputSnapshot,
  PLAYOUT_OBSERVATION_TTL_MS,
  type PlayoutExecutionCommand,
  type PlayoutExecutionSession,
  type PlayoutOutputAsset,
  type PlayoutOutputSnapshot,
  parseCuesheetItem,
  parsePlayoutOutputPreparation,
  playoutExecutionCommandSchema,
  playoutExecutionSessionSchema,
  playoutLayoutSchema,
  playoutObservationConfirmation,
  playoutOutputPreparationPayload,
  playoutOutputSnapshotKey,
  playoutProjectSchema,
  takePlayoutOutputSnapshot,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { authoringFixture } from "./fixtures/authoring";
import {
  nativePlayoutInput,
  nativePlayoutUsage,
} from "./helpers/native-playout";

const NOW = 50_000;
const PRIVATE_TEXT =
  "검사 전용 문구 전체 · 개인정보를 포함할 수 있는 방송 입력";
type ProjectionInput = Parameters<typeof buildCuesheetPlayoutSession>[0];

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("fixture value missing");
  return value;
}

function hash(snapshot: PlayoutOutputSnapshot) {
  return createHash("sha256")
    .update(playoutOutputSnapshotKey(snapshot))
    .digest("hex");
}

/** Public builders freeze synthetic media and allocate distinct block/instance IDs.
 * These are observed-state fixtures, not proof of a browser or device output. */
function fixture() {
  const { publication, usage } = authoringFixture();
  const item = (id: string, parentId: string | null): GraphicUsage => ({
    ...structuredClone(usage),
    id,
    parentId,
    title: `${id} 원래 이름`,
    instance: {
      ...structuredClone(usage.instance),
      id: `source-instance-${id}`,
    },
    data: { revision: 1, values: { "title-field": PRIVATE_TEXT } },
  });
  const items: CuesheetItem[] = [
    parseCuesheetItem({
      schemaVersion: 1,
      kind: "section",
      workspaceId: usage.workspaceId,
      cuesheetId: usage.cuesheetId,
      id: "section-a",
      revision: 1,
      title: "첫 섹션",
      parentId: null,
    }),
    item("hold", null),
    item("child", "hold"),
    item("next", "hold"),
    item("persistent", null),
  ].map(parseCuesheetItem);
  let allocated = 0;
  const nextId = () => `allocated-${++allocated}`;
  const sequence = createPlayoutSequence(
    items,
    playoutLayoutSchema.parse({}),
    nextId,
    undefined,
    "프로젝트 기본 순서",
  );
  const project = playoutProjectSchema.parse({
    schemaVersion: 2,
    id: "project-a",
    workspaceId: usage.workspaceId,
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
      title: "제작 큐시트",
      revision: 1,
      capturedAt: "2026-10-03T00:00:00.000Z",
      items,
    },
    sequences: [sequence],
  });
  const block = (sourceId: string, sequenceId = sequence.id) => {
    const result = project.sequences
      .find((s) => s.id === sequenceId)
      ?.blocks.find((b) => b.sourceItemId === sourceId);
    if (!result) throw new Error("fixture block missing");
    return result;
  };
  let preparationNo = 0;
  const prepare = (sourceId: string, sequenceId = sequence.id) => {
    const candidate = buildPlayoutOutputCandidate(
      project,
      {
        expectedRevision: project.revision,
        sequenceId,
        blockId: block(sourceId, sequenceId).id,
        profile: "hd",
      },
      {
        publications: [publication],
        dataAssets: {
          schemaVersion: 1,
          workspaceId: project.workspaceId,
          assets: [],
          assetFamilies: [],
        },
      },
    );
    const assets: PlayoutOutputAsset[] = [];
    for (const { input } of candidate.layers) {
      for (const descriptor of nativePlayoutInput(input).document.fonts)
        if (!assets.some((a) => a.id === descriptor.id))
          assets.push({
            kind: "font",
            id: descriptor.id,
            revision: descriptor.revision,
            descriptor,
            sha256: "1".repeat(64),
            byteLength: 100,
          });
      for (const descriptor of nativePlayoutInput(input).document.assets)
        if (!assets.some((a) => a.id === descriptor.id))
          assets.push({
            kind: "image",
            id: descriptor.id,
            revision: descriptor.revision,
            descriptor,
            sha256:
              nativePlayoutInput(input)
                .document.assetFamilies.flatMap((family) => family.variants)
                .find(
                  (variant) =>
                    variant.asset.id === descriptor.id &&
                    variant.asset.revision === descriptor.revision,
                )?.sha256 ?? "2".repeat(64),
            byteLength: 100,
          });
    }
    return parsePlayoutOutputPreparation({
      id: `preparation-${++preparationNo}`,
      createdAt: "2026-10-03T00:00:00.000Z",
      status: "candidate",
      candidate,
      assets,
      digest: createHash("sha256")
        .update(playoutOutputPreparationPayload({ candidate, assets }))
        .digest("hex"),
    });
  };
  const blank = createPlayoutOutputSnapshot({
    workspaceId: project.workspaceId,
    projectId: project.id,
    profile: "hd",
  });
  const active = takePlayoutOutputSnapshot(
    takePlayoutOutputSnapshot(blank, prepare("child")),
    prepare("persistent"),
  );
  const sessionFor = (snapshot: PlayoutOutputSnapshot = active) => {
    const progress = snapshot.layers.length ? 2 : 0;
    return playoutExecutionSessionSchema.parse({
      identity: {
        workspaceId: snapshot.workspaceId,
        projectId: snapshot.projectId,
        runId: "run-a",
        sessionId: "session-a",
        outputId: "output-a",
        profile: snapshot.profile,
        kind: "rehearsal",
        bindingRevision: 1,
      },
      revision: 4,
      sequence: progress,
      progress,
      lease: createPlayoutLease(),
      armedSequence: { id: sequence.id, revision: 1, projectRevision: 1 },
      desired: { hash: hash(snapshot), snapshot: structuredClone(snapshot) },
      observed: {
        hash: hash(snapshot),
        snapshot: structuredClone(snapshot),
        sequence: progress,
        bootId: "boot-a",
        confirmedAtMs: NOW,
      },
      renderer: {
        bootId: "boot-a",
        generation: 1,
        lastSeenAtMs: NOW,
        restored: true,
      },
      pendingCommandId: null,
      reconciliationRequired: false,
      createdAtMs: 0,
    });
  };
  const session = sessionFor();
  const summary = (overrides: Partial<ProjectionInput> = {}) =>
    buildCuesheetPlayoutSession({
      cuesheetId: usage.cuesheetId,
      items,
      project,
      session,
      serverNowMs: NOW,
      rendererAuthorized: true,
      pendingCommand: null,
      ...overrides,
    });
  return {
    items,
    project,
    sequence,
    nextId,
    block,
    prepare,
    blank,
    active,
    session,
    sessionFor,
    summary,
  };
}

function pending(
  session: PlayoutExecutionSession,
  snapshot: PlayoutOutputSnapshot,
  status: PlayoutExecutionCommand["status"] = "accepted",
): PlayoutExecutionCommand {
  return playoutExecutionCommandSchema.parse({
    id: "pending-command",
    sequence: session.sequence + 1,
    actorId: "private-command-actor",
    controllerId: "private-controller-tab",
    epoch: 1,
    authorityRevision: 12,
    action: {
      kind: "take",
      preparationId: "private-preparation",
      digest: "3".repeat(64),
    },
    status,
    acceptedAtMs: NOW,
    expiresAtMs: NOW + 10_000,
    snapshotHash: hash(snapshot),
    snapshot,
    rendererBootId: null,
    rendererGeneration: null,
    readyAtMs: null,
    applyUntilMs: null,
    appliedAtMs: null,
    failedAtMs: null,
    reason: null,
  });
}

describe("cuesheet projection of observed playout", () => {
  it("maps allocated block/usage IDs to the original source item, not a current row number", () => {
    const f = fixture();
    const layer = f
      .summary()
      .observed.layers.find((candidate) => candidate.sourceItemId === "child");
    expect(layer).toMatchObject({
      blockId: f.block("child").id,
      instanceId: nativePlayoutUsage(f.block("child").usage).instance.id,
      sourceItemId: "child",
      sourceItemRevision: 1,
      sourceSectionId: "section-a",
      title: "child 원래 이름",
      currentTitle: "child 원래 이름",
      sourcePresent: true,
      sourceChanged: false,
      sourceSectionPresent: true,
    });
    expect(f.block("child").usage.id).toBe(f.block("child").id);
    expect(f.block("child").usage.id).not.toBe("child");
    expect(layer?.instanceId).not.toBe("source-instance-child");
    expect(
      f.summary().observed.layers.some((l) => l.sourceItemId === "next"),
    ).toBe(false);
  });

  it("reordering and renaming current rows preserves observed order and frozen names", () => {
    const f = fixture();
    const baseline = f.summary();
    const items = ["section-a", "persistent", "hold", "next", "child"].map(
      (id) => structuredClone(required(f.items.find((item) => item.id === id))),
    );
    const child = items.find((item) => item.id === "child");
    if (!child) throw new Error("fixture source child");
    child.title = "현재 큐시트에서 바꾼 이름";
    child.revision++;
    const result = f.summary({ items });
    expect(result.observed.layers.map((l) => l.blockId)).toEqual(
      baseline.observed.layers.map((l) => l.blockId),
    );
    expect(
      result.observed.layers.find((l) => l.sourceItemId === "child"),
    ).toMatchObject({
      title: "child 원래 이름",
      currentTitle: "현재 큐시트에서 바꾼 이름",
      sourceChanged: true,
      sourcePresent: true,
    });
    expect(result.observed.hash).toBe(baseline.observed.hash);
  });

  it.each(["id", "revision"] as const)(
    "a replaced publication %s is changed even when a legacy source counter stayed equal",
    (field) => {
      const f = fixture();
      const items = structuredClone(f.items);
      const child = items.find((item) => item.id === "child");
      if (!child || !isCuesheetGraphic(child))
        throw new Error("fixture source child");
      if (field === "id") child.instance.definitionRef.id = "other-graphic";
      else child.instance.definitionRef.revision++;
      const result = f.summary({ items });
      expect(
        result.observed.layers.find((layer) => layer.sourceItemId === "child"),
      ).toMatchObject({ sourceChanged: true, sourcePresent: true });
      expect(result.observed.hash).toBe(f.summary().observed.hash);
    },
  );

  it("deleted source rows/sections remain traceable as the last observed output", () => {
    const f = fixture();
    const items = f.items.filter(
      (item) => !["section-a", "child"].includes(item.id),
    );
    const result = f.summary({ items });
    expect(result.observed.totalOutputCount).toBe(3);
    expect(
      result.observed.layers.find((l) => l.sourceItemId === "child"),
    ).toMatchObject({
      sourceItemId: "child",
      sourceSectionId: "section-a",
      sourcePresent: false,
      currentTitle: null,
      sourceChanged: false,
      sourceSectionPresent: false,
    });
    expect(result.confirmation.state).toBe("confirmed");
  });

  it("latest project text, layout and sequence copies do not replace observed material", () => {
    const f = fixture();
    const observed = f.summary().observed;
    const child = f.block("child");
    child.usage.title = "프로젝트의 아직 송출하지 않은 이름";
    nativePlayoutUsage(child.usage).data.values["title-field"] =
      "프로젝트 미송출 새 문구";
    nativePlayoutUsage(child.usage).data.revision++;
    child.revision++;
    child.startGu++;
    f.project.revision++;
    f.project.sequences.push(
      copyPlayoutSequence(
        required(f.project.sequences[0]),
        "긴급 복사본",
        f.nextId,
      ),
    );
    expect(f.summary().observed).toEqual(observed);
    expect(f.summary().project.importedCuesheetRevision).toBe(1);
    expect(
      nativePlayoutInput(
        f.session.observed.snapshot.layers.find((l) => l.blockId === child.id)
          ?.input,
      ).data.values["title-field"],
    ).toBe(PRIVATE_TEXT);
  });

  it("keeps parent, child, unrelated root and duplicate-sequence instances separate", () => {
    const f = fixture();
    const copied = copyPlayoutSequence(
      required(f.project.sequences[0]),
      "긴급 순서",
      f.nextId,
    );
    f.project.sequences.push(copied);
    const active = takePlayoutOutputSnapshot(
      f.active,
      f.prepare("child", copied.id),
    );
    const result = f.summary({ session: f.sessionFor(active) });
    expect(result.observed.totalOutputCount).toBe(5);
    const children = result.observed.layers.filter(
      (l) => l.sourceItemId === "child",
    );
    expect(children).toHaveLength(2);
    expect(new Set(children.map((l) => l.blockId)).size).toBe(2);
    expect(new Set(children.map((l) => l.instanceId)).size).toBe(2);
    expect(new Set(children.map((l) => l.sequenceRef.id))).toEqual(
      new Set([f.sequence.id, copied.id]),
    );
    for (const child of children)
      expect(
        result.observed.layers.find((l) => l.blockId === child.parentBlockId)
          ?.sourceItemId,
      ).toBe("hold");
    expect(
      result.observed.layers.filter((l) => l.sourceItemId === "persistent"),
    ).toHaveLength(1);
    const childOut = outPlayoutOutputSnapshot(
      active,
      required(children[1]).blockId,
    );
    const after = f.summary({ session: f.sessionFor(childOut) });
    expect(
      after.observed.layers.filter((l) => l.sourceItemId === "child"),
    ).toHaveLength(1);
    expect(
      after.observed.layers.filter((l) => l.sourceItemId === "hold"),
    ).toHaveLength(2);
  });

  it.each(["accepted", "preparing", "unconfirmed"] as const)(
    "%s TAKE and desired layers cannot manufacture active rows or applied progress",
    (status) => {
      const f = fixture();
      const session = f.sessionFor(f.blank);
      const command = pending(session, f.active, status);
      session.sequence = command.sequence;
      session.pendingCommandId = command.id;
      session.desired = { hash: command.snapshotHash, snapshot: f.active };
      const result = f.summary({
        session: playoutExecutionSessionSchema.parse(session),
        pendingCommand: command,
      });
      expect(result.observed.layers).toEqual([]);
      expect(result.observed.totalOutputCount).toBe(0);
      expect(result.progress).toBe(0);
      expect(result.issuedSequence).toBe(1);
      expect(result.pending).toEqual({
        id: command.id,
        sequence: 1,
        status,
        kind: "take",
        acceptedAtMs: NOW,
      });
    },
  );

  it("a pending CUT retains the previous observed layers until the renderer confirms it", () => {
    const f = fixture();
    const command = pending(f.session, f.blank);
    command.action = { kind: "cut" };
    f.session.sequence = command.sequence;
    f.session.pendingCommandId = command.id;
    f.session.desired = { hash: command.snapshotHash, snapshot: f.blank };
    const result = f.summary({ pendingCommand: command });
    expect(result.observed.layers).toHaveLength(3);
    expect(result.observed.hash).toBe(hash(f.active));
    expect(result.progress).toBe(2);
    expect(result.pending?.kind).toBe("cut");
  });

  it("filters by frozen source origin even after the project's source changes", () => {
    const f = fixture();
    const copied = copyPlayoutSequence(
      required(f.project.sequences[0]),
      "다른 회차",
      f.nextId,
    );
    for (const b of copied.blocks) {
      b.usage.cuesheetId = "cue-other";
      if (b.sourceOrigin?.kind === "cue")
        b.sourceOrigin.cuesheetId = "cue-other";
    }
    f.project.sequences.push(copied);
    f.project.source.cuesheetId = "cue-other";
    f.project.source.items = f.project.source.items.map((item) => ({
      ...item,
      cuesheetId: "cue-other",
    }));
    const mixed = takePlayoutOutputSnapshot(
      f.active,
      f.prepare("persistent", copied.id),
    );
    const session = f.sessionFor(mixed);
    const original = f.summary({ session });
    expect(original.observed.totalOutputCount).toBe(4);
    expect(original.observed.layers).toHaveLength(3);
    expect(original.project.importedCuesheetRevision).toBeNull();
    const other = f.summary({
      session,
      cuesheetId: "cue-other",
      items: f.project.source.items,
    });
    expect(other.observed.totalOutputCount).toBe(4);
    expect(other.observed.layers).toHaveLength(1);
    expect(other.observed.layers[0]?.sequenceRef.id).toBe(copied.id);
    expect(other.project.importedCuesheetRevision).toBe(1);
    const absent = f.summary({ session, cuesheetId: "cue-absent", items: [] });
    expect(absent.observed.layers).toEqual([]);
    expect(absent.observed.totalOutputCount).toBe(4);
  });

  it.each(["workspaceId", "projectId"] as const)(
    "rejects a separately valid session in a different %s",
    (key) => {
      const f = fixture();
      const blank = structuredClone(f.blank);
      blank[key] = "different-scope";
      expect(() => f.summary({ session: f.sessionFor(blank) })).toThrow(
        "cuesheet_playout_identity_mismatch",
      );
    },
  );

  it.each(["workspaceId", "cuesheetId"] as const)(
    "rejects a current row in a different %s",
    (key) => {
      const f = fixture();
      const items = structuredClone(f.items);
      required(items[0])[key] = "different-scope";
      items.forEach(parseCuesheetItem);
      expect(() => f.summary({ items })).toThrow(
        "cuesheet_playout_identity_mismatch",
      );
    },
  );

  it.each(["id", "workspaceId", "projectId", "profile"] as const)(
    "rejects a pending receipt with a different %s",
    (key) => {
      const f = fixture();
      const snapshot = structuredClone(f.blank);
      if (key === "profile") snapshot.profile = "uhd";
      else if (key !== "id") snapshot[key] = "different-scope";
      const command = pending(f.session, snapshot);
      f.session.pendingCommandId =
        key === "id" ? "another-command" : command.id;
      expect(() => f.summary({ pendingCommand: command })).toThrow(
        "cuesheet_playout_pending_mismatch",
      );
    },
  );

  it("rejects either a missing pending ledger row or an unsolicited receipt", () => {
    const f = fixture();
    const command = pending(f.session, f.active);
    expect(() => f.summary({ pendingCommand: command })).toThrow(
      "cuesheet_playout_pending_mismatch",
    );
    f.session.pendingCommandId = command.id;
    expect(() => f.summary({ pendingCommand: null })).toThrow(
      "cuesheet_playout_pending_mismatch",
    );
  });

  it("projects only display metadata, without credentials, actor identities, complete text or assets", () => {
    const f = fixture();
    const command = pending(f.session, f.active);
    f.session.pendingCommandId = command.id;
    f.session.sequence = command.sequence;
    const extendedSession = {
      ...f.session,
      rendererToken: "PRIVATE_RENDERER_TOKEN",
    };
    const result = f.summary({
      session: extendedSession,
      pendingCommand: command,
    });
    const serialized = JSON.stringify(result);
    for (const privateValue of [
      PRIVATE_TEXT,
      "PRIVATE_RENDERER_TOKEN",
      command.actorId,
      command.controllerId,
      command.action.kind === "take" ? command.action.preparationId : "",
      ...f.active.assets.map((asset) => asset.descriptor.url),
    ]) {
      expect(privateValue).not.toBe("");
      expect(serialized).not.toContain(privateValue);
    }
    expect(result.observed).not.toHaveProperty("assets");
    expect(result.observed).not.toHaveProperty("snapshot");
    expect(result.observed.layers[0]).not.toHaveProperty("input");
    expect(result.observed.layers[0]).not.toHaveProperty("usage");
    expect(result.pending).not.toHaveProperty("action");
    expect(result.pending).not.toHaveProperty("snapshot");
    expect(result).not.toHaveProperty("lease");
  });

  it("returns detached metadata and never mutates source, project, session or command", () => {
    const f = fixture();
    const command = pending(f.session, f.active);
    f.session.pendingCommandId = command.id;
    f.session.sequence = command.sequence;
    const before = structuredClone({
      items: f.items,
      project: f.project,
      session: f.session,
      command,
    });
    const result = f.summary({ pendingCommand: command });
    result.identity.sessionId = "changed-summary";
    required(result.observed.layers[0]).sequenceRef.id =
      "changed-summary-sequence";
    result.project.title = "changed-summary-project";
    required(result.pending).status = "failed";
    expect({
      items: f.items,
      project: f.project,
      session: f.session,
      command,
    }).toEqual(before);
  });

  it("uses strict summary and page envelopes rather than accepting injected output details", () => {
    const f = fixture();
    const summary = f.summary();
    const page = {
      workspaceId: f.project.workspaceId,
      cuesheetId: f.project.source.cuesheetId,
      cuesheetRevision: 1,
      serverNowMs: NOW,
      sessions: [summary],
      nextCursor: null,
    };
    expect(cuesheetPlayoutStatusSchema.parse(page).sessions).toHaveLength(1);
    expect(() =>
      cuesheetPlayoutStatusSchema.parse({ ...page, token: "secret" }),
    ).toThrow();
    expect(() =>
      cuesheetPlayoutSessionSummarySchema.parse({
        ...summary,
        observed: { ...summary.observed, snapshot: f.active },
      }),
    ).toThrow();
  });
});

describe("renderer observation confirmation", () => {
  it.each([
    [0, "confirmed", null],
    [PLAYOUT_OBSERVATION_TTL_MS, "confirmed", null],
    [PLAYOUT_OBSERVATION_TTL_MS + 1, "unconfirmed", "stale"],
  ] as const)("confirmation at age %dms is %s", (age, state, reason) => {
    const f = fixture();
    expect(f.summary({ serverNowMs: NOW + age }).confirmation).toEqual({
      state,
      reason,
      lastConfirmedAtMs: NOW,
    });
    expect(f.summary({ serverNowMs: NOW + age }).observed.layers).toHaveLength(
      3,
    );
  });

  it.each([
    ["not restored", "restoring"],
    ["boot changed", "restoring"],
    ["reconciliation", "reconciliation_required"],
    ["never confirmed", "never_confirmed"],
    ["authority revoked", "renderer_authority_unavailable"],
    ["future confirmation", "clock_mismatch"],
  ] as const)(
    "%s cannot be called currently confirmed even with recent renderer heartbeat",
    (condition, reason) => {
      const f = fixture();
      if (!f.session.renderer) throw new Error("fixture renderer");
      f.session.renderer.lastSeenAtMs = NOW + 100_000;
      if (condition === "not restored") f.session.renderer.restored = false;
      if (condition === "boot changed") f.session.renderer.bootId = "boot-new";
      if (condition === "reconciliation")
        f.session.reconciliationRequired = true;
      if (condition === "never confirmed")
        f.session.observed.confirmedAtMs = null;
      if (condition === "future confirmation")
        f.session.observed.confirmedAtMs = NOW + 1;
      const result = f.summary({
        session: playoutExecutionSessionSchema.parse(f.session),
        rendererAuthorized: condition !== "authority revoked",
      });
      expect(result.confirmation.state).toBe("unconfirmed");
      expect(result.confirmation.reason).toBe(reason);
      expect(result.observed.layers).toHaveLength(3);
    },
  );

  it("an unconnected renderer retains historical output and confirmation time without inferring CUT", () => {
    const f = fixture();
    f.session.renderer = null;
    const result = f.summary();
    expect(result.confirmation).toEqual({
      state: "unconnected",
      reason: "renderer_not_connected",
      lastConfirmedAtMs: NOW,
    });
    expect(result.observed.layers).toHaveLength(3);
    expect(result.observed.hash).toBe(hash(f.active));
  });

  it("an expired or released command lease does not imply that confirmed pixels stopped", () => {
    const f = fixture();
    const expired = playoutExecutionSessionSchema.parse({
      ...f.session,
      lease: {
        epoch: 3,
        holder: { actorId: "operator", controllerId: "old-tab" },
        expiresAtMs: NOW - 1,
        claimed: true,
      },
    });
    const released = playoutExecutionSessionSchema.parse({
      ...f.session,
      lease: { epoch: 4, holder: null, expiresAtMs: null, claimed: true },
    });
    for (const session of [expired, released]) {
      expect(f.summary({ session }).confirmation.state).toBe("confirmed");
      expect(f.summary({ session }).observed.layers).toHaveLength(3);
      expect(
        f.summary({ session, rendererAuthorized: false }).confirmation.reason,
      ).toBe("renderer_authority_unavailable");
    }
  });

  it("a recent heartbeat does not extend the actual confirmation TTL", () => {
    const f = fixture();
    required(f.session.renderer).lastSeenAtMs = NOW + 60_000;
    expect(f.summary({ serverNowMs: NOW + 60_000 }).confirmation).toEqual({
      state: "unconfirmed",
      reason: "stale",
      lastConfirmedAtMs: NOW,
    });
  });

  it("server time zero is valid, while invalid server counters are rejected", () => {
    const f = fixture();
    f.session.observed.confirmedAtMs = 0;
    expect(playoutObservationConfirmation(f.session, 0, true)).toEqual({
      state: "confirmed",
      reason: null,
      lastConfirmedAtMs: 0,
    });
    for (const value of [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ])
      expect(() =>
        playoutObservationConfirmation(f.session, value, true),
      ).toThrow();
  });
});
