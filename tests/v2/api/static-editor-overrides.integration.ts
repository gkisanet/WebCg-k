import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  compileStaticEditor,
  fieldVersions,
  findElement,
  type GraphicPublication,
  type GraphicUsage,
  graphicFieldEdit,
  materializeGraphicInstance,
  staticEditorFontFiles,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import type { StoredAsset } from "../../../apps/api/src/assets";
import { createPool, migrate } from "../../../apps/api/src/db";
import { RegisteredFonts } from "../../../apps/api/src/registered-fonts";
import type { CuesheetRecord } from "../../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../../apps/studio/src/services/usage";
import { staticEditorOverrideFixture } from "../fixtures/static-editor-overrides";
import { imageFixture } from "./asset-fixtures";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let root: string;
let app: ReturnType<typeof createApi>;
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let publication: GraphicPublication;
const fonts = staticEditorFontFiles.filter(
  ([family]) => family === "suit" || family === "gowun",
);
const cue = () => `${fixture.base}/cuesheets/editor-overrides`;
function request(
  method: "GET" | "POST" | "PUT",
  url: string,
  payload?: unknown,
  token = "fixture-editor",
  key = randomUUID(),
) {
  return app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}`, "idempotency-key": key },
    ...(payload ? { payload } : {}),
  });
}
const get = async () => (await request("GET", cue())).json<CuesheetRecord>();
function graphic(record: CuesheetRecord) {
  const item = record.items[1];
  if (!item || !("instance" in item)) throw Error("graphic required");
  return item;
}
function patch(base: CuesheetRecord, edit: (item: GraphicUsage) => void) {
  const original = graphic(base),
    item = structuredClone(original);
  edit(item);
  const fields = graphicFieldEdit(
    original,
    item,
    fieldVersions(base.cuesheet.fieldVersions, item.id, original.revision),
  );
  if (!fields) throw Error("field patch required");
  return {
    expectedStructureRevision: base.cuesheet.structureRevision ?? 1,
    changes: [{ expectedRevision: original.revision, item, fields }],
  };
}
beforeAll(async () => {
  await migrate(pool);
  root = await mkdtemp(join(tmpdir(), "webcg-editor-overrides-"));
  app = createApi({
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: new LocalAssetFiles(root),
    registeredFonts: new RegisteredFonts(
      fonts.map(([family, weight, name, sha256]) => ({
        key: `${family}-${weight}`,
        name,
        weight,
        style: "normal",
        license: "SIL OFL 1.1",
        source: "https://github.com/google/fonts",
        file: resolve(`apps/studio/public/fonts/${name}.woff2`),
        sha256,
      })),
    ),
  });
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  const assets: StoredAsset[] = [];
  for (const [family, weight] of fonts) {
    const response = await request("POST", `${fixture.base}/assets/fonts`, {
      registeredKey: `${family}-${weight}`,
    });
    expect(response.statusCode, response.body).toBe(201);
    assets.push(response.json<StoredAsset>());
  }
  const uploaded = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?name=Photo`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
      "content-type": "image/png",
    },
    payload: await imageFixture(),
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const photo = uploaded.json<StoredAsset>();
  if (photo.kind !== "image") throw Error("image required");
  const { draft, source } = staticEditorOverrideFixture();
  const reserved = draft.editorExposedProperties?.find(
    (p) => p.id === "name.rotation",
  );
  if (!reserved) throw Error("reserved fixture target");
  reserved.id = "constructor";
  source.fonts = assets.map((asset, i) => {
    const face = fonts[i];
    if (asset.kind !== "font" || !face) throw Error("font required");
    return {
      family: face[0],
      weight: face[1],
      font: { id: asset.id, revision: asset.revision },
    };
  });
  for (const node of source.document.elements)
    if (node.type === "image") node.source = photo.descriptor.url;
  draft.workspaceId = fixture.workspaceId;
  draft.scene = compileStaticEditor(source, {
    ...draft.scene,
    assets: [photo.descriptor],
    fonts: assets.flatMap((a) => (a.kind === "font" ? [a.descriptor] : [])),
  });
  expect(
    (await request("POST", `${fixture.base}/drafts`, { draft })).statusCode,
  ).toBe(201);
  const published = await request(
    "POST",
    `${fixture.base}/drafts/${draft.id}/publish`,
    { expectedRevision: 1 },
  );
  expect(published.statusCode, published.body).toBe(201);
  publication = published.json().publication;
  expect(publication.definition.editorExposedProperties).toEqual(
    draft.editorExposedProperties,
  );
  expect(
    (
      await request("POST", `${fixture.base}/cuesheets`, {
        id: "editor-overrides",
        title: "정적 보정",
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  const item = newUsage(
    "editor-overrides",
    fixture.workspaceId,
    publication,
    "item-1",
    "인물 소개",
  );
  const saved = await request("PUT", cue(), {
    expectedRevision: 1,
    title: "정적 보정",
    airDate: null,
    items: [
      newSection(
        "editor-overrides",
        fixture.workspaceId,
        "section-1",
        "첫 꼭지",
      ),
      item,
    ],
  });
  expect(saved.statusCode, saved.body).toBe(200);
});
afterAll(async () => {
  await app?.close();
  await pool.end();
  if (root) await rm(root, { recursive: true, force: true });
});

it("preserves published correction declarations in copies, merges independent text/style edits, and recovers one saved result", async () => {
  const copied = await request(
    "POST",
    `${fixture.base}/publications/${publication.definition.id}/revisions/1/copies`,
    { title: "보정 가능한 사본", scope: "workspace", programId: null },
  );
  expect(copied.statusCode, copied.body).toBe(201);
  expect(copied.json().draft.editorExposedProperties).toEqual(
    publication.definition.editorExposedProperties,
  );
  const frozen = structuredClone(publication),
    base = await get();
  const text = patch(base, (item) => {
    item.data.values.headline = "긴급 수정";
  });
  const style = patch(base, (item) => {
    item.instance.editorOverrides = {
      "name.fontFamily": "gowun",
      "name.letterSpacing": 18,
      "photo.imageAdjust": { brightness: -5, contrast: 15, saturation: -25 },
    };
  });
  const key = randomUUID();
  expect((await request("PUT", `${cue()}/items`, text)).statusCode).toBe(200);
  const saved = await request(
    "PUT",
    `${cue()}/items`,
    style,
    "fixture-other-editor",
    key,
  );
  expect(saved.statusCode, saved.body).toBe(200);
  const replay = await request(
    "PUT",
    `${cue()}/items`,
    style,
    "fixture-other-editor",
    key,
  );
  expect(replay.json()).toEqual(saved.json());
  const operation = await request(
    "GET",
    `${fixture.base}/operations/cuesheet.items.save/${key}`,
    undefined,
    "fixture-other-editor",
  );
  expect(operation.statusCode, operation.body).toBe(200);
  const reopened = await get(),
    item = graphic(reopened);
  expect(item.data.values.headline).toBe("긴급 수정");
  expect(item.instance.editorOverrides).toEqual(
    style.changes[0]?.item.instance.editorOverrides,
  );
  const { request: render } = staticEditorOverrideFixture();
  const resolved = materializeGraphicInstance({
    ...render,
    definition: publication.definition,
    instance: item.instance,
    data: item.data,
  });
  const name = findElement(resolved.input.document.elements, "name");
  expect(name).toMatchObject({
    font: publication.definition.editorSource?.fonts.find(
      (f) => f.family === "gowun" && f.weight === 700,
    )?.font,
    appearance: { text: { trackingPercent: 18 } },
  });
  const workflow = (await request("GET", `${cue()}/workflow`)).json();
  expect(workflow.sections[0]).toMatchObject({
    dataEditedBy: { id: "editor" },
    graphicEditedBy: { id: "other-editor" },
  });
  expect(publication).toEqual(frozen);
  const stored = await request(
    "GET",
    `${fixture.base}/publications/${publication.definition.id}/revisions/1`,
  );
  expect(stored.statusCode).toBe(200);
  expect(stored.json().definition).toEqual(frozen.definition);
});

it("rejects stale same-property edits and stale resets while keeping unrelated corrections", async () => {
  const base = await get();
  const size = patch(base, (i) => {
    i.instance.editorOverrides = { "name.fontSize": 72 };
  });
  const color = patch(base, (i) => {
    i.instance.editorOverrides = { "name.color": "#ff0000" };
  });
  const responses = await Promise.all([
    request("PUT", `${cue()}/items`, size),
    request("PUT", `${cue()}/items`, color, "fixture-other-editor"),
  ]);
  expect(responses.map((r) => r.statusCode)).toEqual([200, 200]);
  expect((await request("PUT", `${cue()}/items`, size)).statusCode).toBe(409);
  const saved = await get();
  expect(graphic(saved).instance.editorOverrides).toEqual({
    "name.fontSize": 72,
    "name.color": "#ff0000",
  });
  const reset = patch(saved, (i) => {
    delete i.instance.editorOverrides?.["name.fontSize"];
  });
  expect((await request("PUT", `${cue()}/items`, reset)).statusCode).toBe(200);
  expect((await request("PUT", `${cue()}/items`, reset)).statusCode).toBe(409);
  expect(graphic(await get()).instance.editorOverrides).toEqual({
    "name.color": "#ff0000",
  });
});

it("atomically rejects invalid merged text fit, undeclared properties, invalid values and forbidden writes", async () => {
  const base = await get();
  const size = patch(base, (i) => {
    i.instance.editorOverrides = { "name.fontSize": 72 };
  });
  const minimum = patch(base, (i) => {
    i.instance.editorOverrides = { "name.minFontSize": 80 };
  });
  expect(
    (await request("PUT", `${cue()}/items`, size, "fixture-viewer")).statusCode,
  ).toBe(403);
  expect((await request("PUT", `${cue()}/items`, size)).statusCode).toBe(200);
  const saved = await get();
  for (const body of [
    minimum,
    patch(saved, (i) => {
      i.instance.editorOverrides = { unknown: 1 };
    }),
    patch(saved, (i) => {
      i.instance.editorOverrides = { "name.opacity": 150 };
    }),
  ]) {
    const result = await request("PUT", `${cue()}/items`, body);
    expect(result.statusCode, result.body).toBe(422);
    expect(await get()).toEqual(saved);
  }
});

it("persists reserved public IDs and their field tokens without silently dropping a correction", async () => {
  const base = await get();
  const correction = patch(base, (item) => {
    item.instance.editorOverrides = JSON.parse('{"constructor":12}');
  });
  const saved = await request("PUT", `${cue()}/items`, correction);
  expect(saved.statusCode, saved.body).toBe(200);
  const reopened = await get();
  expect(
    Object.entries(graphic(reopened).instance.editorOverrides ?? {}),
  ).toEqual([["constructor", 12]]);
  expect(
    Object.entries(
      reopened.cuesheet.fieldVersions?.["item-1"]?.editorOverrides ?? {},
    ),
  ).toEqual([["constructor", graphic(reopened).revision]]);
  expect((await request("PUT", `${cue()}/items`, correction)).statusCode).toBe(
    409,
  );
  const { request: render } = staticEditorOverrideFixture();
  const output = materializeGraphicInstance({
    ...render,
    definition: publication.definition,
    instance: graphic(reopened).instance,
  });
  expect(findElement(output.input.document.elements, "name")).toMatchObject({
    rotationDeg: 12,
  });
  const rejected = await request(
    "PUT",
    `${cue()}/items`,
    patch(reopened, (item) => {
      item.instance.editorOverrides = JSON.parse('{"__proto__":12}');
    }),
  );
  expect(rejected.statusCode, rejected.body).toBe(400);
  expect(await get()).toEqual(reopened);
});
