import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles, sha256 } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import type { AssetRecord } from "../../../apps/api/src/resource-access";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let app: ReturnType<typeof createApi>, root: string, files: LocalAssetFiles;
let fixture: Awaited<ReturnType<typeof seedWorkspace>>, bytes: Buffer;
const headers = (actor = "editor", key = randomUUID()) => ({
  authorization: `Bearer fixture-${actor}`,
  "idempotency-key": key,
});
const request = (
  method: "GET" | "POST" | "PATCH",
  path: string,
  payload?: object,
  actor = "editor",
  key = randomUUID(),
) =>
  app.inject({
    method,
    url: fixture.base + path,
    headers: headers(actor, key),
    payload,
  });
const path = (asset: AssetRecord, suffix = "") =>
  `/assets/${asset.id}/revisions/${asset.revision}${suffix}`;
const upload = async (
  scope = "private",
  data = bytes,
  key = randomUUID(),
  query = "",
) =>
  app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?name=Photo&scope=${scope}&fileName=original.jpg&programId=weekend&description=brief${query}`,
    headers: { ...headers("editor", key), "content-type": "image/jpeg" },
    payload: data,
  });
beforeAll(async () => {
  await migrate(pool);
  root = await mkdtemp(join(tmpdir(), "webcg-image-metadata-fixture-"));
  files = new LocalAssetFiles(root);
  app = createApi({
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: files,
  });
  bytes = await sharp({
    create: { width: 30, height: 20, channels: 3, background: "#ffaa00" },
  })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  if (app) await app.close();
  await pool.end();
  if (root) await rm(root, { recursive: true, force: true });
});

it("preserves exact original bytes, filename/orientation metadata and separate output PNG", async () => {
  const response = await upload();
  expect(response.statusCode).toBe(201);
  const asset = response.json<AssetRecord>();
  expect(asset).toMatchObject({
    revision: 1,
    metadata: {
      revision: 1,
      title: "Photo",
      programId: "weekend",
      description: "brief",
      scope: "private",
    },
    original: {
      fileName: "original.jpg",
      mimeType: "image/jpeg",
      byteLength: bytes.length,
      sha256: sha256(bytes),
      width: 20,
      height: 30,
    },
  });
  const raw = await request("GET", path(asset, "/original"));
  expect(raw.statusCode).toBe(200);
  expect(raw.rawPayload).toEqual(bytes);
  expect(raw.headers["content-type"]).toContain("image/jpeg");
  expect(raw.headers["content-disposition"]).toContain("original.jpg");
  const output = await request("GET", path(asset, "/content"));
  expect(output.statusCode).toBe(200);
  const meta = await sharp(output.rawPayload).metadata();
  expect(meta).toMatchObject({ format: "png", width: 20, height: 30 });
  expect(meta.exif).toBeUndefined();
  expect(sha256(output.rawPayload)).toBe(asset.sha256);
  expect(
    (await request("GET", path(asset, "/original"), undefined, "other-editor"))
      .statusCode,
  ).toBe(404);
});

it("updates metadata with CAS and one-way sharing while binary descriptor/revision stay fixed", async () => {
  const asset = (await upload()).json<AssetRecord>();
  const results = await Promise.all([
    request("PATCH", path(asset, "/metadata"), {
      expectedRevision: 1,
      changes: { title: "Headline" },
    }),
    request("PATCH", path(asset, "/metadata"), {
      expectedRevision: 1,
      changes: { description: "Different" },
    }),
  ]);
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  const current = (await request("GET", path(asset))).json<AssetRecord>();
  expect(current.descriptor).toEqual(asset.descriptor);
  expect(current.revision).toBe(1);
  expect(current.sha256).toBe(asset.sha256);
  expect(current.metadata?.revision).toBe(2);
  const shared = await request("PATCH", path(asset, "/metadata"), {
    expectedRevision: 2,
    changes: { scope: "workspace", programId: null },
  });
  expect(shared.statusCode).toBe(200);
  expect(shared.json()).toMatchObject({
    metadata: { revision: 3, scope: "workspace", programId: null },
  });
  expect(
    (await request("GET", path(asset, "/original"), undefined, "other-editor"))
      .rawPayload,
  ).toEqual(bytes);
  expect(
    (
      await request("PATCH", path(asset, "/metadata"), {
        expectedRevision: 3,
        changes: { scope: "private" },
      })
    ).statusCode,
  ).toBe(400);
});

it("recovers committed metadata after an unobserved response and rejects altered replay/permission revocation", async () => {
  const asset = (await upload()).json<AssetRecord>(),
    key = randomUUID();
  const payload = {
    expectedRevision: 1,
    changes: { title: "Saved once", description: "kept" },
  };
  expect(
    (await request("PATCH", path(asset, "/metadata"), payload, "editor", key))
      .statusCode,
  ).toBe(200);
  const receipt = await request(
    "GET",
    `/operations/asset.image.metadata/${key}`,
  );
  expect(receipt.json()).toMatchObject({
    status: "committed",
    result: { metadata: { revision: 2, title: "Saved once" } },
  });
  expect(
    (
      await request("PATCH", path(asset, "/metadata"), payload, "editor", key)
    ).json(),
  ).toEqual(receipt.json().result);
  expect(
    (
      await request(
        "PATCH",
        path(asset, "/metadata"),
        { ...payload, changes: { title: "different" } },
        "editor",
        key,
      )
    ).statusCode,
  ).toBe(409);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read','asset.use'] WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect(
    (await request("GET", `/operations/asset.image.metadata/${key}`))
      .statusCode,
  ).toBe(403);
  expect(
    (await request("PATCH", path(asset, "/metadata"), payload, "editor", key))
      .statusCode,
  ).toBe(403);
});

it("enforces metadata bounds, workspace programs, non-owner private access and upload capability", async () => {
  const asset = (await upload()).json<AssetRecord>();
  for (const changes of [
    { title: "x".repeat(121) },
    { description: "x".repeat(1201) },
    {},
    { programId: "missing" },
  ])
    expect(
      (
        await request("PATCH", path(asset, "/metadata"), {
          expectedRevision: 1,
          changes,
        })
      ).statusCode,
    ).toBe(400);
  expect(
    (
      await request(
        "PATCH",
        path(asset, "/metadata"),
        { expectedRevision: 1, changes: { title: "viewer" } },
        "viewer",
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        "PATCH",
        path(asset, "/metadata"),
        { expectedRevision: 1, changes: { title: "other" } },
        "other-editor",
      )
    ).statusCode,
  ).toBe(404);
  const another = await seedWorkspace(pool);
  expect(
    (
      await app.inject({
        method: "GET",
        url: `${another.base}${path(asset)}`,
        headers: headers(),
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (await upload("private", Buffer.alloc(20 * 1024 * 1024 + 1))).statusCode,
  ).toBe(413);
});

it("does not disclose raw JPEG/metadata or allow native-crop preparation via publication output grants", async () => {
  const asset = (await upload()).json<AssetRecord>();
  const draft = {
    ...fixture.draft,
    scene: {
      ...fixture.draft.scene,
      fonts: [],
      assets: [asset.descriptor],
      assetFamilies: [],
      fields: [],
      elements: [],
    },
    form: [],
    elementMetadata: [],
    exposedProperties: [],
  };
  expect(
    (await request("POST", "/drafts", { draft, access: { scope: "private" } }))
      .statusCode,
  ).toBe(201);
  const prepared = await request(
    "POST",
    `/drafts/${draft.id}/publish/prepare`,
    { expectedRevision: 1 },
  );
  expect(prepared.statusCode).toBe(200);
  expect(
    (
      await request("POST", `/drafts/${draft.id}/publish`, {
        expectedRevision: 1,
        disclosure: { candidateDigest: prepared.json().candidateDigest },
      })
    ).statusCode,
  ).toBe(201);
  const visible = await request("GET", path(asset), undefined, "other-editor");
  expect(visible.statusCode).toBe(200);
  expect(visible.json()).not.toHaveProperty("original");
  expect(visible.json()).not.toHaveProperty("metadata");
  expect(visible.body).not.toContain("original.jpg");
  expect(visible.body).not.toContain("/original");
  for (const exposed of [
    await request(
      "GET",
      "/assets?kind=image&scope=all&limit=100",
      undefined,
      "other-editor",
    ),
    await request(
      "POST",
      "/assets/resolve",
      { images: [{ id: asset.id, revision: 1 }], fonts: [] },
      "other-editor",
    ),
  ]) {
    expect(exposed.statusCode).toBe(200);
    expect(exposed.body).not.toContain("original.jpg");
    expect(exposed.body).not.toContain("/original");
    expect(exposed.body).not.toContain('"original"');
  }
  expect(
    (await request("GET", path(asset, "/content"), undefined, "other-editor"))
      .statusCode,
  ).toBe(200);
  expect(
    (await request("GET", path(asset, "/original"), undefined, "other-editor"))
      .statusCode,
  ).toBe(404);
  expect(
    (
      await request(
        "POST",
        path(asset, "/derivatives"),
        {
          sourceRegion: { x: 0, y: 0, width: 1, height: 1 },
          pixels: { width: 20, height: 30 },
        },
        "other-editor",
      )
    ).statusCode,
  ).toBe(404);
});

it("creates one immutable native crop for duplicate/retried commands and keeps actual original coordinates", async () => {
  const asset = (await upload()).json<AssetRecord>(),
    key = randomUUID();
  const payload = {
    sourceRegion: { x: 0.25, y: 0.1, width: 0.5, height: 0.5 },
    pixels: { width: 1920, height: 1080 },
  };
  const results = await Promise.all([
    request("POST", path(asset, "/derivatives"), payload, "editor", key),
    request("POST", path(asset, "/derivatives"), payload, "editor", key),
  ]);
  expect(results.map((r) => r.statusCode)).toEqual([201, 201]);
  expect(results[0]?.json()).toEqual(results[1]?.json());
  expect(results[0]?.json()).toMatchObject({
    sourceRegion: { x: 0.25, y: 0.1, width: 0.5, height: 0.5 },
    pixels: { width: 10, height: 15 },
    originalPixels: { width: 20, height: 30 },
  });
  const derivative = results[0]?.json().asset as AssetRecord;
  expect((await request("GET", path(derivative, "/content"))).statusCode).toBe(
    200,
  );
  expect(
    (await request("GET", `/operations/asset.image.derivative/${key}`)).json(),
  ).toMatchObject({ status: "committed", result: results[0]?.json() });
  expect(
    (
      await request(
        "POST",
        path(asset, "/derivatives"),
        { ...payload, pixels: { width: 10, height: 10 } },
        "editor",
        key,
      )
    ).statusCode,
  ).toBe(409);
  for (const sourceRegion of [
    { x: 0.9, y: 0, width: 0.2, height: 1 },
    { x: 0, y: 0, width: 0, height: 1 },
    { x: -0.1, y: 0, width: 1, height: 1 },
  ])
    expect(
      (
        await request("POST", path(asset, "/derivatives"), {
          ...payload,
          sourceRegion,
        })
      ).statusCode,
    ).toBe(400);
  expect(
    (await request("POST", path(asset, "/derivatives"), payload, "viewer"))
      .statusCode,
  ).toBe(403);
  const counted = await pool.query(
    "SELECT count(*)::int AS count FROM v2_authoring.assets WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(counted.rows[0].count).toBe(2);
  expect(
    (
      await request(
        "GET",
        path(derivative, "/content"),
        undefined,
        "other-editor",
      )
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await request("PATCH", path(asset, "/metadata"), {
        expectedRevision: 1,
        changes: { scope: "workspace" },
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        "GET",
        path(derivative, "/content"),
        undefined,
        "other-editor",
      )
    ).statusCode,
  ).toBe(200);
  const listed = (
    await request(
      "GET",
      "/assets?kind=image&scope=workspace&limit=100",
      undefined,
      "other-editor",
    )
  ).json();
  expect(listed.items.map((item: AssetRecord) => item.id)).toEqual([asset.id]);
});

it("accepts native 40MP originals and prepares a sharp UHD crop within the output decode budget", async () => {
  const original = await sharp({
    create: { width: 8000, height: 5000, channels: 3, background: "#8899ab" },
  })
    .jpeg()
    .toBuffer();
  const response = await upload("private", original);
  expect(response.statusCode).toBe(201);
  const asset = response.json<AssetRecord>();
  if (asset.kind !== "image") throw Error("image fixture expected");
  expect(asset.original).toMatchObject({
    width: 8000,
    height: 5000,
    byteLength: original.length,
    sha256: sha256(original),
  });
  expect(asset.width * asset.height).toBeLessThanOrEqual(16_777_216);
  expect(asset.width * 0.5).toBeLessThan(3840);
  const prepared = await request("POST", path(asset, "/derivatives"), {
    sourceRegion: { x: 0.25, y: 0.2, width: 0.5, height: 0.45 },
    pixels: { width: 3840, height: 2160 },
  });
  expect(prepared.statusCode).toBe(201);
  expect(prepared.json()).toMatchObject({
    sourceRegion: { x: 0.25, y: 0.2, width: 0.5, height: 0.45 },
    pixels: { width: 3840, height: 2160 },
  });
  const output = await request("GET", path(prepared.json().asset, "/content"));
  expect(await sharp(output.rawPayload).metadata()).toMatchObject({
    width: 3840,
    height: 2160,
  });
  expect((await request("GET", path(asset, "/original"))).rawPayload).toEqual(
    original,
  );
});

it("recovers the fixed crop receipt across API restart after an unobserved response", async () => {
  const asset = (await upload()).json<AssetRecord>(),
    key = randomUUID();
  const payload = {
    sourceRegion: { x: 0, y: 0, width: 1, height: 1 },
    pixels: { width: 20, height: 30 },
  };
  const first = await request(
    "POST",
    path(asset, "/derivatives"),
    payload,
    "editor",
    key,
  );
  expect(first.statusCode).toBe(201);
  await app.close();
  app = createApi({
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: new LocalAssetFiles(root),
  });
  const receipt = await request(
    "GET",
    `/operations/asset.image.derivative/${key}`,
  );
  expect(receipt.json()).toMatchObject({
    status: "committed",
    result: first.json(),
  });
  const replay = await request(
    "POST",
    path(asset, "/derivatives"),
    payload,
    "editor",
    key,
  );
  expect(replay.json()).toEqual(first.json());
  const counted = await pool.query(
    "SELECT count(*)::int AS count FROM v2_authoring.assets WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(counted.rows[0].count).toBe(2);
});
