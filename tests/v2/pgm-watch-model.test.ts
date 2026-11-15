import { createHash } from "node:crypto";
import {
  buildPlayoutOutputCandidate,
  canonicalJson,
  createPlayoutOutputSnapshot,
  createPlayoutSequence,
  type GraphicUsage,
  inputKey,
  PLAYOUT_OBSERVATION_TTL_MS,
  type PlayoutMonitorDetail,
  type PlayoutMonitorPage,
  type PlayoutOutputAsset,
  type PlayoutProject,
  playoutLayoutSchema,
  playoutMonitorDetailSchema,
  playoutOutputPreparationPayload,
  playoutOutputSnapshotKey,
  takePlayoutOutputSnapshot,
} from "@webcg/contracts";
import { describe, expect, it, vi } from "vitest";
import { homeBroadcastCounts } from "../../apps/studio/src/connected/dashboard/home-broadcast";
import {
  buildPgmWatchFrame,
  comparePgmSessionIds,
  confirmedPgmObservation,
  pgmWatchIdentityKey,
  readPgmMonitorPages,
  sortPgmWatchTargets,
  type TimedPgmDetail,
  type TimedPgmSummary,
  validatePgmWatchDetail,
} from "../../apps/studio/src/features/playout/pgm-watch-model";
import { authoringFixture } from "./fixtures/authoring";
import {
  nativePlayoutInput,
  nativePlayoutUsage,
} from "./helpers/native-playout";

const SERVER_NOW = 50_000;
const RECEIVED_AT = 1_000;
function fixture(
  projectId = "project-a",
  count = 2,
  profile: "hd" | "uhd" = "hd",
): TimedPgmDetail {
  const { publication, usage } = authoringFixture();
  const items: GraphicUsage[] = Array.from({ length: count }, (_, index) => ({
    ...structuredClone(usage),
    id: `source-${index}`,
    title: `원본 ${index}`,
    instance: { ...structuredClone(usage.instance), id: `instance-${index}` },
    data: {
      revision: 1,
      values: { "title-field": `고정 ${projectId}/${index}` },
    },
  }));
  let serial = 0;
  const sequence = createPlayoutSequence(
    items,
    playoutLayoutSchema.parse({}),
    () => `shared-${++serial}`,
    undefined,
    "동일 블록 이름",
  );
  const project: PlayoutProject = {
    schemaVersion: 2,
    workspaceId: usage.workspaceId,
    id: projectId,
    programId: null,
    title: `프로젝트 ${projectId}`.slice(0, 160),
    revision: 1,
    outlet: "1TV",
    airDate: null,
    status: "preparing",
    createdAt: "2026-10-04T00:00:00.000Z",
    updatedAt: "2026-10-04T00:00:00.000Z",
    source: {
      cuesheetId: usage.cuesheetId,
      title: "큐시트",
      revision: 1,
      capturedAt: "2026-10-04T00:00:00.000Z",
      items,
    },
    sequences: [sequence],
  };
  let snapshot = createPlayoutOutputSnapshot({
    workspaceId: project.workspaceId,
    projectId,
    profile,
  });
  for (const block of sequence.blocks) {
    const candidate = buildPlayoutOutputCandidate(
      project,
      {
        expectedRevision: 1,
        sequenceId: sequence.id,
        blockId: block.id,
        profile,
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
        assets.push({
          kind: "font",
          id: descriptor.id,
          revision: descriptor.revision,
          descriptor,
          sha256: "a".repeat(64),
          byteLength: 100,
        });
      for (const descriptor of nativePlayoutInput(input).document.assets)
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
              )?.sha256 ?? "b".repeat(64),
          byteLength: 200,
        });
    }
    snapshot = takePlayoutOutputSnapshot(snapshot, {
      id: `preparation-${block.id}`,
      createdAt: project.createdAt,
      status: "candidate",
      candidate,
      assets,
      digest: createHash("sha256")
        .update(playoutOutputPreparationPayload({ candidate, assets }))
        .digest("hex"),
    });
  }
  const detail: PlayoutMonitorDetail = playoutMonitorDetailSchema.parse({
    workspaceId: project.workspaceId,
    serverNowMs: SERVER_NOW,
    observation: {
      identity: {
        workspaceId: project.workspaceId,
        projectId,
        sessionId: `session-${projectId}`.slice(0, 160),
        runId: `run-${projectId}`.slice(0, 160),
        outputId: `output-${projectId}`.slice(0, 160),
        profile,
        kind: "rehearsal",
        bindingRevision: 1,
      },
      sessionRevision: 1,
      project: {
        id: projectId,
        title: project.title,
        outlet: project.outlet,
        programId: null,
        airDate: null,
        sourceCuesheetId: usage.cuesheetId,
      },
      progress: 1,
      issuedSequence: 1,
      confirmation: {
        state: "confirmed",
        reason: null,
        lastConfirmedAtMs: SERVER_NOW,
      },
      observed: {
        hash: createHash("sha256")
          .update(playoutOutputSnapshotKey(snapshot))
          .digest("hex"),
        sequence: 1,
        bootId: "boot",
        layerCount: snapshot.layers.length,
      },
      pending: null,
    },
    snapshot,
  });
  return {
    detail,
    serverNowMs: SERVER_NOW,
    receivedAtMs: RECEIVED_AT,
    roundTripMs: 100,
  };
}
const options = {
  workspaceId: "workspace-a",
  outlet: "1TV" as const,
  nowMs: RECEIVED_AT,
};
function summary(value: TimedPgmDetail): TimedPgmSummary {
  return { ...value, summary: value.detail.observation };
}
function refreshSnapshotHash(value: TimedPgmDetail) {
  value.detail.observation.observed.hash = createHash("sha256")
    .update(playoutOutputSnapshotKey(value.detail.snapshot))
    .digest("hex");
}
function directory(count: number, offset = 0): PlayoutMonitorPage {
  const base = fixture("template", 0);
  const items = Array.from({ length: count }, (_, index) => {
    const item = structuredClone(base.detail.observation);
    const name = String(offset + index).padStart(3, "0");
    item.identity.sessionId = `session-${name}`;
    item.identity.projectId = `project-${name}`;
    item.project.id = item.identity.projectId;
    return item;
  });
  return {
    workspaceId: "workspace-a",
    outlet: "1TV",
    serverNowMs: SERVER_NOW,
    items,
    nextCursor: null,
  };
}

describe("actual home broadcast observations", () => {
  it("counts renderer-confirmed output and keeps command acceptance separate", () => {
    const active = summary(fixture("active", 1));
    const queued = summary(fixture("queued", 0));
    queued.summary.pending = {
      id: "command",
      sequence: 2,
      status: "accepted",
      kind: "take",
      acceptedAtMs: SERVER_NOW,
    };
    const stopped = summary(fixture("stopped", 0));
    const result = homeBroadcastCounts(
      [queued, stopped, active],
      RECEIVED_AT,
      false,
    );
    expect(result.confirmed).toBe(1);
    expect(result.pending).toBe(1);
    expect(result.unconfirmed).toBe(0);
    expect(result.rows.map((t) => t.summary.project.id)).toEqual([
      "active",
      "queued",
    ]);
  });
  it("keeps stale empty observations unknown and ignores never-connected idle sessions", () => {
    const empty = summary(fixture("empty", 0));
    const neverConnected = summary(fixture("idle", 0));
    neverConnected.summary.observed.bootId = null;
    neverConnected.summary.confirmation.state = "unconnected";
    expect(
      homeBroadcastCounts(
        [empty, neverConnected],
        RECEIVED_AT + PLAYOUT_OBSERVATION_TTL_MS,
        false,
      ),
    ).toMatchObject({ confirmed: 0, pending: 0, unconfirmed: 1, rows: [] });
  });
  it("never calls preserved output confirmed while polling is paused or transport has aged", () => {
    const value = summary(fixture("output", 1));
    expect(homeBroadcastCounts([value], RECEIVED_AT, true)).toMatchObject({
      confirmed: 0,
      unconfirmed: 1,
    });
    value.roundTripMs = PLAYOUT_OBSERVATION_TTL_MS + 1;
    expect(homeBroadcastCounts([value], RECEIVED_AT, false)).toMatchObject({
      confirmed: 0,
      unconfirmed: 1,
    });
  });
});

describe("PGM watch identities and observation age", () => {
  it.each([
    "workspaceId",
    "projectId",
    "sessionId",
    "runId",
    "outputId",
    "profile",
    "kind",
    "bindingRevision",
  ] as const)("includes %s in the exact watch identity", (key) => {
    const identity = fixture("one", 0).detail.observation.identity;
    const changed = { ...identity };
    if (key === "profile") changed.profile = "uhd";
    else if (key === "kind") changed.kind = "live";
    else if (key === "bindingRevision") changed.bindingRevision++;
    else changed[key] = `${changed[key]}/changed`;
    expect(pgmWatchIdentityKey(changed)).not.toBe(
      pgmWatchIdentityKey(identity),
    );
  });
  it("ages confirmed observations with full RTT plus monotonic elapsed time at the exact TTL boundary", () => {
    const value = fixture("one", 0);
    expect(confirmedPgmObservation(value, RECEIVED_AT)).toBe(true);
    expect(
      confirmedPgmObservation(
        value,
        RECEIVED_AT + PLAYOUT_OBSERVATION_TTL_MS - 100,
      ),
    ).toBe(true);
    expect(
      confirmedPgmObservation(
        value,
        RECEIVED_AT + PLAYOUT_OBSERVATION_TTL_MS - 99,
      ),
    ).toBe(false);
    expect(confirmedPgmObservation(summary(value), RECEIVED_AT)).toBe(true);
  });
  it("cannot confirm a paused, restoring, future-dated or malformed monotonic observation", () => {
    const value = fixture("one", 0);
    expect(confirmedPgmObservation(value, RECEIVED_AT, true)).toBe(false);
    for (const patch of [
      { roundTripMs: -1 },
      { roundTripMs: NaN },
      { receivedAtMs: Infinity },
      { receivedAtMs: -1 },
      { serverNowMs: SERVER_NOW - 1 },
      { serverNowMs: SERVER_NOW + 1 },
    ])
      expect(confirmedPgmObservation({ ...value, ...patch }, RECEIVED_AT)).toBe(
        false,
      );
    expect(confirmedPgmObservation(value, RECEIVED_AT - 1)).toBe(false);
    expect(confirmedPgmObservation(value, Infinity)).toBe(false);
    value.detail.observation.confirmation = {
      state: "unconfirmed",
      reason: "restoring",
      lastConfirmedAtMs: SERVER_NOW,
    };
    expect(confirmedPgmObservation(value, RECEIVED_AT)).toBe(false);
  });
  it("keeps the selected output mode isolated even for the same project", () => {
    const rehearsal = summary(fixture("same-project", 0));
    const live = structuredClone(rehearsal);
    live.summary.identity.kind = "live";
    live.summary.identity.sessionId = "live-output";
    expect(
      sortPgmWatchTargets([rehearsal, live], "same-project", "live"),
    ).toEqual([live]);
    expect(
      sortPgmWatchTargets([rehearsal, live], "same-project", "rehearsal"),
    ).toEqual([rehearsal]);
    expect(sortPgmWatchTargets([rehearsal, live], "same-project")).toHaveLength(
      2,
    );
  });
  it("sorts every execution target with the current project first, without filtering unknown or empty output", () => {
    const a = summary(fixture("a", 0));
    const z = summary(fixture("z", 0));
    const m = summary(fixture("m", 0));
    a.summary.confirmation = {
      state: "unconfirmed",
      reason: "restoring",
      lastConfirmedAtMs: SERVER_NOW,
    };
    expect(
      sortPgmWatchTargets([z, a, m], "z").map(
        (item) => item.summary.project.id,
      ),
    ).toEqual(["z", "a", "m"]);
    expect([z, a, m].map((item) => item.summary.project.id)).toEqual([
      "z",
      "a",
      "m",
    ]);
  });
});

describe("atomic PGM watch directory pagination", () => {
  it("retains each page's server time and complete round trip", async () => {
    const first = directory(25);
    first.nextCursor = first.items.at(-1)?.identity.sessionId ?? null;
    const last = directory(1, 25);
    last.serverNowMs++;
    const read = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(last);
    const times = [10, 110, 120, 130];
    const result = await readPgmMonitorPages(
      { workspace: "workspace-a", playoutMonitorList: read },
      "1TV",
      new AbortController().signal,
      () => times.shift() ?? 0,
    );
    expect(result).toHaveLength(26);
    expect(result[0]).toMatchObject({
      serverNowMs: SERVER_NOW,
      receivedAtMs: 110,
      roundTripMs: 100,
    });
    expect(result.at(-1)).toMatchObject({
      serverNowMs: SERVER_NOW + 1,
      receivedAtMs: 130,
      roundTripMs: 10,
    });
    expect(read.mock.calls[1]?.[1]).toBe(first.nextCursor);
  });
  it("accepts distinct rehearsal/live sessions for one project without choosing either implicitly", async () => {
    const page = directory(2);
    const first = page.items[0],
      second = page.items[1];
    if (!first || !second) throw Error("fixture");
    second.project.id = first.project.id;
    second.identity.projectId = first.project.id;
    second.identity.kind =
      first.identity.kind === "live" ? "rehearsal" : "live";
    const result = await readPgmMonitorPages(
      { workspace: "workspace-a", playoutMonitorList: async () => page },
      "1TV",
      new AbortController().signal,
      () => 1,
    );
    expect(result).toHaveLength(2);
    expect(new Set(result.map((r) => r.summary.identity.kind)).size).toBe(2);
  });
  it("does not return partial results when a later page fails", async () => {
    const first = directory(25);
    first.nextCursor = first.items.at(-1)?.identity.sessionId ?? null;
    const read = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new Error("network_lost"));
    await expect(
      readPgmMonitorPages(
        { workspace: "workspace-a", playoutMonitorList: read },
        "1TV",
        new AbortController().signal,
        () => 1,
      ),
    ).rejects.toThrow("network_lost");
  });
  it.each([
    "workspace",
    "outlet",
    "duplicate session",
    "duplicate project",
    "out of order",
    "cursor",
  ])("rejects a directory with %s mismatch", async (kind) => {
    const page = directory(2);
    const first = page.items[0];
    const second = page.items[1];
    if (!first || !second) throw new Error("fixture missing");
    if (kind === "workspace") page.workspaceId = "workspace-other";
    if (kind === "outlet") page.outlet = "2TV";
    if (kind === "duplicate session")
      second.identity.sessionId = first.identity.sessionId;
    if (kind === "duplicate project") {
      second.identity.projectId = first.project.id;
      second.project.id = first.project.id;
    }
    if (kind === "out of order") page.items.reverse();
    if (kind === "cursor") page.nextCursor = "wrong";
    await expect(
      readPgmMonitorPages(
        { workspace: "workspace-a", playoutMonitorList: async () => page },
        "1TV",
        new AbortController().signal,
        () => 1,
      ),
    ).rejects.toThrow();
  });
  it("rejects duplicate projects across pages instead of choosing a latest session", async () => {
    const first = directory(25);
    first.nextCursor = first.items.at(-1)?.identity.sessionId ?? null;
    const last = directory(1, 25);
    if (!last.items[0] || !first.items[0]) throw new Error("fixture missing");
    last.items[0].project.id = first.items[0].project.id;
    last.items[0].identity.projectId = first.items[0].identity.projectId;
    const read = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(last);
    await expect(
      readPgmMonitorPages(
        { workspace: "workspace-a", playoutMonitorList: read },
        "1TV",
        new AbortController().signal,
        () => 1,
      ),
    ).rejects.toThrow("invalid_pgm_watch_directory");
  });
  it("does not publish a response received after its read was aborted", async () => {
    const controller = new AbortController();
    const read = async () => {
      controller.abort();
      return directory(1);
    };
    await expect(
      readPgmMonitorPages(
        { workspace: "workspace-a", playoutMonitorList: read },
        "1TV",
        controller.signal,
        () => 1,
      ),
    ).rejects.toThrow();
  });
  it("uses SQL UTF-8 byte ordering for valid non-ASCII session IDs", async () => {
    const page = directory(2);
    if (!page.items[0] || !page.items[1]) throw new Error("fixture missing");
    page.items[0].identity.sessionId = "\uE000";
    page.items[1].identity.sessionId = "\u{10000}";
    expect(comparePgmSessionIds("\uE000", "\u{10000}")).toBeLessThan(0);
    const result = await readPgmMonitorPages(
      { workspace: "workspace-a", playoutMonitorList: async () => page },
      "1TV",
      new AbortController().signal,
      () => 1,
    );
    expect(
      sortPgmWatchTargets([...result].reverse(), "unselected").map(
        (item) => item.summary.identity.sessionId,
      ),
    ).toEqual(["\uE000", "\u{10000}"]);
  });
});

describe("private frozen PGM frame plans", () => {
  it("preserves a direct publication origin without fabricating a cuesheet source link", () => {
    const value = fixture("a", 1);
    const layer = value.detail.snapshot.layers[0];
    if (!layer) throw Error("fixture layer missing");
    layer.block.sourceItemId = null;
    layer.block.sourceItemRevision = null;
    layer.block.sourceSectionId = null;
    layer.block.sourceOrigin = {
      kind: "publication",
      workspaceId: value.detail.workspaceId,
      definitionRef: nativePlayoutUsage(layer.block.usage).instance
        .definitionRef,
    };
    refreshSnapshotHash(value);
    const plan = buildPgmWatchFrame([value], options);
    expect(plan.layers).toHaveLength(1);
    expect(plan.sourceMap[plan.paintOrder[0] ?? ""]).toMatchObject({
      sourceItemId: null,
      sourceCuesheetId: null,
      sourceOrigin: layer.block.sourceOrigin,
    });
  });
  it("namespaces identical block IDs and honors each frozen paint order plus project-tab order", () => {
    const a = fixture("a");
    const b = fixture("b");
    b.detail.snapshot.paintOrder.reverse();
    refreshSnapshotHash(b);
    const before = canonicalJson([a, b]);
    const plan = buildPgmWatchFrame([b, a], options);
    expect(plan.paintOrder).toEqual(plan.layers.map((item) => item.id));
    expect(new Set(plan.paintOrder).size).toBe(4);
    expect(plan.paintOrder.every((id) => id.length <= 160)).toBe(true);
    expect(
      plan.paintOrder.map((id) => plan.sourceMap[id]?.identity.projectId),
    ).toEqual(["b", "b", "a", "a"]);
    expect(plan.paintOrder.map((id) => plan.sourceMap[id]?.blockId)).toEqual([
      ...b.detail.snapshot.paintOrder,
      ...a.detail.snapshot.paintOrder,
    ]);
    expect(
      plan.layers.map(
        (item) => nativePlayoutInput(item.input).data.values["title-field"],
      ),
    ).toEqual(["고정 b/1", "고정 b/0", "고정 a/0", "고정 a/1"]);
    expect(plan.assets).toHaveLength(a.detail.snapshot.assets.length);
    expect(plan.confirmed).toBe(true);
    expect(canonicalJson([a, b])).toBe(before);
    expect(buildPgmWatchFrame([a], options).paintOrder).toEqual(
      plan.paintOrder.slice(2),
    );
  });
  it("uses only observed snapshots while pending commands and current metadata label the target", () => {
    const value = fixture("a", 1);
    value.detail.observation.project.title = "최신 제목";
    value.detail.observation.issuedSequence = 2;
    value.detail.observation.pending = {
      id: "pending-take",
      sequence: 2,
      kind: "take",
      status: "accepted",
      acceptedAtMs: SERVER_NOW,
    };
    const plan = buildPgmWatchFrame([value], options);
    expect(
      nativePlayoutInput(plan.layers[0]?.input).data.values["title-field"],
    ).toBe("고정 a/0");
    expect(plan.sourceMap[plan.paintOrder[0] ?? ""]?.identity).toEqual(
      value.detail.observation.identity,
    );
  });
  it("retains all frozen contributors but marks the whole reconstruction unknown if any one is unconfirmed", () => {
    const a = fixture("a", 1);
    const b = fixture("b", 1);
    b.detail.observation.confirmation = {
      state: "unconfirmed",
      reason: "renderer_authority_unavailable",
      lastConfirmedAtMs: SERVER_NOW,
    };
    const plan = buildPgmWatchFrame([a, b], options);
    expect(plan.layers).toHaveLength(2);
    expect(plan.contributors).toHaveLength(2);
    expect(plan.confirmed).toBe(false);
    expect(
      buildPgmWatchFrame([a], { ...options, paused: true }).confirmed,
    ).toBe(false);
  });
  it("accepts exact identities of different runs for private watch without claiming a shared program run", () => {
    const a = fixture("a", 1);
    const b = fixture("b", 1);
    const expectedIdentities = [
      a.detail.observation.identity,
      b.detail.observation.identity,
    ];
    expect(expectedIdentities[0]?.runId).not.toBe(expectedIdentities[1]?.runId);
    expect(
      buildPgmWatchFrame([a, b], { ...options, expectedIdentities }).layers,
    ).toHaveLength(2);
  });
  it("represents confirmed empty output explicitly with no fabricated layer", () => {
    const plan = buildPgmWatchFrame([fixture("empty", 0)], options);
    expect(plan).toMatchObject({
      layers: [],
      paintOrder: [],
      assets: [],
      sourceMap: {},
      confirmed: true,
    });
  });
  it("rejects a missing contributor rather than silently rendering a partial composite", () => {
    const a = fixture("a", 1);
    const b = fixture("b", 1);
    expect(() =>
      buildPgmWatchFrame([a], {
        ...options,
        expectedIdentities: [
          a.detail.observation.identity,
          b.detail.observation.identity,
        ],
      }),
    ).toThrow("pgm_watch_inputs_missing");
    expect(() => buildPgmWatchFrame([], options)).toThrow(
      "pgm_watch_inputs_missing",
    );
  });
  it("rejects old binding/run identities, repeated sessions and foreign workspace/outlet input", () => {
    const a = fixture("a", 1);
    const expected = { ...a.detail.observation.identity, bindingRevision: 2 };
    expect(() =>
      buildPgmWatchFrame([a], { ...options, expectedIdentities: [expected] }),
    ).toThrow("pgm_watch_identity_mismatch");
    expect(() => buildPgmWatchFrame([a, a], options)).toThrow();
    const b = fixture("b", 1);
    b.detail.observation.identity.sessionId =
      a.detail.observation.identity.sessionId;
    expect(() => buildPgmWatchFrame([a, b], options)).toThrow(
      "pgm_watch_identity_mismatch",
    );
    expect(() =>
      buildPgmWatchFrame([a], { ...options, workspaceId: "foreign" }),
    ).toThrow("pgm_watch_identity_mismatch");
    expect(() =>
      buildPgmWatchFrame([a], { ...options, outlet: "2TV" }),
    ).toThrow("pgm_watch_identity_mismatch");
  });
  it("fails the entire reconstruction for mixed HD/UHD or rehearsal/live instead of dropping an incompatible project", () => {
    const a = fixture("a", 1);
    const b = fixture("b", 1, "uhd");
    expect(() => buildPgmWatchFrame([a, b], options)).toThrow(
      "pgm_watch_profile_mismatch",
    );
    const c = fixture("c", 1);
    c.detail.observation.identity.kind = "live";
    expect(() => buildPgmWatchFrame([a, c], options)).toThrow(
      "pgm_watch_profile_mismatch",
    );
  });
  it("accepts sixteen layers and rejects the seventeenth across projects", () => {
    const a = fixture("a", 8);
    const b = fixture("b", 8);
    expect(buildPgmWatchFrame([a, b], options).layers).toHaveLength(16);
    expect(() => buildPgmWatchFrame([a, b, fixture("c", 1)], options)).toThrow(
      "pgm_watch_layer_limit",
    );
  });
  it.each(["sha256", "byteLength", "descriptor"])(
    "rejects a conflicting asset %s at the same ID/revision",
    (kind) => {
      const a = fixture("a", 1);
      const b = fixture("b", 1);
      const asset = b.detail.snapshot.assets.find(
        (item) => item.kind === "font",
      );
      if (asset?.kind !== "font") throw new Error("fixture font missing");
      if (kind === "sha256") asset.sha256 = "c".repeat(64);
      if (kind === "byteLength") asset.byteLength++;
      if (kind === "descriptor") {
        asset.descriptor.url = "/different-font.woff2";
        for (const layer of b.detail.snapshot.layers) {
          const font = nativePlayoutInput(layer.input).document.fonts.find(
            (item) => item.id === asset.id,
          );
          if (font) font.url = asset.descriptor.url;
          layer.inputKey = inputKey(nativePlayoutInput(layer.input));
        }
      }
      refreshSnapshotHash(b);
      expect(() => buildPgmWatchFrame([a, b], options)).toThrow(
        "pgm_watch_asset_conflict",
      );
    },
  );
  it("keeps short stable rendering IDs for maximum-length Unicode source identities", () => {
    const value = fixture("가".repeat(160), 1);
    const plan = buildPgmWatchFrame([value], options);
    expect(plan.layers[0]?.id.length).toBeLessThanOrEqual(160);
    expect(buildPgmWatchFrame([value], options).paintOrder).toEqual(
      plan.paintOrder,
    );
  });
});

describe("verified observed snapshot inputs", () => {
  it("verifies the execution hash and ignores GU/audit metadata that does not change pixels", async () => {
    const value = fixture("a", 1);
    await expect(
      validatePgmWatchDetail(value.detail, value.detail.observation.identity),
    ).resolves.toBeUndefined();
    const layer = value.detail.snapshot.layers[0];
    if (!layer) throw new Error("fixture layer missing");
    layer.block.startGu++;
    layer.block.revision++;
    layer.projectRevision++;
    await expect(
      validatePgmWatchDetail(value.detail, value.detail.observation.identity),
    ).resolves.toBeUndefined();
  });
  it("rejects a validly shaped snapshot with a forged hash and a mismatched exact watch target", async () => {
    const value = fixture("a", 1);
    await expect(
      validatePgmWatchDetail(value.detail, {
        ...value.detail.observation.identity,
        runId: "other-run",
      }),
    ).rejects.toThrow("pgm_watch_identity_mismatch");
    value.detail.observation.observed.hash = "0".repeat(64);
    await expect(
      validatePgmWatchDetail(value.detail, value.detail.observation.identity),
    ).rejects.toThrow("pgm_watch_snapshot_hash_mismatch");
  });
});
