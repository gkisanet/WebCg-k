import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles, sha256 } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { imageFixture } from "./asset-fixtures";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let root: string,
  files: LocalAssetFiles,
  app: ReturnType<typeof createApi>,
  origin: string;
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const streams: Readable[] = [];
let corruptAfterVerification = false;
let gate: ((signal?: AbortSignal) => Promise<void>) | undefined;
const headers = { authorization: "Bearer fixture-editor" };
beforeAll(async () => {
  await migrate(pool);
  root = await mkdtemp(join(tmpdir(), "webcg-asset-download-"));
  files = new LocalAssetFiles(root);
  app = createApi({
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: {
      put: (bytes) => files.put(bytes),
      read: (digest, length) => files.read(digest, length),
      stream: async (digest, length, signal) => {
        await gate?.(signal);
        const stream = await files.stream(digest, length, signal);
        if (corruptAfterVerification) {
          const writer = await open(join(root, digest), "r+");
          try {
            const last = Buffer.alloc(1);
            await writer.read(last, 0, 1, length - 1);
            last[0] = (last[0] ?? 0) ^ 255;
            await writer.write(last, 0, 1, length - 1);
          } finally {
            await writer.close();
          }
        }
        streams.push(stream);
        return stream;
      },
    },
  });
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  gate = undefined;
  corruptAfterVerification = false;
  streams.length = 0;
});
afterAll(async () => {
  await app?.close();
  await pool.end();
  if (root) await rm(root, { recursive: true, force: true });
});
async function upload(bytes: Buffer, mimeType: string) {
  const response = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?scope=private&name=Download`,
    headers: {
      ...headers,
      "content-type": mimeType,
      "idempotency-key": randomUUID(),
    },
    payload: bytes,
  });
  expect(response.statusCode, response.body.slice(0, 200)).toBe(201);
  return response.json() as {
    id: string;
    revision: number;
    sha256: string;
    byteLength: number;
    descriptor: { url: string };
    original: { url: string; sha256: string; byteLength: number };
  };
}
async function consume(
  response: Response,
  accept: (bytes: Uint8Array) => void,
) {
  const reader = response.body?.getReader();
  if (!reader) throw Error("missing body");
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return;
      accept(chunk.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
async function download(path: string, digest: string, expected: number) {
  const response = await fetch(origin + path, { headers });
  expect(response.status).toBe(200);
  expect(Number(response.headers.get("content-length"))).toBe(expected);
  const hash = createHash("sha256");
  let length = 0;
  await consume(response, (chunk) => {
    hash.update(chunk);
    length += chunk.length;
  });
  expect(length).toBe(expected);
  expect(hash.digest("hex")).toBe(digest);
}
it("downloads an actual >32 MiB normalized image, cancels a live HTTP transfer, then recovers the same immutable URL", async () => {
  const jpeg = await sharp(randomBytes(4096 * 4096 * 3), {
    raw: { width: 4096, height: 4096, channels: 3 },
  })
    .jpeg({ quality: 90 })
    .toBuffer();
  expect(jpeg.length).toBeLessThan(20 * 1024 * 1024);
  const image = await upload(jpeg, "image/jpeg");
  expect(image.byteLength).toBeGreaterThan(32 * 1024 * 1024);
  expect((await fetch(origin + image.descriptor.url)).status).toBe(401);
  expect(streams).toHaveLength(0);
  const response = await fetch(origin + image.descriptor.url, { headers });
  expect(response.status).toBe(200);
  const reader = response.body?.getReader();
  if (!reader) throw Error("missing reader");
  expect((await reader.read()).done).toBe(false);
  const active = streams.at(-1);
  if (!active) throw Error("missing stream");
  const closed = once(active, "close");
  await reader.cancel();
  await closed;
  expect(active.closed).toBe(true);
  expect(active.readableLength).toBeLessThanOrEqual(128 * 1024);
  await download(image.descriptor.url, image.sha256, image.byteLength);
  await download(image.original.url, sha256(jpeg), jpeg.length);
  const head = await fetch(origin + image.descriptor.url, {
    method: "HEAD",
    headers,
  });
  expect(head.status).toBe(200);
  expect(Number(head.headers.get("content-length"))).toBe(image.byteLength);
  const headStream = streams.at(-1);
  if (!headStream) throw Error("missing HEAD stream");
  if (!headStream.closed) await once(headStream, "close");
  expect(headStream.closed).toBe(true);
}, 90000);
it("releases membership locks during verification and rejects revoked access before sending bytes", async () => {
  const image = await upload(await imageFixture(), "image/png");
  let release = () => {},
    enter = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  gate = async () => {
    enter();
    await held;
  };
  const downloading = fetch(origin + image.descriptor.url, { headers });
  try {
    await entered;
    // A short lock_timeout turns an accidental long-held membership lock into a deterministic failure.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout='1s'");
      await client.query(
        "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id='editor'",
        [fixture.workspaceId],
      );
      await client.query("COMMIT");
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  } finally {
    release();
  }
  const response = await downloading;
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: { code: "forbidden" } });
  const stream = streams[0];
  if (!stream) throw Error("missing verified stream");
  if (!stream.closed) await once(stream, "close");
  expect(stream.closed).toBe(true);
});
it("propagates an HTTP disconnect during verification without starting a transmission", async () => {
  const image = await upload(await imageFixture(), "image/png");
  let enter = () => {},
    stopped = () => {};
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const cancelled = new Promise<void>((resolve) => {
    stopped = resolve;
  });
  gate = async (signal) => {
    enter();
    await new Promise<void>((resolve) => {
      if (signal?.aborted) resolve();
      else
        signal?.addEventListener(
          "abort",
          () => {
            stopped();
            resolve();
          },
          { once: true },
        );
    });
  };
  const abort = new AbortController();
  const downloading = fetch(origin + image.descriptor.url, {
    headers,
    signal: abort.signal,
  });
  const rejection = expect(downloading).rejects.toThrow();
  await entered;
  abort.abort();
  await rejection;
  await cancelled;
  expect(streams).toHaveLength(0);
});

it("fails an HTTP transfer if stored bytes change after verification and never reports a complete asset", async () => {
  const png = await sharp(randomBytes(1024 * 1024 * 3), {
    raw: { width: 1024, height: 1024, channels: 3 },
  })
    .png()
    .toBuffer();
  const image = await upload(png, "image/png");
  corruptAfterVerification = true;
  let received = 0;
  await expect(
    (async () => {
      const response = await fetch(origin + image.descriptor.url, { headers });
      expect(response.status).toBe(200);
      await consume(response, (chunk) => {
        received += chunk.length;
      });
    })(),
  ).rejects.toThrow();
  expect(received).toBeLessThan(image.byteLength);
  expect(streams[0]?.destroyed).toBe(true);
});
