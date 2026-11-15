import { createHash, randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assetRecordSchema,
  compileStaticEditor,
  type StaticEditorSource,
} from "@webcg/contracts";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  createGraphicDocument,
  newGraphicElement,
} from "../../../apps/studio/src/features/graphic-editor/graphic-document";
import { emptyAuthoringDraft } from "../fixtures/authoring";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let app: ReturnType<typeof createApi>;
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const raw =
  '<?xml version="1.0" encoding="UTF-8"?>\n<!-- preserve original -->\n<svg xmlns="http://www.w3.org/2000/svg" width="200px" height="100px" viewBox="-10 -5 100 50"><title>Imported logo</title><svg x="0" y="0" width="80" height="40" viewBox="0 0 80 40"><rect width="100%" height="100%" style="fill:rgb(130,223,202)"/></svg></svg>\n';
const headers = (token = "editor", key = randomUUID()) => ({
  authorization: `Bearer fixture-${token}`,
  "idempotency-key": key,
});
const upload = (body = raw, scope = "workspace", key = randomUUID()) =>
  app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?${new URLSearchParams({ name: "SVG 로고", fileName: "imported.svg", scope, programId: "weekend", description: "파일에서 가져온 벡터" })}`,
    headers: { ...headers("editor", key), "content-type": "image/svg+xml" },
    payload: body,
  });

beforeAll(async () => {
  await migrate(pool);
  app = createApi({
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: new LocalAssetFiles(
      await mkdtemp(join(tmpdir(), "webcg-svg-assets-")),
    ),
  });
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  await app?.close();
  await pool.end();
});

it("retains exact uploaded SVG bytes, checked vector and PNG separately with metadata and idempotent recovery", async () => {
  const key = randomUUID(),
    response = await upload(raw, "workspace", key);
  expect(response.statusCode, response.body).toBe(201);
  const asset = assetRecordSchema.parse(response.json());
  expect(asset.kind).toBe("image");
  if (asset.kind !== "image") throw Error("fixture");
  expect(asset.vector).toMatchObject({
    kind: "svg",
    version: 1,
    width: 200,
    height: 100,
  });
  expect(asset.vector?.svg).not.toContain("style=");
  expect(asset.original?.sha256).toBe(
    createHash("sha256").update(raw).digest("hex"),
  );
  expect(asset.original?.width).toBe(200);
  expect(asset.metadata).toMatchObject({
    programId: "weekend",
    description: "파일에서 가져온 벡터",
    scope: "workspace",
  });
  expect((await upload(raw, "workspace", key)).json().id).toBe(asset.id);
  const original = await app.inject({
    url: asset.original?.url ?? "",
    headers: headers(),
  });
  expect(original.statusCode).toBe(200);
  expect(original.rawPayload.equals(Buffer.from(raw))).toBe(true);
  expect(original.headers["content-disposition"]).toContain("attachment");
  const content = await app.inject({
    url: asset.descriptor.url,
    headers: headers(),
  });
  expect(content.statusCode).toBe(200);
  expect(await sharp(content.rawPayload).metadata()).toMatchObject({
    format: "png",
    width: 400,
    height: 200,
  });
  const list = await app.inject({
    url: `${fixture.base}/assets?kind=image`,
    headers: headers(),
  });
  expect(list.json().items).toHaveLength(1);
  expect(list.json().items[0]).not.toHaveProperty("vector");
  expect((await upload(`${raw}\n`, "workspace", key)).statusCode).toBe(409);
});

it("rerasterizes a checked import from its raw original at the requested size", async () => {
  const uploaded = await upload(),
    asset = uploaded.json();
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const derivative = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/${asset.id}/revisions/1/derivatives`,
    headers: headers(),
    payload: {
      sourceRegion: { x: 0, y: 0, width: 1, height: 1 },
      pixels: { width: 1600, height: 800 },
    },
  });
  expect(derivative.statusCode, derivative.body).toBe(201);
  expect(derivative.json().pixels).toEqual({ width: 1600, height: 800 });
  const content = await app.inject({
    url: derivative.json().asset.descriptor.url,
    headers: headers(),
  });
  const pixels = await sharp(content.rawPayload)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const index = (400 * 1600 + 800) * 4;
  expect([...pixels.data.subarray(index, index + 4)]).toEqual([
    130, 223, 202, 255,
  ]);
  expect([...pixels.data.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
});

it("saves and publishes imported vector metadata, protects source integrity and hides originals from output-only grants", async () => {
  const uploaded = await upload(raw, "private"),
    asset = uploaded.json();
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const draftFor = (mismatch = false) => {
    const draft = emptyAuthoringDraft(fixture.workspaceId, "SVG 임포트 원본");
    const node = {
      ...newGraphicElement("image"),
      id: "imported-logo",
      name: "가져온 로고",
      width: 200,
      height: 100,
      fit: "contain" as const,
      source: asset.descriptor.url,
      vector: {
        ...asset.vector,
        origin: "asset" as const,
        ...(mismatch
          ? { svg: asset.vector.svg.replaceAll("#82dfca", "#000000") }
          : {}),
      },
    };
    const source: StaticEditorSource = {
      schemaVersion: 1,
      document: { ...createGraphicDocument("empty"), elements: [node] },
      fonts: [],
    };
    draft.editorSource = source;
    draft.scene = compileStaticEditor(source, {
      ...draft.scene,
      assets: [asset.descriptor],
    });
    draft.elementMetadata = [
      { nodeId: node.id, label: node.name, locked: false },
    ];
    return draft;
  };
  const create = (draft: ReturnType<typeof draftFor>) =>
    app.inject({
      method: "POST",
      url: `${fixture.base}/drafts`,
      headers: headers(),
      payload: { draft, access: { scope: "private" } },
    });
  const publish = async (id: string) => {
    const prepared = await app.inject({
      method: "POST",
      url: `${fixture.base}/drafts/${id}/publish/prepare`,
      headers: headers(),
      payload: { expectedRevision: 1 },
    });
    if (prepared.statusCode !== 200) return prepared;
    return app.inject({
      method: "POST",
      url: `${fixture.base}/drafts/${id}/publish`,
      headers: headers(),
      payload: {
        expectedRevision: 1,
        disclosure: { candidateDigest: prepared.json().candidateDigest },
      },
    });
  };
  const good = draftFor();
  const created = await create(good);
  expect(created.statusCode, created.body).toBe(201);
  const reopened = await app.inject({
    url: `${fixture.base}/drafts/${good.id}`,
    headers: headers(),
  });
  expect(
    reopened.json().draft.editorSource.document.elements[0].vector,
  ).toMatchObject({ origin: "asset", svg: asset.vector.svg });
  const published = await publish(good.id);
  expect(published.statusCode, published.body).toBe(201);
  const outputOnly = await app.inject({
    url: `${fixture.base}/assets/${asset.id}/revisions/1`,
    headers: headers("viewer"),
  });
  expect(outputOnly.statusCode, outputOnly.body).toBe(200);
  expect(outputOnly.json()).not.toHaveProperty("original");
  expect(outputOnly.json()).not.toHaveProperty("vector");
  expect(
    (await app.inject({ url: asset.original.url, headers: headers("viewer") }))
      .statusCode,
  ).toBe(404);
  expect(
    (
      await app.inject({
        url: asset.descriptor.url,
        headers: headers("viewer"),
      })
    ).statusCode,
  ).toBe(200);
  const bad = draftFor(true);
  expect((await create(bad)).statusCode).toBe(201);
  expect((await publish(bad.id)).statusCode).toBe(422);
  const stable = await app.inject({
    url: `${fixture.base}/drafts/${good.id}`,
    headers: headers(),
  });
  expect(stable.json().draft.editorSource.document.elements[0].vector.svg).toBe(
    asset.vector.svg,
  );
});

it("rejects unsafe, malformed, oversized and unauthorized uploads without creating assets", async () => {
  for (const body of [
    '<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>',
    '<svg viewBox="0 0 10 10"><text>News</text></svg>',
    '<svg viewBox="0 0 10 10" onload="alert(1)"/>',
  ])
    expect((await upload(body)).statusCode).toBe(422);
  expect((await upload(" ".repeat(256 * 1024 + 1))).statusCode).toBe(413);
  expect(
    (
      await app.inject({
        method: "POST",
        url: `${fixture.base}/assets/images?name=Forbidden`,
        headers: { ...headers("viewer"), "content-type": "image/svg+xml" },
        payload: raw,
      })
    ).statusCode,
  ).toBe(403);
  const list = await app.inject({
    url: `${fixture.base}/assets`,
    headers: headers(),
  });
  expect(list.json().items).toHaveLength(0);
});
