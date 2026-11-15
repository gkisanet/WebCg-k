import { randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, parse, resolve } from "node:path";
import type { Thumbnail } from "@webcg/contracts";
import { ApiError } from "./errors";
import { checkedThumbnailEntry } from "./thumbnail-integrity";

export type ThumbnailEntry = {
  metadata: Thumbnail;
  poster: Buffer;
  motion: Buffer | null;
};
type Flight = {
  promise: Promise<ThumbnailEntry>;
  stop: AbortController;
  users: number;
};

/** Derived files have their own directory and bounds; never touches catalog asset files. */
export class ThumbnailCache {
  private flights = new Map<string, Flight>();
  private active = 0;
  private waiting: Array<() => void> = [];
  private running = new Set<Promise<ThumbnailEntry>>();
  private sweep: Promise<void> = Promise.resolve();
  private closed = false;
  constructor(private readonly root: string) {
    if (!isAbsolute(root) || resolve(root) === parse(root).root)
      throw new Error("Private thumbnail directory required");
  }
  private path(key: string) {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new ApiError(400, "invalid_request");
    return join(this.root, `${key}.json`);
  }
  async read(key: string): Promise<ThumbnailEntry | null> {
    try {
      const path = this.path(key);
      if ((await stat(path)).size > 24 * 1024 * 1024) return null;
      const raw = JSON.parse(await readFile(path, "utf8"));
      const metadata = raw.metadata;
      const poster = Buffer.from(raw.poster, "base64");
      const motion =
        raw.motion === null ? null : Buffer.from(raw.motion, "base64");
      return checkedThumbnailEntry({ metadata, poster, motion }, key);
    } catch {
      return null;
    }
  }
  async get(
    key: string,
    generate: (signal: AbortSignal) => Promise<ThumbnailEntry>,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    this.path(key);
    if (this.closed) throw new ApiError(503, "thumbnail_unavailable");
    let flight = this.flights.get(key);
    if (!flight) {
      if (this.flights.size >= 8) throw new ApiError(503, "thumbnail_busy");
      const stop = new AbortController();
      flight = { stop, users: 0, promise: Promise.resolve(null as never) };
      const current = flight;
      const workSignal = AbortSignal.any([
        stop.signal,
        AbortSignal.timeout(45000),
      ]);
      flight.promise = (async () => {
        const cached = await this.read(key);
        workSignal.throwIfAborted();
        if (cached) return cached;
        await this.acquireSlot(workSignal);
        try {
          workSignal.throwIfAborted();
          const captured = await generate(workSignal);
          workSignal.throwIfAborted();
          const value = checkedThumbnailEntry(captured, key);
          const metadata = value.metadata;
          await mkdir(this.root, { recursive: true, mode: 0o700 });
          const temporary = join(this.root, `.capture-${randomUUID()}`);
          try {
            await writeFile(
              temporary,
              JSON.stringify({
                metadata,
                poster: value.poster.toString("base64"),
                motion: value.motion?.toString("base64") ?? null,
              }),
              { flag: "wx", mode: 0o600 },
            );
            workSignal.throwIfAborted();
            await rename(temporary, this.path(key));
          } finally {
            await unlink(temporary).catch(() => {});
          }
          this.sweep = this.sweep.then(() => this.trim()).catch(() => {});
          return value;
        } finally {
          const next = this.waiting.shift();
          if (next) next();
          else this.active--;
        }
      })().finally(() => {
        if (this.flights.get(key) === current) this.flights.delete(key);
        this.running.delete(current.promise);
      });
      this.running.add(flight.promise);
      this.flights.set(key, flight);
    }
    const current = flight;
    current.users++;
    let cancel: () => void = () => {};
    const aborted = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason ?? new Error("thumbnail_cancelled"));
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
    });
    try {
      return await Promise.race([current.promise, aborted]);
    } finally {
      signal.removeEventListener("abort", cancel);
      if (--current.users === 0 && this.flights.get(key) === current) {
        this.flights.delete(key);
        current.stop.abort();
      }
    }
  }
  private async acquireSlot(signal: AbortSignal) {
    if (this.active < 2) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const resume = () => {
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      const cancel = () => {
        const index = this.waiting.indexOf(resume);
        if (index >= 0) this.waiting.splice(index, 1);
        reject(signal.reason ?? new Error("thumbnail_cancelled"));
      };
      this.waiting.push(resume);
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
    });
  }
  private async trim() {
    const names = (await readdir(this.root)).filter((name) =>
      /^[a-f0-9]{64}\.json$/.test(name),
    );
    const files = await Promise.all(
      names.map(async (name) => ({
        name,
        info: await stat(join(this.root, name)),
      })),
    );
    files.sort((a, b) => b.info.mtimeMs - a.info.mtimeMs);
    let bytes = 0;
    for (const [index, file] of files.entries()) {
      bytes += file.info.size;
      if (
        index >= 64 ||
        bytes > 128 * 1024 * 1024 ||
        Date.now() - file.info.mtimeMs > 7 * 86400000
      ) {
        const key = file.name.slice(0, -5);
        if (!this.flights.has(key))
          await unlink(join(this.root, file.name)).catch(() => {});
      }
    }
  }
  async close() {
    this.closed = true;
    const flights = [...this.flights.values()];
    flights.forEach((flight) => {
      flight.stop.abort();
    });
    this.waiting.splice(0).forEach((resume) => {
      resume();
    });
    await Promise.allSettled([...this.running]);
    await this.sweep;
  }
}
