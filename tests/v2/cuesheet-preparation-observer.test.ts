import { cuesheetPreparationSchema } from "@webcg/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { summarizePreparation } from "../../apps/studio/src/connected/cuesheet/cuesheet-preparation";
import {
  PreparationChanged,
  preparationSource,
  prepareCuesheet,
} from "../../apps/studio/src/connected/cuesheet/prepare-cuesheet";
import { observeCuesheetPreparation } from "../../apps/studio/src/connected/cuesheet/useCuesheetPreparation";
import {
  type GraphicApi,
  RequestError,
} from "../../apps/studio/src/services/api";
import type { SessionState } from "../../apps/studio/src/services/session";
import { authoringFixture } from "./fixtures/authoring";

vi.mock(
  "../../apps/studio/src/connected/cuesheet/prepare-cuesheet",
  async (original) => ({
    ...(await original<
      typeof import("../../apps/studio/src/connected/cuesheet/prepare-cuesheet")
    >()),
    preparationSource: vi.fn(),
    prepareCuesheet: vi.fn(),
  }),
);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function source(id: string) {
  return cuesheetPreparationSchema.parse({
    workspaceId: "workspace-a",
    actorId: "editor",
    stamp: "a".repeat(64),
    canUseAssets: true,
    cue: {
      schemaVersion: 1,
      workspaceId: "workspace-a",
      id,
      revision: 1,
      title: id,
      airDate: null,
      programId: null,
    },
    items: [{ ...authoringFixture().usage, cuesheetId: id }],
    tasks: [],
  });
}
const stops: Array<() => void> = [];
function fixture(workspace = "workspace-a") {
  let auth = {
    phase: "ready",
    ownerId: "editor",
    access: null,
  } as SessionState;
  const api = {
    workspace,
    owner: "editor",
    allowed: vi.fn(() => true),
    session: {
      snapshot: () => auth,
      refreshAccess: vi.fn(async () => {}),
    },
  } as unknown as GraphicApi;
  const published = vi.fn();
  const observer = observeCuesheetPreparation(api, auth, undefined, published);
  stops.push(observer.dispose);
  return {
    api,
    observer,
    published,
    replaceAuth: () => {
      auth = { ...auth };
    },
    rows: () =>
      published.mock.lastCall?.[0] as Map<
        string,
        { status: string; total: number; ready: number; complete: boolean }
      >,
  };
}
const flush = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(preparationSource)
    .mockReset()
    .mockImplementation(async (_api, id) => source(id));
  vi.mocked(prepareCuesheet)
    .mockReset()
    .mockImplementation(async (_api, s) => summarizePreparation(s, new Map()));
});
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
});

it("dispatches visible receipts immediately and two slow source requests do not block another row", async () => {
  const held = deferred<ReturnType<typeof source>>();
  vi.mocked(preparationSource).mockImplementation(async (_api, id) =>
    id.startsWith("slow") ? held.promise : source(id),
  );
  const f = fixture();
  f.observer.setIds(["slow-z", "slow-a", "visible-fast"]);
  expect(vi.mocked(preparationSource).mock.calls.map((c) => c[1])).toEqual([
    "slow-z",
    "slow-a",
    "visible-fast",
  ]);
  await flush();
  expect(f.rows().get("visible-fast")).toMatchObject({
    complete: true,
    status: "준비 완료",
  });
  expect(f.rows().get("slow-z")?.complete).toBe(false);
});

it("retains two runtime slots while all source receipts can arrive independently", async () => {
  const held = deferred<ReturnType<typeof summarizePreparation>>();
  vi.mocked(prepareCuesheet).mockImplementation(() => held.promise);
  const f = fixture();
  f.observer.setIds(["one", "two", "three", "four"]);
  await flush();
  expect(preparationSource).toHaveBeenCalledTimes(4);
  expect(prepareCuesheet).toHaveBeenCalledTimes(2);
  expect(f.rows().get("four")).toMatchObject({ total: 1, complete: false });
  held.resolve(summarizePreparation(source("one"), new Map()));
  await flush();
  expect(prepareCuesheet).toHaveBeenCalledTimes(4);
});

it("refreshes each finished row after 30 seconds even when a different row never finishes", async () => {
  const held = deferred<ReturnType<typeof source>>();
  vi.mocked(preparationSource).mockImplementation(async (_api, id) =>
    id === "slow" ? held.promise : source(id),
  );
  const f = fixture();
  f.observer.setIds(["slow", "fast"]);
  await flush();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(
    vi.mocked(preparationSource).mock.calls.filter((c) => c[1] === "fast"),
  ).toHaveLength(2);
  expect(
    vi.mocked(preparationSource).mock.calls.filter((c) => c[1] === "slow"),
  ).toHaveLength(1);
  expect(f.rows().get("fast")?.complete).toBe(true);
});

it("expires an old ready result at 30 seconds during a slow focus refresh, without duplicate reads", async () => {
  const f = fixture();
  f.observer.setIds(["one"]);
  await flush();
  await vi.advanceTimersByTimeAsync(29_000);
  const held = deferred<ReturnType<typeof source>>();
  vi.mocked(preparationSource).mockImplementation(() => held.promise);
  f.observer.refresh();
  f.observer.refresh();
  expect(f.rows().get("one")?.complete).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(f.rows().get("one")).toMatchObject({
    status: "재확인 필요",
    ready: 0,
    complete: false,
  });
  expect(preparationSource).toHaveBeenCalledTimes(2);
  held.resolve(source("one"));
  await flush();
  expect(f.rows().get("one")?.complete).toBe(true);
});

it("does not refetch retained IDs on reorder or addition and aborts only removed rows", async () => {
  const held = deferred<ReturnType<typeof source>>();
  vi.mocked(preparationSource).mockImplementation(() => held.promise);
  const f = fixture();
  f.observer.setIds(["one", "two", "one"]);
  const first = vi.mocked(preparationSource).mock.calls[0]?.[2];
  const second = vi.mocked(preparationSource).mock.calls[1]?.[2];
  f.observer.setIds(["two", "one"]);
  f.observer.setIds(["two", "three"]);
  expect(preparationSource).toHaveBeenCalledTimes(3);
  expect(first?.aborted).toBe(true);
  expect(second?.aborted).toBe(false);
  held.resolve(source("two"));
  await flush();
  expect(f.rows().has("one")).toBe(false);
  f.observer.dispose();
  expect(second?.aborted).toBe(true);
});

it("rejects late receipts after authority changes and does not share them with another workspace", async () => {
  const held = deferred<ReturnType<typeof source>>();
  vi.mocked(preparationSource).mockImplementationOnce(() => held.promise);
  const old = fixture();
  old.observer.setIds(["one"]);
  old.replaceAuth();
  const count = old.published.mock.calls.length;
  const next = fixture("workspace-b");
  next.observer.setIds(["one"]);
  await flush();
  held.resolve(source("one"));
  await flush();
  expect(old.published).toHaveBeenCalledTimes(count);
  expect(vi.mocked(prepareCuesheet).mock.calls.map((c) => c[0])).toEqual([
    next.api,
  ]);
  expect(next.rows().get("one")?.complete).toBe(true);
  old.observer.refresh();
  expect(preparationSource).toHaveBeenCalledTimes(2);
});

it("refreshes access after a denied receipt without preventing another row from finishing", async () => {
  vi.mocked(preparationSource).mockImplementation(async (_api, id) => {
    if (id === "denied") throw new RequestError(403, "forbidden");
    return source(id);
  });
  const f = fixture();
  f.observer.setIds(["denied", "allowed"]);
  await flush();
  expect(f.rows().get("denied")).toMatchObject({
    status: "접근 권한 확인 필요",
    complete: false,
  });
  expect(f.api.session.refreshAccess).toHaveBeenCalledTimes(1);
  expect(f.rows().get("allowed")?.complete).toBe(true);
  vi.mocked(f.api.allowed).mockReturnValue(false);
  f.observer.refresh();
  expect(preparationSource).toHaveBeenCalledTimes(2);
});

it("retries a changed source once and never marks repeated changes ready", async () => {
  vi.mocked(prepareCuesheet).mockRejectedValue(new PreparationChanged());
  const f = fixture();
  f.observer.setIds(["one"]);
  await flush();
  expect(preparationSource).toHaveBeenCalledTimes(2);
  expect(prepareCuesheet).toHaveBeenCalledTimes(2);
  expect(f.rows().get("one")).toMatchObject({
    status: "내용이 변경되어 다시 확인 중",
    complete: false,
  });
});

it("removes cancelled queued work without allowing an old completion to restore a removed row", async () => {
  const held = deferred<ReturnType<typeof summarizePreparation>>();
  vi.mocked(prepareCuesheet).mockImplementation(() => held.promise);
  const f = fixture();
  f.observer.setIds(["one", "two", "three"]);
  await flush();
  f.observer.setIds(["two"]);
  held.resolve(summarizePreparation(source("one"), new Map()));
  await flush();
  expect(prepareCuesheet).toHaveBeenCalledTimes(2);
  expect([...f.rows().keys()]).toEqual(["two"]);
});

it("caps source requests at six and promotes the new visible page ahead of queued sorted rows", async () => {
  const pending = new Map<
    string,
    ReturnType<typeof deferred<ReturnType<typeof source>>>
  >();
  let active = 0;
  let maximum = 0;
  vi.mocked(preparationSource).mockImplementation(async (_api, id) => {
    active++;
    maximum = Math.max(maximum, active);
    const request = deferred<ReturnType<typeof source>>();
    pending.set(id, request);
    try {
      return await request.promise;
    } finally {
      active--;
    }
  });
  const f = fixture();
  const ids = Array.from({ length: 25 }, (_, i) => `cue-${i}`);
  f.observer.setIds(ids);
  expect(preparationSource).toHaveBeenCalledTimes(6);
  f.observer.setIds(["cue-24", ...ids]);
  pending.get("cue-0")?.resolve(source("cue-0"));
  await flush();
  expect(vi.mocked(preparationSource).mock.lastCall?.[1]).toBe("cue-24");
  expect(maximum).toBe(6);
});

it("focus refresh dispatches the current visible page before retained hidden rows after priorities change", async () => {
  const f = fixture();
  const ids = Array.from({ length: 12 }, (_, i) => `cue-${i}`);
  f.observer.setIds(ids);
  await flush();
  expect(prepareCuesheet).toHaveBeenCalledTimes(12);

  const visible = ids.slice(6);
  const priority = [...visible, ...ids.slice(0, 6)];
  f.observer.setIds(priority);
  expect(preparationSource).toHaveBeenCalledTimes(12);

  const held = deferred<void>();
  vi.mocked(preparationSource)
    .mockClear()
    .mockImplementation(async (_api, id) => {
      await held.promise;
      return source(id);
    });
  f.observer.refresh();
  expect(vi.mocked(preparationSource).mock.calls.map((c) => c[1])).toEqual(
    visible,
  );
  f.observer.refresh();
  expect(preparationSource).toHaveBeenCalledTimes(6);

  held.resolve(undefined);
  await flush();
  expect(vi.mocked(preparationSource).mock.calls.map((c) => c[1])).toEqual(
    priority,
  );
});

it("turning full-status sorting off and changing page cancels hidden rows and ignores their late receipts", async () => {
  const held = new Map<
    string,
    ReturnType<typeof deferred<ReturnType<typeof source>>>
  >();
  vi.mocked(preparationSource).mockImplementation(async (_api, id) => {
    if (id === "retained") return source(id);
    const request = deferred<ReturnType<typeof source>>();
    held.set(id, request);
    return request.promise;
  });
  const f = fixture();
  f.observer.setIds(["retained", "old-page"]);
  await flush();
  f.observer.setIds(["retained", "old-page", "sorted-hidden", "new-page"]);
  await flush();
  const old = vi
    .mocked(preparationSource)
    .mock.calls.filter((c) => c[1] !== "retained");
  f.observer.setIds(["retained", "new-page"]);
  expect(old.find((c) => c[1] === "old-page")?.[2].aborted).toBe(true);
  expect(old.find((c) => c[1] === "sorted-hidden")?.[2].aborted).toBe(true);
  expect(old.find((c) => c[1] === "new-page")?.[2].aborted).toBe(false);
  for (const [id, request] of held) request.resolve(source(id));
  await flush();
  expect([...f.rows().keys()]).toEqual(["retained", "new-page"]);
  expect(vi.mocked(prepareCuesheet).mock.calls.map((c) => c[1].cue.id)).toEqual(
    ["retained", "new-page"],
  );
  expect(
    vi.mocked(preparationSource).mock.calls.filter((c) => c[1] === "retained"),
  ).toHaveLength(1);
});

it("checks receipt age on focus even if a hidden-tab expiry timer has not fired", async () => {
  const f = fixture();
  f.observer.setIds(["one"]);
  await flush();
  const held = deferred<ReturnType<typeof source>>();
  vi.mocked(preparationSource).mockImplementation(() => held.promise);
  const clock = vi.spyOn(performance, "now").mockReturnValue(31_000);
  f.observer.refresh();
  expect(f.rows().get("one")).toMatchObject({
    status: "재확인 필요",
    complete: false,
    ready: 0,
  });
  clock.mockRestore();
});

it("does not let an old request overwrite the same ID after leaving and returning to its page", async () => {
  const held = deferred<ReturnType<typeof source>>();
  vi.mocked(preparationSource).mockImplementationOnce(() => held.promise);
  const f = fixture();
  f.observer.setIds(["one"]);
  const oldSignal = vi.mocked(preparationSource).mock.calls[0]?.[2];
  f.observer.setIds([]);
  f.observer.setIds(["one"]);
  await flush();
  expect(f.rows().get("one")).toMatchObject({ ready: 1, complete: true });
  const stale = source("one");
  stale.items = [];
  held.resolve(stale);
  await flush();
  expect(oldSignal?.aborted).toBe(true);
  expect(prepareCuesheet).toHaveBeenCalledTimes(1);
  expect(f.rows().get("one")).toMatchObject({ ready: 1, complete: true });
});

it("keeps the real source receipt's actor, workspace and cuesheet identity checks", async () => {
  const actual = await vi.importActual<
    typeof import("../../apps/studio/src/connected/cuesheet/prepare-cuesheet")
  >("../../apps/studio/src/connected/cuesheet/prepare-cuesheet");
  const f = fixture();
  const value = source("one");
  const request = vi.fn().mockResolvedValue(value);
  Object.assign(f.api, { request });
  const signal = new AbortController().signal;
  await expect(actual.preparationSource(f.api, "one", signal)).resolves.toEqual(
    value,
  );
  for (const wrong of [
    { ...value, actorId: "another-actor" },
    { ...value, workspaceId: "another-workspace" },
    { ...value, cue: { ...value.cue, id: "another-cue" } },
  ]) {
    request.mockResolvedValue(wrong);
    await expect(
      actual.preparationSource(f.api, "one", signal),
    ).rejects.toThrow();
  }
});
