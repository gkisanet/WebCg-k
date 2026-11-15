import { canonicalJson } from "@webcg/contracts";

export function localTakeEndpoint(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" &&
      url.hostname === "127.0.0.1" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === "/"
      ? url.origin
      : null;
  } catch {
    return null;
  }
}
export class LocalTakeError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
  ) {
    super(code);
  }
}
type Reservation = {
  key: string;
  action: string;
  baseSequence: number;
  ticket: string;
  commandId: string;
  phase: "ready" | "triggering" | "uncertain" | "triggered" | "cancelling";
  deadline: number;
};
/** One tab owns one exact reservation. Tickets and bearer tokens stay in memory.
 * No network failure may silently turn a local TAKE into a second central command. */
export class LocalTakeClient {
  private reservation: Reservation | null = null;
  preparing: { key: string; baseSequence: number } | null = null;
  private work: Promise<void> = Promise.resolve();
  private selection = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private listeners = new Set<() => void>();
  private revision = 0;
  constructor(
    readonly endpoint: string | null,
    private fetcher: typeof fetch = (...args) => fetch(...args),
  ) {}
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  snapshot = () => this.revision;
  private changed() {
    this.revision++;
    for (const fn of this.listeners) fn();
  }
  get held() {
    return this.reservation;
  }
  owns(commandId: string | null | undefined) {
    return (
      !!commandId &&
      this.reservation?.commandId === commandId &&
      this.reservation.phase === "ready"
    );
  }
  matches(key: string, action: unknown) {
    const r = this.reservation;
    return (
      !!r &&
      r.key === key &&
      r.action === canonicalJson(action) &&
      r.phase === "ready"
    );
  }
  private async request(action: string, token: string, body?: unknown) {
    const response = await this.fetcher(
      `${this.endpoint}/v1/commands/${action}`,
      {
        method: "POST",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(2500),
      },
    );
    const value = await response.json();
    if (!response.ok)
      throw new LocalTakeError(
        value?.error?.code ?? "local_take_failed",
        response.status,
      );
    return value;
  }
  prepare(
    key: string,
    action: unknown,
    baseSequence: number,
    body: () => unknown,
    token: () => Promise<string>,
    valid: () => boolean,
  ) {
    if (!this.endpoint || this.matches(key, action)) return this.work;
    const selection = ++this.selection;
    this.work = this.work
      .catch(() => {})
      .then(async () => {
        await this.cancelHeld();
        if (selection !== this.selection || !valid()) return;
        this.preparing = { key, baseSequence };
        this.changed();
        // Stage receipt arrives asynchronously from the renderer. Only a definite
        // not-ready response can be retried; an unknown acceptance is never retried.
        while (selection === this.selection && valid()) {
          const bearer = await token();
          if (selection !== this.selection || !valid()) return;
          const sent = performance.now();
          let value: { ticket: string; commandId: string; validForMs: number };
          try {
            value = await this.request("arm", bearer, body());
          } catch (e) {
            if (
              e instanceof LocalTakeError &&
              e.code === "local_assets_not_ready"
            ) {
              await new Promise((resolve) => setTimeout(resolve, 100));
              continue;
            }
            throw e;
          }
          if (
            typeof value.ticket !== "string" ||
            !/^[A-Za-z0-9_-]{43}$/.test(value.ticket) ||
            typeof value.commandId !== "string" ||
            !Number.isFinite(value.validForMs)
          )
            throw new Error("local_take_invalid_receipt");
          this.reservation = {
            key,
            action: canonicalJson(action),
            baseSequence,
            ticket: value.ticket,
            commandId: value.commandId,
            phase: "ready",
            deadline: sent + value.validForMs,
          };
          this.changed();
          if (selection !== this.selection || !valid()) await this.cancelHeld();
          else this.scheduleRenew();
          return;
        }
      })
      .finally(() => {
        this.preparing = null;
        this.changed();
      });
    return this.work;
  }
  private scheduleRenew() {
    clearTimeout(this.timer);
    const r = this.reservation;
    if (r?.phase !== "ready") return;
    this.timer = setTimeout(async () => {
      if (this.reservation !== r || r.phase !== "ready") return;
      try {
        const sent = performance.now();
        const value = await this.request("renew", r.ticket);
        if (this.reservation !== r || r.phase !== "ready") return;
        if (
          value.commandId !== r.commandId ||
          !Number.isFinite(value.validForMs)
        )
          throw Error("local_take_invalid_receipt");
        r.deadline = sent + value.validForMs;
        this.scheduleRenew();
      } catch {
        if (this.reservation === r && r.phase === "ready") {
          // Stop offering an expired reservation. Central pending remains visible
          // until cancellation is confirmed, including an unavailable API.
          r.phase = "cancelling";
          this.changed();
          void this.cancel().catch(() => {});
        }
      }
    }, 150);
  }
  async trigger(key: string, action: unknown) {
    const r = this.reservation;
    if (!r || !this.matches(key, action)) throw Error("local_take_changed");
    clearTimeout(this.timer);
    r.phase = "triggering";
    // Keep the synchronous guard, but publish after transport settles. Even
    // notifying just after fetch() can block the browser from sending its IPC
    // while React subscribers render. release() publishes the result/error.
    return this.release(r);
  }
  private async release(r: Reservation) {
    try {
      const value = await this.request("trigger", r.ticket);
      if (value.commandId !== r.commandId)
        throw Error("local_take_invalid_receipt");
      r.phase = "triggered";
      this.changed();
      return r.commandId;
    } catch (e) {
      r.phase =
        e instanceof LocalTakeError &&
        [400, 401, 403, 404, 409].includes(e.status)
          ? "cancelling"
          : "uncertain";
      this.changed();
      throw e;
    }
  }
  async retry() {
    const r = this.reservation;
    if (r?.phase === "uncertain") return this.release(r);
    return null;
  }
  fence() {
    ++this.selection;
    clearTimeout(this.timer);
    if (this.reservation?.phase === "ready")
      this.reservation.phase = "cancelling";
    // Emergency CUT dispatch must not wait for transport or a subscriber render.
  }
  async cancel() {
    ++this.selection;
    clearTimeout(this.timer);
    // Let in-flight arm finish so even a changed selection cancels its receipt.
    this.work = this.work.catch(() => {}).then(() => this.cancelHeld());
    return this.work;
  }
  private async cancelHeld() {
    const r = this.reservation;
    if (!r) return;
    if (["triggering", "uncertain"].includes(r.phase))
      throw Error("local_take_uncertain");
    if (r.phase !== "triggered") {
      clearTimeout(this.timer);
      r.phase = "cancelling";
      this.changed();
      await this.request("cancel", r.ticket);
    }
    if (this.reservation === r) {
      this.reservation = null;
      this.changed();
    }
  }
  settled(commandId: string) {
    if (this.reservation?.commandId === commandId) {
      clearTimeout(this.timer);
      this.reservation = null;
      this.changed();
    }
  }
}
