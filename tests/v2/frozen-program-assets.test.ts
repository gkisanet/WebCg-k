import { createHash } from "node:crypto";
import type { PlayoutOutputAsset } from "@webcg/contracts";
import type { AssetFetcher } from "@webcg/scene";
import { afterEach, describe, expect, it, vi } from "vitest";
import { frozenProgramAssetFetcher } from "../../apps/studio/src/services/frozen-program-assets";
import { workspaceAssetFetcher } from "../../apps/studio/src/services/workspace-assets";

const bytes = new Uint8Array([1, 2, 3, 4]);
const signal = () => new AbortController().signal;
const asset = (kind: "image" | "font" = "image"): PlayoutOutputAsset => {
  const common = {
    id: `${kind}-asset`,
    revision: 2,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    byteLength: bytes.byteLength,
  };
  const descriptor = {
    id: common.id,
    revision: common.revision,
    url: `/api/v2/workspaces/ws/assets/${common.id}/revisions/2/content`,
  };
  return kind === "image"
    ? { ...common, kind, descriptor }
    : {
        ...common,
        kind,
        descriptor: { ...descriptor, weight: 400, style: "normal" },
      };
};
const response = (kind: "image" | "font" = "image", body: BodyInit = bytes) =>
  new Response(body, {
    headers: {
      "Content-Type": kind === "image" ? "image/png" : "font/woff2",
    },
  });
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

afterEach(() => vi.restoreAllMocks());

describe("frozen PGM manifest asset transport", () => {
  it.each(["font", "image"] as const)(
    "verifies the original %s bytes and returns a fresh readable body",
    async (kind) => {
      const entry = asset(kind);
      const original = response(kind);
      original.headers.set("Authorization", "must-not-forward");
      const fetchAsset = vi.fn<AssetFetcher>().mockResolvedValue(original);
      const fetcher = frozenProgramAssetFetcher({
        manifest: [entry],
        fetchAsset,
        isAuthorized: () => true,
      });
      const result = await fetcher(entry.descriptor.url, { signal: signal() });
      expect(new Uint8Array(await result.arrayBuffer())).toEqual(bytes);
      expect(result).not.toBe(original);
      expect(original.bodyUsed).toBe(true);
      expect(result.headers.get("Authorization")).toBeNull();
      expect(result.headers.get("Cache-Control")).toBe("no-store");
      expect(fetchAsset).toHaveBeenCalledOnce();
    },
  );

  it("preserves the existing exact workspace JWT scope and redirect policy", async () => {
    const entry = asset();
    const privateFetch = vi.fn<typeof fetch>().mockResolvedValue(response());
    const fetcher = frozenProgramAssetFetcher({
      manifest: [entry],
      isAuthorized: () => true,
      fetchAsset: workspaceAssetFetcher({
        apiOrigin: "https://studio.example.test",
        workspaceId: "ws",
        accessToken: async () => "opaque-token",
        fetch: privateFetch,
      }),
    });
    const requestSignal = signal();
    await fetcher(entry.descriptor.url, { signal: requestSignal });
    expect(privateFetch).toHaveBeenCalledWith(expect.any(URL), {
      signal: requestSignal,
      headers: { Authorization: "Bearer opaque-token" },
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
    });
    expect(String(privateFetch.mock.calls[0]?.[0])).not.toContain(
      "opaque-token",
    );
  });

  it.each([
    "/api/v2/workspaces/ws/assets/image-asset/revisions/1/content",
    "/api/v2/workspaces/ws/assets/image-asset/revisions/2/content?secret=token",
    "https://foreign.example/api/v2/workspaces/ws/assets/image-asset/revisions/2/content",
  ])("rejects a URL absent from the immutable manifest: %s", async (url) => {
    const fetchAsset = vi.fn<AssetFetcher>();
    const fetcher = frozenProgramAssetFetcher({
      manifest: [asset()],
      fetchAsset,
      isAuthorized: () => true,
    });
    await expect(fetcher(url, { signal: signal() })).rejects.toThrow(
      "URL absent from manifest",
    );
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it.each(["hash", "length", "descriptor"])(
    "rejects conflicting manifest %s for the same URL before fetching",
    (conflict) => {
      const first = asset("font");
      const second = structuredClone(first);
      if (conflict === "hash") second.sha256 = "0".repeat(64);
      if (conflict === "length") second.byteLength++;
      if (conflict === "descriptor" && second.kind === "font")
        second.descriptor.weight = 700;
      const fetchAsset = vi.fn<AssetFetcher>();
      expect(() =>
        frozenProgramAssetFetcher({
          manifest: [first, second],
          fetchAsset,
          isAuthorized: () => true,
        }),
      ).toThrow("manifest collision");
      expect(fetchAsset).not.toHaveBeenCalled();
    },
  );

  it("rejects conflicting URLs for the same immutable identity", () => {
    const first = asset();
    const second = structuredClone(first);
    second.descriptor.url = `https://studio.example.test${first.descriptor.url}`;
    expect(() =>
      frozenProgramAssetFetcher({
        manifest: [first, second],
        fetchAsset: vi.fn<AssetFetcher>(),
        isAuthorized: () => true,
      }),
    ).toThrow("manifest collision");
  });

  it.each(["id", "revision", "URL revision", "oversize"])(
    "rejects a manifest with mismatched %s",
    (mismatch) => {
      const entry = asset();
      if (mismatch === "id") entry.descriptor.id = "another-asset";
      if (mismatch === "revision") entry.descriptor.revision++;
      if (mismatch === "URL revision")
        entry.descriptor.url = entry.descriptor.url.replace(
          "/revisions/2/",
          "/revisions/3/",
        );
      if (mismatch === "oversize") entry.byteLength = 68 * 1024 * 1024 + 1;
      expect(() =>
        frozenProgramAssetFetcher({
          manifest: [entry],
          fetchAsset: vi.fn<AssetFetcher>(),
          isAuthorized: () => true,
        }),
      ).toThrow("manifest");
    },
  );

  it.each(["font", "image"] as const)(
    "rejects corrupt original %s bytes even with matching size",
    async (kind) => {
      const entry = asset(kind);
      const fetcher = frozenProgramAssetFetcher({
        manifest: [entry],
        fetchAsset: async () => response(kind, new Uint8Array([4, 3, 2, 1])),
        isAuthorized: () => true,
      });
      await expect(
        fetcher(entry.descriptor.url, { signal: signal() }),
      ).rejects.toThrow("hash mismatch");
    },
  );

  it.each([3, 5])(
    "rejects actual byte length %i instead of the declared 4",
    async (length) => {
      const entry = asset();
      const fetcher = frozenProgramAssetFetcher({
        manifest: [entry],
        fetchAsset: async () => response("image", new Uint8Array(length)),
        isAuthorized: () => true,
      });
      await expect(
        fetcher(entry.descriptor.url, { signal: signal() }),
      ).rejects.toThrow("byte length mismatch");
    },
  );

  it("cancels an oversized chunked stream without accumulating further chunks", async () => {
    const entry = asset();
    const cancelled = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(5));
      },
      cancel: cancelled,
    });
    const fetcher = frozenProgramAssetFetcher({
      manifest: [entry],
      fetchAsset: async () => response("image", stream),
      isAuthorized: () => true,
    });
    await expect(
      fetcher(entry.descriptor.url, { signal: signal() }),
    ).rejects.toThrow("byte length mismatch");
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it.each([
    "wrong MIME",
    "missing MIME",
    "HTTP error",
    "redirected",
    "wrong Content-Length",
  ])("rejects %s before consuming the body", async (problem) => {
    const entry = asset();
    const cancelled = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel: cancelled });
    const original = response("image", body);
    if (problem === "wrong MIME")
      original.headers.set("Content-Type", "text/html");
    if (problem === "missing MIME") original.headers.delete("Content-Type");
    if (problem === "HTTP error")
      Object.defineProperty(original, "ok", { value: false });
    if (problem === "redirected")
      Object.defineProperty(original, "redirected", { value: true });
    if (problem === "wrong Content-Length")
      original.headers.set("Content-Length", "999999999999");
    const fetcher = frozenProgramAssetFetcher({
      manifest: [entry],
      fetchAsset: async () => original,
      isAuthorized: () => true,
    });
    await expect(
      fetcher(entry.descriptor.url, { signal: signal() }),
    ).rejects.toThrow("Frozen program asset");
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it("denies unavailable authority before calling the private transport", async () => {
    const entry = asset();
    const fetchAsset = vi.fn<AssetFetcher>();
    const fetcher = frozenProgramAssetFetcher({
      manifest: [entry],
      fetchAsset,
      isAuthorized: () => false,
    });
    await expect(
      fetcher(entry.descriptor.url, { signal: signal() }),
    ).rejects.toThrow("access unavailable");
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it("cancels a late response after authority is withdrawn during fetch", async () => {
    const entry = asset();
    const gate = deferred<Response>();
    const started = deferred<void>();
    let authorized = true;
    const cancelled = vi.fn();
    const fetcher = frozenProgramAssetFetcher({
      manifest: [entry],
      fetchAsset: async () => {
        started.resolve();
        return gate.promise;
      },
      isAuthorized: () => authorized,
    });
    const pending = fetcher(entry.descriptor.url, { signal: signal() });
    const assertion = expect(pending).rejects.toThrow("Frozen program asset");
    await started.promise;
    authorized = false;
    gate.resolve(response("image", new ReadableStream({ cancel: cancelled })));
    await assertion;
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it("fences authority withdrawn while body reading is pending", async () => {
    const entry = asset();
    let authorized = true;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const started = deferred<void>();
    const cancelled = vi.fn();
    const body = new ReadableStream<Uint8Array>(
      {
        start(c) {
          controller = c;
        },
        pull() {
          started.resolve();
        },
        cancel: cancelled,
      },
      { highWaterMark: 0 },
    );
    const fetcher = frozenProgramAssetFetcher({
      manifest: [entry],
      fetchAsset: async () => response("image", body),
      isAuthorized: () => authorized,
    });
    const pending = fetcher(entry.descriptor.url, { signal: signal() });
    const assertion = expect(pending).rejects.toThrow("access unavailable");
    await started.promise;
    authorized = false;
    controller.enqueue(bytes);
    await assertion;
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it("fences authority withdrawn while SHA-256 is pending", async () => {
    const entry = asset();
    const gate = deferred<ArrayBuffer>();
    const started = deferred<void>();
    vi.spyOn(crypto.subtle, "digest").mockImplementation(async () => {
      started.resolve();
      return gate.promise;
    });
    let authorized = true;
    const fetcher = frozenProgramAssetFetcher({
      manifest: [entry],
      fetchAsset: async () => response(),
      isAuthorized: () => authorized,
    });
    const pending = fetcher(entry.descriptor.url, { signal: signal() });
    const assertion = expect(pending).rejects.toThrow("access unavailable");
    await started.promise;
    authorized = false;
    gate.resolve(new Uint8Array(32).buffer);
    await assertion;
  });

  it("aborts before fetch without acquiring credentials", async () => {
    const entry = asset();
    const controller = new AbortController();
    controller.abort("private-token");
    const fetchAsset = vi.fn<AssetFetcher>();
    const fetcher = frozenProgramAssetFetcher({
      manifest: [entry],
      fetchAsset,
      isAuthorized: () => true,
    });
    await expect(
      fetcher(entry.descriptor.url, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it("settles abort immediately and cancels a transport response that arrives later", async () => {
    const entry = asset();
    const gate = deferred<Response>();
    const started = deferred<void>();
    const cancelled = vi.fn();
    const controller = new AbortController();
    const fetcher = frozenProgramAssetFetcher({
      manifest: [entry],
      fetchAsset: async () => {
        started.resolve();
        return gate.promise;
      },
      isAuthorized: () => true,
    });
    const pending = fetcher(entry.descriptor.url, {
      signal: controller.signal,
    });
    const assertion = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });
    await started.promise;
    controller.abort();
    await assertion;
    gate.resolve(response("image", new ReadableStream({ cancel: cancelled })));
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
  });

  it("cancels a stalled body when abort is signalled", async () => {
    const entry = asset();
    const started = deferred<void>();
    const cancelled = vi.fn();
    const controller = new AbortController();
    const fetcher = frozenProgramAssetFetcher({
      manifest: [entry],
      fetchAsset: async () =>
        response(
          "image",
          new ReadableStream({
            pull() {
              started.resolve();
            },
            cancel: cancelled,
          }),
        ),
      isAuthorized: () => true,
    });
    const pending = fetcher(entry.descriptor.url, {
      signal: controller.signal,
    });
    const assertion = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });
    await started.promise;
    controller.abort();
    await assertion;
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it("does not cache a successful fetch across later corrupt responses", async () => {
    const entry = asset();
    const fetchAsset = vi
      .fn<AssetFetcher>()
      .mockResolvedValueOnce(response())
      .mockResolvedValueOnce(response("image", new Uint8Array([9, 8, 7, 6])));
    const fetcher = frozenProgramAssetFetcher({
      manifest: [entry],
      fetchAsset,
      isAuthorized: () => true,
    });
    await fetcher(entry.descriptor.url, { signal: signal() });
    await expect(
      fetcher(entry.descriptor.url, { signal: signal() }),
    ).rejects.toThrow("hash mismatch");
    expect(fetchAsset).toHaveBeenCalledTimes(2);
  });

  it("clones the manifest so later caller mutation cannot relax verification", async () => {
    const entry = asset();
    const fetcher = frozenProgramAssetFetcher({
      manifest: [entry],
      fetchAsset: async () => response(),
      isAuthorized: () => true,
    });
    entry.sha256 = "0".repeat(64);
    entry.descriptor.url = "/secret-token";
    const result = await fetcher(asset().descriptor.url, { signal: signal() });
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(bytes);
  });

  it("does not propagate transport errors containing private URLs or credentials", async () => {
    const entry = asset();
    const fetcher = frozenProgramAssetFetcher({
      manifest: [entry],
      fetchAsset: async () => {
        throw new Error("https://private.example/?jwt=private-token");
      },
      isAuthorized: () => true,
    });
    await expect(
      fetcher(entry.descriptor.url, { signal: signal() }),
    ).rejects.toThrow(/^Frozen program asset fetch failed$/);
  });
});
