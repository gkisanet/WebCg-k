import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { thumbnailSchema } from "@webcg/contracts";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { ThumbnailCache } from "../../../apps/api/src/thumbnail-cache";
import type {
  ThumbnailPixels,
  ThumbnailRenderer,
} from "../../../apps/api/src/thumbnail-renderer";
import { WorkloadAdmission } from "../../../apps/api/src/workload-admission";
import { emptyAuthoringDraft } from "../fixtures/authoring";
import {
  checkThumbnailWire,
  writeThumbnailWireCoverage,
} from "../fixtures/thumbnail-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let app: ReturnType<typeof createApi>, root: string, base: string, path: string;
let renders = 0,
  render: ThumbnailRenderer;
let pixels: ThumbnailPixels;
beforeAll(async () => {
  await migrate(pool);
  pixels = {
    poster: await sharp({
      create: { width: 384, height: 216, channels: 4, background: "#0000ff" },
    })
      .png()
      .toBuffer(),
    motion: null,
    durationMs: 0,
  };
});
beforeEach(async () => {
  const fixture = await seedWorkspace(pool);
  base = fixture.base;
  root = await mkdtemp(join(tmpdir(), "webcg-thumbnail-api-"));
  renders = 0;
  render = async () => pixels;
  app = createApi({
    pool,
    authenticate: fixtureAuthentication,
    thumbnailCache: new ThumbnailCache(root),
    thumbnailRenderer: (input, signal) => {
      renders++;
      return render(input, signal);
    },
  });
  const draft = emptyAuthoringDraft(fixture.workspaceId, "썸네일 API fixture");
  const headers = {
    authorization: "Bearer fixture-editor",
    "idempotency-key": randomUUID(),
  };
  expect(
    (
      await app.inject({
        method: "POST",
        url: `${base}/drafts`,
        headers,
        payload: { draft },
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (
      await app.inject({
        method: "POST",
        url: `${base}/drafts/${draft.id}/publish`,
        headers: { ...headers, "idempotency-key": randomUUID() },
        payload: { expectedRevision: 1 },
      })
    ).statusCode,
  ).toBe(201);
  path = `${base}/thumbnails/native/${draft.graphicId}/revisions/1`;
});
afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});
afterAll(async () => {
  writeThumbnailWireCoverage("thumbnail");
  await pool.end();
});
const get = async (url = path, token = "fixture-viewer") => {
  const response = await app.inject({
    method: "GET",
    url,
    headers: { authorization: `Bearer ${token}` },
  });
  checkThumbnailWire("GET", url, response);
  return response;
};
const workspace = () => base.split("/").at(-1);

it("authorizes memory/disk hits and media URLs, without changing published or authoring data", async () => {
  const before = await pool.query(
    "SELECT action,target_id,after_revision FROM v2_authoring.audit WHERE workspace_id=$1 ORDER BY id",
    [workspace()],
  );
  const response = await get();
  expect(response.statusCode).toBe(200);
  const thumbnail = thumbnailSchema.parse(response.json());
  expect((await get()).json()).toEqual(thumbnail);
  expect(renders).toBe(1);
  expect((await get(`${path}/poster?key=${thumbnail.key}`)).statusCode).toBe(
    200,
  );
  expect((await get(`${path}/poster?key=${"0".repeat(64)}`)).statusCode).toBe(
    404,
  );
  expect((await get(path, "invalid-token")).statusCode).toBe(401);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='viewer'",
    [workspace()],
  );
  expect((await get()).statusCode).toBe(403);
  expect((await get(`${path}/poster?key=${thumbnail.key}`)).statusCode).toBe(
    403,
  );
  const after = await pool.query(
    "SELECT action,target_id,after_revision FROM v2_authoring.audit WHERE workspace_id=$1 ORDER BY id",
    [workspace()],
  );
  expect(after.rows).toEqual(before.rows);
});
it("serves cache hits while HTML holds shared browser capacity and queues only new capture", async () => {
  expect((await get()).statusCode).toBe(200);
  let release = () => {},
    enter = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const held = new WorkloadAdmission(pool).run(
    { workspaceId: workspace() ?? "", actorId: "html-worker" },
    "html",
    async () => {
      enter();
      await gate;
    },
  );
  let pending: ReturnType<typeof get> | undefined;
  try {
    await ready;
    expect((await get()).statusCode).toBe(200);
    expect(renders).toBe(1);
    pending = get(`${path}?width=512&height=288`);
    await expect
      .poll(
        async () =>
          (
            await pool.query(
              "SELECT 1 FROM v2_authoring.workload_requests WHERE workspace_id=$1 AND kind='thumbnail' AND status='queued'",
              [workspace()],
            )
          ).rowCount,
      )
      .toBe(1);
    expect(renders).toBe(1);
    release();
    expect((await pending).statusCode).toBe(200);
    expect(renders).toBe(2);
  } finally {
    release();
    await held;
    await pending;
  }
});
it("rechecks authority after a shared capture finishes, so revoking its first caller cannot grant a late read", async () => {
  let complete: (value: ThumbnailPixels) => void = () => {},
    started: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  render = async () => {
    started();
    return new Promise((resolve) => {
      complete = resolve;
    });
  };
  const pending = get();
  await ready;
  const other = get(path, "fixture-editor");
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='viewer'",
    [workspace()],
  );
  complete(pixels);
  expect((await pending).statusCode).toBe(403);
  expect((await other).statusCode).toBe(200);
  expect(renders).toBe(1);
});
it("failed rendering remains retryable and never becomes a cache hit", async () => {
  render = async () => {
    throw new Error("controlled renderer failure");
  };
  const failed = await get();
  expect(failed.statusCode).toBe(503);
  expect(failed.json().error.code).toBe("thumbnail_unavailable");
  render = async () => pixels;
  expect((await get()).statusCode).toBe(200);
  expect((await get()).statusCode).toBe(200);
  expect(renders).toBe(2);
});

it("returns full PNG/WebM with exact metadata digests; Range is not partial delivery", async () => {
  render = async () => ({
    ...pixels,
    motion: Buffer.from("fixture-only-WebM-bytes"),
    durationMs: 2000,
  });
  const metadata = thumbnailSchema.parse((await get()).json());
  const motion = await get(`${path}/motion?key=${metadata.key}`);
  expect(motion.statusCode).toBe(200);
  expect(motion.rawPayload).toEqual(Buffer.from("fixture-only-WebM-bytes"));
  const ranged = await app.inject({
    url: `${path}/poster?key=${metadata.key}`,
    headers: { authorization: "Bearer fixture-viewer", range: "bytes=0-9" },
  });
  checkThumbnailWire("GET", `${path}/poster?key=${metadata.key}`, ranged);
  expect(ranged.statusCode).toBe(200);
  expect(ranged.rawPayload).toEqual(pixels.poster);
});
it("keeps media lookup read-only on misses, rejects wrong dimensions, and regenerates damaged bytes via metadata", async () => {
  expect((await get(`${path}/poster?key=${"0".repeat(64)}`)).statusCode).toBe(
    404,
  );
  expect(renders).toBe(0);
  const metadata = thumbnailSchema.parse((await get()).json());
  expect((await get(`${path}/motion?key=${metadata.key}`)).statusCode).toBe(
    404,
  );
  expect(
    (await get(`${path}/poster?key=${metadata.key}&width=192&height=108`))
      .statusCode,
  ).toBe(404);
  const file = join(root, `${metadata.key}.json`),
    stored = JSON.parse(await readFile(file, "utf8"));
  await writeFile(
    file,
    JSON.stringify({
      ...stored,
      poster: Buffer.from("damaged").toString("base64"),
    }),
  );
  expect((await get(`${path}/poster?key=${metadata.key}`)).statusCode).toBe(
    404,
  );
  expect(renders).toBe(1);
  expect((await get()).json()).toEqual(metadata);
  expect(renders).toBe(2);
});
it.each(["workspaceId", "kind", "id", "revision", "width", "height"])(
  "rejects cached metadata whose %s differs from the requested target",
  async (field) => {
    const metadata = thumbnailSchema.parse((await get()).json());
    const file = join(root, `${metadata.key}.json`),
      stored = JSON.parse(await readFile(file, "utf8"));
    stored.metadata[field] =
      field === "revision"
        ? 2
        : field === "width" || field === "height"
          ? 128
          : field === "kind"
            ? "html"
            : "wrong";
    await writeFile(file, JSON.stringify(stored));
    for (const url of [path, `${path}/poster?key=${metadata.key}`]) {
      const response = await get(url);
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        error: { code: "temporarily_unavailable" },
      });
    }
    expect(renders).toBe(1);
  },
);
it("treats malformed capture metadata as server failure, not caller 400, and permits a later clean capture", async () => {
  render = async () => ({ ...pixels, durationMs: 2000 });
  const response = await get();
  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
  render = async () => pixels;
  expect((await get()).statusCode).toBe(200);
  expect(renders).toBe(2);
});
it.each(["?width=63", "?height=513", "?extra=1", "/poster", "/motion?key=bad"])(
  "rejects invalid query %s before capture",
  async (suffix) => {
    expect((await get(path + suffix)).statusCode).toBe(400);
    expect(renders).toBe(0);
  },
);
