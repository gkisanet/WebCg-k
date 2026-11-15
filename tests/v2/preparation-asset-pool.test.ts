import { createHash } from "node:crypto";
import type { PlayoutOutputAsset } from "@webcg/contracts";
import type { AssetFetcher } from "@webcg/scene";
import { describe, expect, it, vi } from "vitest";
import { PreparationAssetPool } from "../../packages/scene/src/playout/PreparationAssetPool";

const data = new Uint8Array([1, 2, 3, 4]);
const asset = (id = "font", revision = 1): PlayoutOutputAsset => ({
  kind: "font",
  id,
  revision,
  descriptor: {
    id,
    revision,
    url: `/api/v2/workspaces/ws/assets/${id}/revisions/${revision}/content`,
    weight: 400,
    style: "normal",
  },
  byteLength: data.byteLength,
  sha256: createHash("sha256").update(data).digest("hex"),
});
const response = (bytes = data) =>
  new Response(bytes, { headers: { "Content-Type": "font/woff2" } });
const signal = () => new AbortController().signal;
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

describe("one-preparation verified asset pool", () => {
  it("leaves unused descriptors and resolution variants unfetched", async () => {
    const a = asset("used"),
      unused = asset("unused");
    const transport = vi.fn<AssetFetcher>(async () => response());
    const pool = new PreparationAssetPool([a, unused], transport, signal(), [
      a.descriptor.url,
      unused.descriptor.url,
    ]);
    await pool.warm(3, [a.descriptor.url]);
    await pool.fetch(a.descriptor.url, { signal: signal() });
    expect(transport).toHaveBeenCalledOnce();
    expect(transport.mock.calls[0]?.[0]).toBe(a.descriptor.url);
    pool.dispose();
  });
  it("downloads a shared font once for multiple independent planes", async () => {
    const a = asset();
    const transport = vi.fn<AssetFetcher>(async () => response());
    const pool = new PreparationAssetPool([a], transport, signal(), [
      a.descriptor.url,
    ]);
    await pool.warm();
    const results = await Promise.all(
      [1, 2, 3, 4].map(() =>
        pool.fetch(a.descriptor.url, { signal: signal() }),
      ),
    );
    for (const r of results)
      expect(new Uint8Array(await r.arrayBuffer())).toEqual(data);
    expect(transport).toHaveBeenCalledOnce();
    pool.dispose();
  });

  it("overlaps independent downloads with the configured concurrency bound", async () => {
    const assets = [asset("a"), asset("b"), asset("c"), asset("d")];
    const releases = new Map<string, ReturnType<typeof deferred<Response>>>();
    const transport = vi.fn<AssetFetcher>((url) => {
      const d = deferred<Response>();
      releases.set(url, d);
      return d.promise;
    });
    const pool = new PreparationAssetPool(
      assets,
      transport,
      signal(),
      assets.map((a) => a.descriptor.url),
    );
    const warming = pool.warm(2);
    const release = (index: number) => {
      const a = assets[index];
      const d = a && releases.get(a.descriptor.url);
      if (!d) throw Error("expected asset request");
      d.resolve(response());
    };
    expect(transport).toHaveBeenCalledTimes(2);
    release(0);
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(3));
    release(1);
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(4));
    release(2);
    release(3);
    await warming;
    pool.dispose();
  });

  it.each(["hash", "length"])(
    "rejects invalid %s before it can be reused",
    async (mode) => {
      const a = asset();
      const transport = vi.fn<AssetFetcher>(async () =>
        response(
          mode === "hash" ? new Uint8Array([4, 3, 2, 1]) : new Uint8Array([1]),
        ),
      );
      const pool = new PreparationAssetPool([a], transport, signal(), [
        a.descriptor.url,
      ]);
      await expect(pool.warm()).rejects.toThrow(
        mode === "hash" ? "hash_mismatch" : "byte_length_mismatch",
      );
      transport.mockImplementation(async () => response());
      expect(
        new Uint8Array(
          await (
            await pool.fetch(a.descriptor.url, { signal: signal() })
          ).arrayBuffer(),
        ),
      ).toEqual(data);
      expect(transport).toHaveBeenCalledTimes(2);
      pool.dispose();
    },
  );

  it("does not cancel another plane when one consumer is withdrawn", async () => {
    const a = asset(),
      d = deferred<Response>(),
      first = new AbortController();
    const transport = vi.fn<AssetFetcher>(() => d.promise);
    const pool = new PreparationAssetPool([a], transport, signal(), [
      a.descriptor.url,
    ]);
    const discarded = expect(
      pool.fetch(a.descriptor.url, { signal: first.signal }),
    ).rejects.toThrow();
    const kept = pool.fetch(a.descriptor.url, { signal: signal() });
    first.abort();
    d.resolve(response());
    await discarded;
    expect(new Uint8Array(await (await kept).arrayBuffer())).toEqual(data);
    expect(transport).toHaveBeenCalledOnce();
    pool.dispose();
  });

  it("fences a late transport after the whole preparation is cancelled", async () => {
    const a = asset(),
      d = deferred<Response>(),
      parent = new AbortController();
    const transport = vi.fn<AssetFetcher>(() => d.promise);
    const pool = new PreparationAssetPool([a], transport, parent.signal, [
      a.descriptor.url,
    ]);
    const rejected = expect(pool.warm()).rejects.toThrow();
    parent.abort();
    await rejected;
    d.resolve(response());
    await expect(
      pool.fetch(a.descriptor.url, { signal: signal() }),
    ).rejects.toThrow();
  });

  it("refetches in another preparation instead of retaining command authority", async () => {
    const a = asset(),
      transport = vi.fn<AssetFetcher>(async () => response());
    const first = new PreparationAssetPool([a], transport, signal(), [
      a.descriptor.url,
    ]);
    await first.warm();
    first.dispose();
    await expect(
      first.fetch(a.descriptor.url, { signal: signal() }),
    ).rejects.toThrow();
    const next = new PreparationAssetPool([a], transport, signal(), [
      a.descriptor.url,
    ]);
    await next.warm();
    expect(transport).toHaveBeenCalledTimes(2);
    next.dispose();
  });

  it("does not prefetch unneeded assets and bounds shared bytes", async () => {
    const a = asset("a"),
      b = asset("b"),
      unused = asset("unused");
    const transport = vi.fn<AssetFetcher>(async () => response());
    const pool = new PreparationAssetPool(
      [a, b, unused],
      transport,
      signal(),
      [a.descriptor.url, b.descriptor.url],
      4,
    );
    await pool.warm();
    expect(transport).toHaveBeenCalledTimes(1);
    // An asset outside the small reuse budget still uses the verified transport.
    for (let i = 0; i < 2; i++)
      await pool.fetch(b.descriptor.url, { signal: signal() });
    expect(transport).toHaveBeenCalledTimes(3);
    expect(
      transport.mock.calls.some(([url]) => url === unused.descriptor.url),
    ).toBe(false);
    await expect(
      pool.fetch(`${a.descriptor.url}?other`, { signal: signal() }),
    ).rejects.toThrow("not_in_manifest");
    expect(transport).toHaveBeenCalledTimes(3);
    pool.dispose();
  });

  it("rejects a conflicting manifest and never forwards private headers", async () => {
    const a = asset(),
      transport = vi.fn<AssetFetcher>(async () => {
        const r = response();
        r.headers.set("Authorization", "private");
        return r;
      });
    expect(
      () =>
        new PreparationAssetPool(
          [a, { ...a, sha256: "0".repeat(64) }],
          transport,
          signal(),
          [a.descriptor.url],
        ),
    ).toThrow("ambiguous");
    const pool = new PreparationAssetPool([a], transport, signal(), [
      a.descriptor.url,
    ]);
    const r = await pool.fetch(a.descriptor.url, { signal: signal() });
    expect(r.headers.get("Authorization")).toBeNull();
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    pool.dispose();
  });
});
