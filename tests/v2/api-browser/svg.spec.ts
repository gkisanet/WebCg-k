import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  compileStaticEditor,
  normalizeSvg,
  type RenderInput,
  RUNTIME_VERSION,
  type StaticEditorSource,
  svgDataUrl,
} from "@webcg/contracts";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  createGraphicDocument,
  newGraphicElement,
} from "../../../apps/studio/src/features/graphic-editor/graphic-document";
import {
  svgElement,
  svgLayout,
} from "../../../apps/studio/src/features/graphic-editor/graphic-svg";
import { createGrid } from "../../../apps/studio/src/features/grid/grid-model";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "../api/fixture-db";
import { emptyAuthoringDraft } from "../fixtures/authoring";
import type {} from "./main";

const pool = createPool(fixtureDatabaseUrl());
let app: ReturnType<typeof createApi>, origin: string;
test.beforeAll(async () => {
  await migrate(pool);
  app = createApi({
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: new LocalAssetFiles(
      await mkdtemp(join(tmpdir(), "webcg-svg-render-")),
    ),
  });
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
});

test("an imported SVG retains its checked source and matches in independent HD/UHD runtimes", async ({
  page,
}) => {
  const workspace = await seedWorkspace(pool);
  const raw =
    '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 160 90"><rect x="10" y="10" width="140" height="70" style="fill:rgb(130,223,202)"/></svg>\n';
  const uploaded = await app.inject({
    method: "POST",
    url: `${workspace.base}/assets/images?name=Imported%20SVG&scope=workspace&fileName=imported.svg`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
      "content-type": "image/svg+xml",
    },
    payload: raw,
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const asset = uploaded.json();
  const node = {
    ...newGraphicElement("image"),
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
    fit: "contain" as const,
    source: asset.descriptor.url,
    vector: { ...asset.vector, origin: "asset" as const },
  };
  const draft = emptyAuthoringDraft(workspace.workspaceId, "임포트 SVG 출력");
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
  const created = await app.inject({
    method: "POST",
    url: `${workspace.base}/drafts`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
    },
    payload: { draft },
  });
  expect(created.statusCode, created.body).toBe(201);
  const reopened = await app.inject({
    url: `${workspace.base}/drafts/${draft.id}`,
    headers: { authorization: "Bearer fixture-editor" },
  });
  expect(
    reopened.json().draft.editorSource.document.elements[0].vector.origin,
  ).toBe("asset");
  await page.route("**/api/v2/**", async (route) => {
    expect(route.request().headers().authorization).toBe(
      "Bearer fixture-editor",
    );
    const url = new URL(route.request().url());
    const response = await route.fetch({
      url: `${origin}${url.pathname}${url.search}`,
      maxRedirects: 0,
    });
    await route.fulfill({ response });
  });
  await page.goto("/");
  await page.waitForFunction(() => !!window.assetHarness);
  for (const width of [1920, 3840]) {
    const input: RenderInput = {
      document: reopened.json().draft.scene,
      data: { revision: 1, values: {} },
      output: { width, height: (width * 9) / 16, imageQuality: "strict" },
      runtimeVersion: RUNTIME_VERSION,
      timeMs: 0,
    };
    const states = await page.evaluate(
      ({ input, workspaceId }) => window.assetHarness.open(input, workspaceId),
      { input, workspaceId: workspace.workspaceId },
    );
    expect(states.map((state) => state.status)).toEqual(["ready", "ready"]);
    const pixels = await page.evaluate(() =>
      ["first", "second"].map((id) => {
        const canvas = document.getElementById(id) as HTMLCanvasElement;
        const context = canvas.getContext("2d");
        if (!context) throw Error("canvas");
        return {
          inside: [...context.getImageData(320, 180, 1, 1).data],
          outside: [...context.getImageData(1, 1, 1, 1).data],
        };
      }),
    );
    expect(pixels).toEqual(
      Array.from({ length: 2 }, () => ({
        inside: [130, 223, 202, 255],
        outside: [0, 0, 0, 0],
      })),
    );
    const captures = await page.evaluate(() => window.assetHarness.captures());
    expect(captures[0]).toBeTruthy();
    expect(captures[0]).toBe(captures[1]);
  }
});
test.afterAll(async () => {
  await app?.close();
  await pool.end();
});

test("root and nested viewport clips preserve pixels in Chromium previews and prepared PNGs", async ({
  page,
}) => {
  const workspace = await seedWorkspace(pool);
  const cases = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 60 40" clip-path="url(#crop)"><defs><clipPath id="crop"><rect x="10" y="5" width="20" height="20"/></clipPath></defs><rect width="60" height="40" fill="#1469ac"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><defs><clipPath id="crop"><rect x="5" y="5" width="10" height="10"/></clipPath></defs><svg x="10" y="10" width="40" height="40" viewBox="0 0 10 10" clip-path="url(#crop)"><rect width="10" height="10" fill="red"/></svg></svg>',
  ];
  await page.goto("/");
  for (const raw of cases) {
    const uploaded = await app.inject({
      method: "POST",
      url: `${workspace.base}/assets/images?name=Clipped%20SVG&scope=workspace`,
      headers: {
        authorization: "Bearer fixture-editor",
        "idempotency-key": randomUUID(),
        "content-type": "image/svg+xml",
      },
      payload: raw,
    });
    expect(uploaded.statusCode, uploaded.body).toBe(201);
    const asset = uploaded.json();
    const png = await app.inject({
      url: asset.descriptor.url,
      headers: { authorization: "Bearer fixture-editor" },
    });
    expect(png.statusCode).toBe(200);
    const differences = await page.evaluate(
      async (sources) => {
        const canvas = document.createElement("canvas");
        canvas.width = 120;
        canvas.height = 80;
        const context = canvas.getContext("2d");
        if (!context) throw Error("canvas");
        const samples: Uint8ClampedArray[] = [];
        for (const source of sources) {
          const image = new Image();
          image.src = source;
          await image.decode();
          context.clearRect(0, 0, 120, 80);
          context.drawImage(image, 0, 0, 120, 80);
          samples.push(context.getImageData(0, 0, 120, 80).data);
        }
        const before = samples[0];
        if (!before) throw Error("sample");
        const differences = samples
          .slice(1)
          .map(
            (sample) =>
              sample.reduce(
                (sum, value, index) =>
                  sum + Math.abs(value - (before[index] ?? 0)),
                0,
              ) / sample.length,
          );
        const boxes = samples.map((sample) => {
          let minX = 120,
            minY = 80,
            maxX = -1,
            maxY = -1,
            count = 0;
          for (let y = 0; y < 80; y++)
            for (let x = 0; x < 120; x++)
              if (sample[(y * 120 + x) * 4 + 3]) {
                minX = Math.min(minX, x);
                minY = Math.min(minY, y);
                maxX = Math.max(maxX, x);
                maxY = Math.max(maxY, y);
                count++;
              }
          return { minX, minY, maxX, maxY, count };
        });
        return { differences, boxes };
      },
      [
        svgDataUrl(raw),
        svgDataUrl(asset.vector.svg),
        `data:image/png;base64,${png.rawPayload.toString("base64")}`,
      ],
    );
    for (const difference of differences.differences)
      expect(
        difference,
        JSON.stringify({ raw, normalized: asset.vector.svg, ...differences }),
      ).toBeLessThan(0.5);
  }
});
test("saved SVG originals render through authenticated PNG assets in two independent runtimes at HD and UHD", async ({
  page,
}) => {
  const workspace = await seedWorkspace(pool),
    grid = createGrid("lower");
  const vector = {
    kind: "svg" as const,
    version: 1 as const,
    ...normalizeSvg(
      '<svg viewBox="0 0 1920 238"><rect x="20" y="20" width="1880" height="198" fill="#82dfca"/></svg>',
    ),
    layout: svgLayout(grid, grid, { id: "lower", title: "하단" }, ["caption"]),
    prompt: "하단 배경",
    model: "fixture",
  };
  const uploaded = await app.inject({
    method: "POST",
    url: `${workspace.base}/assets/images?name=SVG&scope=workspace`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
      "content-type": "image/svg+xml",
    },
    payload: vector.svg,
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const asset = uploaded.json(),
    draft = emptyAuthoringDraft(workspace.workspaceId, "SVG 렌더 검증");
  const node = svgElement(vector, asset.descriptor.url);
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
  const created = await app.inject({
    method: "POST",
    url: `${workspace.base}/drafts`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
    },
    payload: { draft },
  });
  expect(created.statusCode, created.body).toBe(201);
  const reopened = await app.inject({
    url: `${workspace.base}/drafts/${draft.id}`,
    headers: { authorization: "Bearer fixture-editor" },
  });
  expect(
    reopened.json().draft.editorSource.document.elements[0].vector.svg,
  ).toBe(vector.svg);
  await page.route("**/api/v2/**", async (route) => {
    expect(route.request().headers().authorization).toBe(
      "Bearer fixture-editor",
    );
    const url = new URL(route.request().url());
    const response = await route.fetch({
      url: `${origin}${url.pathname}${url.search}`,
      maxRedirects: 0,
    });
    await route.fulfill({ response });
  });
  await page.goto("/");
  await page.waitForFunction(() => !!window.assetHarness);
  for (const width of [1920, 3840]) {
    const input: RenderInput = {
      document: reopened.json().draft.scene,
      data: { revision: 1, values: {} },
      output: { width, height: (width * 9) / 16, imageQuality: "strict" },
      runtimeVersion: RUNTIME_VERSION,
      timeMs: 0,
    };
    const states = await page.evaluate(
      ({ input, workspaceId }) => window.assetHarness.open(input, workspaceId),
      { input, workspaceId: workspace.workspaceId },
    );
    expect(states.map((state) => state.status)).toEqual(["ready", "ready"]);
    const pixels = await page.evaluate(() =>
      ["first", "second"].map((id) => {
        const context = (
          document.getElementById(id) as HTMLCanvasElement
        ).getContext("2d");
        if (!context) throw Error("missing canvas");
        return {
          inside: [...context.getImageData(320, 320, 1, 1).data],
          outside: [...context.getImageData(320, 100, 1, 1).data],
          edge: [...context.getImageData(1, 290, 1, 1).data],
        };
      }),
    );
    expect(pixels).toEqual(
      Array.from({ length: 2 }, () => ({
        inside: [130, 223, 202, 255],
        outside: [0, 0, 0, 0],
        edge: [0, 0, 0, 0],
      })),
    );
    const captures = await page.evaluate(() => window.assetHarness.captures());
    expect(captures[0]).toBeTruthy();
    expect(captures[0]).toBe(captures[1]);
  }
});
