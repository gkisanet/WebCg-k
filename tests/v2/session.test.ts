import { afterEach, describe, expect, it, vi } from "vitest";
import { accountRequest } from "../../apps/studio/src/services/account";
import { GraphicApi } from "../../apps/studio/src/services/api";
import { authConfig } from "../../apps/studio/src/services/client";
import {
  type AuthSession as Session,
  StudioSession,
} from "../../apps/studio/src/services/session";

type Auth = ConstructorParameters<typeof StudioSession>[0];
function token(id = "actor-a", expires = Date.now() / 1000 + 3600): Session {
  return {
    access_token: `token-${id}`,
    token_type: "bearer",
    refresh_token: "synthetic-refresh",
    expires_in: 3600,
    expires_at: expires,
    user: { id },
  } as Session;
}
const controllers: StudioSession[] = [];
function fixture(
  request = vi.fn<typeof fetch>(async () =>
    Response.json({ actorId: "actor-a", workspaces: [], nextCursor: null }),
  ),
) {
  let emit: (event: string, value: Session | null) => void = () => {};
  let current: Session | null = null;
  const auth = {
    onAuthStateChange: vi.fn((callback) => {
      emit = callback;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    }),
    getSession: vi.fn(async () => ({
      data: { session: current },
      error: null,
    })),
    signInWithPassword: vi.fn(async () => ({ data: {}, error: null })),
    signOut: vi.fn(async () => ({ error: null as null | Error })),
    signUp: vi.fn(async () => ({
      data: { session: null as Session | null },
      error: null as null | Error,
    })),
    verifyOtp: vi.fn(async () => ({ data: {}, error: null as null | Error })),
  };
  const session = new StudioSession(auth as unknown as Auth, request);
  controllers.push(session);
  return {
    session,
    auth,
    request,
    emit(value: Session | null, event = value ? "SIGNED_IN" : "SIGNED_OUT") {
      current = value;
      emit(event, value);
    },
  };
}
afterEach(() => {
  for (const controller of controllers.splice(0)) controller.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Studio authentication boundary", () => {
  it("dispatches with an already verified token before yielding, and blocks synchronous reads after locking", async () => {
    const f = fixture(
      vi.fn(async () =>
        Response.json({
          actorId: "actor-a",
          workspaces: [{ id: "workspace", capabilities: ["draft.read"] }],
          nextCursor: null,
        }),
      ),
    );
    f.emit(token());
    await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
    const fetcher = vi.fn(async () => Response.json({ ok: true }));
    const api = new GraphicApi(f.session, "actor-a", "workspace", fetcher);
    const result = api.request("/playout-projects");
    expect(fetcher).toHaveBeenCalledTimes(1);
    await result;
    f.session.lock();
    expect(f.session.accessTokenNow()).toBeNull();
    await expect(api.request("/playout-projects")).rejects.toMatchObject({
      status: 401,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("allows cleartext only at the opt-in isolated loopback origin, with an anon-only key", () => {
    const key = (role: string) =>
      `header.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.signature`;
    expect(authConfig("http://127.0.0.1:56441", key("anon"), true)?.url).toBe(
      "http://127.0.0.1:56441",
    );
    expect(() => authConfig("http://127.0.0.1:56441", key("anon"))).toThrow();
    expect(() =>
      authConfig("http://127.0.0.1:56441", key("service_role"), true),
    ).toThrow();
    for (const origin of [
      "http://127.0.0.1:54321",
      "http://localhost:56441",
      "http://192.168.0.1:56441",
      "http://127.0.0.1:56441/path",
      "http://example.test",
    ])
      expect(() => authConfig(origin, key("anon"), true)).toThrow();
  });
  it("requires explicit v2 HTTPS and publishable key, never a secret/legacy key", () => {
    expect(authConfig()).toBeNull();
    expect(
      authConfig("https://v2.example.test", "sb_publishable_fixture")
        ?.storageKey,
    ).toBe("webcg-v2:v2.example.test:auth");
    for (const url of [
      "http://v2.example.test",
      "https://user:password@v2.example.test",
      "https://v2.example.test/path",
      "https://v2.example.test?x",
    ])
      expect(() => authConfig(url, "sb_publishable_fixture")).toThrow();
    for (const key of [undefined, "sb_secret_fixture", "legacy.jwt.token"])
      expect(() => authConfig("https://v2.example.test", key)).toThrow();
  });
  it("does not grant access from a stored SDK session before the API verifies identity", async () => {
    let resolve!: (response: Response) => void;
    const f = fixture(
      vi.fn(
        () =>
          new Promise<Response>((r) => {
            resolve = r;
          }),
      ),
    );
    f.emit(token());
    await Promise.resolve();
    expect(await f.session.accessToken()).toBeNull();
    resolve(
      Response.json({ actorId: "actor-a", workspaces: [], nextCursor: null }),
    );
    await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
    expect(await f.session.accessToken()).toBe("token-actor-a");
    expect(f.request.mock.calls[0]?.[0]).toBe("/api/v2/session");
    expect(f.request.mock.calls[0]?.[1]).toMatchObject({
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
    });
  });
  it("keeps verified editor state mounted on repeated visibility sign-in and initial-session events", async () => {
    const f = fixture();
    const current = token();
    f.emit(current);
    await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
    const ready = f.session.snapshot();
    const notify = vi.fn();
    f.session.subscribe(notify);
    f.emit({ ...current }, "SIGNED_IN");
    f.emit({ ...current }, "INITIAL_SESSION");
    await Promise.resolve();
    expect(f.session.snapshot()).toBe(ready);
    expect(notify).not.toHaveBeenCalled();
    expect(f.request).toHaveBeenCalledTimes(1);
    expect(await f.session.accessToken()).toBe(current.access_token);
  });
  it.each(["TOKEN_REFRESHED", "USER_UPDATED"])(
    "still verifies %s even if token identity is unchanged",
    async (event) => {
      const f = fixture();
      const current = token();
      f.emit(current);
      await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
      f.emit({ ...current }, event);
      expect(f.session.snapshot().phase).toBe("ready");
      await vi.waitFor(() => expect(f.request).toHaveBeenCalledTimes(2));
    },
  );
  it.each(["token", "expiry", "owner"])(
    "verifies a repeated sign-in when its %s changes",
    async (change) => {
      const f = fixture();
      const current = token();
      f.emit(current);
      await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
      const changed = {
        ...current,
        ...(change === "token" ? { access_token: "changed-token" } : {}),
        ...(change === "expiry"
          ? { expires_at: (current.expires_at ?? 0) + 60 }
          : {}),
        ...(change === "owner"
          ? { user: { ...current.user, id: "actor-b" } }
          : {}),
      };
      f.emit(changed);
      expect(f.session.snapshot().phase).toBe(
        change === "owner" ? "checking" : "ready",
      );
      if (change === "owner") expect(f.session.snapshot().ownerId).toBeNull();
      await vi.waitFor(() =>
        expect(f.session.snapshot().phase).toBe(
          change === "owner" ? "unavailable" : "ready",
        ),
      );
      await vi.waitFor(() => expect(f.request).toHaveBeenCalledTimes(2));
    },
  );
  it("keeps manual retry and locked-session verification even with an unchanged SDK session", async () => {
    const f = fixture();
    const current = token();
    f.emit(current);
    await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
    await f.session.retry();
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
    f.session.lock();
    f.emit(current);
    expect(f.session.snapshot().phase).toBe("checking");
    await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
    expect(f.request).toHaveBeenCalledTimes(3);
  });
  it("keeps the verified token and snapshot until a same-owner candidate is verified", async () => {
    const f = fixture();
    const current = token();
    f.emit(current);
    await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
    const ready = f.session.snapshot();
    const notify = vi.fn();
    f.session.subscribe(notify);
    let resolve!: (response: Response) => void;
    f.request.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    f.emit({ ...current, access_token: "candidate-token" }, "TOKEN_REFRESHED");
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledTimes(2));
    expect(f.session.snapshot()).toBe(ready);
    expect(await f.session.accessToken()).toBe(current.access_token);
    resolve(Response.json(ready.access));
    await vi.waitFor(async () =>
      expect(await f.session.accessToken()).toBe("candidate-token"),
    );
    expect(f.session.snapshot()).toBe(ready);
    expect(notify).not.toHaveBeenCalled();
  });
  it("does not let an unverified candidate extend the original token's expiry", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const current = token("actor-a", Date.now() / 1000 + 2);
    f.emit(current);
    await vi.advanceTimersByTimeAsync(1);
    let resolve!: (response: Response) => void;
    f.request.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    f.emit(
      {
        ...current,
        access_token: "candidate",
        expires_at: Date.now() / 1000 + 3600,
      },
      "TOKEN_REFRESHED",
    );
    await vi.advanceTimersByTimeAsync(2001);
    expect(f.session.snapshot().phase).toBe("reauth");
    expect(await f.session.accessToken()).toBeNull();
    resolve(
      Response.json({ actorId: "actor-a", workspaces: [], nextCursor: null }),
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(f.session.snapshot().phase).toBe("reauth");
  });
  it.each([401, 503])(
    "closes access when background verification returns %s",
    async (status) => {
      const f = fixture();
      f.emit(token());
      await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
      f.request.mockResolvedValueOnce(new Response(null, { status }));
      f.emit(token(), "TOKEN_REFRESHED");
      await vi.waitFor(() =>
        expect(f.session.snapshot().phase).toBe(
          status === 401 ? "reauth" : "unavailable",
        ),
      );
      expect(await f.session.accessToken()).toBeNull();
    },
  );
  it("coalesces simultaneous authority refresh and preserves an identical receipt", async () => {
    const f = fixture();
    f.emit(token());
    await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
    const ready = f.session.snapshot();
    let resolve!: (response: Response) => void;
    f.request.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const first = f.session.refreshAccess();
    const second = f.session.refreshAccess();
    expect(second).toBe(first);
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledTimes(2));
    resolve(Response.json(ready.access));
    await Promise.all([first, second]);
    expect(f.session.snapshot()).toBe(ready);
  });
  it("publishes changed authority and ignores a late refresh after logout", async () => {
    const f = fixture();
    f.emit(token());
    await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
    const changed = {
      actorId: "actor-a",
      workspaces: [{ id: "workspace", capabilities: ["draft.read"] }],
      nextCursor: null,
    };
    f.request.mockResolvedValueOnce(Response.json(changed));
    await f.session.refreshAccess();
    expect(f.session.snapshot().access).toEqual(changed);
    let resolve!: (response: Response) => void;
    f.request.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const refresh = f.session.refreshAccess();
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledTimes(3));
    await f.session.signOut();
    resolve(Response.json(changed));
    await refresh;
    expect(f.session.snapshot().phase).toBe("signed-out");
    expect(f.session.snapshot().access).toBeNull();
  });
  it("retains paginated workspace authority during token refresh", async () => {
    const f = fixture();
    const first = {
      actorId: "actor-a",
      workspaces: [{ id: "first", capabilities: ["draft.read"] }],
      nextCursor: "second",
    };
    const second = {
      actorId: "actor-a",
      workspaces: [{ id: "second", capabilities: ["draft.read"] }],
      nextCursor: null,
    };
    f.request.mockResolvedValueOnce(Response.json(first));
    f.emit(token());
    await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
    f.request.mockResolvedValueOnce(Response.json(second));
    await f.session.more();
    const ready = f.session.snapshot();
    f.request
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(Response.json(second));
    f.emit({ ...token(), access_token: "new-token" }, "TOKEN_REFRESHED");
    await vi.waitFor(async () =>
      expect(await f.session.accessToken()).toBe("new-token"),
    );
    expect(f.session.snapshot()).toBe(ready);
    expect(f.request.mock.calls.at(-1)?.[0]).toBe(
      "/api/v2/session?after=second",
    );
  });
  it.each([200, 401])(
    "ignores a late authority refresh %s sent while replacement credentials were being verified",
    async (status) => {
      const f = fixture();
      f.emit(token());
      await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
      const originalAccess = f.session.snapshot().access;
      let confirm!: (response: Response) => void;
      let finishRefresh!: (response: Response) => void;
      f.request
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              confirm = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishRefresh = resolve;
            }),
        );
      f.emit(
        { ...token(), access_token: "replacement-token" },
        "TOKEN_REFRESHED",
      );
      await vi.waitFor(() => expect(f.request).toHaveBeenCalledTimes(2));
      const refresh = f.session.refreshAccess();
      await vi.waitFor(() => expect(f.request).toHaveBeenCalledTimes(3));
      const renewedAccess = {
        actorId: "actor-a",
        workspaces: [{ id: "workspace", capabilities: ["draft.read"] }],
        nextCursor: null,
      };
      confirm(Response.json(renewedAccess));
      await vi.waitFor(async () =>
        expect(await f.session.accessToken()).toBe("replacement-token"),
      );
      const renewed = f.session.snapshot();
      finishRefresh(Response.json(originalAccess, { status }));
      await refresh;
      expect(f.session.snapshot()).toBe(renewed);
      expect(f.session.snapshot().access).toEqual(renewedAccess);
      expect(await f.session.accessToken()).toBe("replacement-token");
    },
  );
  it.each(["workspace", "account"])(
    "rejects a late %s 401 without locking newly verified credentials",
    async (kind) => {
      const f = fixture();
      f.request.mockImplementation(async () =>
        Response.json({
          actorId: "actor-a",
          workspaces: [{ id: "workspace", capabilities: ["draft.read"] }],
          nextCursor: null,
        }),
      );
      f.emit(token());
      await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
      let finish!: (response: Response) => void;
      const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      vi.stubGlobal("fetch", fetcher);
      const api = new GraphicApi(f.session, "actor-a", "workspace", fetcher);
      const read = () =>
        kind === "workspace"
          ? api.request("/resource")
          : accountRequest(f.session, "actor-a", "/workspaces");
      const pending = read().catch((error: unknown) => error);
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
      f.emit(
        { ...token(), access_token: "new-verified-token" },
        "TOKEN_REFRESHED",
      );
      await vi.waitFor(async () =>
        expect(await f.session.accessToken()).toBe("new-verified-token"),
      );
      finish(
        Response.json({ error: { code: "unauthenticated" } }, { status: 401 }),
      );
      expect(await pending).toBeInstanceOf(Error);
      expect(f.session.snapshot().phase).toBe("ready");
      fetcher.mockResolvedValueOnce(Response.json({ items: [] }));
      expect(await read()).toEqual({ items: [] });
      expect(fetcher.mock.calls.at(-1)?.[1]?.headers).toMatchObject({
        Authorization: "Bearer new-verified-token",
      });
      fetcher.mockResolvedValueOnce(Response.json({}, { status: 401 }));
      await expect(read()).rejects.toBeInstanceOf(Error);
      expect(f.session.snapshot().phase).toBe("reauth");
      expect(await f.session.accessToken()).toBeNull();
    },
  );
  it("does not extend the expiry timer when a tab regains visibility", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const current = token("actor-a", Date.now() / 1000 + 2);
    f.emit(current);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.session.snapshot().phase).toBe("ready");
    f.emit(current);
    await vi.advanceTimersByTimeAsync(1001);
    expect(f.session.snapshot().phase).toBe("reauth");
    f.emit(current);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.session.snapshot().phase).toBe("reauth");
    expect(f.request).toHaveBeenCalledTimes(1);
  });
  it("ignores late responses after logout", async () => {
    let resolve!: (response: Response) => void;
    const f = fixture(
      vi.fn(
        () =>
          new Promise<Response>((r) => {
            resolve = r;
          }),
      ),
    );
    f.emit(token());
    await Promise.resolve();
    await f.session.signOut();
    resolve(
      Response.json({ actorId: "actor-a", workspaces: [], nextCursor: null }),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(f.session.snapshot()).toMatchObject({
      phase: "signed-out",
      ownerId: null,
      access: null,
    });
    expect(await f.session.accessToken()).toBeNull();
  });
  it("retains only the verified owner on expiry for same-account recovery, and clears on account change", async () => {
    const f = fixture();
    f.emit(token());
    await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
    f.emit(null);
    expect(f.session.snapshot()).toEqual({
      phase: "reauth",
      ownerId: "actor-a",
      access: null,
    });
    expect(await f.session.accessToken()).toBeNull();
    f.emit(token("actor-b"));
    expect(f.session.snapshot().ownerId).toBeNull();
    await vi.waitFor(() =>
      expect(f.session.snapshot().phase).toBe("unavailable"),
    );
  });
  it("locks on API 401 but distinguishes an unavailable provider/API", async () => {
    for (const [status, phase] of [
      [401, "reauth"],
      [503, "unavailable"],
    ] as const) {
      const f = fixture(vi.fn(async () => new Response(null, { status })));
      f.emit(token());
      await vi.waitFor(() => expect(f.session.snapshot().phase).toBe(phase));
      expect(await f.session.accessToken()).toBeNull();
    }
  });
  it("refuses expired tokens without sending a protected request", async () => {
    const f = fixture();
    f.emit(token("actor-a", Date.now() / 1000 - 1));
    await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("reauth"));
    expect(f.request).not.toHaveBeenCalled();
  });
  it("locks at token expiry even without another SDK event", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.emit(token("actor-a", Date.now() / 1000 + 2));
    await vi.advanceTimersByTimeAsync(1);
    expect(f.session.snapshot().phase).toBe("ready");
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.session.snapshot().phase).toBe("reauth");
    expect(await f.session.accessToken()).toBeNull();
  });
  it("failed logout stays locked despite SDK refresh and can be retried", async () => {
    const f = fixture();
    f.emit(token());
    await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
    f.auth.signOut.mockResolvedValueOnce({ error: new Error("offline") });
    await expect(f.session.signOut()).rejects.toThrow();
    f.emit(token());
    expect(await f.session.accessToken()).toBeNull();
    expect(f.session.snapshot().phase).toBe("unavailable");
    await f.session.retry();
    expect(f.session.snapshot().phase).toBe("signed-out");
  });
  it("does not replay a write when a session needs reauthentication", async () => {
    const f = fixture();
    f.emit(null);
    await f.session.signIn(" editor@example.test ", "synthetic-password");
    expect(f.auth.signInWithPassword).toHaveBeenCalledWith({
      email: "editor@example.test",
      password: "synthetic-password",
    });
    expect(f.request).not.toHaveBeenCalled();
  });
});

describe("account registration", () => {
  it("requires confirmation without granting membership when Auth returns no session", async () => {
    const f = fixture();
    f.emit(null);
    expect(
      await f.session.signUp(" new@example.test ", "twelve-characters"),
    ).toBe("confirmation-required");
    expect(f.auth.signUp).toHaveBeenCalledWith({
      email: "new@example.test",
      password: "twelve-characters",
    });
    expect(f.session.snapshot().phase).toBe("signed-out");
    expect(await f.session.accessToken()).toBeNull();
    await f.session.confirmSignUp(" new@example.test ", " 123456 ");
    expect(f.auth.verifyOtp).toHaveBeenCalledWith({
      email: "new@example.test",
      token: "123456",
      type: "signup",
    });
    expect(f.request).not.toHaveBeenCalled();
  });
  it("refuses signup in a retained editor identity and rejects weak passwords before calling Auth", async () => {
    const f = fixture();
    f.emit(null);
    await expect(f.session.signUp("x@example.test", "short")).rejects.toThrow(
      "password_short",
    );
    expect(f.auth.signUp).not.toHaveBeenCalled();
    f.emit(token());
    await vi.waitFor(() => expect(f.session.snapshot().phase).toBe("ready"));
    f.session.lock();
    await expect(
      f.session.signUp("x@example.test", "twelve-characters"),
    ).rejects.toThrow("signup_unavailable");
    await expect(
      f.session.confirmSignUp("x@example.test", "123456"),
    ).rejects.toThrow("signup_unavailable");
  });
  it("does not expose provider errors or claim successful signup/verification on failure", async () => {
    const f = fixture();
    f.emit(null);
    f.auth.signUp.mockResolvedValue({
      data: { session: null },
      error: new Error("provider secret"),
    });
    await expect(
      f.session.signUp("x@example.test", "twelve-characters"),
    ).rejects.toThrow("signup_failed");
    f.auth.verifyOtp.mockResolvedValue({
      data: {},
      error: new Error("provider secret"),
    });
    await expect(
      f.session.confirmSignUp("x@example.test", "123456"),
    ).rejects.toThrow("confirmation_failed");
    expect(await f.session.accessToken()).toBeNull();
  });
});
