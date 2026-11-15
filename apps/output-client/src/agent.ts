import { setTimeout as delay } from "node:timers/promises";
import type { OutputSyncManifest, OutputSyncScope } from "@webcg/contracts";
import type { LocalCache } from "./cache";
import type { CentralClient } from "./central";
import { errorCode, SyncError } from "./config";
import { scopeKey } from "./manifest";

export class SyncAgent {
  private abort = new AbortController();
  private tasks: Promise<void> | null = null;
  private inFlight: Promise<void> | null = null;
  private generation = 0;
  private wakeWaiter: (() => void) | null = null;
  private phase:
    | "starting"
    | "syncing"
    | "idle"
    | "retrying"
    | "blocked"
    | "stopped" = "starting";
  private lastError: string | null = null;
  private checkedAt: number | null = null;
  private validUntil = 0;
  private scope: OutputSyncScope | null = null;
  private uncertain = true;
  private authorityEpoch = 0;
  private latest: OutputSyncManifest | null;
  private downloaded: OutputSyncManifest | null;
  constructor(
    readonly cache: LocalCache,
    private readonly central: Pick<
      CentralClient,
      "manifest" | "asset" | "events"
    >,
    private readonly options: {
      pollIntervalMs: number;
      eventWaitMs?: number;
      retryBaseMs?: number;
      random?: () => number;
    },
  ) {
    this.latest = cache.latest();
    this.downloaded = cache.downloaded();
  }
  wake() {
    this.generation++;
    this.uncertain = true;
    this.wakeWaiter?.();
  }
  private rememberFailure(error: unknown) {
    this.lastError = errorCode(error);
    this.uncertain = true;
    this.scope = null;
    this.validUntil = 0;
    this.phase =
      error instanceof SyncError &&
      ([401, 403].includes(error.status) || error.code === "unbound")
        ? "blocked"
        : "retrying";
  }
  private async performSync(signal: AbortSignal) {
    const epoch = this.authorityEpoch;
    this.phase = "syncing";
    this.uncertain = true;
    const current = await this.central.manifest(
      signal,
      this.latest ?? undefined,
    );
    this.latest = current.manifest;
    let expires = current.expiresAtMs;
    const latest = await this.cache.download(
      current.manifest,
      (asset, active) =>
        this.central.asset(current.manifest, asset.sha256, active),
      async () => {
        const confirmed = await this.central.manifest(signal, current.manifest);
        expires = confirmed.expiresAtMs;
        return confirmed.manifest;
      },
      signal,
    );
    signal.throwIfAborted();
    if (epoch !== this.authorityEpoch)
      throw new SyncError("central_authority_unconfirmed", 401);
    this.latest = latest;
    this.downloaded = this.cache.downloaded();
    this.scope = latest.scope;
    this.checkedAt = Date.now();
    this.validUntil = Math.min(
      expires,
      this.checkedAt + Math.max(60_000, this.options.pollIntervalMs * 2),
    );
    this.uncertain = false;
    this.lastError = null;
    this.phase = "idle";
    if (latest.bundleId !== current.manifest.bundleId) this.wake();
  }
  syncOnce(signal = this.abort.signal) {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.performSync(signal)
      .catch((error) => {
        this.rememberFailure(error);
        throw error;
      })
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }
  private backoff(attempt: number) {
    const base = this.options.retryBaseMs ?? 1000;
    return (
      Math.min(60_000, base * 2 ** Math.min(attempt, 6)) *
      (0.8 + (this.options.random ?? Math.random)() * 0.4)
    );
  }
  private async wait(ms: number) {
    const signal = this.abort.signal;
    if (signal.aborted) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        this.wakeWaiter = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wakeWaiter = done;
      signal.addEventListener("abort", done, { once: true });
      if (signal.aborted) done();
    });
  }
  private async reconcile() {
    let attempt = 0;
    while (!this.abort.signal.aborted) {
      const generation = this.generation;
      let timeout = this.options.pollIntervalMs;
      try {
        await this.syncOnce();
        attempt = 0;
      } catch {
        timeout = this.backoff(attempt++);
      }
      if (this.abort.signal.aborted) break;
      if (generation !== this.generation && this.phase === "idle") continue;
      await this.wait(timeout);
    }
  }
  private async watch() {
    let cursor: string | undefined,
      attempt = 0;
    while (!this.abort.signal.aborted) {
      try {
        const result = await this.central.events(
          cursor,
          this.abort.signal,
          this.options.eventWaitMs,
        );
        attempt = 0;
        cursor = result.cursor;
        if (result.changed) this.wake();
      } catch (error) {
        if (this.abort.signal.aborted) break;
        cursor = undefined;
        this.uncertain = true;
        if (error instanceof SyncError && [401, 403].includes(error.status)) {
          this.authorityEpoch++;
          this.rememberFailure(error);
          this.wake();
        }
        await delay(this.backoff(attempt++), undefined, {
          signal: this.abort.signal,
        }).catch(() => {});
      }
    }
  }
  start() {
    if (this.tasks || this.abort.signal.aborted)
      throw new SyncError("agent_already_started");
    this.tasks = Promise.all([this.reconcile(), this.watch()]).then(() => {});
  }
  readScope() {
    if (
      !this.scope ||
      Date.now() >= this.validUntil ||
      this.abort.signal.aborted
    )
      throw new SyncError("central_authority_unconfirmed", 503);
    return this.scope;
  }
  assertScope(scope: OutputSyncScope) {
    if (scopeKey(scope) !== scopeKey(this.readScope()))
      throw new SyncError("binding_changed", 403);
  }
  status() {
    const summary = (value: OutputSyncManifest | null) =>
      value
        ? {
            bundleId: value.bundleId,
            project: value.project,
            scope: value.scope,
            dependencyStatus: value.dependencyStatus,
          }
        : null;
    return {
      phase: this.phase,
      freshness:
        !this.uncertain && Date.now() < this.validUntil
          ? "recently-checked"
          : "unknown",
      lastCheckedAt: this.checkedAt,
      lastError: this.lastError,
      centralLatest: summary(this.latest),
      downloaded: summary(
        this.downloaded && this.cache.isComplete(this.downloaded.bundleId)
          ? this.downloaded
          : null,
      ),
      ...this.cache.stats(),
    };
  }
  async stop() {
    this.abort.abort();
    this.wakeWaiter?.();
    await this.tasks;
    await this.inFlight?.catch(() => {});
    this.scope = null;
    this.phase = "stopped";
  }
}
