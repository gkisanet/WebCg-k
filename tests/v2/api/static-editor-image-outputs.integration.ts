import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compileStaticEditor,
  findElement,
  type GraphicDraft,
  type GraphicPublication,
  type ImageSourceRegion,
  parseGraphicDraft,
} from "@webcg/contracts";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import type { AssetRecord } from "../../../apps/api/src/resource-access";
import { staticEditorFixture } from "../fixtures/static-editor";
import { approvedFonts } from "./asset-fixtures";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let app: ReturnType<typeof createApi>, fileRoot: string, bytes: Buffer;
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const headers = (actor = "editor") => ({
  authorization: `Bearer fixture-${actor}`,
  "idempotency-key": randomUUID(),
});
const request = (
  method: "GET" | "POST",
  path: string,
  payload?: unknown,
  actor = "editor",
) =>
  app.inject({
    method,
    url: fixture.base + path,
    headers: headers(actor),
    ...(payload ? { payload } : {}),
  });
const assetPath = (asset: { id: string; revision: number }, suffix = "") =>
  `/assets/${asset.id}/revisions/${asset.revision}${suffix}`;
async function upload(data = bytes) {
  const response = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?name=Original&scope=private&fileName=private-camera.jpg`,
    headers: { ...headers(), "content-type": "image/jpeg" },
    payload: data,
  });
  expect(response.statusCode, response.body).toBe(201);
  const asset = response.json<AssetRecord>();
  if (asset.kind !== "image") throw Error("image fixture required");
  return asset;
}
async function prepare(
  image: AssetRecord,
  sourceRegion: ImageSourceRegion,
  pixels = { width: 3840, height: 2160 },
) {
  const response = await request("POST", assetPath(image, "/derivatives"), {
    sourceRegion,
    pixels,
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<{
    asset: AssetRecord;
    sourceRegion: ImageSourceRegion;
    pixels: { width: number; height: number };
    originalPixels: { width: number; height: number };
  }>();
}
async function editor(
  sourceImage: AssetRecord,
  output: AssetRecord,
  sourceRegion: ImageSourceRegion,
  crop = sourceRegion,
  extraImages: AssetRecord[] = [],
) {
  const fonts: AssetRecord[] = [];
  for (const registeredKey of ["suit-regular-v1", "suit-bold-v1"]) {
    const response = await request("POST", "/assets/fonts", { registeredKey });
    expect(response.statusCode, response.body).toBe(201);
    fonts.push(response.json<AssetRecord>());
  }
  const { draft: base, source } = staticEditorFixture();
  if (sourceImage.kind !== "image" || output.kind !== "image")
    throw Error("image fixture required");
  const photo = source.document.elements.find((node) => node.type === "image");
  if (photo?.type !== "image") throw Error("image node required");
  photo.source = sourceImage.descriptor.url;
  photo.imageCrop = crop;
  source.fonts = fonts.map((font) => {
    if (
      font.kind !== "font" ||
      (font.descriptor.weight !== 400 && font.descriptor.weight !== 700)
    )
      throw Error("registered font required");
    return {
      family: "suit",
      weight: font.descriptor.weight,
      font: { id: font.id, revision: font.revision },
    };
  });
  if (sourceImage.id !== output.id || sourceImage.revision !== output.revision)
    source.imageOutputs = [
      {
        nodeId: photo.id,
        source: { id: sourceImage.id, revision: sourceImage.revision },
        output: { id: output.id, revision: output.revision },
        sourceRegion,
        ...(output.derivedFrom
          ? { originalPixels: { ...output.derivedFrom.originalPixels } }
          : {}),
      },
    ];
  const images = new Map(
    [sourceImage, output, ...extraImages].map((image) => [image.id, image]),
  );
  const catalog = {
    ...base.scene,
    fonts: fonts.flatMap((font) =>
      font.kind === "font" ? [font.descriptor] : [],
    ),
    assets: [...images.values()].flatMap((image) =>
      image.kind === "image" ? [image.descriptor] : [],
    ),
  };
  const draft = parseGraphicDraft({
    ...base,
    workspaceId: fixture.workspaceId,
    editorSource: source,
    scene: compileStaticEditor(source, catalog),
  });
  return { draft, source, photo, catalog };
}
async function save(draft: GraphicDraft, actor = "editor") {
  const response = await request(
    "POST",
    "/drafts",
    { draft, access: { scope: "private" } },
    actor,
  );
  expect(response.statusCode, response.body).toBe(201);
}
const inspect = (draft: GraphicDraft, actor = "editor") =>
  request(
    "POST",
    `/drafts/${draft.id}/assets/inspect`,
    { revision: draft.revision },
    actor,
  );
async function publish(draft: GraphicDraft, actor = "editor") {
  const current = await request("GET", `/drafts/${draft.id}`, undefined, actor);
  expect(current.statusCode, current.body).toBe(200);
  let disclosure: { candidateDigest: string } | undefined;
  if (current.json().access.scope === "private") {
    const candidate = await request(
      "POST",
      `/drafts/${draft.id}/publish/prepare`,
      { expectedRevision: draft.revision },
      actor,
    );
    expect([200, 422], candidate.body).toContain(candidate.statusCode);
    // A rejected preparation must also fail inside the publishing transaction.
    disclosure = {
      candidateDigest:
        candidate.statusCode === 200
          ? candidate.json().candidateDigest
          : "0".repeat(64),
    };
  }
  return request(
    "POST",
    `/drafts/${draft.id}/publish`,
    { expectedRevision: draft.revision, ...(disclosure ? { disclosure } : {}) },
    actor,
  );
}

beforeAll(async () => {
  await migrate(pool);
  fileRoot = await mkdtemp(join(tmpdir(), "webcg-static-image-output-"));
  app = createApi({
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: new LocalAssetFiles(fileRoot),
    registeredFonts: approvedFonts,
  });
  bytes = await sharp({
    create: { width: 201, height: 151, channels: 3, background: "#426599" },
  })
    .jpeg()
    .toBuffer();
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  await app?.close();
  await pool.end();
  if (fileRoot) await rm(fileRoot, { recursive: true, force: true });
});

it("keeps a native 40MP authoring crop while saving and publishing its prepared UHD PNG", async () => {
  const original = await sharp({
    create: { width: 8000, height: 5000, channels: 3, background: "#998844" },
  })
    .jpeg()
    .toBuffer();
  const image = await upload(original);
  const crop = { x: 0.25, y: 0.2, width: 0.5, height: 0.45 };
  const prepared = await prepare(image, crop);
  expect(prepared.originalPixels).toEqual({ width: 8000, height: 5000 });
  expect(prepared.pixels).toEqual({ width: 3840, height: 2160 });
  const { draft, photo } = await editor(
    image,
    prepared.asset,
    prepared.sourceRegion,
  );
  expect(draft.scene.schemaVersion).toBe(8);
  expect(photo.imageCrop).toEqual(crop);
  const sceneImage = findElement(draft.scene.elements, photo.id);
  expect(sceneImage).toMatchObject({
    type: "image",
    source: { type: "asset", asset: { id: prepared.asset.id, revision: 1 } },
  });
  await save(draft);
  const ready = await inspect(draft);
  expect(ready.statusCode, ready.body).toBe(200);
  expect(ready.json()).toMatchObject({ status: "ready", diagnostics: [] });
  const reopened = await request("GET", `/drafts/${draft.id}`);
  expect(reopened.json().draft).toEqual(draft);
  const published = await publish(draft);
  expect(published.statusCode, published.body).toBe(201);
  expect(published.json().publication.definition.editorSource).toEqual(
    draft.editorSource,
  );
  expect(published.json().publication.definition.base).toEqual(draft.scene);
  const content = await request("GET", assetPath(prepared.asset, "/content"));
  expect(await sharp(content.rawPayload).metadata()).toMatchObject({
    format: "png",
    width: 3840,
    height: 2160,
  });
  expect(
    (await request("GET", assetPath(image, "/original"))).rawPayload,
  ).toEqual(original);
});

it("blocks a prepared output substituted from a different photograph", async () => {
  const first = await upload(),
    second = await upload();
  const region = { x: 0.1, y: 0.05, width: 0.8, height: 0.9 };
  const prepared = await prepare(second, region);
  const { draft } = await editor(first, prepared.asset, prepared.sourceRegion);
  await save(draft);
  const ready = await inspect(draft);
  expect(ready.json()).toMatchObject({
    status: "blocked",
    diagnostics: [
      {
        code: "editor_image_output_mismatch",
        path: ["editorSource", "imageOutputs", 0],
      },
    ],
  });
  const blocked = await publish(draft);
  expect(blocked.statusCode, blocked.body).toBe(422);
  expect(blocked.json()).toMatchObject({
    error: { code: "publication_blocked" },
  });
});

it("requires the actual rounded source region and rejects a forged larger preparation area", async () => {
  const image = await upload();
  const requested = { x: 0.103, y: 0.057, width: 0.793, height: 0.897 };
  const prepared = await prepare(image, requested);
  expect(prepared.sourceRegion).not.toEqual(requested);
  const actual = await editor(
    image,
    prepared.asset,
    prepared.sourceRegion,
    requested,
  );
  await save(actual.draft);
  expect((await inspect(actual.draft)).json()).toMatchObject({
    status: "ready",
  });
  const forged = structuredClone(actual.draft);
  const source = forged.editorSource;
  const binding = source?.imageOutputs?.[0];
  if (!source || !binding) throw Error("prepared image required");
  binding.sourceRegion = { x: 0, y: 0, width: 1, height: 1 };
  forged.scene = compileStaticEditor(source, actual.catalog);
  forged.id = randomUUID();
  forged.graphicId = randomUUID();
  await save(forged);
  expect((await inspect(forged)).json()).toMatchObject({
    status: "blocked",
    diagnostics: [{ code: "editor_image_output_mismatch" }],
  });
  expect((await publish(forged)).statusCode).toBe(422);
});

it("rejects a normal output PNG claimed as another asset's crop preparation", async () => {
  const first = await upload(),
    second = await upload();
  const { draft } = await editor(first, second, {
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  });
  await save(draft);
  expect((await inspect(draft)).json()).toMatchObject({
    status: "blocked",
    diagnostics: [{ code: "editor_image_output_mismatch" }],
  });
  expect((await publish(draft)).statusCode).toBe(422);
});

it("rejects forged original pixel dimensions used to change the logical crop aspect ratio", async () => {
  const image = await upload();
  const prepared = await prepare(image, {
    x: 0.1,
    y: 0.05,
    width: 0.8,
    height: 0.9,
  });
  const { draft, catalog } = await editor(
    image,
    prepared.asset,
    prepared.sourceRegion,
  );
  const source = draft.editorSource;
  const binding = source?.imageOutputs?.[0];
  if (!source || !binding?.originalPixels)
    throw Error("prepared original dimensions required");
  binding.originalPixels.width += 1;
  draft.scene = compileStaticEditor(source, catalog);
  await save(draft);
  expect((await inspect(draft)).json()).toMatchObject({
    status: "blocked",
    diagnostics: [{ code: "editor_image_output_mismatch" }],
  });
  expect((await publish(draft)).statusCode).toBe(422);
});

it("copies and republishes permitted output PNGs without exposing or granting private originals", async () => {
  const image = await upload();
  const prepared = await prepare(image, {
    x: 0.1,
    y: 0.05,
    width: 0.8,
    height: 0.9,
  });
  const { draft } = await editor(image, prepared.asset, prepared.sourceRegion);
  await save(draft);
  const published = await publish(draft);
  expect(published.statusCode, published.body).toBe(201);
  const publication = published.json().publication as GraphicPublication;
  expect(JSON.stringify(publication)).not.toContain("/original");
  expect(JSON.stringify(publication)).not.toContain("private-camera.jpg");
  const copied = await request(
    "POST",
    `/publications/${publication.definition.id}/revisions/1/copies`,
    { title: "팀 송출용 사본", scope: "workspace", programId: null },
    "other-editor",
  );
  expect(copied.statusCode, copied.body).toBe(201);
  const copy = copied.json().draft as GraphicDraft;
  expect(copy.editorSource).toEqual(draft.editorSource);
  const ready = await inspect(copy, "other-editor");
  expect(ready.statusCode, ready.body).toBe(200);
  expect(ready.json()).toMatchObject({ status: "ready", diagnostics: [] });
  const republished = await publish(copy, "other-editor");
  expect(republished.statusCode, republished.body).toBe(201);
  for (const asset of [image, prepared.asset]) {
    const dto = await request(
      "GET",
      assetPath(asset),
      undefined,
      "other-editor",
    );
    expect(dto.statusCode, dto.body).toBe(200);
    expect(dto.json()).not.toHaveProperty("original");
    expect(dto.json()).not.toHaveProperty("derivedFrom");
    expect(
      (
        await request(
          "GET",
          assetPath(asset, "/content"),
          undefined,
          "other-editor",
        )
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await request(
          "GET",
          assetPath(asset, "/original"),
          undefined,
          "other-editor",
        )
      ).statusCode,
    ).toBe(404);
  }
  expect(
    (
      await request(
        "POST",
        assetPath(image, "/derivatives"),
        {
          sourceRegion: { x: 0, y: 0, width: 1, height: 1 },
          pixels: { width: 100, height: 100 },
        },
        "other-editor",
      )
    ).statusCode,
  ).toBe(404);
});

it("preserves full-region native PNG preparation without requiring an original file", async () => {
  const image = await upload();
  await pool.query(
    "UPDATE v2_authoring.assets SET document=document-'original' WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, image.id],
  );
  const { draft } = await editor(image, image, {
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  });
  await save(draft);
  expect((await inspect(draft)).json()).toMatchObject({
    status: "ready",
    diagnostics: [],
  });
  const published = await publish(draft);
  expect(published.statusCode, published.body).toBe(201);
  expect((await request("GET", assetPath(image, "/original"))).statusCode).toBe(
    404,
  );
});

it("allows an authentic but inactive preparation after a crop expands beyond its prepared region", async () => {
  const image = await upload();
  const prepared = await prepare(image, {
    x: 0.25,
    y: 0.25,
    width: 0.5,
    height: 0.5,
  });
  const { draft, photo } = await editor(
    image,
    prepared.asset,
    prepared.sourceRegion,
    { x: 0, y: 0, width: 1, height: 1 },
  );
  const projected = findElement(draft.scene.elements, photo.id);
  expect(projected).toMatchObject({
    type: "image",
    source: { type: "asset", asset: { id: image.id, revision: 1 } },
  });
  await save(draft);
  expect((await inspect(draft)).json()).toMatchObject({
    status: "ready",
    diagnostics: [],
  });
  expect((await publish(draft)).statusCode).toBe(201);
});
