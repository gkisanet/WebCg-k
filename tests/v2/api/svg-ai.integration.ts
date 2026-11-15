import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  aiApiSchemas,
  broadcastAiModels,
  compileStaticEditor,
  normalizeSvg,
  type StaticEditorSource,
  type SvgAiRequest,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { AiSettingsService } from "../../../apps/api/src/ai-settings";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { createGraphicDocument } from "../../../apps/studio/src/features/graphic-editor/graphic-document";
import {
  svgElement,
  svgLayout,
} from "../../../apps/studio/src/features/graphic-editor/graphic-svg";
import { createGrid } from "../../../apps/studio/src/features/grid/grid-model";
import { checkAiWire, writeAiWireCoverage } from "../fixtures/ai-wire-contract";
import { emptyAuthoringDraft } from "../fixtures/authoring";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let app: ReturnType<typeof createApi>;
let invalid = false;
const env = { OPENROUTER_API_KEY: "fixture-svg-key-only-12345" };
const fetcher = vi.fn<typeof fetch>(async (url, options) => {
  if (String(url).endsWith("/models"))
    return Response.json({
      data: broadcastAiModels.map((m) => ({
        id: m.model,
        pricing: {
          prompt: String(m.maxPrice.prompt / 1000000),
          completion: String(m.maxPrice.completion / 1000000),
        },
      })),
    });
  const body = JSON.parse(String(options?.body));
  const input = JSON.parse(body.messages[1].content);
  const svg = invalid
    ? '<svg viewBox="0 0 1920 238"><script>alert(1)</script></svg>'
    : `<svg viewBox="0 0 ${input.target.width} ${input.target.height}"><rect width="${input.target.width}" height="${input.target.height}" fill="#102b39"/></svg>`;
  return Response.json({
    choices: [
      {
        finish_reason: "stop",
        message: { content: JSON.stringify({ svg, reply: "검증용 SVG" }) },
      },
    ],
    usage: { prompt_tokens: 12, completion_tokens: 22, cost: 0 },
  });
});
const calls = () =>
  fetcher.mock.calls.filter(([url]) =>
    String(url).endsWith("/chat/completions"),
  ).length;
const call = async (path: string, body?: object, token = "fixture-editor") => {
  const response = await app.inject({
    method: body === undefined ? "GET" : "POST",
    url: fixture.base + path,
    headers: { authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { payload: body }),
  });
  if (path.startsWith("/ai/"))
    checkAiWire(
      body === undefined ? "GET" : "POST",
      fixture.base + path,
      response,
    );
  return response;
};
function input(): SvgAiRequest {
  const grid = createGrid("lower");
  return {
    requestId: randomUUID(),
    modelId: "glm-openrouter",
    graphicId: "draft",
    baseRevision: randomUUID(),
    request: "하단 자막 배경",
    layout: svgLayout(grid, grid, { id: "grid", title: "하단 자막" }, [
      "caption",
    ]),
    background: "transparent",
    color: "#102b39",
    padding: 4,
    currentSvg: null,
  };
}
async function configure() {
  await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id='editor' WHERE id=$1",
    [fixture.workspaceId],
  );
  const settings = (await call("/ai/settings")).json().settings;
  const response = await call("/ai/settings", {
    revision: settings.revision,
    command: {
      type: "save-assignment",
      value: {
        ...settings.assignments.find((a: { id: string }) => a.id === "svg"),
        enabled: true,
        modelId: "glm-openrouter",
        allowedModelIds: ["glm-openrouter"],
        maxOutputTokens: 12000,
      },
    },
  });
  expect(response.statusCode, response.body).toBe(200);
}
beforeAll(async () => {
  await migrate(pool);
  app = createApi({
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: new LocalAssetFiles(
      await mkdtemp(join(tmpdir(), "webcg-svg-api-")),
    ),
    aiSettings: new AiSettingsService(pool, env, randomBytes(32), fetcher),
  });
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  invalid = false;
  fetcher.mockClear();
});
afterAll(async () => {
  writeAiWireCoverage("svg-ai");
  await app?.close();
  await pool.end();
});

it("requires capabilities and an explicitly enabled SVG assignment", async () => {
  expect(
    (await call("/ai/svg/config", undefined, "fixture-viewer")).statusCode,
  ).toBe(403);
  expect(
    (await app.inject({ url: `${fixture.base}/ai/svg/config` })).statusCode,
  ).toBe(401);
  expect((await call("/ai/svg/config")).json()).toMatchObject({
    enabled: false,
  });
  expect((await call("/ai/svg/generate", input())).statusCode).toBe(503);
  expect(calls()).toBe(0);
  await configure();
  expect(
    aiApiSchemas.Config.parse((await call("/ai/svg/config")).json()),
  ).toMatchObject({ enabled: true, defaultModelId: "glm-openrouter" });
});
it("generates checked candidates, journals usage, and recovers without duplicate provider calls", async () => {
  await configure();
  const body = input(),
    first = await call("/ai/svg/generate", body);
  expect(first.statusCode, first.body).toBe(200);
  const result = aiApiSchemas.SvgResponse.parse(first.json());
  expect(result).toMatchObject({
    requestId: body.requestId,
    baseRevision: body.baseRevision,
    usage: { inputTokens: 12, outputTokens: 22, costUsd: 0 },
  });
  expect(normalizeSvg(result.svg, { width: 1920, height: 238 }).svg).toBe(
    result.svg,
  );
  expect((await call("/ai/svg/generate", body)).json()).toEqual(result);
  expect(calls()).toBe(1);
  expect((await call(`/ai/svg/executions/${body.requestId}`)).json()).toEqual({
    status: "success",
    result,
  });
  expect(
    (
      await call(
        `/ai/svg/executions/${body.requestId}`,
        undefined,
        "fixture-other-editor",
      )
    ).json(),
  ).toEqual({ status: "unknown", result: null });
  expect(
    (await call("/ai/svg/generate", { ...body, request: "다른 요청" }))
      .statusCode,
  ).toBe(409);
  expect(calls()).toBe(1);
  const sent = JSON.parse(
    String(
      fetcher.mock.calls.find(([url]) =>
        String(url).endsWith("/chat/completions"),
      )?.[1]?.body,
    ),
  );
  expect(sent.max_tokens).toBe(12000);
  expect(JSON.stringify(sent.messages)).not.toContain(env.OPENROUTER_API_KEY);
});
it("rejects invalid regions before calling and invalid SVG after calling, preserving the failure receipt", async () => {
  await configure();
  const body = input();
  expect(
    (
      await call("/ai/svg/generate", {
        ...body,
        layout: { ...body.layout, selectedIds: ["missing"] },
      })
    ).statusCode,
  ).toBe(400);
  expect(calls()).toBe(0);
  invalid = true;
  expect((await call("/ai/svg/generate", body)).statusCode).toBe(502);
  expect((await call(`/ai/svg/executions/${body.requestId}`)).json()).toEqual({
    status: "error",
    result: null,
  });
  expect((await call("/ai/svg/generate", body)).statusCode).toBe(409);
  expect(calls()).toBe(1);
});
it("registers an immutable PNG output with its exact SVG original and repeats safely", async () => {
  const svg = normalizeSvg(
    '<svg viewBox="0 0 200 100"><rect width="200" height="100" fill="#82dfca"/></svg>',
  ).svg;
  const key = randomUUID();
  const upload = (data = svg, token = "fixture-editor") =>
    app.inject({
      method: "POST",
      url: `${fixture.base}/assets/images?name=SVG&scope=workspace&fileName=graphic.svg`,
      headers: {
        authorization: `Bearer ${token}`,
        "idempotency-key": key,
        "content-type": "image/svg+xml",
      },
      payload: data,
    });
  expect((await upload(svg, "fixture-viewer")).statusCode).toBe(403);
  const response = await upload();
  expect(response.statusCode, response.body).toBe(201);
  const asset = response.json();
  expect(asset).toMatchObject({
    mimeType: "image/png",
    width: 400,
    height: 200,
    original: {
      mimeType: "image/svg+xml",
      width: 200,
      height: 100,
      fileName: "graphic.svg",
    },
  });
  expect((await upload()).json().id).toBe(asset.id);
  const original = await app.inject({
    url: asset.original.url,
    headers: { authorization: "Bearer fixture-editor" },
  });
  expect(original.statusCode, original.body).toBe(200);
  expect(original.headers["content-type"]).toContain("image/svg+xml");
  expect(original.body).toBe(svg);
  expect((await upload(svg.replace("#82dfca", "#000000"))).statusCode).toBe(
    409,
  );
  const derivative = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/${asset.id}/revisions/1/derivatives`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
    },
    payload: {
      sourceRegion: { x: 0, y: 0, width: 1, height: 1 },
      pixels: { width: 800, height: 400 },
    },
  });
  expect(derivative.statusCode, derivative.body).toBe(201);
  expect(derivative.json().pixels).toEqual({ width: 800, height: 400 });
});
it("never registers unvalidated SVG bytes", async () => {
  const response = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?name=Unsafe`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
      "content-type": "image/svg+xml",
    },
    payload:
      '<svg viewBox="0 0 100 100"><image href="https://example.com/a"/></svg>',
  });
  expect(response.statusCode).toBe(422);
  expect(
    (
      await pool.query(
        "SELECT id FROM v2_authoring.assets WHERE workspace_id=$1",
        [fixture.workspaceId],
      )
    ).rows,
  ).toHaveLength(0);
});

it("saves and publishes the matching vector source, and blocks a changed source using the old output", async () => {
  const sourceSvg = normalizeSvg(
    '<svg viewBox="0 0 1920 238"><rect width="1920" height="238" fill="#82dfca"/></svg>',
  );
  const grid = createGrid("lower");
  const vector = {
    kind: "svg" as const,
    version: 1 as const,
    ...sourceSvg,
    layout: svgLayout(grid, grid, { id: "lower", title: "하단" }, ["caption"]),
    prompt: "배경",
    model: "fixture",
  };
  const uploaded = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?name=SVG&scope=workspace`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
      "content-type": "image/svg+xml",
    },
    payload: vector.svg,
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const asset = uploaded.json();
  const makeDraft = (mismatch = false) => {
    const draft = emptyAuthoringDraft(fixture.workspaceId, "SVG 원본");
    const node = svgElement(
      mismatch
        ? {
            ...vector,
            svg: normalizeSvg(vector.svg.replace("#82dfca", "#000000")).svg,
          }
        : vector,
      asset.descriptor.url,
    );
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
  const good = makeDraft();
  const create = (draft: ReturnType<typeof makeDraft>) =>
    app.inject({
      method: "POST",
      url: `${fixture.base}/drafts`,
      headers: {
        authorization: "Bearer fixture-editor",
        "idempotency-key": randomUUID(),
      },
      payload: { draft },
    });
  const created = await create(good);
  expect(created.statusCode, created.body).toBe(201);
  expect(
    (await call(`/drafts/${good.id}`)).json().draft.editorSource.document
      .elements[0].vector,
  ).toEqual(vector);
  const publish = (id: string) =>
    app.inject({
      method: "POST",
      url: `${fixture.base}/drafts/${id}/publish`,
      headers: {
        authorization: "Bearer fixture-editor",
        "idempotency-key": randomUUID(),
      },
      payload: { expectedRevision: 1 },
    });
  const published = await publish(good.id);
  expect(published.statusCode, published.body).toBe(201);
  expect(
    published.json().publication.definition.editorSource.document.elements[0]
      .vector,
  ).toEqual(vector);
  const bad = makeDraft(true);
  expect((await create(bad)).statusCode).toBe(201);
  const inspected = await app.inject({
    method: "POST",
    url: `${fixture.base}/drafts/${bad.id}/assets/inspect`,
    headers: { authorization: "Bearer fixture-editor" },
    payload: { revision: 1 },
  });
  expect(inspected.json()).toMatchObject({
    status: "blocked",
    diagnostics: [{ code: "editor_vector_source_mismatch" }],
  });
  expect((await publish(bad.id)).statusCode).toBe(422);
});
