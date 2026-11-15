import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles, sha256 } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  checkAssetWire,
  writeAssetWireCoverage,
} from "../fixtures/asset-wire-contract";
import { approvedFonts } from "./asset-fixtures";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let app: ReturnType<typeof createApi>, files: LocalAssetFiles, root: string;
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let jpeg: Buffer, font: Buffer;
beforeAll(async () => {
  await migrate(pool);
  root = await mkdtemp(join(tmpdir(), "webcg-asset-contract-"));
  files = new LocalAssetFiles(root);
  app = createApi({
    pool,
    assetFiles: files,
    registeredFonts: approvedFonts,
    authenticate: fixtureAuthentication,
  });
  jpeg = await sharp({
    create: { width: 30, height: 20, channels: 3, background: "#ffaa00" },
  })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  font = await readFile(
    new URL("../fixtures/assets/SUIT-Regular.woff2", import.meta.url),
  );
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  writeAssetWireCoverage("assets");
  await app.close();
  await pool.end();
  await rm(root, { recursive: true, force: true });
});
async function request(
  method: "GET" | "POST" | "PATCH",
  path: string,
  payload?: object | Buffer,
  options: { mime?: string; key?: string; actor?: string } = {},
) {
  const url = fixture.base + path;
  const response = await app.inject({
    method,
    url,
    payload,
    headers: {
      authorization: `Bearer fixture-${options.actor ?? "editor"}`,
      "idempotency-key": options.key ?? randomUUID(),
      ...(options.mime ? { "content-type": options.mime } : {}),
    },
  });
  checkAssetWire(method, url, response);
  return response;
}
const uploadPath =
  "/assets/images?name=Photo&scope=private&fileName=%EC%9B%90%EB%B3%B8%27%28%29.jpg&description=original";
const path = (asset: { id: string; revision: number }) =>
  `/assets/${asset.id}/revisions/${asset.revision}`;
it("validates all 12 HTTP operations, exact binary output and all five receipt actions", async () => {
  const imageKey = randomUUID();
  const image = await request("POST", uploadPath, jpeg, {
    mime: "image/jpeg",
    key: imageKey,
  });
  expect(image.statusCode, image.body).toBe(201);
  const asset = image.json(),
    url = path(asset);
  expect(asset.original).toMatchObject({
    width: 20,
    height: 30,
    sha256: sha256(jpeg),
  });
  const original = await request("GET", `${url}/original`);
  expect(original.rawPayload).toEqual(jpeg);
  expect(original.headers["content-disposition"]).toContain("%27%28%29.jpg");
  const content = await request("GET", `${url}/content`);
  expect(sha256(content.rawPayload)).toBe(asset.sha256);
  expect(content.rawPayload.length).toBe(asset.byteLength);
  expect((await sharp(content.rawPayload).metadata()).format).toBe("png");
  expect((await request("GET", url)).json().id).toBe(asset.id);
  expect(
    (await request("GET", "/assets?kind=image&scope=private&limit=1")).json()
      .items[0].id,
  ).toBe(asset.id);
  const metadataKey = randomUUID();
  const changed = await request(
    "PATCH",
    `${url}/metadata`,
    { expectedRevision: 1, changes: { title: "바뀐 제목" } },
    { key: metadataKey },
  );
  expect(changed.statusCode, changed.body).toBe(200);
  expect(changed.json().metadata.revision).toBe(2);
  expect(
    (
      await request("GET", `/operations/asset.image.metadata/${metadataKey}`)
    ).json().result.metadata.title,
  ).toBe("바뀐 제목");
  const uploadReceipt = await request(
    "GET",
    `/operations/asset.image.upload/${imageKey}`,
  );
  expect(uploadReceipt.json().result.metadata.title).toBe("바뀐 제목");
  expect(
    (
      await request("POST", uploadPath, jpeg, {
        mime: "image/jpeg",
        key: imageKey,
      })
    ).json().metadata.revision,
  ).toBe(2);
  const cropKey = randomUUID(),
    cropBody = {
      sourceRegion: { x: 0, y: 0, width: 0.5, height: 1 },
      pixels: { width: 10, height: 30 },
    };
  const crop = await request("POST", `${url}/derivatives`, cropBody, {
    key: cropKey,
  });
  expect(crop.statusCode, crop.body).toBe(201);
  expect(crop.json()).toMatchObject({
    pixels: { width: 10, height: 30 },
    originalPixels: { width: 20, height: 30 },
  });
  expect(
    (
      await request("GET", `/operations/asset.image.derivative/${cropKey}`)
    ).json().result,
  ).toEqual(crop.json());
  const cropContent = await request(
    "GET",
    `${path(crop.json().asset)}/content`,
  );
  expect(sha256(cropContent.rawPayload)).toBe(crop.json().asset.sha256);
  const registered = await request("GET", "/registered-fonts");
  expect(registered.statusCode).toBe(200);
  expect(registered.json().items[0]).not.toHaveProperty("file");
  const preview = await request(
    "GET",
    "/registered-fonts/suit-regular-v1/content",
  );
  expect(preview.statusCode, preview.body).toBe(200);
  expect(preview.rawPayload).toEqual(font);
  const registerKey = randomUUID();
  const registration = await request(
    "POST",
    "/assets/fonts",
    { registeredKey: "suit-regular-v1" },
    { key: registerKey },
  );
  expect(registration.statusCode, registration.body).toBe(201);
  expect(
    (
      await request("GET", `/operations/asset.font.register/${registerKey}`)
    ).json().result.id,
  ).toBe(registration.json().id);
  expect(
    (await request("GET", `${path(registration.json())}/content`)).rawPayload,
  ).toEqual(font);
  const fontKey = randomUUID();
  const uploadedFont = await request(
    "POST",
    "/assets/fonts/upload?name=Uploaded&license=SIL%20OFL%201.1&rightsConfirmed=true&scope=private",
    font,
    { mime: "application/octet-stream", key: fontKey },
  );
  expect(uploadedFont.statusCode, uploadedFont.body).toBe(201);
  expect(uploadedFont.json().fontInfo).toMatchObject({
    family: "SUIT",
    weight: 400,
    variable: false,
  });
  expect(
    (await request("GET", `/operations/asset.font.upload/${fontKey}`)).json()
      .result.id,
  ).toBe(uploadedFont.json().id);
  expect(
    (await request("GET", `${path(uploadedFont.json())}/content`)).rawPayload,
  ).toEqual(font);
  const resolved = await request("POST", "/assets/resolve", {
    images: [{ id: asset.id, revision: 1 }],
    fonts: [{ id: uploadedFont.json().id, revision: 1 }],
    usage: "personal",
  });
  expect(resolved.statusCode, resolved.body).toBe(200);
  expect(resolved.json().images[0].metadata.title).toBe("바뀐 제목");
});
it("previews approved bytes without registration rights or asset writes and enforces current access", async () => {
  const url = "/registered-fonts/suit-regular-v1/content";
  const preview = await request("GET", url, undefined, { actor: "viewer" });
  expect(preview.statusCode, preview.body).toBe(200);
  expect(preview.rawPayload).toEqual(font);
  expect((await request("GET", "/assets?kind=font")).json().items).toEqual([]);
  expect(
    (await request("GET", "/registered-fonts")).json().items[0],
  ).not.toHaveProperty("registration");
  expect(
    (
      await request(
        "POST",
        "/assets/fonts",
        { registeredKey: "suit-regular-v1" },
        { actor: "viewer" },
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (await app.inject({ method: "GET", url: fixture.base + url })).statusCode,
  ).toBe(401);
  expect(
    (await request("GET", "/registered-fonts/missing/content")).statusCode,
  ).toBe(404);
  expect(
    (await request("GET", "/registered-fonts/invalid.key/content")).statusCode,
  ).toBe(400);
  const other = await seedWorkspace(pool);
  await pool.query(
    "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id='viewer'",
    [other.workspaceId],
  );
  const inaccessible = await app.inject({
    method: "GET",
    url: other.base + url,
    headers: { authorization: "Bearer fixture-viewer" },
  });
  expect(inaccessible.statusCode).toBe(403);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='viewer'",
    [fixture.workspaceId],
  );
  expect(
    (await request("GET", url, undefined, { actor: "viewer" })).statusCode,
  ).toBe(403);
});
it("reports workspace registration and archive state while previews stay available through restore and purge", async () => {
  await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id='editor' WHERE id=$1",
    [fixture.workspaceId],
  );
  const registeredKey = "suit-regular-v1";
  const asset = (
    await request("POST", "/assets/fonts", { registeredKey })
  ).json();
  const state = async () =>
    (await request("GET", "/registered-fonts"))
      .json()
      .items.find((font: { key: string }) => font.key === registeredKey);
  const resource = `/resources/font/${asset.id}`;
  expect((await state()).registration).toEqual({
    assetId: asset.id,
    archivedAt: null,
  });
  const status = (await request("GET", `${resource}/lifecycle`)).json();
  const archived = await request("POST", `${resource}/archive`, {
    expectedRevision: status.revision,
    lifecycleRevision: status.lifecycleRevision,
  });
  expect(archived.statusCode, archived.body).toBe(200);
  expect((await state()).registration).toEqual({
    assetId: asset.id,
    archivedAt: expect.any(String),
  });
  expect((await request("GET", "/assets?kind=font")).json().items).toEqual([]);
  expect(
    (await request("GET", `/registered-fonts/${registeredKey}/content`))
      .rawPayload,
  ).toEqual(font);
  const restored = await request("POST", `${resource}/restore`, {
    expectedRevision: archived.json().revision,
    lifecycleRevision: archived.json().lifecycleRevision,
  });
  expect(restored.statusCode, restored.body).toBe(200);
  expect((await state()).registration.archivedAt).toBeNull();
  const pendingDeletion = await request("POST", `${resource}/trash`, {
    expectedRevision: restored.json().revision,
    lifecycleRevision: restored.json().lifecycleRevision,
  });
  expect(pendingDeletion.statusCode, pendingDeletion.body).toBe(200);
  const purged = await request("POST", `${resource}/purge`, {
    expectedRevision: pendingDeletion.json().revision,
    lifecycleRevision: pendingDeletion.json().lifecycleRevision,
  });
  expect(purged.statusCode, purged.body).toBe(200);
  expect(await state()).not.toHaveProperty("registration");
  expect(
    (await request("GET", `/registered-fonts/${registeredKey}/content`))
      .rawPayload,
  ).toEqual(font);
});
it("rejects MIME/rights/scope/duplicate-input failures without losing current access checks", async () => {
  expect(
    (await request("POST", uploadPath, jpeg, { mime: "image/png" })).statusCode,
  ).toBe(415);
  expect(
    (
      await request(
        "POST",
        "/assets/fonts/upload?name=Font&license=OFL&rightsConfirmed=false",
        font,
        { mime: "font/woff2" },
      )
    ).statusCode,
  ).toBe(400);
  const image = (
    await request("POST", uploadPath, jpeg, { mime: "image/jpeg" })
  ).json();
  expect(
    (
      await request("GET", `${path(image)}/original`, undefined, {
        actor: "other-editor",
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await request("GET", `${path(image)}/content`, undefined, {
        actor: "other-editor",
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await request("POST", "/assets/resolve", {
        images: [
          { id: image.id, revision: 1 },
          { id: image.id, revision: 1 },
        ],
        fonts: [],
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await request("POST", "/assets/resolve", {
        images: [{ id: image.id, revision: 1 }],
        fonts: [],
        usage: "workspace",
      })
    ).statusCode,
  ).toBe(404);
});
it("rejects mismatched stored descriptors and corrupted file adapters with redacted 503", async () => {
  const key = randomUUID();
  const image = (
    await request("POST", uploadPath, jpeg, { mime: "image/jpeg", key })
  ).json();
  const badFiles = createApi({
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: {
      put: (data) => files.put(data),
      read: async (digest, length) => {
        const bytes = await files.read(digest, length);
        const bad = Buffer.from(bytes);
        bad[0] = (bad[0] ?? 0) ^ 1;
        return bad;
      },
    },
  });
  try {
    for (const suffix of ["content", "original"]) {
      const result = await badFiles.inject({
        method: "GET",
        url: `${fixture.base}${path(image)}/${suffix}`,
        headers: { authorization: "Bearer fixture-editor" },
      });
      expect(result.statusCode).toBe(503);
      expect(result.json()).toEqual({
        error: { code: "temporarily_unavailable" },
      });
    }
  } finally {
    await badFiles.close();
  }
  // Immutable asset bytes are untouched; simulate a broken database read.
  const proxy = new Proxy(pool, {
    get(target, name) {
      if (name === "connect")
        return async () => {
          const client = await target.connect();
          return new Proxy(client, {
            get(connection, property) {
              if (property === "query")
                return async (sql: string, values?: unknown[]) => {
                  const result = await connection.query(sql, values);
                  if (
                    sql.startsWith("SELECT a.document") &&
                    sql.includes("v2_authoring.assets a")
                  )
                    for (const row of result.rows)
                      row.document = {
                        ...row.document,
                        descriptor: {
                          ...row.document.descriptor,
                          id: "wrong-id",
                        },
                      };
                  return result;
                };
              const value = Reflect.get(connection, property, connection);
              return typeof value === "function"
                ? value.bind(connection)
                : value;
            },
          });
        };
      const value = Reflect.get(target, name, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const reader = createApi({
    pool: proxy,
    authenticate: fixtureAuthentication,
    assetFiles: files,
  });
  try {
    for (const suffix of [
      path(image),
      `${path(image)}/content`,
      `/operations/asset.image.upload/${key}`,
    ]) {
      const result = await reader.inject({
        method: "GET",
        url: fixture.base + suffix,
        headers: { authorization: "Bearer fixture-editor" },
      });
      expect(result.statusCode).toBe(503);
      expect(result.json()).toEqual({
        error: { code: "temporarily_unavailable" },
      });
    }
  } finally {
    await reader.close();
  }
});
