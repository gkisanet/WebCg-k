import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalCache } from "../../apps/output-client/src/cache";
import { configSchema, errorCode } from "../../apps/output-client/src/config";
import { digest } from "../../apps/output-client/src/manifest";
import { imageResponse, syncBundle } from "./fixtures/output-sync";

let root: string;
const caches: LocalCache[] = [];
const signal = () => new AbortController().signal;
const config = () =>
  configSchema.parse({
    apiUrl: "http://127.0.0.1:4280/api/v2",
    registrationKeyFile: "unused",
    dataDir: root,
    minFreeBytes: 0,
    retainBundles: 1,
    retentionMs: 0,
  });
async function cache(hooks?: Parameters<typeof LocalCache.open>[1]) {
  const result = await LocalCache.open(config(), hooks);
  caches.push(result);
  return result;
}
const save = (store: LocalCache, data: ReturnType<typeof syncBundle>) =>
  store.download(
    data.manifest,
    async () => imageResponse(data.bytes),
    async () => data.manifest,
    signal(),
  );
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "webcg-output-cache-"));
});
afterEach(async () => {
  for (const store of caches.splice(0)) await store.close();
  await rm(root, { recursive: true, force: true });
});

describe("local file and SQLite synchronization", () => {
  it("reuses unchanged content across versions and process reopen, preserving immutable bundles", async () => {
    const first = syncBundle(),
      second = syncBundle(2);
    const store = await cache();
    await save(store, first);
    await store.close();
    const reopened = await cache();
    let requests = 0;
    await reopened.download(
      second.manifest,
      async () => {
        requests++;
        return imageResponse(second.bytes);
      },
      async () => second.manifest,
      signal(),
    );
    expect(requests).toBe(0);
    expect(reopened.bundle(first.manifest.bundleId, true)).toEqual(
      first.manifest,
    );
    expect(reopened.downloaded()).toEqual(second.manifest);
    expect(reopened.stats()).toEqual({
      bundles: 2,
      verifiedBytes: first.bytes.length,
    });
  });
  it.each(["truncated", "wrong-hash", "wrong-type"])(
    "rejects %s without replacing the last complete bundle",
    async (kind) => {
      const old = syncBundle(),
        next = syncBundle(2, "media-hd.png");
      const store = await cache();
      await save(store, old);
      const response =
        kind === "truncated"
          ? imageResponse(next.bytes.subarray(0, 10))
          : kind === "wrong-hash"
            ? imageResponse(Buffer.alloc(next.bytes.length))
            : new Response(new Uint8Array(next.bytes), {
                headers: { "content-type": "text/html" },
              });
      await expect(
        store.download(
          next.manifest,
          async () => response,
          async () => next.manifest,
          signal(),
        ),
      ).rejects.toThrow();
      expect(store.downloaded()).toEqual(old.manifest);
      expect(store.bundle(next.manifest.bundleId, true)).toBeNull();
      expect(await readdir(join(root, "tmp"))).toEqual([]);
      await save(store, next);
      expect(store.downloaded()).toEqual(next.manifest);
    },
  );
  it("does not promote bytes when central authority is lost after download", async () => {
    const data = syncBundle();
    const store = await cache();
    await expect(
      store.download(
        data.manifest,
        async () => imageResponse(data.bytes),
        async () => {
          throw Error("revoked");
        },
        signal(),
      ),
    ).rejects.toThrow("revoked");
    expect(store.downloaded()).toBeNull();
    expect(store.bundle(data.manifest.bundleId, true)).toBeNull();
    await store.close();
    const reopened = await cache();
    let requests = 0;
    await reopened.download(
      data.manifest,
      async () => {
        requests++;
        return imageResponse(data.bytes);
      },
      async () => data.manifest,
      signal(),
    );
    expect(requests).toBe(0);
  });
  it("distinguishes a completed older download from a newer central version", async () => {
    const first = syncBundle(),
      latest = syncBundle(2, "media-hd.png");
    const store = await cache();
    await store.download(
      first.manifest,
      async () => imageResponse(first.bytes),
      async () => latest.manifest,
      signal(),
    );
    expect(store.latest()).toEqual(latest.manifest);
    expect(store.downloaded()).toEqual(first.manifest);
    expect(store.bundle(latest.manifest.bundleId, true)).toBeNull();
  });
  it("keeps the last good bundle when free space is exhausted and retries when space returns", async () => {
    let free = 10 ** 10;
    const store = await cache({ freeBytes: async () => free });
    const first = syncBundle(),
      next = syncBundle(2, "media-hd.png");
    await save(store, first);
    free = 0;
    await expect(save(store, next)).rejects.toThrow("cache_full");
    expect(await readFile(join(root, "blobs", first.sha256))).toEqual(
      first.bytes,
    );
    expect(store.downloaded()).toEqual(first.manifest);
    free = 10 ** 10;
    await save(store, next);
    expect(store.downloaded()).toEqual(next.manifest);
    expect(errorCode(Object.assign(Error(), { code: "ENOSPC" }))).toBe(
      "disk_full",
    );
  });
  it("protects durable pins and active readers during garbage collection", async () => {
    let now = 1;
    const store = await cache({ now: () => now++ });
    const first = syncBundle(),
      next = syncBundle(2, "media-hd.png");
    await save(store, first);
    await store.pin(first.manifest.bundleId, "recovery");
    await save(store, next);
    await store.collect();
    expect(store.bundle(first.manifest.bundleId, true)).not.toBeNull();
    const opened = await store.readAsset(
      first.manifest.bundleId,
      first.sha256,
      first.manifest.scope,
    );
    await store.unpin(first.manifest.bundleId, "recovery");
    await store.collect();
    expect(await readFile(join(root, "blobs", first.sha256))).toEqual(
      first.bytes,
    );
    const chunks: Buffer[] = [];
    for await (const bytes of opened.stream) chunks.push(bytes);
    opened.release();
    expect(digest(Buffer.concat(chunks))).toBe(first.sha256);
    await store.collect();
    await expect(
      readFile(join(root, "blobs", first.sha256)),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(store.downloaded()).toEqual(next.manifest);
  });
  it("finds missing/corrupt files on restart and repairs before marking a bundle complete", async () => {
    const data = syncBundle();
    const store = await cache();
    await save(store, data);
    await store.close();
    await writeFile(
      join(root, "blobs", data.sha256),
      Buffer.alloc(data.bytes.length),
    );
    const reopened = await cache();
    expect(reopened.downloaded()).toBeNull();
    await save(reopened, data);
    expect(reopened.downloaded()).toEqual(data.manifest);
    expect(digest(await readFile(join(root, "blobs", data.sha256)))).toBe(
      data.sha256,
    );
  });
  it("serializes cleanup behind a transfer without blocking reads of existing data", async () => {
    const old = syncBundle(),
      next = syncBundle(2, "media-hd.png");
    const store = await cache();
    await save(store, old);
    let release!: () => void;
    const pending = new Promise<void>((done) => {
      release = done;
    });
    let entered!: () => void;
    const started = new Promise<void>((done) => {
      entered = done;
    });
    const downloading = store.download(
      next.manifest,
      async () => {
        entered();
        await pending;
        return imageResponse(next.bytes);
      },
      async () => next.manifest,
      signal(),
    );
    await started;
    let cleaned = false;
    const collecting = store.collect().then(() => {
      cleaned = true;
    });
    const opened = await store.readAsset(
      old.manifest.bundleId,
      old.sha256,
      old.manifest.scope,
    );
    expect(cleaned).toBe(false);
    opened.stream.destroy();
    opened.release();
    release();
    await downloading;
    await collecting;
    expect(store.downloaded()).toEqual(next.manifest);
  });
  it("cleans interrupted staging only inside its managed directory", async () => {
    const store = await cache();
    await store.close();
    await writeFile(
      join(root, "tmp", "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.part"),
      "partial",
    );
    await writeFile(join(root, "tmp", "operator-note.txt"), "preserve");
    await cache();
    expect(await readdir(join(root, "tmp"))).toEqual(["operator-note.txt"]);
  });
  it("rejects another owner and releases the exclusive lock after an actual process crash", async () => {
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        fileURLToPath(
          new URL("./fixtures/output-client-process.ts", import.meta.url),
        ),
        "lock",
        root,
      ],
      {
        cwd: fileURLToPath(
          new URL("../../apps/output-client", import.meta.url),
        ),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let errors = "";
    child.stderr.on("data", (value) => {
      errors += value;
    });
    const exited = once(child, "exit");
    try {
      const ready = await Promise.race([
        once(child.stdout, "data"),
        exited.then(([code]) => {
          throw Error(`child_exit:${code}:${errors}`);
        }),
      ]);
      expect(String(ready[0])).toContain("locked");
      await expect(cache()).rejects.toThrow("cache_in_use");
    } finally {
      child.kill("SIGKILL");
      await exited;
    }
    const reopened = await cache();
    await save(reopened, syncBundle());
    expect(reopened.stats().bundles).toBe(1);
  });
  it("recovers a process crash after file rename and before SQLite promotion", async () => {
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        fileURLToPath(
          new URL("./fixtures/output-client-process.ts", import.meta.url),
        ),
        "crash",
        root,
      ],
      {
        cwd: fileURLToPath(
          new URL("../../apps/output-client", import.meta.url),
        ),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let errors = "";
    child.stderr.on("data", (value) => {
      errors += value;
    });
    const [code] = await once(child, "exit");
    expect(code, errors).toBe(17);
    const store = await cache();
    expect(store.downloaded()).toBeNull();
    const data = syncBundle();
    let requests = 0;
    await store.download(
      data.manifest,
      async () => {
        requests++;
        return imageResponse(data.bytes);
      },
      async () => data.manifest,
      signal(),
    );
    expect(requests).toBe(0);
    expect(store.downloaded()).toEqual(data.manifest);
  });
  it("refuses reuse of a cache by another central server", async () => {
    const store = await cache();
    await save(store, syncBundle());
    await store.close();
    await expect(
      LocalCache.open({
        ...config(),
        apiUrl: "https://different.example/api/v2",
      }),
    ).rejects.toThrow("cache_source_mismatch");
    expect((await cache()).stats().bundles).toBe(1);
  });
});
