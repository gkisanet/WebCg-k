import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileStaticEditor,
  formatEditorTextRange,
  type GraphicPublication,
  type GraphicUsage,
  materializeGraphicUsage,
  RUNTIME_VERSION,
} from "@webcg/contracts";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import {
  type AssetFiles,
  LocalAssetFiles,
  sha256,
} from "../../../apps/api/src/asset-files";
import type { StoredAsset } from "../../../apps/api/src/assets";
import { createPool, migrate } from "../../../apps/api/src/db";
import { staticEditorFixture } from "../fixtures/static-editor";
import { approvedFonts, imageFixture } from "./asset-fixtures";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let root: string;
let files: LocalAssetFiles;
let app: ReturnType<typeof createApi>;
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let bytes: Buffer;
const headers = (key = randomUUID(), token = "fixture-editor") => ({
  authorization: `Bearer ${token}`,
  "idempotency-key": key,
});
const upload = (
  key = randomUUID(),
  data = bytes,
  token = "fixture-editor",
  server = app,
) =>
  server.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?name=Photo`,
    headers: { ...headers(key, token), "content-type": "image/png" },
    payload: data,
  });
const register = (
  registeredKey = "suit-regular-v1",
  key = randomUUID(),
  token = "fixture-editor",
) =>
  app.inject({
    method: "POST",
    url: `${fixture.base}/assets/fonts`,
    headers: headers(key, token),
    payload: { registeredKey },
  });
const inspect = () =>
  app.inject({
    method: "POST",
    url: `${fixture.base}/drafts/${fixture.draft.id}/assets/inspect`,
    headers: headers(),
    payload: { revision: 1 },
  });
const createDraft = () =>
  app.inject({
    method: "POST",
    url: `${fixture.base}/drafts`,
    headers: headers(),
    payload: { draft: fixture.draft },
  });
async function assetCounts() {
  const result = await pool.query(
    `SELECT (SELECT count(*) FROM v2_authoring.assets WHERE workspace_id = $1)::int AS assets,
     (SELECT count(*) FROM v2_authoring.operations WHERE workspace_id = $1 AND action LIKE 'asset.%')::int AS operations,
     (SELECT count(*) FROM v2_authoring.audit WHERE workspace_id = $1 AND action LIKE 'asset.%')::int AS audit`,
    [fixture.workspaceId],
  );
  return result.rows[0];
}
function setDraftCatalog(image: StoredAsset, font: StoredAsset) {
  if (image.kind !== "image" || font.kind !== "font")
    throw new Error("wrong fixture kind");
  fixture.draft.scene.assets = [image.descriptor];
  fixture.draft.scene.fonts = [font.descriptor];
  fixture.draft.scene.assetFamilies = [];
}
async function registeredEditorFixture(empty?: StoredAsset) {
  const image = (await upload()).json<StoredAsset>();
  const regular = (await register()).json<StoredAsset>();
  const bold = (await register("suit-bold-v1")).json<StoredAsset>();
  if (image.kind !== "image" || regular.kind !== "font" || bold.kind !== "font")
    throw Error("registered editor fixture required");
  const { draft, source } = staticEditorFixture();
  for (const node of source.document.elements)
    if (node.type === "image") node.source = image.descriptor.url;
  source.fonts = [
    { family: "suit", weight: 400, font: { id: regular.id, revision: 1 } },
    { family: "suit", weight: 700, font: { id: bold.id, revision: 1 } },
  ];
  if (empty) source.emptyImage = { id: empty.id, revision: empty.revision };
  const catalog = {
    ...draft.scene,
    fonts: [regular.descriptor, bold.descriptor],
    assets: [
      image.descriptor,
      ...(empty?.kind === "image" ? [empty.descriptor] : []),
    ],
  };
  fixture.draft = {
    ...draft,
    workspaceId: fixture.workspaceId,
    editorSource: source,
    scene: compileStaticEditor(source, catalog),
  };
  return { source, catalog, image };
}
function worker(request: unknown) {
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(
        new URL(
          "../../../apps/api/node_modules/tsx/dist/cli.mjs",
          import.meta.url,
        ),
      ),
      fileURLToPath(new URL("./process-worker.ts", import.meta.url)),
    ],
    {
      env: { ...process.env, NODE_ENV: "test", WEBCG_V2_TEST_ASSET_ROOT: root },
      input: JSON.stringify(request),
      encoding: "utf8",
      timeout: 12000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

beforeAll(async () => {
  await migrate(pool);
  root = await mkdtemp(join(tmpdir(), "webcg-v2-assets-integration-"));
  files = new LocalAssetFiles(root);
  app = createApi({
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: files,
    registeredFonts: approvedFonts,
  });
  bytes = await imageFixture();
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  if (app) await app.close();
  await pool.end();
  if (root) await rm(root, { recursive: true, force: true });
});

describe("workspace assets backed by PostgreSQL and private immutable files", () => {
  it("blocks a different typeface with the same registered weight until its source binding is corrected", async () => {
    const { source, catalog } = await registeredEditorFixture();
    for (const binding of source.fonts) binding.family = "gowun";
    for (const node of source.document.elements)
      if (node.type === "text") node.fontFamily = "gowun";
    fixture.draft.scene = compileStaticEditor(source, catalog);
    expect((await createDraft()).statusCode).toBe(201);
    const readiness = (await inspect()).json();
    expect(readiness.status).toBe("blocked");
    expect(readiness.diagnostics).toEqual([
      { code: "editor_font_face_mismatch", path: ["editorSource", "fonts", 0] },
      { code: "editor_font_face_mismatch", path: ["editorSource", "fonts", 1] },
    ]);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${fixture.base}/drafts/${fixture.draft.id}/publish`,
          headers: headers(),
          payload: { expectedRevision: 1 },
        })
      ).statusCode,
    ).toBe(422);
    for (const binding of source.fonts) binding.family = "suit";
    for (const node of source.document.elements)
      if (node.type === "text") node.fontFamily = "suit";
    fixture.draft.scene = compileStaticEditor(source, catalog);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${fixture.base}/drafts/${fixture.draft.id}`,
          headers: headers(),
          payload: { draft: fixture.draft, expectedRevision: 1 },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${fixture.base}/drafts/${fixture.draft.id}/assets/inspect`,
          headers: headers(),
          payload: { revision: 2 },
        })
      ).json(),
    ).toMatchObject({ status: "ready", diagnostics: [] });
    const publish = {
      method: "POST" as const,
      url: `${fixture.base}/drafts/${fixture.draft.id}/publish`,
      headers: headers(),
      payload: { expectedRevision: 2 },
    };
    const published = await app.inject(publish);
    expect(published.statusCode).toBe(201);
    expect((await app.inject(publish)).json()).toEqual(published.json());
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities = array_remove(capabilities, 'asset.use') WHERE workspace_id = $1 AND actor_id = 'editor'",
      [fixture.workspaceId],
    );
    expect((await app.inject(publish)).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${fixture.base}/operations/publication.create/${publish.headers["idempotency-key"]}`,
          headers: headers(),
        })
      ).statusCode,
    ).toBe(403);
  });

  it("freezes an explicitly cleared picture with a verified transparent asset through publication and reopen", async () => {
    const bytes = await sharp({
      create: {
        width: 1,
        height: 1,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .png()
      .toBuffer();
    const empty = (await upload(undefined, bytes)).json<StoredAsset>();
    const { source, catalog, image } = await registeredEditorFixture(empty);
    const photo = source.document.elements.find((n) => n.type === "image");
    if (!photo) throw Error("photo");
    photo.source = "";
    fixture.draft.scene = compileStaticEditor(source, catalog);
    expect((await createDraft()).statusCode).toBe(201);
    expect((await inspect()).json()).toMatchObject({
      status: "ready",
      diagnostics: [],
    });
    const posted = await app.inject({
      method: "POST",
      url: `${fixture.base}/drafts/${fixture.draft.id}/publish`,
      headers: headers(),
      payload: { expectedRevision: 1 },
    });
    expect(posted.statusCode).toBe(201);
    const publication = posted.json().publication as GraphicPublication;
    expect(
      publication.definition.base.elements.find((n) => n.id === photo.id),
    ).toMatchObject({
      source: { type: "asset", asset: source.emptyImage },
      appearance: { emptyImage: source.emptyImage },
      crop: photo.imageCrop,
    });
    photo.source = image.descriptor.url;
    fixture.draft = {
      ...posted.json().draft,
      editorSource: source,
      scene: compileStaticEditor(source, catalog),
    };
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${fixture.base}/drafts/${fixture.draft.id}`,
          headers: headers(),
          payload: { draft: fixture.draft, expectedRevision: 2 },
        })
      ).statusCode,
    ).toBe(200);
    const opened = await app.inject({
      method: "GET",
      url: `${fixture.base}/publications/${fixture.draft.graphicId}/revisions/1`,
      headers: { authorization: "Bearer fixture-viewer" },
    });
    expect(opened.statusCode).toBe(200);
    expect(opened.json().definition).toEqual(publication.definition);
    expect(
      opened
        .json()
        .definition.editorSource.document.elements.find(
          (n: { id: string }) => n.id === photo.id,
        ).source,
    ).toBe("");
  });

  it.each(["editorSource", "sceneOnly"] as const)(
    "preserves a %s draft but refuses an opaque image declared as an empty picture",
    async (mode) => {
      const bytes = await sharp({
        create: {
          width: 1,
          height: 1,
          channels: 4,
          background: { r: 255, g: 0, b: 0, alpha: 1 },
        },
      })
        .png()
        .toBuffer();
      const opaque = (await upload(undefined, bytes)).json<StoredAsset>();
      const { source, catalog } = await registeredEditorFixture(opaque);
      const photo = source.document.elements.find((n) => n.type === "image");
      if (!photo) throw Error("photo");
      photo.source = "";
      fixture.draft.scene = compileStaticEditor(source, catalog);
      if (mode === "sceneOnly") delete fixture.draft.editorSource;
      expect((await createDraft()).statusCode).toBe(201);
      expect((await inspect()).json()).toMatchObject({
        status: "blocked",
        diagnostics: [
          {
            code: "editor_empty_image_invalid",
            path:
              mode === "editorSource"
                ? ["editorSource", "emptyImage"]
                : [
                    "scene",
                    "elements",
                    fixture.draft.scene.elements.findIndex(
                      (n) => n.id === photo.id,
                    ),
                    "appearance",
                    "emptyImage",
                  ],
          },
        ],
      });
      expect(
        (
          await app.inject({
            method: "POST",
            url: `${fixture.base}/drafts/${fixture.draft.id}/publish`,
            headers: headers(),
            payload: { expectedRevision: 1 },
          })
        ).statusCode,
      ).toBe(422);
    },
  );

  it("retains editable static source with actual registered fonts/photos through save, publish and reopen", async () => {
    const image = (await upload()).json<StoredAsset>();
    const regular = (await register()).json<StoredAsset>();
    const bold = (await register("suit-bold-v1")).json<StoredAsset>();
    if (
      image.kind !== "image" ||
      regular.kind !== "font" ||
      bold.kind !== "font"
    )
      throw new Error("stored editor assets required");
    const { draft, source } = staticEditorFixture();
    for (const node of source.document.elements)
      if (node.type === "image") node.source = image.descriptor.url;
    source.fonts = [
      {
        family: "suit",
        weight: 400,
        font: { id: regular.id, revision: regular.revision },
      },
      {
        family: "suit",
        weight: 700,
        font: { id: bold.id, revision: bold.revision },
      },
    ];
    const role = source.document.elements.find((n) => n.id === "job");
    if (!role) throw new Error("role fixture required");
    role.textFormatting = formatEditorTextRange(role.text, null, 0, 2, {
      font: { family: "suit", weight: 700 },
      color: "#ff0000",
      underline: true,
      highlight: "#ffe58a",
    });
    fixture.draft = {
      ...draft,
      workspaceId: fixture.workspaceId,
      scene: compileStaticEditor(source, {
        ...draft.scene,
        fonts: [regular.descriptor, bold.descriptor],
        assets: [image.descriptor],
      }),
      editorSource: source,
    };
    expect((await createDraft()).statusCode).toBe(201);
    const name = source.document.elements.find((n) => n.id === "name");
    if (!name) throw new Error("name fixture required");
    name.fontSize = 92;
    name.letterSpacing = 16;
    fixture.draft.scene = compileStaticEditor(source, fixture.draft.scene);
    const saved = await app.inject({
      method: "PUT",
      url: `${fixture.base}/drafts/${draft.id}`,
      headers: headers(),
      payload: { draft: fixture.draft, expectedRevision: 1 },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().draft.editorSource).toEqual(source);
    const key = randomUUID();
    const command = {
      method: "POST" as const,
      url: `${fixture.base}/drafts/${draft.id}/publish`,
      headers: headers(key),
      payload: { expectedRevision: 2 },
    };
    const posted = await app.inject(command);
    expect(posted.statusCode).toBe(201);
    const publication = posted.json().publication as GraphicPublication;
    expect(publication.definition.editorSource).toEqual(source);
    expect(publication.definition.base).toEqual(fixture.draft.scene);
    expect((await app.inject(command)).json()).toEqual(posted.json());
    const opened = await app.inject({
      method: "GET",
      url: `${fixture.base}/publications/${draft.graphicId}/revisions/1`,
      headers: { authorization: "Bearer fixture-viewer" },
    });
    expect(opened.statusCode).toBe(200);
    expect(opened.json().definition.editorSource).toEqual(source);
    const output = materializeGraphicUsage({
      schemaVersion: 1,
      publication,
      usage: {
        schemaVersion: 1,
        workspaceId: fixture.workspaceId,
        cuesheetId: "source-cue",
        id: "source-item",
        revision: 1,
        title: "송출 문구",
        parentId: null,
        instance: {
          id: "source-instance",
          revision: 1,
          definitionRef: { id: draft.graphicId, revision: 1 },
          variantId: null,
          overrides: {},
        },
        data: { revision: 1, values: { headline: "방송에 사용할 새 문구" } },
      },
      dataAssets: {
        schemaVersion: 1,
        workspaceId: fixture.workspaceId,
        assets: [],
        assetFamilies: [],
      },
      output: { width: 1920, height: 1080, imageQuality: "allow-upscale" },
      runtimeVersion: RUNTIME_VERSION,
      timeMs: 0,
    });
    const outputName = output.input.document.elements.find(
      (n) => n.id === "name",
    );
    if (outputName?.type !== "text")
      throw new Error("output name fixture required");
    expect(outputName.appearance?.text?.trackingPercent).toBe(16);
    const copyKey = randomUUID();
    const copyCommand = {
      method: "POST" as const,
      url: `${fixture.base}/publications/${draft.graphicId}/revisions/1/copies`,
      headers: headers(copyKey),
      payload: { title: "정적 원본 사본", scope: "workspace", programId: null },
    };
    const copied = await app.inject(copyCommand);
    expect(copied.statusCode).toBe(201);
    expect(copied.json().draft.editorSource).toEqual(source);
    expect(copied.json().draft.scene.id).not.toBe(fixture.draft.scene.id);
    expect((await app.inject(copyCommand)).json()).toEqual(copied.json());
    name.text = "게시 후 제작 수정";
    expect(
      opened
        .json()
        .definition.editorSource.document.elements.find(
          (n: { id: string }) => n.id === "name",
        ).text,
    ).toBe("김민서");
    const mismatch = structuredClone(saved.json().draft);
    mismatch.scene.elements[0].opacity = 0.25;
    const rejected = await app.inject({
      method: "PUT",
      url: `${fixture.base}/drafts/${draft.id}`,
      headers: headers(),
      payload: { expectedRevision: 2, draft: mismatch },
    });
    expect(rejected.statusCode).toBe(400);
  });
  it("saves and materializes item data photos from authorized assets without changing the publication or sibling", async () => {
    const image = (await upload()).json<StoredAsset>();
    if (image.kind !== "image") throw new Error("image fixture required");
    expect((await createDraft()).statusCode).toBe(201);
    const published = await app.inject({
      method: "POST",
      url: `${fixture.base}/drafts/${fixture.draft.id}/publish`,
      headers: headers(),
      payload: { expectedRevision: 1 },
    });
    expect(published.statusCode).toBe(201);
    const publication = published.json().publication as GraphicPublication;
    const cuesheetId = randomUUID();
    const created = await app.inject({
      method: "POST",
      url: `${fixture.base}/cuesheets`,
      headers: headers(),
      payload: { id: cuesheetId, title: "사진 데이터", airDate: null },
    });
    expect(created.statusCode).toBe(201);
    const id = randomUUID();
    const item: GraphicUsage = {
      schemaVersion: 1,
      workspaceId: fixture.workspaceId,
      cuesheetId,
      id,
      revision: 1,
      title: "사진 교체",
      parentId: null,
      instance: {
        id,
        revision: 1,
        definitionRef: {
          id: publication.definition.id,
          revision: publication.definition.revision,
        },
        variantId: null,
        overrides: {},
      },
      data: {
        revision: 1,
        values: {
          "photo-field": {
            type: "asset",
            asset: { id: image.id, revision: 1 },
          },
        },
      },
    };
    const sibling = structuredClone(item);
    sibling.id = randomUUID();
    sibling.instance.id = sibling.id;
    sibling.data.values = {};
    const save = (value: GraphicUsage, expectedRevision: number) =>
      app.inject({
        method: "PUT",
        url: `${fixture.base}/cuesheets/${cuesheetId}`,
        headers: headers(),
        payload: {
          expectedRevision,
          title: "사진 데이터",
          airDate: null,
          items: [value, sibling],
        },
      });
    expect((await save(item, 1)).statusCode).toBe(200);
    const reopened = await app.inject({
      method: "GET",
      url: `${fixture.base}/cuesheets/${cuesheetId}`,
      headers: headers(),
    });
    expect(reopened.json().items).toEqual([item, sibling]);
    const resolved = await app.inject({
      method: "POST",
      url: `${fixture.base}/assets/resolve`,
      headers: headers(),
      payload: { images: [{ id: image.id, revision: 1 }], fonts: [] },
    });
    expect(resolved.statusCode).toBe(200);
    const materialized = materializeGraphicUsage({
      schemaVersion: 1,
      publication,
      usage: reopened.json().items[0],
      dataAssets: {
        schemaVersion: 1,
        workspaceId: fixture.workspaceId,
        assets: resolved
          .json()
          .images.map((asset: StoredAsset) => asset.descriptor),
        assetFamilies: [],
      },
      output: {
        width: publication.definition.base.width,
        height: publication.definition.base.height,
        imageQuality: "strict",
      },
      runtimeVersion: RUNTIME_VERSION,
      timeMs: 0,
    });
    expect(materialized.input.document.assets).toContainEqual(image.descriptor);
    const storedPublication = await app.inject({
      method: "GET",
      url: `${fixture.base}/publications/${publication.definition.id}`,
      headers: headers(),
    });
    expect(storedPublication.json()).toEqual(publication);
    expect(
      publication.definition.base.assets.some((asset) => asset.id === image.id),
    ).toBe(false);

    const font = (await register()).json<StoredAsset>();
    const foreign = await seedWorkspace(pool);
    const foreignUpload = await app.inject({
      method: "POST",
      url: `${foreign.base}/assets/images?name=Foreign`,
      headers: { ...headers(), "content-type": "image/png" },
      payload: bytes,
    });
    expect(foreignUpload.statusCode).toBe(201);
    for (const ref of [
      { id: randomUUID(), revision: 1 },
      { id: image.id, revision: 2 },
      { id: font.id, revision: 1 },
      { id: foreignUpload.json().id, revision: 1 },
    ]) {
      const invalid = structuredClone(item);
      invalid.data.values["photo-field"] = { type: "asset", asset: ref };
      const rejected = await save(invalid, 2);
      expect(rejected.statusCode).toBe(422);
      expect(rejected.json().error.code).toBe("usage_invalid");
    }
    const missingFamily = structuredClone(item);
    missingFamily.data.values["photo-field"] = {
      type: "family",
      family: { id: "missing-family", revision: 1 },
    };
    expect((await save(missingFamily, 2)).statusCode).toBe(422);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities = array_remove(capabilities, 'asset.use') WHERE workspace_id = $1 AND actor_id = 'editor'",
      [fixture.workspaceId],
    );
    expect((await save(item, 2)).statusCode).toBe(403);
    const unchanged = await app.inject({
      method: "GET",
      url: `${fixture.base}/cuesheets/${cuesheetId}`,
      headers: headers(),
    });
    expect(unchanged.json()).toEqual(reopened.json());
  });

  it("does not expose an upload until durable writing and catalog commit finish", async () => {
    let entered = () => {};
    let release = () => {};
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const delayed: AssetFiles = {
      read: (...args) => files.read(...args),
      put: async (value) => {
        entered();
        await gate;
        return files.put(value);
      },
    };
    const server = createApi({
      pool,
      authenticate: fixtureAuthentication,
      assetFiles: delayed,
    });
    const pending = Promise.resolve(
      upload(undefined, bytes, "fixture-editor", server),
    );
    try {
      await started;
      const before = await app.inject({
        method: "GET",
        url: `${fixture.base}/assets`,
        headers: headers(),
      });
      expect(before.json().items).toEqual([]);
      expect(await assetCounts()).toEqual({
        assets: 0,
        operations: 0,
        audit: 0,
      });
      release();
      expect((await pending).statusCode).toBe(201);
      expect(await assetCounts()).toEqual({
        assets: 1,
        operations: 1,
        audit: 1,
      });
    } finally {
      release();
      await pending;
      await server.close();
    }
  });

  it("filters and paginates image/font records without changing their descriptors", async () => {
    const first = (await upload()).json<StoredAsset>();
    const second = (await upload()).json<StoredAsset>();
    const font = (await register()).json<StoredAsset>();
    const list = await app.inject({
      method: "GET",
      url: `${fixture.base}/assets?kind=image&limit=1`,
      headers: headers(),
    });
    expect(list.json().items).toHaveLength(1);
    expect(list.json().nextCursor).not.toBeNull();
    const next = await app.inject({
      method: "GET",
      url: `${fixture.base}/assets?kind=image&limit=1&after=${list.json().nextCursor}`,
      headers: headers(),
    });
    expect(next.json().nextCursor).toBeNull();
    expect([list.json().items[0].id, next.json().items[0].id].sort()).toEqual(
      [first.id, second.id].sort(),
    );
    const fonts = await app.inject({
      method: "GET",
      url: `${fixture.base}/assets?kind=font`,
      headers: headers(),
    });
    expect(fonts.json().items).toEqual([font]);
  });

  it("uploads complete images with server-derived size/hash and reads authenticated bytes", async () => {
    const response = await upload();
    expect(response.statusCode).toBe(201);
    const image = response.json<StoredAsset>();
    expect(image).toMatchObject({
      workspaceId: fixture.workspaceId,
      revision: 1,
      width: 1920,
      height: 1080,
      mimeType: "image/png",
    });
    expect(image.descriptor.url).not.toContain("token");
    const content = await app.inject({
      method: "GET",
      url: image.descriptor.url,
      headers: headers(undefined, "fixture-viewer"),
    });
    expect(content.statusCode).toBe(200);
    expect(sha256(content.rawPayload)).toBe(image.sha256);
    expect(content.headers).toMatchObject({
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    expect(await assetCounts()).toEqual({ assets: 1, operations: 1, audit: 1 });
  });

  it("reopens metadata and exact bytes after writer process exit", () => {
    const created = worker({
      method: "POST",
      url: `${fixture.base}/assets/images?name=ProcessPhoto`,
      key: randomUUID(),
      token: "fixture-editor",
      base64: bytes.toString("base64"),
      mimeType: "image/png",
    });
    expect(created.status).toBe(201);
    const reopened = worker({
      method: "GET",
      url: created.body.descriptor.url,
      token: "fixture-viewer",
    });
    expect(reopened.status).toBe(200);
    expect(reopened.body).toEqual({
      sha256: created.body.sha256,
      byteLength: created.body.byteLength,
    });
  });

  it("serializes identical retries and recovers a discarded response without duplicates", async () => {
    const key = randomUUID();
    const [first, retry] = await Promise.all([upload(key), upload(key)]);
    expect(first.statusCode).toBe(201);
    expect(retry.json()).toEqual(first.json());
    const receipt = await app.inject({
      method: "GET",
      url: `${fixture.base}/operations/asset.image.upload/${key}`,
      headers: headers(),
    });
    expect(receipt.json()).toMatchObject({
      status: "committed",
      result: first.json(),
    });
    expect(await assetCounts()).toEqual({ assets: 1, operations: 1, audit: 1 });
    const other = await readFile(
      new URL("../fixtures/assets/media-hd.png", import.meta.url),
    );
    expect((await upload(key, other)).json()).toEqual({
      error: { code: "idempotency_conflict" },
    });
  });

  it("assigns new references for replacements and leaves the preceding revision usable", async () => {
    const first = (await upload()).json<StoredAsset>();
    const second = (await upload()).json<StoredAsset>();
    expect(second.id).not.toBe(first.id);
    expect(
      (
        await app.inject({
          method: "GET",
          url: first.descriptor.url,
          headers: headers(),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "GET",
          url: first.descriptor.url.replace("/1/content", "/2/content"),
          headers: headers(),
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: first.descriptor.url,
          headers: headers(),
          payload: {},
        })
      ).statusCode,
    ).toBe(404);
  });

  it("enforces use/upload/font registration separately and rechecks revoked access", async () => {
    const key = randomUUID();
    const image = (await upload(key)).json<StoredAsset>();
    expect((await upload(undefined, bytes, "fixture-viewer")).statusCode).toBe(
      403,
    );
    expect(
      (await register("suit-regular-v1", undefined, "fixture-viewer"))
        .statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ method: "GET", url: image.descriptor.url }))
        .statusCode,
    ).toBe(401);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities = ARRAY['draft.read','draft.edit'] WHERE workspace_id = $1",
      [fixture.workspaceId],
    );
    expect(
      (
        await app.inject({
          method: "GET",
          url: image.descriptor.url,
          headers: headers(),
        })
      ).statusCode,
    ).toBe(403);
    expect((await upload(key)).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${fixture.base}/operations/asset.image.upload/${key}`,
          headers: headers(),
        })
      ).statusCode,
    ).toBe(403);
  });

  it("never resolves another workspace's known image/font refs or echoes its metadata", async () => {
    const image = (await upload()).json<StoredAsset>();
    const font = (await register()).json<StoredAsset>();
    fixture = await seedWorkspace(pool);
    for (const record of [image, font]) {
      const result = await app.inject({
        method: "GET",
        url: `${fixture.base}/assets/${record.id}/revisions/1`,
        headers: headers(),
      });
      expect(result.statusCode).toBe(404);
      expect(result.body).not.toContain(record.sha256);
    }
    const resolved = await app.inject({
      method: "POST",
      url: `${fixture.base}/assets/resolve`,
      headers: headers(),
      payload: { images: [{ id: image.id, revision: 1 }], fonts: [] },
    });
    expect(resolved.statusCode).toBe(404);
  });

  it("does not register invalid/truncated or excessive uploads", async () => {
    expect((await upload(undefined, Buffer.from("not a png"))).statusCode).toBe(
      415,
    );
    expect((await upload(undefined, bytes.subarray(0, 80))).statusCode).toBe(
      422,
    );
    expect(
      (await upload(undefined, Buffer.alloc(20 * 1024 * 1024 + 1))).statusCode,
    ).toBe(413);
    expect(await assetCounts()).toEqual({ assets: 0, operations: 0, audit: 0 });
  });

  it("never commits a catalog/receipt/history when durable file writing fails", async () => {
    const failing: AssetFiles = {
      put: async () => {
        throw new Error("private filesystem failure");
      },
      read: (...args) => files.read(...args),
    };
    const server = createApi({
      pool,
      authenticate: fixtureAuthentication,
      assetFiles: failing,
    });
    try {
      const response = await upload(undefined, bytes, "fixture-editor", server);
      expect(response.statusCode).toBe(503);
      expect(response.body).not.toContain("filesystem");
      expect(await assetCounts()).toEqual({
        assets: 0,
        operations: 0,
        audit: 0,
      });
    } finally {
      await server.close();
    }
  });

  it("rolls back catalog and receipt on audit failure; private orphan bytes are not exposed", async () => {
    const constraint = `fixture_asset_${randomUUID().replaceAll("-", "")}`;
    await pool.query(
      `ALTER TABLE v2_authoring.audit ADD CONSTRAINT ${constraint} CHECK (workspace_id <> '${fixture.workspaceId}')`,
    );
    const key = randomUUID();
    try {
      expect((await upload(key)).statusCode).toBe(503);
      expect(await assetCounts()).toEqual({
        assets: 0,
        operations: 0,
        audit: 0,
      });
      const list = await app.inject({
        method: "GET",
        url: `${fixture.base}/assets`,
        headers: headers(),
      });
      expect(list.json().items).toEqual([]);
    } finally {
      await pool.query(
        `ALTER TABLE v2_authoring.audit DROP CONSTRAINT ${constraint}`,
      );
    }
    expect((await upload(key)).statusCode).toBe(201);
    expect(await assetCounts()).toEqual({ assets: 1, operations: 1, audit: 1 });
  });

  it("rechecks permission between file preparation and catalog commit", async () => {
    const revoking: AssetFiles = {
      read: (...args) => files.read(...args),
      put: async (value) => {
        const digest = await files.put(value);
        await pool.query(
          "UPDATE v2_authoring.memberships SET capabilities = ARRAY['asset.use'] WHERE workspace_id = $1 AND actor_id = 'editor'",
          [fixture.workspaceId],
        );
        return digest;
      },
    };
    const server = createApi({
      pool,
      authenticate: fixtureAuthentication,
      assetFiles: revoking,
    });
    try {
      expect(
        (await upload(undefined, bytes, "fixture-editor", server)).statusCode,
      ).toBe(403);
      expect(await assetCounts()).toEqual({
        assets: 0,
        operations: 0,
        audit: 0,
      });
    } finally {
      await server.close();
    }
  });

  it("registers exact regular/bold fonts and exposes no server source paths", async () => {
    const list = await app.inject({
      method: "GET",
      url: `${fixture.base}/registered-fonts`,
      headers: headers(),
    });
    expect(list.json().items).toHaveLength(2);
    expect(
      list.json().items.map((item: { editorFace: unknown }) => item.editorFace),
    ).toEqual([
      { family: "suit", weight: 400 },
      { family: "suit", weight: 700 },
    ]);
    expect(list.body).not.toContain('"file"');
    const key = randomUUID();
    const regular = (
      await register("suit-regular-v1", key)
    ).json<StoredAsset>();
    const bold = (await register("suit-bold-v1")).json<StoredAsset>();
    expect(regular.descriptor).toMatchObject({ weight: 400, style: "normal" });
    expect(bold.descriptor).toMatchObject({ weight: 700 });
    expect(bold.sha256).not.toBe(regular.sha256);
    expect((await register("suit-regular-v1", key)).json()).toEqual(regular);
    expect((await register("suit-regular-v1")).statusCode).toBe(409);
    expect((await register("../../private-font")).statusCode).toBe(404);
    expect(
      (
        await app.inject({
          method: "GET",
          url: regular.descriptor.url,
          headers: headers(),
        })
      ).headers["content-type"],
    ).toBe("font/woff2");
  });

  it("saves asset refs, reopens without rewriting them and validates their exact descriptors", async () => {
    const image = (await upload()).json<StoredAsset>();
    const font = (await register()).json<StoredAsset>();
    setDraftCatalog(image, font);
    expect((await createDraft()).statusCode).toBe(201);
    expect((await inspect()).json()).toMatchObject({
      revision: 1,
      kind: "asset-integrity-only",
      status: "ready",
      diagnostics: [],
    });
    const reopened = await app.inject({
      method: "GET",
      url: `${fixture.base}/drafts/${fixture.draft.id}`,
      headers: headers(undefined, "fixture-viewer"),
    });
    expect(reopened.json().draft.scene.assets).toEqual([image.descriptor]);
    const resolved = await app.inject({
      method: "POST",
      url: `${fixture.base}/assets/resolve`,
      headers: headers(),
      payload: {
        images: [{ id: image.id, revision: 1 }],
        fonts: [{ id: font.id, revision: 1 }],
      },
    });
    expect(resolved.json()).toEqual({ images: [image], fonts: [font] });
  });

  it("preserves incomplete drafts but blocks forged URLs, missing assets and stale inspections", async () => {
    const image = (await upload()).json<StoredAsset>();
    const font = (await register()).json<StoredAsset>();
    setDraftCatalog(image, font);
    if (fixture.draft.scene.assets[0])
      fixture.draft.scene.assets[0].url =
        "https://external.invalid/untrusted.png";
    fixture.draft.scene.fonts[0] = {
      id: "missing-font",
      revision: 1,
      url: "/missing.woff2",
      weight: 400,
      style: "normal",
    };
    expect((await createDraft()).statusCode).toBe(201);
    const result = (await inspect()).json();
    expect(result.status).toBe("blocked");
    expect(
      result.diagnostics.map((item: { code: string }) => item.code),
    ).toEqual(["asset_descriptor_mismatch", "asset_not_available"]);
    const stale = await app.inject({
      method: "POST",
      url: `${fixture.base}/drafts/${fixture.draft.id}/assets/inspect`,
      headers: headers(),
      payload: { revision: 2 },
    });
    expect(stale.statusCode).toBe(409);
  });

  it("detects corrupted bytes on read/inspection rather than serving a misleading ready asset", async () => {
    const image = (await upload()).json<StoredAsset>();
    const font = (await register()).json<StoredAsset>();
    setDraftCatalog(image, font);
    await createDraft();
    const path = join(root, image.sha256);
    const original = await readFile(path);
    try {
      await writeFile(path, "damaged fixture");
      expect(
        (
          await app.inject({
            method: "GET",
            url: image.descriptor.url,
            headers: headers(),
          })
        ).json(),
      ).toEqual({ error: { code: "asset_unavailable" } });
      expect((await inspect()).json()).toMatchObject({
        status: "blocked",
        diagnostics: [
          { code: "asset_unavailable", path: ["scene", "assets", 0] },
        ],
      });
    } finally {
      await writeFile(path, original);
    }
  });
});
