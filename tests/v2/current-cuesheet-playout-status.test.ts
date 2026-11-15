import {
  type CuesheetPlayoutSessionSummary,
  type CuesheetPlayoutStatus,
  cuesheetPlayoutSessionSummarySchema,
  cuesheetPlayoutStatusSchema,
} from "@webcg/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  confirmedCuesheetPlayout,
  cuesheetPlayoutBadges,
  cuesheetPlayoutConfirmationLabel,
  readCuesheetPlayoutStatus,
  type TimedCuesheetPlayoutSession,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-playout-status";
import { GraphicApi } from "../../apps/studio/src/services/api";
import type { StudioSession } from "../../apps/studio/src/services/session";

const NOW = 1_000_000;
function session(projectId = "project-a"): CuesheetPlayoutSessionSummary {
  return cuesheetPlayoutSessionSummarySchema.parse({
    identity: {
      workspaceId: "workspace",
      projectId,
      sessionId: `session-${projectId}`,
      runId: `run-${projectId}`,
      outputId: `output-${projectId}`,
      profile: "hd",
      kind: "rehearsal",
      bindingRevision: 1,
    },
    sessionRevision: 1,
    project: {
      id: projectId,
      title: `리허설 ${projectId}`,
      outlet: "1TV",
      programId: null,
      airDate: null,
      sourceCuesheetId: "cue",
      importedCuesheetRevision: 1,
    },
    progress: 1,
    issuedSequence: 1,
    confirmation: {
      state: "confirmed",
      reason: null,
      lastConfirmedAtMs: NOW - 100,
    },
    observed: {
      hash: "1".repeat(64),
      sequence: 1,
      bootId: "boot",
      totalOutputCount: 1,
      layers: [
        {
          blockId: `block-${projectId}`,
          instanceId: `instance-${projectId}`,
          parentBlockId: null,
          sequenceRef: { id: `sequence-${projectId}`, revision: 1 },
          sequenceTitle: `시퀀스 ${projectId}`,
          projectRevision: 1,
          preparationId: "preparation",
          sourceItemId: "source-row",
          sourceItemRevision: 1,
          sourceSectionId: null,
          title: "출력에 고정된 이름",
          currentTitle: "출력에 고정된 이름",
          sourcePresent: true,
          sourceChanged: false,
          sourceSectionPresent: null,
          startGu: 1,
          widthGu: 2,
          trackId: "track",
        },
      ],
    },
    pending: null,
  });
}
function observation(projectId = "project-a"): TimedCuesheetPlayoutSession {
  return {
    session: session(projectId),
    cuesheetRevision: 1,
    serverNowMs: NOW,
    receivedAtMs: 1_000,
    roundTripMs: 100,
  };
}
function page(
  sessions = [session()],
  nextCursor: string | null = null,
): CuesheetPlayoutStatus {
  return cuesheetPlayoutStatusSchema.parse({
    workspaceId: "workspace",
    cuesheetId: "cue",
    cuesheetRevision: 1,
    serverNowMs: NOW,
    sessions,
    nextCursor,
  });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("cuesheet output observation display", () => {
  it("ages server-confirmed observations using full RTT and monotonic time even with a different browser wall clock", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(NOW + 86_400_000);
    try {
      const current = observation();
      expect(confirmedCuesheetPlayout(current, 1_000)).toBe(true);
      expect(confirmedCuesheetPlayout(current, 10_800)).toBe(true);
      expect(confirmedCuesheetPlayout(current, 10_801)).toBe(false);
      expect(confirmedCuesheetPlayout(current, 999)).toBe(false);
      expect(confirmedCuesheetPlayout(current, 1_000, true)).toBe(false);
      expect(cuesheetPlayoutConfirmationLabel(current, 10_801)).toContain(
        "확인 중단",
      );
    } finally {
      clock.mockRestore();
    }
  });
  it("does not turn revoked/restoring/unconnected observations into confirmed output even when their timestamps are recent", () => {
    for (const reason of [
      "renderer_authority_unavailable",
      "restoring",
      "renderer_not_connected",
    ] as const) {
      const current = observation();
      current.session.confirmation = {
        ...current.session.confirmation,
        state:
          reason === "renderer_not_connected" ? "unconnected" : "unconfirmed",
        reason,
      };
      expect(confirmedCuesheetPlayout(current, 1_000)).toBe(false);
      expect(cuesheetPlayoutBadges([current], 1_000)["source-row"]?.label).toBe(
        "확인 중단",
      );
      expect(current.session.observed.layers).toHaveLength(1);
    }
  });
  it("counts separate projects, deduplicates copied blocks in one project and identifies uncertain output separately", () => {
    const first = observation();
    const copied = structuredClone(first.session.observed.layers[0]);
    if (!copied) throw Error("layer fixture missing");
    copied.blockId = "copied-block";
    copied.instanceId = "copied-instance";
    copied.sequenceRef.id = "copied-sequence";
    first.session.observed.layers.push(copied);
    const second = observation("project-b");
    const uncertain = observation("project-c");
    uncertain.session.confirmation.state = "unconfirmed";
    uncertain.session.confirmation.reason = "stale";
    const badge = cuesheetPlayoutBadges([first, second, uncertain], 1_000)[
      "source-row"
    ];
    expect(badge).toMatchObject({
      confirmed: true,
      label: "리허설 2 · 확인 중단 1",
    });
    expect(badge?.description).toContain("2개에서 출력 확인");
  });
  it("retains frozen origin after current source edits and never badges deleted rows or an accepted next TAKE", () => {
    const current = observation();
    const layer = current.session.observed.layers[0];
    if (!layer) throw Error("layer fixture missing");
    layer.sourceChanged = true;
    layer.currentTitle = "다시 편집한 이름";
    current.session.pending = {
      id: "next-take",
      sequence: 2,
      status: "accepted",
      kind: "take",
      acceptedAtMs: NOW,
    };
    expect(
      cuesheetPlayoutBadges([current], 1_000)["source-row"]?.label,
    ).toContain("수정 미반영");
    expect(layer.title).toBe("출력에 고정된 이름");
    expect(Object.keys(cuesheetPlayoutBadges([current], 1_000))).toEqual([
      "source-row",
    ]);
    layer.sourcePresent = false;
    expect(cuesheetPlayoutBadges([current], 1_000)).toEqual({});
    expect(current.session.observed.layers).toHaveLength(1);
  });
  it("accepts valid prototype-like source IDs as own badges while leaving unobserved prototype names unmarked", () => {
    const current = observation();
    const layer = current.session.observed.layers[0];
    if (!layer) throw Error("layer fixture missing");
    layer.sourceItemId = "__proto__";
    const badges = cuesheetPlayoutBadges([current], 1_000);
    expect(Object.hasOwn(badges, "__proto__")).toBe(true);
    expect(Reflect.get(badges, "__proto__")).toMatchObject({
      confirmed: true,
      label: "리허설 1",
    });
    expect(Object.hasOwn(badges, "constructor")).toBe(false);
  });
  it("marks every remembered output unconfirmed after a read failure and removes the row badge once observed output is empty", () => {
    const current = observation();
    expect(
      cuesheetPlayoutBadges([current], 1_000, true)["source-row"],
    ).toMatchObject({ confirmed: false, label: "확인 중단" });
    expect(cuesheetPlayoutConfirmationLabel(current, 1_000, true)).toContain(
      "다시 확인",
    );
    current.session.observed.layers = [];
    current.session.observed.totalOutputCount = 0;
    expect(cuesheetPlayoutBadges([current], 1_000)).toEqual({});
    expect(cuesheetPlayoutConfirmationLabel(current, 1_000)).toBe(
      "이 큐시트 항목 출력 없음",
    );
  });
});

describe("complete scoped output pagination", () => {
  it("keeps separate clocks for earlier and later pages instead of refreshing the earlier page with the newest timestamp", async () => {
    const first = page([session("project-a")], "session-project-a");
    const second = page([session("project-b")]);
    second.serverNowMs += 12_000;
    const next = second.sessions[0];
    if (!next) throw Error("session fixture missing");
    next.confirmation.lastConfirmedAtMs = second.serverNowMs - 100;
    const replies = [first, second];
    const clocks = [0, 10, 12_000, 12_010];
    const api = {
      workspace: "workspace",
      cuesheetPlayoutStatus: vi.fn(async () => {
        const reply = replies.shift();
        if (!reply) throw Error("unexpected page");
        return reply;
      }),
    };
    const result = await readCuesheetPlayoutStatus(
      api,
      "cue",
      new AbortController().signal,
      () => clocks.shift() ?? 12_010,
    );
    expect(api.cuesheetPlayoutStatus.mock.calls).toHaveLength(2);
    expect(result[0]?.serverNowMs).toBe(NOW);
    expect(result[1]?.serverNowMs).toBe(NOW + 12_000);
    expect(result[0] && confirmedCuesheetPlayout(result[0], 12_010)).toBe(
      false,
    );
    expect(result[1] && confirmedCuesheetPlayout(result[1], 12_010)).toBe(true);
  });
  it("fails the entire refresh on a later-page failure without modifying remembered observations", async () => {
    const remembered = [observation()];
    const before = structuredClone(remembered);
    let calls = 0;
    const api = {
      workspace: "workspace",
      cuesheetPlayoutStatus: async () => {
        if (++calls === 1)
          return page([session("project-b")], "session-project-b");
        throw Error("network unavailable on page 2");
      },
    };
    await expect(
      readCuesheetPlayoutStatus(api, "cue", new AbortController().signal),
    ).rejects.toThrow("page 2");
    expect(remembered).toEqual(before);
  });
  it("discards a late response from an aborted scope even when the fetcher ignores abort", async () => {
    const reply = page();
    const pending = deferred<CuesheetPlayoutStatus>();
    const abort = new AbortController();
    const reading = readCuesheetPlayoutStatus(
      { workspace: "workspace", cuesheetPlayoutStatus: () => pending.promise },
      "cue",
      abort.signal,
    );
    const rejected = expect(reading).rejects.toMatchObject({
      name: "AbortError",
    });
    abort.abort();
    pending.resolve(reply);
    await rejected;
  });
  it.each([
    "workspace",
    "cuesheet",
    "session-workspace",
    "project-binding",
    "duplicate",
    "cursor",
  ] as const)("rejects a %s pagination/scope mismatch", async (kind) => {
    const reply = page();
    if (kind === "workspace") reply.workspaceId = "another-workspace";
    if (kind === "cuesheet") reply.cuesheetId = "another-cue";
    const first = reply.sessions[0];
    if (!first) throw Error("session fixture missing");
    if (kind === "session-workspace")
      first.identity.workspaceId = "another-workspace";
    if (kind === "project-binding")
      first.identity.projectId = "another-project";
    if (kind === "duplicate") reply.sessions.push(structuredClone(first));
    if (kind === "cursor") reply.nextCursor = "cursor-without-row";
    await expect(
      readCuesheetPlayoutStatus(
        { workspace: "workspace", cuesheetPlayoutStatus: async () => reply },
        "cue",
        new AbortController().signal,
      ),
    ).rejects.toThrow("invalid_cuesheet_playout");
  });
});

describe("cuesheet output read API", () => {
  const auth = {
    snapshot: () => ({
      phase: "ready",
      ownerId: "actor",
      access: {
        workspaces: [{ id: "workspace", capabilities: ["draft.read"] }],
      },
    }),
    subscribe: () => () => {},
    accessToken: async () => "unit-only-token",
  } as unknown as StudioSession;
  it("uses a scoped GET with a cursor and caller abort signal while requiring only draft.read", async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify(page()), { status: 200 }),
    );
    const api = new GraphicApi(auth, "actor", "workspace", fetcher);
    const abort = new AbortController();
    expect(
      (await api.cuesheetPlayoutStatus("cue", "session-before", abort.signal))
        .cuesheetId,
    ).toBe("cue");
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      "/api/v2/workspaces/workspace/cuesheets/cue/playout-status?after=session-before",
    );
    expect(fetcher.mock.calls[0]?.[1]?.method).toBeUndefined();
    expect(fetcher.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });
  it("rejects a well-formed response from a different cuesheet before it reaches the workspace", async () => {
    const reply = page();
    reply.cuesheetId = "another-cue";
    const api = new GraphicApi(
      auth,
      "actor",
      "workspace",
      async () => new Response(JSON.stringify(reply), { status: 200 }),
    );
    await expect(api.cuesheetPlayoutStatus("cue")).rejects.toThrow(
      "invalid_cuesheet_playout_scope",
    );
  });
});
