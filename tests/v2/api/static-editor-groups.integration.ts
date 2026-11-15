import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canonicalJson,
  compileStaticEditor,
  findElement,
  type GraphicDraft,
  type GraphicPublication,
  materializeGraphicInstance,
  parseGraphicDraft,
  RUNTIME_VERSION,
  staticEditorNodeLocked,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import { sceneGeometry } from "@webcg/scene";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import type { StoredAsset } from "../../../apps/api/src/assets";
import { createPool, migrate } from "../../../apps/api/src/db";
import { newGraphicElement } from "../../../apps/studio/src/features/graphic-editor/graphic-document";
import {
  graphicGroupFrame,
  groupGraphicSelection,
  patchGraphicGroup,
} from "../../../apps/studio/src/features/graphic-editor/graphic-groups";
import {
  createGraphicFlow,
  rightFade,
} from "../../../apps/studio/src/features/graphic-editor/graphic-production";
import type { CuesheetRecord } from "../../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../../apps/studio/src/services/usage";
import { staticEditorFixture } from "../fixtures/static-editor";
import { approvedFonts, imageFixture } from "./asset-fixtures";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let app: ReturnType<typeof createApi>;
let root: string;
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let draft: GraphicDraft;
function present<T>(value: T | null | undefined): T {
  if (value == null) throw Error("fixture required");
  return value;
}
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
beforeAll(async () => {
  await migrate(pool);
  root = await mkdtemp(join(tmpdir(), "webcg-static-groups-"));
  app = createApi({
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: new LocalAssetFiles(root),
    registeredFonts: approvedFonts,
  });
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  const fonts: StoredAsset[] = [];
  for (const registeredKey of ["suit-regular-v1", "suit-bold-v1"]) {
    const response = await request("POST", `${fixture.base}/assets/fonts`, {
      registeredKey,
    });
    expect(response.statusCode, response.body).toBe(201);
    fonts.push(response.json<StoredAsset>());
  }
  const photoResponse = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?name=Photo`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
      "content-type": "image/png",
    },
    payload: await imageFixture(),
  });
  expect(photoResponse.statusCode, photoResponse.body).toBe(201);
  const photo = photoResponse.json<StoredAsset>();
  if (photo.kind !== "image") throw Error("photo required");
  const input = staticEditorFixture();
  const base = input.source;
  base.fonts = fonts.map((asset) => {
    if (
      asset.kind !== "font" ||
      (asset.descriptor.weight !== 400 && asset.descriptor.weight !== 700)
    )
      throw Error("font required");
    return {
      family: "suit",
      weight: asset.descriptor.weight,
      font: { id: asset.id, revision: asset.revision },
    };
  });
  for (const node of base.document.elements)
    if (node.type === "image") node.source = photo.descriptor.url;
  const ids = base.document.elements
    .filter((n) => n.type === "text" && !n.locked)
    .map((n) => n.id);
  expect(ids.length).toBeGreaterThanOrEqual(2);
  const grouped = groupGraphicSelection(base.document, [
    present(base.document.groups[0]).id,
    present(base.document.elements.find((n) => n.type === "image")).id,
  ]);
  expect(grouped.groups.length).toBe(base.document.groups.length + 1);
  const group = present(grouped.groups.at(-1));
  const frame = graphicGroupFrame(grouped, group.id);
  const changed = patchGraphicGroup(grouped, group.id, {
    name: "긴급 인물 묶음",
    frame: {
      x: frame.x + 60,
      y: frame.y + 20,
      width: frame.width * 1.2,
      height: frame.height * 1.2,
      rotation: 22,
      opacity: 72,
      origin: { x: 0.25, y: 0.75 },
    },
  });
  expect(changed).not.toBe(grouped);
  const source = staticEditorSourceSchema.parse({ ...base, document: changed });
  const target = present(source.document.elements.find((n) => n.id === ids[0]));
  target.exposed = ["fontSize"];
  draft = parseGraphicDraft({
    ...input.draft,
    workspaceId: fixture.workspaceId,
    editorSource: source,
    scene: compileStaticEditor(source, {
      ...input.draft.scene,
      assets: [photo.descriptor],
      fonts: fonts.flatMap((a) => (a.kind === "font" ? [a.descriptor] : [])),
    }),
    elementMetadata: source.document.elements.map((n) => ({
      nodeId: n.id,
      label: n.name || n.id,
      locked: staticEditorNodeLocked(source.document, n),
    })),
    editorExposedProperties: [
      { id: "name-size", nodeId: target.id, property: "fontSize" },
    ],
  });
});
afterAll(async () => {
  await app?.close();
  await pool.end();
  if (root) await rm(root, { recursive: true, force: true });
});

it("persists broadcast assists and editor-only references through save, publication and reopen", async () => {
  const source = present(draft.editorSource),
    seed = present(source.document.elements.find((n) => n.type === "text"));
  const text = {
    ...seed,
    type: "text" as const,
    groupId: undefined,
    parentTransform: undefined,
    rotation: 0,
    locked: false,
    hidden: false,
    textFormatting: null,
    fill: null,
    stroke: null,
    shadow: null,
    fontSize: 60,
    minFontSize: 20,
    textFit: "none" as const,
  };
  source.document = {
    width: 1920,
    height: 1080,
    groups: [],
    fields: [
      { id: "name", label: "이름", type: "text" },
      { id: "role", label: "소속", type: "text" },
    ],
    elements: [
      { ...text, id: "name", fieldId: "name", x: 100, y: 200, text: "김좌현" },
      {
        ...text,
        id: "role",
        fieldId: "role",
        x: 800,
        y: 200,
        fontSize: 38,
        text: "한국수자원공사",
      },
    ],
  };
  source.document = createGraphicFlow(source.document, [
    "name",
    "role",
  ]).document;
  source.document.elements.push(
    {
      ...text,
      id: "title",
      fieldId: undefined,
      x: 100,
      y: 500,
      text: "높이를 유지하는 제목",
      textFit: "scale-x",
      width: 500,
    },
    {
      ...newGraphicElement("rect"),
      id: "fade",
      x: 100,
      y: 700,
      width: 1000,
      height: 100,
      fill: rightFade("#ffffff", 240),
    },
  );
  source.document.authoring = {
    guideId: "news-grid",
    reference: {
      name: "reference-only.png",
      source: "/api/v2/reference-only",
      opacity: 45,
      visible: true,
    },
    trials: [{ id: "short", name: "짧은 이름", values: { name: "김좌현" } }],
  };
  draft = {
    ...draft,
    editorSource: source,
    scene: compileStaticEditor(source, draft.scene),
    form:
      source.document.fields?.map((f) => ({
        fieldId: f.id,
        help: "",
        semanticId: null,
      })) ?? [],
    editorExposedProperties: [],
    exposedProperties: [],
    elementMetadata: source.document.elements.map((n) => ({
      nodeId: n.id,
      label: n.name,
      locked: false,
    })),
  };
  draft = parseGraphicDraft(draft);
  expect(draft.scene.schemaVersion).toBe(10);
  const created = await request("POST", `${fixture.base}/drafts`, {
    draft,
    access: { scope: "workspace" },
  });
  expect(created.statusCode, created.body).toBe(201);
  const opened = await request("GET", `${fixture.base}/drafts/${draft.id}`);
  expect(opened.json().draft.editorSource.document.authoring).toEqual(
    source.document.authoring,
  );
  const saved = opened.json().draft as GraphicDraft;
  present(saved.editorSource).document.authoring?.trials?.push({
    id: "long",
    name: "긴 이름",
    values: { name: "대청호 환경 담당 취재팀" },
  });
  const denied = await request(
    "PUT",
    `${fixture.base}/drafts/${draft.id}`,
    { expectedRevision: 1, draft: saved },
    "fixture-viewer",
  );
  expect(denied.statusCode).toBe(403);
  const result = await request("PUT", `${fixture.base}/drafts/${draft.id}`, {
    expectedRevision: 1,
    draft: saved,
  });
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json().draft.revision).toBe(2);
  const published = await request(
    "POST",
    `${fixture.base}/drafts/${draft.id}/publish`,
    { expectedRevision: 2 },
  );
  expect(published.statusCode, published.body).toBe(201);
  const publication = published.json().publication as GraphicPublication;
  expect(
    publication.definition.editorSource?.document.authoring?.trials,
  ).toHaveLength(2);
  expect(publication.definition.base.schemaVersion).toBe(10);
  expect(JSON.stringify(publication.definition.base)).not.toContain(
    "reference-only",
  );
  const pub = await request(
    "GET",
    `${fixture.base}/publications/${publication.definition.id}/revisions/1`,
  );
  expect(pub.statusCode, pub.body).toBe(200);
  expect(
    pub.json().definition.editorSource.document.authoring.trials,
  ).toHaveLength(2);
});

it("saves actual editor group source, publishes nested output and reopens an unchanged copy", async () => {
  const frozen = canonicalJson(draft);
  const created = await request("POST", `${fixture.base}/drafts`, { draft });
  expect(created.statusCode, created.body).toBe(201);
  const reopened = await request("GET", `${fixture.base}/drafts/${draft.id}`);
  expect(reopened.statusCode, reopened.body).toBe(200);
  expect(reopened.json().draft).toEqual(draft);
  expect(draft.scene.schemaVersion).toBe(7);
  const group = present(draft.editorSource?.document.groups.at(-1));
  const projected = findElement(draft.scene.elements, group.id);
  expect(projected).toMatchObject({ type: "group", opacity: 0.72 });
  const published = await request(
    "POST",
    `${fixture.base}/drafts/${draft.id}/publish`,
    { expectedRevision: 1 },
  );
  expect(published.statusCode, published.body).toBe(201);
  const publication = published.json().publication as GraphicPublication;
  expect(publication.definition.editorSource).toEqual(draft.editorSource);
  expect(publication.definition.base).toEqual(draft.scene);
  const copied = await request(
    "POST",
    `${fixture.base}/publications/${publication.definition.id}/revisions/1/copies`,
    { title: "중첩 그룹 사본", scope: "workspace", programId: null },
  );
  expect(copied.statusCode, copied.body).toBe(201);
  const copy = copied.json().draft as GraphicDraft;
  expect(copy.editorSource).toEqual(draft.editorSource);
  expect(copy.editorExposedProperties).toEqual(draft.editorExposedProperties);
  expect(copy.scene.elements).toEqual(draft.scene.elements);
  const copyOpened = await request("GET", `${fixture.base}/drafts/${copy.id}`);
  expect(copyOpened.statusCode, copyOpened.body).toBe(200);
  expect(copyOpened.json().draft).toEqual(copy);
  expect(sceneGeometry(copy.scene).map((n) => n.world)).toEqual(
    sceneGeometry(draft.scene).map((n) => n.world),
  );
  expect(canonicalJson(draft)).toBe(frozen);
});

it("freezes inherited locks in published metadata and rejects a cuesheet override through the parent lock", async () => {
  const source = present(draft.editorSource);
  const parent = present(source.document.groups[0]);
  parent.locked = true;
  draft.scene = compileStaticEditor(source, draft.scene);
  draft.elementMetadata = source.document.elements.map((n) => ({
    nodeId: n.id,
    label: n.name || n.id,
    locked: staticEditorNodeLocked(source.document, n),
  }));
  expect(draft.elementMetadata.filter((n) => n.locked).length).toBeGreaterThan(
    1,
  );
  const created = await request("POST", `${fixture.base}/drafts`, { draft });
  expect(created.statusCode, created.body).toBe(201);
  const published = await request(
    "POST",
    `${fixture.base}/drafts/${draft.id}/publish`,
    { expectedRevision: 1 },
  );
  expect(published.statusCode, published.body).toBe(201);
  const publication = published.json().publication as GraphicPublication;
  expect(publication.elementMetadata).toEqual(draft.elementMetadata);
  const cueId = "locked-group";
  const cue = `${fixture.base}/cuesheets/${cueId}`;
  const usage = newUsage(
    cueId,
    fixture.workspaceId,
    publication,
    "item-1",
    "잠금 그룹",
  );
  const baseline = materializeGraphicInstance({
    definition: publication.definition,
    instance: usage.instance,
    data: usage.data,
    output: { width: 1920, height: 1080, imageQuality: "allow-upscale" },
    timeMs: 0,
    runtimeVersion: RUNTIME_VERSION,
  });
  expect(baseline.input.document.schemaVersion).toBe(7);
  expect(
    (
      await request("POST", `${fixture.base}/cuesheets`, {
        id: cueId,
        title: "그룹 잠금",
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  const saved = await request("PUT", cue, {
    expectedRevision: 1,
    title: "그룹 잠금",
    airDate: null,
    items: [newSection(cueId, fixture.workspaceId, "section-1", "꼭지"), usage],
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const record = (await request("GET", cue)).json<CuesheetRecord>();
  const changed = structuredClone(usage);
  changed.instance.editorOverrides = { "name-size": 72 };
  const rejected = await request("PUT", cue, {
    expectedRevision: record.cuesheet.revision,
    title: "그룹 잠금",
    airDate: null,
    items: [record.items[0], changed],
  });
  expect(rejected.statusCode, rejected.body).toBe(422);
  expect(rejected.json()).toEqual({ error: { code: "usage_invalid" } });
  expect(() =>
    materializeGraphicInstance({
      definition: publication.definition,
      instance: changed.instance,
      data: changed.data,
      output: { width: 1920, height: 1080, imageQuality: "allow-upscale" },
      timeMs: 0,
      runtimeVersion: RUNTIME_VERSION,
    }),
  ).toThrow(/editor_override_locked/);
  const reopened = (await request("GET", cue)).json<CuesheetRecord>();
  expect(reopened).toEqual(record);
  const malformed = {
    ...draft,
    id: "missing-lock-metadata",
    elementMetadata: draft.elementMetadata.map((n) => ({
      ...n,
      locked: false,
    })),
  };
  const invalid = await request("POST", `${fixture.base}/drafts`, {
    draft: malformed,
  });
  expect(invalid.statusCode, invalid.body).toBe(400);
  expect(invalid.json()).toEqual({ error: { code: "invalid_request" } });
  expect(() => parseGraphicDraft(malformed)).toThrow(/잠금/);
});
