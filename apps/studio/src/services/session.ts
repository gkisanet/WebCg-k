import type { Session, SupabaseClient } from "@supabase/supabase-js";
import {
  canonicalJson,
  type SessionAccess,
  sessionAccessSchema,
} from "@webcg/contracts";

type Auth = SupabaseClient["auth"];
export type AuthSession = Session;
export type SessionState = {
  phase: "checking" | "signed-out" | "ready" | "reauth" | "unavailable";
  /** Retained owner is not permission. Future editors must scope in-memory recovery to this ID. */
  ownerId: string | null;
  access: SessionAccess | null;
  /** Display-only, exposed only after the API verifies this identity. */
  accountLabel?: string;
};

/** Server verification remains the authority; persisted SDK claims never grant API access. */
export class StudioSession {
  private state: SessionState = {
    phase: "checking",
    ownerId: null,
    access: null,
  };
  private listeners = new Set<() => void>();
  private generation = 0;
  private token: string | null = null;
  private expiresAt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private abort: AbortController | undefined;
  private subscription: { unsubscribe(): void };
  private disposed = false;
  private logoutPending = false;
  private retryTask: Promise<void> | null = null;
  private accessRefresh: {
    generation: number;
    task: Promise<void>;
  } | null = null;

  constructor(
    private auth: Pick<
      Auth,
      | "onAuthStateChange"
      | "getSession"
      | "signInWithPassword"
      | "signOut"
      | "signUp"
      | "verifyOtp"
    >,
    private request: typeof fetch = (...args) => fetch(...args),
  ) {
    this.subscription = auth.onAuthStateChange((event, session) => {
      // Supabase repeats SIGNED_IN when a tab regains visibility. A token already
      // verified by our API is still ready; cycling through checking would unmount
      // the current editor and discard its unsaved work. Changed tokens and
      // explicit retry still require server verification.
      if (
        (event === "SIGNED_IN" || event === "INITIAL_SESSION") &&
        this.state.phase === "ready" &&
        session &&
        this.state.ownerId === session.user.id &&
        this.token === session.access_token &&
        this.expiresAt === (session.expires_at ?? 0) * 1000 &&
        this.expiresAt > Date.now()
      )
        return;
      // Never await SDK methods inside its locked callback.
      this.accept(session);
    }).data.subscription;
  }

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private set(state: SessionState) {
    // Credentials are private transport state. An unchanged verified identity
    // and access receipt must not reset every subscriber's draft or runtime.
    if (canonicalJson(state) === canonicalJson(this.state)) return;
    this.state = state;
    for (const listener of this.listeners) listener();
  }
  private cancel() {
    this.generation++;
    this.abort?.abort();
    clearTimeout(this.timer);
    this.token = null;
  }
  private accept(session: Session | null) {
    if (this.disposed || this.logoutPending) return;
    const background =
      !!session &&
      this.state.phase === "ready" &&
      this.state.ownerId === session.user.id &&
      this.token !== null &&
      this.expiresAt > Date.now() &&
      (session.expires_at ?? 0) * 1000 > Date.now();
    if (background) {
      // Keep only the already server-verified token, including its original
      // expiry timer, until the candidate has been independently verified.
      this.generation++;
      this.abort?.abort();
    } else this.cancel();
    const ownerId = this.state.ownerId;
    if (!session) {
      this.set({
        phase: ownerId ? "reauth" : "signed-out",
        ownerId,
        access: null,
      });
      return;
    }
    // A different identity never inherits another actor's recovery state, even if verification fails.
    if (!background)
      this.set({
        phase: "checking",
        ownerId: ownerId === session.user.id ? ownerId : null,
        access: null,
      });
    const generation = this.generation;
    this.abort = new AbortController();
    const signal = this.abort.signal;
    queueMicrotask(() => {
      void this.verify(session, generation, signal, background);
    });
  }
  private async verify(
    session: Session,
    generation: number,
    signal?: AbortSignal,
    completeAccess = false,
  ) {
    if (generation !== this.generation || this.disposed) return;
    const expiresAt = (session.expires_at ?? 0) * 1000;
    try {
      if (expiresAt <= Date.now()) throw new Error("expired");
      const access = await this.readAccess(
        session.access_token,
        session.user.id,
        generation,
        signal,
        completeAccess,
      );
      if (!access) return;
      if (generation !== this.generation || this.disposed) return;
      if (expiresAt <= Date.now()) throw new Error("expired");
      this.token = session.access_token;
      this.expiresAt = expiresAt;
      clearTimeout(this.timer);
      this.set({
        phase: "ready",
        ownerId: access.actorId,
        access,
        accountLabel: session.user.email || access.actorId,
      });
      this.timer = setTimeout(
        () => this.lock(),
        Math.max(0, this.expiresAt - Date.now()),
      );
    } catch {
      if (generation !== this.generation || this.disposed) return;
      this.cancel();
      this.set({
        phase: expiresAt <= Date.now() ? "reauth" : "unavailable",
        ownerId: this.state.ownerId,
        access: null,
      });
    }
  }
  lock = (rejectedToken?: string) => {
    // A late 401 for an older request cannot revoke a replacement token that
    // the API has already verified. Explicit locks and expiry remain immediate.
    if (rejectedToken !== undefined && rejectedToken !== this.token) return;
    this.cancel();
    this.set({ phase: "reauth", ownerId: this.state.ownerId, access: null });
  };
  accessTokenNow = () => {
    if (this.state.phase !== "ready") return null;
    if (this.expiresAt <= Date.now()) {
      this.lock();
      return null;
    }
    return this.token;
  };
  accessToken = async () => this.accessTokenNow();
  retry() {
    if (this.logoutPending) return this.signOut();
    if (this.retryTask) return this.retryTask;
    const task = this.retrySession();
    this.retryTask = task;
    void task.finally(() => {
      if (this.retryTask === task) this.retryTask = null;
    });
    return task;
  }
  private async retrySession() {
    const generation = this.generation;
    try {
      const result = await this.auth.getSession();
      if (generation !== this.generation || this.disposed) return;
      if (result.error) throw result.error;
      this.accept(result.data.session);
    } catch {
      if (generation === this.generation && !this.disposed) {
        this.cancel();
        this.set({
          phase: "unavailable",
          ownerId: this.state.ownerId,
          access: null,
        });
      }
    }
  }
  async signIn(email: string, password: string) {
    if (this.logoutPending) throw new Error("logout_pending");
    const result = await this.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (result.error)
      throw new Error(
        result.error.status === 400 ? "credentials" : "login_failed",
      );
  }
  async signUp(email: string, password: string) {
    if (this.logoutPending || this.state.ownerId)
      throw new Error("signup_unavailable");
    if (password.length < 12) throw new Error("password_short");
    const result = await this.auth.signUp({ email: email.trim(), password });
    if (result.error) throw new Error("signup_failed");
    return result.data.session ? "signed-in" : "confirmation-required";
  }
  async confirmSignUp(email: string, token: string) {
    if (this.logoutPending || this.state.ownerId)
      throw new Error("signup_unavailable");
    const result = await this.auth.verifyOtp({
      email: email.trim(),
      token: token.trim(),
      type: "signup",
    });
    if (result.error) throw new Error("confirmation_failed");
  }
  async signOut() {
    this.logoutPending = true;
    this.cancel();
    this.set({ phase: "checking", ownerId: null, access: null });
    try {
      const result = await this.auth.signOut({ scope: "local" });
      if (result.error) throw new Error("logout_failed");
      this.logoutPending = false;
      this.set({ phase: "signed-out", ownerId: null, access: null });
    } catch {
      this.set({ phase: "unavailable", ownerId: null, access: null });
      throw new Error("logout_failed");
    }
  }
  async more() {
    const access = this.state.access;
    const token = await this.accessToken();
    if (!access?.nextCursor || !token) return;
    const generation = this.generation;
    const response = await this.request(
      `/api/v2/session?after=${encodeURIComponent(access.nextCursor)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      },
    );
    if (generation !== this.generation || this.disposed) return;
    if (response.status === 401) {
      this.lock();
      return;
    }
    if (!response.ok) throw new Error("unavailable");
    const next = sessionAccessSchema.parse(await response.json());
    if (generation !== this.generation || this.disposed) return;
    if (next.actorId !== access.actorId) throw new Error("identity mismatch");
    this.set({
      ...this.state,
      access: {
        ...next,
        workspaces: [...access.workspaces, ...next.workspaces],
      },
    });
  }
  /** Refresh current server authority without unmounting the user's open editor. */
  refreshAccess() {
    if (this.accessRefresh?.generation === this.generation)
      return this.accessRefresh.task;
    const task = this.refreshCurrentAccess();
    this.accessRefresh = { generation: this.generation, task };
    // Handle cleanup on both outcomes without creating an unhandled rejection.
    void task.then(
      () => {
        if (this.accessRefresh?.task === task) this.accessRefresh = null;
      },
      () => {
        if (this.accessRefresh?.task === task) this.accessRefresh = null;
      },
    );
    return task;
  }
  private async refreshCurrentAccess() {
    const generation = this.generation;
    const token = await this.accessToken();
    if (!token || generation !== this.generation || this.disposed) return;
    const actorId = this.state.ownerId;
    if (!actorId) return;
    const access = await this.readAccess(
      token,
      actorId,
      generation,
      undefined,
      true,
      true,
    );
    if (
      !access ||
      generation !== this.generation ||
      this.disposed ||
      token !== this.token
    )
      return;
    this.set({ ...this.state, access });
  }
  private async readAccess(
    token: string,
    actorId: string,
    generation: number,
    signal?: AbortSignal,
    complete = false,
    verifiedTokenOnly = false,
  ): Promise<SessionAccess | null> {
    // A refresh may still use the old verified token while its replacement is
    // being checked. Discard that receipt when the replacement finishes first.
    const current = () =>
      generation === this.generation &&
      !this.disposed &&
      (!verifiedTokenOnly || token === this.token);
    const workspaces: SessionAccess["workspaces"] = [];
    let after: string | null = null;
    const cursors = new Set<string>();
    do {
      if (!current()) return null;
      const response = await this.request(
        `/api/v2/session${after ? `?after=${encodeURIComponent(after)}` : ""}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          credentials: "omit",
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.any([
            ...(signal ? [signal] : []),
            AbortSignal.timeout(10000),
          ]),
        },
      );
      if (!current()) return null;
      if (response.status === 401) {
        this.lock();
        return null;
      }
      if (!response.ok) throw new Error("unavailable");
      const page = sessionAccessSchema.parse(await response.json());
      if (!current()) return null;
      if (page.actorId !== actorId) throw new Error("identity mismatch");
      if (page.suspended) return page;
      if (!complete) return page;
      workspaces.push(...page.workspaces);
      after = page.nextCursor;
      if (after && cursors.has(after)) throw new Error("invalid cursor");
      if (after) cursors.add(after);
    } while (after);
    return { actorId, workspaces, nextCursor: null };
  }
  dispose() {
    this.disposed = true;
    this.cancel();
    this.subscription.unsubscribe();
    this.listeners.clear();
  }
}
