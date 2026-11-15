import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  formatTextRange,
  parseRenderInput,
  type RenderInput,
  walkElements,
} from "@webcg/contracts";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import type { StoredAsset } from "../../../apps/api/src/assets";
import { createPool, migrate } from "../../../apps/api/src/db";
import { approvedFonts, imageFixture } from "../api/asset-fixtures";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "../api/fixture-db";
import { authoringFixture } from "../fixtures/authoring";
import { fixture as renderFixture } from "../fixtures/scene";
import type {} from "./main";

const pool = createPool(fixtureDatabaseUrl());
let root: string;
let app: ReturnType<typeof createApi>;
let origin: string;
let workspace: Awaited<ReturnType<typeof seedWorkspace>>;
let input: RenderInput;
let regular: StoredAsset;
const headers = () => ({
  authorization: "Bearer fixture-editor",
  "idempotency-key": randomUUID(),
});

test.beforeAll(async () => {
  await migrate(pool);
  root = await mkdtemp(join(tmpdir(), "webcg-v2-assets-browser-"));
  app = createApi({
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: new LocalAssetFiles(root),
    registeredFonts: approvedFonts,
  });
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
});
test.afterAll(async () => {
  if (app) await app.close();
  await pool.end();
  if (root) await rm(root, { recursive: true, force: true });
});

test.beforeEach(async () => {
  workspace = await seedWorkspace(pool);
  const response = await app.inject({
    method: "POST",
    url: `${workspace.base}/assets/images?name=BrowserPhoto`,
    headers: { ...headers(), "content-type": "image/png" },
    payload: await imageFixture(),
  });
  expect(response.statusCode).toBe(201);
  const image = response.json<StoredAsset>();
  const fonts: StoredAsset[] = [];
  for (const registeredKey of ["suit-regular-v1", "suit-bold-v1"]) {
    const result = await app.inject({
      method: "POST",
      url: `${workspace.base}/assets/fonts`,
      headers: headers(),
      payload: { registeredKey },
    });
    expect(result.statusCode).toBe(201);
    fonts.push(result.json<StoredAsset>());
  }
  const firstFont = fonts[0];
  const secondFont = fonts[1];
  if (
    firstFont?.kind !== "font" ||
    secondFont?.kind !== "font" ||
    image.kind !== "image"
  )
    throw new Error("invalid fixture kind");
  regular = firstFont;
  input = renderFixture();
  input.document.fonts = [firstFont.descriptor, secondFont.descriptor];
  input.document.assets = [image.descriptor];
  input.document.assetFamilies = [];
  for (const { node } of walkElements(input.document.elements)) {
    if (node.type === "text") {
      node.font = { id: firstFont.id, revision: 1 };
      if (node.id === "title" && node.text)
        node.textFormatting = formatTextRange(node.text, null, 0, 2, {
          font: { id: secondFont.id, revision: 1 },
        });
    }
    if (node.type === "image")
      node.source = { type: "asset", asset: { id: image.id, revision: 1 } };
  }
  input = parseRenderInput(input);
  const draft = authoringFixture().draft;
  draft.workspaceId = workspace.workspaceId;
  draft.scene = input.document;
  draft.form = input.document.fields.map((field) => ({
    fieldId: field.id,
    help: "",
    semanticId: null,
  }));
  draft.elementMetadata = [];
  draft.exposedProperties = [];
  expect(
    (
      await app.inject({
        method: "POST",
        url: `${workspace.base}/drafts`,
        headers: headers(),
        payload: { draft },
      })
    ).statusCode,
  ).toBe(201);
  const reopened = await fetch(
    `${origin}${workspace.base}/drafts/${draft.id}`,
    { headers: { authorization: "Bearer fixture-viewer" } },
  );
  expect(reopened.status).toBe(200);
  input.document = (await reopened.json()).draft.scene;
});

async function open(page: Page) {
  // Same-origin reverse-proxy fixture. Forward the browser's headers unchanged; never inject auth here.
  await page.route("**/api/v2/**", async (route) => {
    expect(route.request().headers().authorization).toBe(
      "Bearer fixture-editor",
    );
    const url = new URL(route.request().url());
    const response = await route.fetch({
      url: `${origin}${url.pathname}`,
      maxRedirects: 0,
    });
    await route.fulfill({ response });
  });
  await page.goto("http://127.0.0.1:4178/");
  await page.waitForFunction(() => !!window.assetHarness);
  return page.evaluate(
    ({ input, workspaceId }) => window.assetHarness.open(input, workspaceId),
    { input, workspaceId: workspace.workspaceId },
  );
}

test("saved images and mixed registered font faces render identically across surfaces and fresh browser sessions", async ({
  page,
  browser,
}) => {
  const states = await open(page);
  expect(states.map((state) => state.status)).toEqual(["ready", "ready"]);
  const captures = await page.evaluate(() => window.assetHarness.captures());
  expect(captures[0]).toMatch(/^data:image\/png/);
  expect(captures[0]).toBe(captures[1]);
  expect(await page.evaluate(() => document.fonts.size)).toBe(4);
  expect(JSON.stringify(input)).not.toContain("fixture-editor");
  const context = await browser.newContext();
  try {
    const another = await context.newPage();
    expect((await open(another)).map((state) => state.status)).toEqual([
      "ready",
      "ready",
    ]);
    expect(
      await another.evaluate(() => window.assetHarness.captures()),
    ).toEqual(captures);
  } finally {
    await context.close();
  }
  expect(
    (await page.evaluate(() => window.assetHarness.render(true))).map(
      (state) => state.status,
    ),
  ).toEqual(["ready", "ready"]);
  expect(await page.evaluate(() => window.assetHarness.captures())).toEqual(
    captures,
  );
});

test("permission revocation fails asset refresh and cannot capture the preceding good frame", async ({
  page,
}) => {
  await open(page);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities = ARRAY['draft.read'] WHERE workspace_id = $1 AND actor_id = 'editor'",
    [workspace.workspaceId],
  );
  expect(
    (await page.evaluate(() => window.assetHarness.render(true))).map(
      (state) => state.status,
    ),
  ).toEqual(["error", "error"]);
  expect(await page.evaluate(() => window.assetHarness.captures())).toEqual([
    null,
    null,
  ]);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities = ARRAY['draft.read','asset.use'] WHERE workspace_id = $1 AND actor_id = 'editor'",
    [workspace.workspaceId],
  );
  expect(
    (await page.evaluate(() => window.assetHarness.render(true))).map(
      (state) => state.status,
    ),
  ).toEqual(["ready", "ready"]);
});

test("damaged private font bytes fail preparation and recover only after valid bytes are restored", async ({
  page,
}) => {
  await open(page);
  const path = join(root, regular.sha256);
  const original = await readFile(path);
  try {
    await writeFile(path, "corrupted font fixture");
    expect(
      (await page.evaluate(() => window.assetHarness.render(true))).map(
        (state) => state.status,
      ),
    ).toEqual(["error", "error"]);
    expect(await page.evaluate(() => window.assetHarness.captures())).toEqual([
      null,
      null,
    ]);
  } finally {
    await writeFile(path, original);
  }
  expect(
    (await page.evaluate(() => window.assetHarness.render(true))).map(
      (state) => state.status,
    ),
  ).toEqual(["ready", "ready"]);
});
