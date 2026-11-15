import { randomUUID } from "node:crypto";
import { Client, type Notification, type Pool } from "pg";
import { ApiError } from "./errors";

const studioTopics = ["execution", "observation", "controllers"] as const;
type Topic = (typeof studioTopics)[number] | "renderer";
const allTopics: Topic[] = ["renderer", ...studioTopics];
type Scope = {
  workspaceId: string;
  projectId?: string;
  sessionId?: string;
  audience?: "renderer" | "studio";
};
type Entry = Scope & {
  cursor: string;
  topics: Record<(typeof studioTopics)[number], string>;
  touched: number;
  waiters: Set<() => void>;
};
const keyOf = (scope: Scope) =>
  JSON.stringify([
    scope.workspaceId,
    scope.projectId ?? null,
    scope.sessionId ?? null,
    scope.audience ?? null,
  ]);
const topicCursors = () => ({
  execution: randomUUID(),
  observation: randomUUID(),
  controllers: randomUUID(),
});

/** One LISTEN connection per API. Opaque cursors close the read/reconnect race.
 * No DB transaction/row lock is retained while an HTTP client is waiting. */
export class PlayoutEvents {
  private client: Client | null = null;
  private connecting: Promise<void> | null = null;
  private closed = false;
  private entries = new Map<string, Entry>();
  private pending = new Map<string, number>();
  private total = 0;
  constructor(
    private readonly pool: Pool,
    private readonly channel:
      | "webcg_playout_change"
      | "webcg_output_sync_change" = "webcg_playout_change",
  ) {}

  private notification = (value: Notification) => {
    if (value.channel !== this.channel || !value.payload) return;
    try {
      const change = JSON.parse(value.payload) as Scope & { topics?: unknown };
      if (typeof change.workspaceId !== "string") return;
      // A legacy/unknown hint must invalidate broadly, never hide revocation.
      const topics: Topic[] =
        Array.isArray(change.topics) &&
        change.topics.length > 0 &&
        change.topics.every((topic) => allTopics.includes(topic))
          ? change.topics
          : allTopics;
      for (const entry of this.entries.values()) {
        if (
          entry.workspaceId !== change.workspaceId ||
          (entry.projectId &&
            change.projectId &&
            entry.projectId !== change.projectId) ||
          (entry.sessionId &&
            change.sessionId &&
            entry.sessionId !== change.sessionId) ||
          (entry.audience === "renderer" && !topics.includes("renderer")) ||
          (entry.audience === "studio" &&
            !studioTopics.some((topic) => topics.includes(topic)))
        )
          continue;
        entry.cursor = randomUUID();
        for (const topic of studioTopics)
          if (topics.includes(topic)) entry.topics[topic] = randomUUID();
        for (const wake of [...entry.waiters]) wake();
      }
    } catch {
      /* A notification never supplies execution data. */
    }
  };

  private invalidate() {
    for (const entry of this.entries.values()) {
      entry.cursor = randomUUID();
      entry.topics = topicCursors();
      for (const wake of [...entry.waiters]) wake();
    }
  }

  private async connect() {
    if (this.closed) throw new ApiError(503, "temporarily_unavailable");
    if (this.client) return;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      const client = new Client(this.pool.options);
      const lost = () => {
        if (this.client === client) {
          this.client = null;
          this.invalidate();
        }
        void client.end().catch(() => {});
      };
      client.on("error", lost);
      client.on("end", () => {
        if (this.client === client) {
          this.client = null;
          this.invalidate();
        }
      });
      client.on("notification", this.notification);
      try {
        await client.connect();
        await client.query(`LISTEN ${this.channel}`);
        if (this.closed) throw new Error("playout_events_closed");
        this.client = client;
        // Reconnect may have missed notifications. Force full authenticated reads.
        this.invalidate();
      } catch (error) {
        await client.end().catch(() => {});
        throw error;
      }
    })().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  async wait(
    scope: Scope,
    after: string | undefined,
    signal: AbortSignal,
    owner: string,
    timeoutMs = 5000,
  ) {
    signal.throwIfAborted();
    if (this.total >= 512 || (this.pending.get(owner) ?? 0) >= 8)
      throw new ApiError(429, "playout_watch_limit");
    this.total++;
    this.pending.set(owner, (this.pending.get(owner) ?? 0) + 1);
    try {
      await this.connect();
      signal.throwIfAborted();
      const now = Date.now();
      for (const [key, entry] of this.entries)
        if (!entry.waiters.size && now - entry.touched > 60_000)
          this.entries.delete(key);
      const key = keyOf(scope);
      let entry = this.entries.get(key);
      if (!entry) {
        if (this.entries.size >= 2048)
          throw new ApiError(429, "playout_watch_limit");
        entry = {
          ...scope,
          cursor: randomUUID(),
          topics: topicCursors(),
          touched: now,
          waiters: new Set(),
        };
        this.entries.set(key, entry);
      }
      const current = entry;
      current.touched = now;
      if (after === current.cursor) {
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", done);
            current.waiters.delete(done);
            resolve();
          };
          const timer = setTimeout(done, timeoutMs);
          current.waiters.add(done);
          signal.addEventListener("abort", done, { once: true });
          if (signal.aborted) done();
        });
      }
      signal.throwIfAborted();
      if (this.closed || !this.client)
        throw new ApiError(503, "temporarily_unavailable");
      current.touched = Date.now();
      return {
        cursor: current.cursor,
        ...(scope.audience === "studio"
          ? { topics: { ...current.topics } }
          : {}),
      };
    } finally {
      this.total--;
      const count = (this.pending.get(owner) ?? 1) - 1;
      if (count) this.pending.set(owner, count);
      else this.pending.delete(owner);
    }
  }

  async close() {
    this.closed = true;
    this.invalidate();
    await this.connecting?.catch(() => {});
    const client = this.client;
    this.client = null;
    await client?.end();
    this.entries.clear();
  }
}
