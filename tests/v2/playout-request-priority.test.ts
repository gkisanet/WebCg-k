import { afterEach, describe, expect, it, vi } from "vitest";
import { GraphicApi, RequestError } from "../../apps/studio/src/services/api";
import { isPlayoutObservationRead } from "../../apps/studio/src/services/playout-request-priority";
import type { StudioSession } from "../../apps/studio/src/services/session";

const command = "/playout-projects/project/sessions/session/commands";
const observation = "/playout-observations?outlet=1TV";
function fixture(
  fetcher = vi.fn<typeof fetch>(async () => Response.json({ ok: true })),
) {
  let ready = true;
  let token = "first-token";
  const listeners = new Set<() => void>();
  const lock = vi.fn();
  const session = {
    snapshot: () => ({
      phase: ready ? "ready" : "reauth",
      ownerId: "actor",
      access: {
        workspaces: [{ id: "workspace", capabilities: ["draft.read"] }],
      },
    }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    accessTokenNow: () => token,
    lock,
  } as unknown as StudioSession;
  return {
    api: new GraphicApi(session, "actor", "workspace", fetcher),
    fetcher,
    lock,
    listeners,
    token: (value: string) => {
      token = value;
    },
    revoke: () => {
      ready = false;
      for (const listener of listeners) listener();
    },
  };
}
afterEach(() => vi.useRealTimers());
const fakeTime = () =>
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });

describe("bounded playout read priority", () => {
  it("dispatches commands immediately and resumes a monitor read within 100ms using the current token", async () => {
    fakeTime();
    const f = fixture();
    const sent = f.api.request(command, { method: "POST" });
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    const monitor = f.api.request(observation);
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    f.token("renewed-token");
    await vi.advanceTimersByTimeAsync(99);
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(sent).resolves.toEqual({ ok: true });
    await expect(monitor).resolves.toEqual({ ok: true });
    expect(f.fetcher.mock.calls[1]?.[1]?.headers).toMatchObject({
      Authorization: "Bearer renewed-token",
    });
    expect(f.listeners.size).toBe(0);
  });

  it("keeps events, command confirmations, control mutations and unrelated reads immediate", async () => {
    fakeTime();
    const f = fixture();
    await f.api.request(command, { method: "POST" });
    await Promise.all([
      f.api.request("/playout-events?after=cursor"),
      f.api.request(`${command}/command-id`),
      f.api.request("/playout-projects/project/sessions/session/lease", {
        method: "POST",
      }),
      f.api.request("/catalog"),
    ]);
    expect(f.fetcher).toHaveBeenCalledTimes(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("defers processing a successful monitor response already in flight", async () => {
    fakeTime();
    let finish!: (response: Response) => void;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockImplementation(async () => Response.json({ ok: true }));
    const f = fixture(fetcher);
    let received = false;
    const monitor = f.api.request(observation).then((value) => {
      received = true;
      return value;
    });
    await f.api.request(command, { method: "POST" });
    finish(Response.json({ ok: true }));
    await vi.advanceTimersByTimeAsync(99);
    expect(received).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(monitor).resolves.toEqual({ ok: true });
  });

  it("does not extend the read window when commands arrive in a burst", async () => {
    fakeTime();
    const f = fixture();
    await f.api.request(command, { method: "POST" });
    const monitor = f.api.request(observation);
    await vi.advanceTimersByTimeAsync(70);
    await f.api.request(command, { method: "POST" });
    await vi.advanceTimersByTimeAsync(30);
    await expect(monitor).resolves.toEqual({ ok: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not impose a second wait after a read has used its 100ms budget", async () => {
    fakeTime();
    let finish!: (response: Response) => void;
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      if (String(url).includes("playout-observations"))
        return new Promise((resolve) => {
          finish = resolve;
        });
      return Response.json({ ok: true });
    });
    const f = fixture(fetcher);
    await f.api.request(command, { method: "POST" });
    const monitor = f.api.request(observation);
    await vi.advanceTimersByTimeAsync(120);
    await f.api.request(command, { method: "POST" });
    finish(Response.json({ ok: true }));
    await expect(monitor).resolves.toEqual({ ok: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts a delayed read immediately when the view closes", async () => {
    fakeTime();
    const f = fixture();
    await f.api.request(command, { method: "POST" });
    const stop = new AbortController();
    const monitor = f.api
      .request(observation, { signal: stop.signal })
      .catch((error) => error);
    stop.abort();
    expect(await monitor).toMatchObject({ name: "AbortError" });
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    expect(f.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not fetch or expose delayed data after access is revoked", async () => {
    fakeTime();
    const f = fixture();
    await f.api.request(command, { method: "POST" });
    const monitor = f.api.request(observation).catch((error) => error);
    f.revoke();
    expect(await monitor).toMatchObject({ name: "AbortError" });
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    expect(f.listeners.size).toBe(0);
  });

  it("discards an already received monitor response if access is revoked while processing waits", async () => {
    fakeTime();
    let finish!: (response: Response) => void;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockImplementation(async () => Response.json({ ok: true }));
    const f = fixture(fetcher);
    const monitor = f.api.request(observation).catch((error) => error);
    await f.api.request(command, { method: "POST" });
    finish(Response.json({ secret: "must not be exposed" }));
    await vi.advanceTimersByTimeAsync(1);
    f.revoke();
    expect(await monitor).toMatchObject({ name: "AbortError" });
    expect(f.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([401, 403, 503])(
    "never delays an in-flight error response (%i)",
    async (status) => {
      fakeTime();
      let finish!: (response: Response) => void;
      const fetcher = vi
        .fn<typeof fetch>()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        )
        .mockImplementation(async () => Response.json({ ok: true }));
      const f = fixture(fetcher);
      const monitor = f.api.request(observation).catch((error) => error);
      await f.api.request(command, { method: "POST" });
      finish(Response.json({ error: { code: "denied" } }, { status }));
      expect(await monitor).toBeInstanceOf(RequestError);
      if (status === 401) expect(f.lock).toHaveBeenCalledWith("first-token");
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("selects only monitor, session, participant, history and source-review GET paths", () => {
    for (const path of [
      observation,
      "/playout-observations/session",
      "/playout-projects/p/source-review?sequenceId=s",
      "/playout-projects/p/sessions",
      "/playout-projects/p/sessions/s",
      "/playout-projects/p/sessions/s/controllers",
      "/playout-projects/p/sessions/s/commands?limit=25",
    ])
      expect(isPlayoutObservationRead(path)).toBe(true);
    for (const path of [
      "/playout-events",
      `${command}/id`,
      "/playout-projects/p/sessions/s/lease",
      "/catalog",
    ])
      expect(isPlayoutObservationRead(path)).toBe(false);
  });
});
