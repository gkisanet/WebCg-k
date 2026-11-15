import { describe, expect, it } from "vitest";
import {
  assertCurrentRendererBootstrap,
  type BootstrapHistory,
  type BootstrapStorage,
  completeRendererBootstrap,
  discardRendererBootstrap,
  type PendingRendererBootstrap,
  parsePendingRendererBootstrap,
  prepareRendererStartup,
  RENDERER_BOOTSTRAP_GUARD_KEY,
  RENDERER_CREDENTIAL_KEY,
  RENDERER_PENDING_BOOTSTRAP_KEY,
} from "../../apps/renderer/src/renderer-bootstrap";

const token = "synthetic-bootstrap-token-32-characters";
const firstBoot = "00000000-0000-4000-8000-000000000001";
const nextBoot = "00000000-0000-4000-8000-000000000002";
const scope = "http://127.0.0.1:5277/?mode=rehearsal";
const address = "/?mode=rehearsal";
const createdAt = 1_000_000;

class MemoryStorage implements BootstrapStorage {
  readonly values = new Map<string, string>();
  readonly writes: string[] = [];
  failWrite: string | null = null;
  failRemove: string | null = null;
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.writes.push(`set:${key}`);
    if (key === this.failWrite) throw new Error("write_failed");
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.writes.push(`remove:${key}`);
    if (key === this.failRemove) throw new Error("remove_failed");
    this.values.delete(key);
  }
}
class MemoryHistory implements BootstrapHistory {
  state: unknown = { unrelated: "preserved" };
  address = `${address}#bootstrap=${token}`;
  replaceState(data: unknown, _unused: string, url?: string | URL | null) {
    this.state = data;
    if (url !== undefined && url !== null) this.address = String(url);
  }
}
function context() {
  const storage = new MemoryStorage();
  const history = new MemoryHistory();
  const start = (
    overrides: Partial<Parameters<typeof prepareRendererStartup>[0]> = {},
  ) =>
    prepareRendererStartup({
      storage,
      history,
      fragment: new URLSearchParams({ bootstrap: token }),
      scope,
      address,
      navigationType: "navigate",
      nowMs: createdAt,
      createBootId: () => firstBoot,
      ...overrides,
    });
  const pending = (): PendingRendererBootstrap => {
    const result = start();
    if (result.kind !== "bootstrap") throw Error("fixture_pending_missing");
    return result.pending;
  };
  const reload = (
    overrides: Partial<Parameters<typeof prepareRendererStartup>[0]> = {},
  ) =>
    start({
      fragment: new URLSearchParams(),
      navigationType: "reload",
      ...overrides,
    });
  return { storage, history, start, pending, reload };
}

describe("short lived renderer bootstrap handoff", () => {
  it("stores the new boot before removing its fragment and clears the old credential", () => {
    const ctx = context();
    ctx.storage.setItem(RENDERER_CREDENTIAL_KEY, "old-project-credential");
    let savedBeforeRemoval = false;
    const replace = ctx.history.replaceState.bind(ctx.history);
    ctx.history.replaceState = (data, unused, url) => {
      if (url === address)
        savedBeforeRemoval =
          ctx.storage.getItem(RENDERER_PENDING_BOOTSTRAP_KEY) !== null;
      replace(data, unused, url);
    };
    const pending = ctx.pending();
    expect(savedBeforeRemoval).toBe(true);
    expect(ctx.history.address).toBe(address);
    expect(ctx.history.state).toEqual({
      unrelated: "preserved",
      [RENDERER_BOOTSTRAP_GUARD_KEY]: firstBoot,
    });
    expect(ctx.storage.getItem(RENDERER_CREDENTIAL_KEY)).toBeNull();
    expect(pending.bootId).toBe(firstBoot);
    expect(pending.expiresAtMs - pending.createdAtMs).toBe(30_000);
  });

  it("resumes only an actual same-scope reload with the same boot and original expiry", () => {
    const ctx = context();
    const pending = ctx.pending();
    const result = ctx.reload({
      nowMs: createdAt + 29_999,
      createBootId: () => nextBoot,
    });
    expect(result).toEqual({ kind: "bootstrap", pending });
    expect(ctx.storage.getItem(RENDERER_PENDING_BOOTSTRAP_KEY)).toBe(
      JSON.stringify(pending),
    );
  });

  it.each(["navigate", "back_forward", undefined])(
    "does not redeem copied pending state on %s",
    (navigationType) => {
      const ctx = context();
      ctx.pending();
      expect(ctx.reload({ navigationType })).toEqual({ kind: "blocked" });
      expect(ctx.storage.values.size).toBe(0);
      expect(ctx.reload()).toEqual({ kind: "blocked" });
    },
  );

  it.each([
    { change: { expiresAtMs: createdAt + 30_001 }, now: createdAt },
    { change: { createdAtMs: createdAt + 1 }, now: createdAt },
    { change: { createdAtMs: createdAt + 0.5 }, now: createdAt + 1 },
    { change: { expiresAtMs: Number.MAX_SAFE_INTEGER + 1 }, now: createdAt },
    { change: { version: 2 }, now: createdAt },
    { change: { bootId: "bad-boot" }, now: createdAt },
    { change: { token: "" }, now: createdAt },
    { change: { extra: true }, now: createdAt },
    { change: {}, now: createdAt + 30_000 },
    { change: {}, now: createdAt - 1 },
  ])("rejects expired, future or corrupt records: %j", ({ change, now }) => {
    const ctx = context();
    const pending = ctx.pending();
    ctx.storage.setItem(
      RENDERER_PENDING_BOOTSTRAP_KEY,
      JSON.stringify({ ...pending, ...change }),
    );
    expect(
      parsePendingRendererBootstrap(
        JSON.stringify({ ...pending, ...change }),
        scope,
        now,
      ),
    ).toBeNull();
    expect(ctx.reload({ nowMs: now })).toEqual({ kind: "blocked" });
    expect(ctx.storage.values.size).toBe(0);
    expect(ctx.reload()).toEqual({ kind: "blocked" });
  });

  it.each([
    "http://127.0.0.1:5278/?mode=rehearsal",
    "http://127.0.0.1:5277/other?mode=rehearsal",
    "http://127.0.0.1:5277/?mode=development",
  ])("rejects a different origin/path/mode: %s", (otherScope) => {
    const ctx = context();
    ctx.pending();
    expect(ctx.reload({ scope: otherScope })).toEqual({ kind: "blocked" });
    expect(ctx.storage.values.size).toBe(0);
  });

  it("replaces a previous pending link with a distinct boot and never retains old credentials", () => {
    const ctx = context();
    ctx.pending();
    ctx.storage.setItem(RENDERER_CREDENTIAL_KEY, "stale-project");
    const result = ctx.start({
      fragment: new URLSearchParams({
        bootstrap: "different-valid-synthetic-token-1234",
      }),
      createBootId: () => nextBoot,
    });
    expect(result.kind).toBe("bootstrap");
    if (result.kind !== "bootstrap") throw Error("expected_bootstrap");
    expect(result.pending.bootId).toBe(nextBoot);
    expect(result.pending.token).toBe("different-valid-synthetic-token-1234");
    expect(ctx.storage.getItem(RENDERER_CREDENTIAL_KEY)).toBeNull();
  });

  it.each([
    "bootstrap=",
    "bootstrap=short",
    `bootstrap=${token}&bootstrap=${token}`,
  ])(
    "an invalid new link cannot fall back to an old project: %s",
    (fragment) => {
      const ctx = context();
      ctx.storage.setItem(RENDERER_CREDENTIAL_KEY, "old-project");
      expect(ctx.start({ fragment: new URLSearchParams(fragment) })).toEqual({
        kind: "blocked",
      });
      expect(ctx.history.address).toBe(address);
      expect(ctx.storage.values.size).toBe(0);
      expect(ctx.reload()).toEqual({ kind: "blocked" });
    },
  );

  it("blocks ambiguous pending plus credential rather than redeeming or rebooting", () => {
    const ctx = context();
    ctx.pending();
    ctx.storage.setItem(RENDERER_CREDENTIAL_KEY, "partially-committed");
    expect(ctx.reload()).toEqual({ kind: "blocked" });
    expect(ctx.storage.values.size).toBe(0);
  });

  it("preserves a tokenless guard when storage is unavailable and rejects surviving old credentials later", () => {
    const ctx = context();
    ctx.storage.setItem(RENDERER_CREDENTIAL_KEY, "old-project");
    expect(ctx.start({ storage: null })).toEqual({ kind: "blocked" });
    expect(ctx.history.address).toBe(address);
    expect(JSON.stringify(ctx.history.state)).not.toContain(token);
    expect(ctx.reload()).toEqual({ kind: "blocked" });
    expect(ctx.storage.values.size).toBe(0);
  });

  it("does not create pending if the previous credential cannot be removed", () => {
    const ctx = context();
    ctx.storage.setItem(RENDERER_CREDENTIAL_KEY, "old-project");
    ctx.storage.failRemove = RENDERER_CREDENTIAL_KEY;
    expect(ctx.start()).toEqual({ kind: "blocked" });
    expect(ctx.storage.getItem(RENDERER_PENDING_BOOTSTRAP_KEY)).toBeNull();
    ctx.storage.failRemove = null;
    expect(ctx.reload()).toEqual({ kind: "blocked" });
    expect(ctx.storage.values.size).toBe(0);
  });

  it("a failed new-link cleanup never resumes the older pending boot after storage recovers", () => {
    const ctx = context();
    ctx.pending();
    ctx.storage.failRemove = RENDERER_PENDING_BOOTSTRAP_KEY;
    expect(ctx.start({ fragment: new URLSearchParams("bootstrap=") })).toEqual({
      kind: "blocked",
    });
    ctx.storage.failRemove = null;
    expect(ctx.reload()).toEqual({ kind: "blocked" });
    expect(ctx.storage.values.size).toBe(0);
  });

  it("storage unavailable on a new link cannot resurrect an older pending bootstrap", () => {
    const ctx = context();
    ctx.pending();
    expect(ctx.start({ storage: null })).toEqual({ kind: "blocked" });
    expect(ctx.reload()).toEqual({ kind: "blocked" });
    expect(ctx.storage.values.size).toBe(0);
  });

  it("terminal rejection remains blocked even if pending deletion fails", () => {
    const ctx = context();
    const pending = ctx.pending();
    ctx.storage.failRemove = RENDERER_PENDING_BOOTSTRAP_KEY;
    expect(() =>
      discardRendererBootstrap(ctx.storage, pending, ctx.history),
    ).toThrow();
    ctx.storage.failRemove = null;
    expect(ctx.reload()).toEqual({ kind: "blocked" });
    expect(ctx.storage.values.size).toBe(0);
  });

  it("commits credential before removing pending and only then clears the guard", () => {
    const ctx = context();
    const pending = ctx.pending();
    ctx.storage.writes.length = 0;
    completeRendererBootstrap({
      ...ctx,
      address,
      pending,
      credential: "validated-new-credential",
      nowMs: createdAt + 1,
    });
    expect(ctx.storage.writes).toEqual([
      `set:${RENDERER_CREDENTIAL_KEY}`,
      `remove:${RENDERER_PENDING_BOOTSTRAP_KEY}`,
    ]);
    expect(ctx.storage.getItem(RENDERER_CREDENTIAL_KEY)).toBe(
      "validated-new-credential",
    );
    expect(ctx.history.state).toEqual({ unrelated: "preserved" });
    expect(ctx.reload()).toEqual({ kind: "credential" });
  });

  it("credential write failure retains pending without clearing the intent guard", () => {
    const ctx = context();
    const pending = ctx.pending();
    ctx.storage.failWrite = RENDERER_CREDENTIAL_KEY;
    expect(() =>
      completeRendererBootstrap({
        ...ctx,
        address,
        pending,
        credential: "credential",
        nowMs: createdAt + 1,
      }),
    ).toThrow();
    expect(ctx.storage.getItem(RENDERER_PENDING_BOOTSTRAP_KEY)).toBe(
      JSON.stringify(pending),
    );
    expect(ctx.storage.getItem(RENDERER_CREDENTIAL_KEY)).toBeNull();
    expect(ctx.history.state).toHaveProperty(
      RENDERER_BOOTSTRAP_GUARD_KEY,
      firstBoot,
    );
  });

  it("pending cleanup failure blocks a partial durable credential on the following reload", () => {
    const ctx = context();
    const pending = ctx.pending();
    ctx.storage.failRemove = RENDERER_PENDING_BOOTSTRAP_KEY;
    expect(() =>
      completeRendererBootstrap({
        ...ctx,
        address,
        pending,
        credential: "credential",
        nowMs: createdAt + 1,
      }),
    ).toThrow();
    ctx.storage.failRemove = null;
    expect(ctx.reload()).toEqual({ kind: "blocked" });
    expect(ctx.storage.values.size).toBe(0);
  });

  it("late cleanup and commit from an old bootstrap cannot touch a newer pending link", () => {
    const ctx = context();
    const old = ctx.pending();
    const next = ctx.start({ createBootId: () => nextBoot });
    if (next.kind !== "bootstrap") throw Error("expected_bootstrap");
    discardRendererBootstrap(ctx.storage, old, ctx.history);
    expect(() =>
      assertCurrentRendererBootstrap(ctx.storage, old, createdAt),
    ).toThrow();
    expect(() =>
      completeRendererBootstrap({
        ...ctx,
        address,
        pending: old,
        credential: "late",
        nowMs: createdAt,
      }),
    ).toThrow();
    expect(ctx.storage.getItem(RENDERER_PENDING_BOOTSTRAP_KEY)).toBe(
      JSON.stringify(next.pending),
    );
  });

  it("a failed history guard cleanup blocks the durable credential until a fresh link", () => {
    const ctx = context();
    const pending = ctx.pending();
    const replace = ctx.history.replaceState.bind(ctx.history);
    ctx.history.replaceState = () => {
      throw Error("history_write_failed");
    };
    expect(() =>
      completeRendererBootstrap({
        ...ctx,
        address,
        pending,
        credential: "credential",
        nowMs: createdAt + 1,
      }),
    ).toThrow();
    expect(ctx.storage.getItem(RENDERER_PENDING_BOOTSTRAP_KEY)).toBeNull();
    expect(ctx.storage.getItem(RENDERER_CREDENTIAL_KEY)).toBe("credential");
    ctx.history.replaceState = replace;
    expect(ctx.reload()).toEqual({ kind: "blocked" });
    expect(ctx.storage.values.size).toBe(0);
  });

  it("blocks malformed intent records even when no pending token remains", () => {
    const ctx = context();
    ctx.history.state = { [RENDERER_BOOTSTRAP_GUARD_KEY]: undefined };
    ctx.storage.setItem(RENDERER_CREDENTIAL_KEY, "old-project");
    expect(ctx.reload()).toEqual({ kind: "blocked" });
    expect(ctx.storage.values.size).toBe(0);
  });

  it("expired commit does not persist credentials and explicit rejection cleanup removes the pending secret", () => {
    const ctx = context();
    const pending = ctx.pending();
    expect(() =>
      completeRendererBootstrap({
        ...ctx,
        address,
        pending,
        credential: "late",
        nowMs: pending.expiresAtMs,
      }),
    ).toThrow();
    discardRendererBootstrap(ctx.storage, pending, ctx.history);
    expect(ctx.storage.values.size).toBe(0);
    expect(ctx.reload()).toEqual({ kind: "blocked" });
  });

  it("rejects invalid JSON and accepts ordinary durable startup only with no pending intent", () => {
    expect(
      parsePendingRendererBootstrap("not-json", scope, createdAt),
    ).toBeNull();
    expect(parsePendingRendererBootstrap("null", scope, createdAt)).toBeNull();
    const ctx = context();
    ctx.storage.setItem(RENDERER_CREDENTIAL_KEY, "durable");
    expect(ctx.reload()).toEqual({ kind: "credential" });
    expect(ctx.storage.getItem(RENDERER_CREDENTIAL_KEY)).toBe("durable");
  });
});
