import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { outputSyncManifestPayload } from "@webcg/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SyncAgent } from "../../apps/output-client/src/agent";
import { LocalCache } from "../../apps/output-client/src/cache";
import { configSchema, SyncError } from "../../apps/output-client/src/config";
import { digest } from "../../apps/output-client/src/manifest";
import { imageResponse, syncBundle } from "./fixtures/output-sync";

let root: string, cache: LocalCache, agent: SyncAgent | undefined;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "webcg-output-agent-"));
  cache = await LocalCache.open(
    configSchema.parse({
      apiUrl: "http://127.0.0.1:4280/api/v2",
      registrationKeyFile: "unused",
      dataDir: root,
      minFreeBytes: 0,
    }),
  );
});
afterEach(async () => {
  await agent?.stop();
  agent = undefined;
  vi.restoreAllMocks();
  await cache.close();
  await rm(root, { recursive: true, force: true });
});

it("uses periodic reconciliation when all change notifications are lost", async () => {
  let data = syncBundle();
  let downloads = 0;
  agent = new SyncAgent(
    cache,
    {
      manifest: async () => ({
        manifest: data.manifest,
        expiresAtMs: Date.now() + 60_000,
      }),
      asset: async () => {
        downloads++;
        return imageResponse(data.bytes);
      },
      events: async () => {
        throw Error("network_lost");
      },
    },
    { pollIntervalMs: 30, retryBaseMs: 10, random: () => 0.5 },
  );
  agent.start();
  await expect.poll(() => agent?.status().downloaded?.project.revision).toBe(1);
  data = syncBundle(2);
  await expect.poll(() => agent?.status().downloaded?.project.revision).toBe(2);
  expect(downloads).toBe(1);
});
it("retries transient failures and coalesces concurrent manual sync requests", async () => {
  const data = syncBundle();
  let calls = 0;
  agent = new SyncAgent(
    cache,
    {
      manifest: async () => {
        if (++calls < 3) throw new SyncError("central_unavailable", 503);
        return { manifest: data.manifest, expiresAtMs: Date.now() + 60_000 };
      },
      asset: async () => imageResponse(data.bytes),
      events: async () => {
        throw Error("no_hint");
      },
    },
    { pollIntervalMs: 1000, retryBaseMs: 10, random: () => 0.5 },
  );
  agent.start();
  for (let i = 0; i < 30; i++) agent.wake();
  await expect.poll(() => agent?.status().downloaded?.project.revision).toBe(1);
  expect(calls).toBeGreaterThanOrEqual(4);
  expect(calls).toBeLessThan(9);
  const a = agent.syncOnce(),
    b = agent.syncOnce();
  expect(a).toBe(b);
  await a;
});
it("retains cached data but denies local reads after an authority failure or grant deadline", async () => {
  const data = syncBundle();
  let deny = false;
  const expiresAtMs = Date.now() + 60_000;
  agent = new SyncAgent(
    cache,
    {
      manifest: async () => {
        if (deny) throw new SyncError("forbidden", 403);
        return { manifest: data.manifest, expiresAtMs };
      },
      asset: async () => imageResponse(data.bytes),
      events: async () => {
        throw Error("unused");
      },
    },
    { pollIntervalMs: 1000 },
  );
  await agent.syncOnce();
  expect(agent.readScope()).toEqual(data.manifest.scope);
  vi.spyOn(Date, "now").mockReturnValue(expiresAtMs + 1);
  expect(() => agent?.readScope()).toThrow("central_authority_unconfirmed");
  vi.restoreAllMocks();
  deny = true;
  await expect(agent.syncOnce()).rejects.toThrow("forbidden");
  expect(agent.status().phase).toBe("blocked");
  expect(agent.status().freshness).toBe("unknown");
  expect(cache.downloaded()).toEqual(data.manifest);
});
it("cancels an in-progress response without promoting its partial data", async () => {
  const data = syncBundle();
  let began!: () => void;
  const started = new Promise<void>((done) => {
    began = done;
  });
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(data.bytes.subarray(0, 10)));
    },
  });
  agent = new SyncAgent(
    cache,
    {
      manifest: async () => ({
        manifest: data.manifest,
        expiresAtMs: Date.now() + 60_000,
      }),
      asset: async () => {
        began();
        return new Response(body, {
          headers: {
            "content-type": "image/png",
            "content-length": String(data.bytes.length),
          },
        });
      },
      events: async () => {
        throw Error("unused");
      },
    },
    { pollIntervalMs: 1000 },
  );
  const work = agent.syncOnce().catch(() => {});
  await started;
  await agent.stop();
  await work;
  expect(cache.downloaded()).toBeNull();
  expect(agent.status().phase).toBe("stopped");
});
it("rejects a valid manifest from a different binding during final confirmation", async () => {
  const data = syncBundle();
  const different = structuredClone(data.manifest);
  different.scope.bindingRevision++;
  different.bundleId = digest(outputSyncManifestPayload(different));
  let n = 0;
  agent = new SyncAgent(
    cache,
    {
      manifest: async () => ({
        manifest: ++n === 1 ? data.manifest : different,
        expiresAtMs: Date.now() + 60_000,
      }),
      asset: async () => imageResponse(data.bytes),
      events: async () => {
        throw Error("unused");
      },
    },
    { pollIntervalMs: 1000 },
  );
  await expect(agent.syncOnce()).rejects.toThrow("manifest_integrity");
  expect(cache.downloaded()).toBeNull();
});
