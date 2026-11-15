import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { THUMBNAIL_METHOD } from "@webcg/contracts";
import { afterEach, expect, it } from "vitest";
import { sha256 } from "../../apps/api/src/asset-files";
import {
  ThumbnailCache,
  type ThumbnailEntry,
} from "../../apps/api/src/thumbnail-cache";

const roots: string[] = [],
  caches: ThumbnailCache[] = [];
async function cache(root?: string) {
  const path = root ?? (await mkdtemp(join(tmpdir(), "webcg-thumbnail-")));
  if (!root) roots.push(path);
  const value = new ThumbnailCache(path);
  caches.push(value);
  return { root: path, cache: value };
}
const entry = (key: string, contents = "poster"): ThumbnailEntry => {
  const poster = Buffer.from(contents);
  return {
    poster,
    motion: null,
    metadata: {
      schemaVersion: 1,
      workspaceId: "fixture",
      kind: "native",
      id: "graphic",
      revision: 1,
      key,
      method: THUMBNAIL_METHOD,
      width: 384,
      height: 216,
      durationMs: 0,
      poster: {
        sha256: sha256(poster),
        byteLength: poster.length,
        mimeType: "image/png",
      },
      motion: null,
    },
  };
};
const signal = () => new AbortController().signal;
const deferred = <T>() => {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
afterEach(async () => {
  await Promise.all(caches.splice(0).map((value) => value.close()));
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
it("shares a capture and reuses verified persisted bytes after a new cache instance", async () => {
  const { root, cache: first } = await cache();
  const key = sha256(Buffer.from("same")),
    ready = deferred<ThumbnailEntry>();
  let renders = 0;
  const render = async () => {
    renders++;
    return ready.promise;
  };
  const a = first.get(key, render, signal()),
    b = first.get(key, render, signal());
  ready.resolve(entry(key));
  expect(await a).toEqual(await b);
  expect(renders).toBe(1);
  const second = (await cache(root)).cache;
  expect(await second.get(key, render, signal())).toEqual(entry(key));
  expect(renders).toBe(1);
});
it("rejects corrupt cached media and regenerates without trusting its filename", async () => {
  const { root, cache: current } = await cache();
  const key = sha256(Buffer.from("corrupt")),
    value = entry(key);
  await current.get(key, async () => value, signal());
  await writeFile(
    join(root, `${key}.json`),
    JSON.stringify({
      metadata: value.metadata,
      poster: Buffer.from("changed").toString("base64"),
      motion: null,
    }),
  );
  expect(await current.read(key)).toBeNull();
  let renders = 0;
  expect(
    await current.get(
      key,
      async () => {
        renders++;
        return value;
      },
      signal(),
    ),
  ).toEqual(value);
  expect(renders).toBe(1);
});
it("one cancelled observer leaves another observer's shared capture alive", async () => {
  const { cache: current } = await cache();
  const key = sha256(Buffer.from("shared")),
    ready = deferred<ThumbnailEntry>(),
    started = deferred<AbortSignal>();
  const render = async (signal: AbortSignal) => {
    started.resolve(signal);
    return ready.promise;
  };
  const stop = new AbortController();
  const a = current.get(key, render, stop.signal),
    b = current.get(key, render, signal());
  const work = await started.promise;
  const rejected = expect(a).rejects.toBeDefined();
  stop.abort();
  await rejected;
  expect(work.aborted).toBe(false);
  ready.resolve(entry(key));
  expect(await b).toEqual(entry(key));
});
it("a late abandoned result cannot overwrite the replacement generation", async () => {
  const { cache: current } = await cache();
  const key = sha256(Buffer.from("late")),
    late = deferred<ThumbnailEntry>(),
    started = deferred<AbortSignal>();
  const stop = new AbortController();
  const first = current.get(
    key,
    async (signal) => {
      started.resolve(signal);
      return late.promise;
    },
    stop.signal,
  );
  const work = await started.promise;
  const rejected = expect(first).rejects.toBeDefined();
  stop.abort();
  await rejected;
  expect(work.aborted).toBe(true);
  const replacement = entry(key, "new-generation");
  expect(await current.get(key, async () => replacement, signal())).toEqual(
    replacement,
  );
  late.resolve(entry(key, "abandoned"));
  await current.close();
  expect(await current.read(key)).toEqual(replacement);
});
it("caps concurrent renderers at two and never starts a cancelled queued capture", async () => {
  const { cache: current } = await cache();
  const release = deferred<void>(),
    two = deferred<void>();
  let running = 0,
    peak = 0,
    renders = 0;
  const generate = (key: string) => async () => {
    renders++;
    running++;
    peak = Math.max(peak, running);
    if (running === 2) two.resolve();
    await release.promise;
    running--;
    return entry(key);
  };
  const keys = ["a", "b", "c"].map((v) => sha256(Buffer.from(v)));
  const a = current.get(keys[0] ?? "", generate(keys[0] ?? ""), signal());
  const b = current.get(keys[1] ?? "", generate(keys[1] ?? ""), signal());
  await two.promise;
  const stop = new AbortController();
  const c = current.get(keys[2] ?? "", generate(keys[2] ?? ""), stop.signal);
  const rejected = expect(c).rejects.toBeDefined();
  stop.abort();
  await rejected;
  release.resolve();
  await Promise.all([a, b]);
  expect(peak).toBe(2);
  expect(renders).toBe(2);
});

it.each(["digest", "length", "motion", "duration"])(
  "rejects fresh %s mismatch before persisting or sharing a successful result",
  async (damage) => {
    const { cache: current } = await cache();
    const key = sha256(Buffer.from(damage)),
      value = entry(key);
    if (damage === "digest") value.poster = Buffer.from("different");
    if (damage === "length") value.metadata.poster.byteLength++;
    if (damage === "motion") value.motion = Buffer.from("unexpected");
    if (damage === "duration") value.metadata.durationMs = 1;
    await expect(current.get(key, async () => value, signal())).rejects.toThrow(
      /thumbnail_/,
    );
    expect(await current.read(key)).toBeNull();
    const clean = entry(key);
    expect(await current.get(key, async () => clean, signal())).toEqual(clean);
  },
);
