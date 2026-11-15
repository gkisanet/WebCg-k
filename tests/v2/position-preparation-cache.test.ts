import { expect, it, vi } from "vitest";
import { PositionPreparationCache } from "../../apps/studio/src/features/playout/position-preparation-cache";

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
it("shares an in-flight PVW preparation with TAKE and reuses its ready result", async () => {
  const cache = new PositionPreparationCache<string>();
  const wait = pending<string>();
  const load = vi.fn(() => wait.promise);
  cache.warm("same-revision-position", load);
  const take = cache.acquire("same-revision-position", load);
  wait.resolve("immutable preparation");
  expect(await take.promise).toBe("immutable preparation");
  take.release();
  const again = cache.acquire("same-revision-position", load);
  expect(again.ready).toEqual({ value: "immutable preparation" });
  expect(await again.promise).toBe("immutable preparation");
  expect(load).toHaveBeenCalledTimes(1);
  again.release();
  cache.dispose();
});

it("cancels obsolete speculative work when revision/selection changes", async () => {
  const cache = new PositionPreparationCache<string>();
  let previous: AbortSignal | undefined;
  cache.warm("old-revision", async (signal) => {
    previous = signal;
    return "old";
  });
  await Promise.resolve();
  const current = cache.acquire("new-revision", async () => "new");
  expect(previous?.aborted).toBe(true);
  expect(await current.promise).toBe("new");
  current.release();
  cache.dispose();
});

it("moving PVW never cancels the exact candidate already acquired by Space", async () => {
  const cache = new PositionPreparationCache<string>();
  const wait = pending<string>();
  let taken: AbortSignal | undefined;
  const take = cache.acquire("captured-on-space", async (signal) => {
    taken = signal;
    return wait.promise;
  });
  await Promise.resolve();
  cache.warm("new-pvw", async () => "new");
  expect(taken?.aborted).toBe(false);
  wait.resolve("captured");
  expect(await take.promise).toBe("captured");
  take.release();
  take.release();
  expect(taken?.aborted).toBe(true);
  cache.dispose();
});

it("retries a failed speculative preparation on explicit TAKE", async () => {
  const cache = new PositionPreparationCache<string>();
  const load = vi.fn(async () => {
    throw new Error("temporary failure");
  });
  const failed = cache.acquire("position", load);
  await expect(failed.promise).rejects.toThrow("temporary failure");
  failed.release();
  const retry = cache.acquire("position", async () => "ready");
  expect(await retry.promise).toBe("ready");
  retry.release();
  cache.dispose();
});

it("disposing a controller aborts speculative and acquired requests", async () => {
  const cache = new PositionPreparationCache<string>();
  const signals: AbortSignal[] = [];
  const load = async (signal: AbortSignal) => {
    signals.push(signal);
    return "value";
  };
  const take = cache.acquire("take", load);
  await take.promise;
  cache.warm("next", load);
  await Promise.resolve();
  cache.dispose();
  expect(signals).toHaveLength(2);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  take.release();
});
