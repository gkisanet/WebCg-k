/** Real HTTP + Studio controls + independent renderer, isolated synthetic DB only. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import type {
  PlayoutExecutionSession,
  PlayoutOutputPreparation,
  PlayoutProject,
} from "@webcg/contracts";
import { createServer } from "vite";
import { createApi } from "../../apps/api/src/app";
import { createPool, migrate } from "../../apps/api/src/db";
import { PlayoutSessionStore } from "../../apps/api/src/playout-sessions";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
  seedWorkspace,
} from "./api/fixture-db";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const pool = createPool(fixtureDatabaseUrl());
await migrate(pool);
const fixture = await seedWorkspace(pool);
await pool.query(
  "UPDATE v2_authoring.memberships SET capabilities=capabilities || ARRAY['playout.rehearse','playout.edit','program.manage'] WHERE workspace_id=$1 AND actor_id='editor'",
  [fixture.workspaceId],
);
const output = ".local/v2/unified-output-restart";
await mkdir(output, { recursive: true });
const errors: string[] = [],
  checks: string[] = [];
const makeApi = () =>
  createApi({
    pool,
    authenticate: fixtureAuthentication,
    htmlValidator: fixtureHtmlValidator,
  });
let app = makeApi();
let address = await app.listen({ host: "127.0.0.1", port: 0 });
const port = new URL(address).port;
const renderer = await createServer({
  configFile: "apps/renderer/vite.config.ts",
  root: "apps/renderer",
  server: {
    host: "127.0.0.1",
    port: 0,
    proxy: { "/api/v2": { target: address } },
  },
});
const studio = await createServer({
  configFile: "apps/studio/vite.config.ts",
  root: "apps/studio",
  mode: "browser-test",
  server: { host: "127.0.0.1", port: 0 },
});
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
});
context.on("page", (page) =>
  page.on("pageerror", (error) => errors.push(error.message)),
);
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch(address + fixture.base + path, {
    method,
    headers: {
      authorization: "Bearer fixture-editor",
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const value = await response.json();
  assert(
    response.ok,
    `${method} ${path}: ${response.status} ${value.error?.code}`,
  );
  return value as T;
}
try {
  const data = htmlTransitionFixture();
  const document = data.publication.document;
  await api("/catalog/html", "POST", {
    id: "restart-html",
    scope: "private",
    value: {
      kind: "html",
      title: "재시작 검증",
      description: "",
      width: 1920,
      height: 1080,
      html: document.html,
      document,
    },
  });
  await api("/catalog/html/restart-html/publications", "POST", {
    expectedRevision: 1,
    programId: null,
  });
  await api("/cuesheets", "POST", {
    id: "restart-cue",
    title: "통합 출력 검증",
    airDate: null,
  });
  const usage = {
    ...data.block.usage,
    workspaceId: fixture.workspaceId,
    cuesheetId: "restart-cue",
    ref: { id: "restart-html", revision: 1 },
  };
  await api("/cuesheets/restart-cue", "PUT", {
    expectedRevision: 1,
    title: "통합 출력 검증",
    airDate: null,
    items: [usage],
  });
  const { project } = await api<{ project: PlayoutProject }>(
    "/playout-projects",
    "POST",
    {
      id: "restart-project",
      title: "리허설·본방 통합",
      outlet: "1TV",
      cuesheet: { id: "restart-cue", expectedRevision: 2 },
      layout: {},
    },
  );
  const base = `/playout-projects/${project.id}/sessions`;
  const created = await api<{ session: PlayoutExecutionSession }>(
    base,
    "POST",
    { profile: "hd", kind: "rehearsal", expectedRevision: project.revision },
  );
  const sessionPath = `${base}/${created.session.identity.sessionId}`;
  const current = async () =>
    (await api<{ session: PlayoutExecutionSession }>(sessionPath)).session;
  await renderer.listen();
  await studio.listen();
  const rendererOrigin = renderer.resolvedUrls?.local[0];
  const studioOrigin = studio.resolvedUrls?.local[0];
  assert(rendererOrigin && studioOrigin);
  // The existing product workspace fixture injects only user authentication;
  // all output/session mutations below reach the real API and database.
  const page = await context.newPage();
  let uiSession: PlayoutExecutionSession | undefined;
  page.on("response", async (response) => {
    if (!response.url().includes("/workspace-api/") || !response.ok()) return;
    const value = await response.json().catch(() => null);
    if (
      value?.session &&
      (!uiSession || value.session.revision >= uiSession.revision)
    )
      uiSession = value.session;
  });
  await page.addInitScript(
    (value) => {
      Object.assign(window, { playoutWorkspaceFixture: value });
    },
    { project, canEdit: true, eligible: true },
  );
  await page.route("**/workspace-api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const suffix = url.pathname.slice("/workspace-api".length) + url.search;
    const response = await fetch(address + fixture.base + suffix, {
      method: request.method(),
      headers: {
        authorization: "Bearer fixture-editor",
        "content-type": "application/json",
        "idempotency-key": request.headers()["idempotency-key"] ?? randomUUID(),
      },
      ...(request.postData() ? { body: request.postData() } : {}),
    }).catch(() => null);
    if (!response) {
      await route.fulfill({
        status: 503,
        json: { error: { code: "temporarily_unavailable" } },
      });
      return;
    }
    await route.fulfill({
      status: response.status,
      contentType: "application/json",
      body: await response.text(),
    });
  });
  await page.route("**/unified-workspace/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-workspace.tsx"></script></body></html>',
    }),
  );
  const registered = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/lease") &&
      response.request().postDataJSON()?.kind === "register",
  );
  await page.goto(`${studioOrigin}unified-workspace/`);
  await registered;
  await page.getByRole("button", { name: "조작하기", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  let session = await current();
  const controllerId = session.lease.holder?.controllerId;
  assert(controllerId);
  const bootstrap = await api<{ bootstrapToken: string }>(
    `${sessionPath}/renderer-bootstrap`,
    "POST",
    { controllerId, epoch: session.lease.epoch },
  );
  const outputPage = await context.newPage();
  await outputPage.goto(
    `${rendererOrigin}?output=program#bootstrap=${bootstrap.bootstrapToken}`,
  );
  await expect
    .poll(async () => (await current()).renderer?.restored)
    .toBe(true);
  const sequence = project.sequences[0],
    block = sequence?.blocks[0];
  assert(sequence && block);
  const preparation = (
    await api<{ preparation: PlayoutOutputPreparation }>(
      `${sessionPath}/output-preparations`,
      "POST",
      {
        expectedRevision: project.revision,
        sequenceId: sequence.id,
        blockId: block.id,
        profile: "hd",
      },
    )
  ).preparation;
  const take = async () => {
    session = await current();
    await api(`${sessionPath}/commands`, "POST", {
      controllerId,
      epoch: session.lease.epoch,
      expectedProgress: session.progress,
      expectedObservedHash: session.observed.hash,
      expiresAtMs: Date.now() + 15000,
      command: {
        kind: "take",
        preparationId: preparation.id,
        digest: preparation.digest,
      },
    });
    await expect
      .poll(async () => (await current()).observed.snapshot.layers.length)
      .toBe(1);
    await expect
      .poll(async () => (await current()).pendingCommandId)
      .toBeNull();
    const applied = await current();
    await expect
      .poll(() => uiSession?.observed.hash)
      .toBe(applied.observed.hash);
    await expect.poll(() => uiSession?.progress).toBe(applied.progress);
    await expect.poll(() => uiSession?.pendingCommandId).toBeNull();
  };
  await take();
  await expect(outputPage.locator("#rehearsal-notice")).toBeVisible();
  await expect(outputPage.frameLocator("iframe").locator("h1")).toHaveText(
    "HTML 자체 모션",
  );
  const boot = (await current()).renderer?.bootId;
  const frame = await outputPage.locator("iframe").elementHandle();
  const url = outputPage.url();
  await outputPage.screenshot({ path: `${output}/rehearsal.png` });
  await page.getByRole("radio", { name: "본방송", exact: true }).click();
  await expect(outputPage.locator("body")).toHaveAttribute(
    "data-output-mode",
    "live",
  );
  await expect(outputPage.locator("#rehearsal-notice")).toBeHidden();
  assert.equal((await current()).renderer?.bootId, boot);
  assert.equal(await frame?.evaluate((node) => node.isConnected), true);
  assert.equal(outputPage.url(), url);
  assert.equal((await api<{ sessions: unknown[] }>(base)).sessions.length, 1);
  checks.push(
    "same URL/session/boot/HTML instance across rehearsal to live; notice removed",
  );
  await outputPage.screenshot({ path: `${output}/live.png` });
  await page.getByRole("radio", { name: "리허설", exact: true }).click();
  await expect(outputPage.locator("#rehearsal-notice")).toBeVisible();
  assert.equal(await frame?.evaluate((node) => node.isConnected), true);
  await page.getByRole("button", { name: "송출 중단", exact: true }).click();
  await expect.poll(async () => (await current()).pendingCommandId).toBeNull();
  await expect
    .poll(async () => (await current()).observed.snapshot.layers.length)
    .toBe(0);
  await expect(outputPage.locator("#rehearsal-notice")).toBeHidden();
  checks.push(
    "return to rehearsal keeps the instance; CUT removes graphic and rehearsal notice together",
  );
  await take();
  await page.getByRole("radio", { name: "본방송", exact: true }).click();
  await expect(outputPage.locator("body")).toHaveAttribute(
    "data-output-mode",
    "live",
  );
  // A second controller observes the server mode, including after reload.
  await page.reload();
  await expect(
    page.getByRole("radio", { name: "본방송", exact: true }),
  ).toBeChecked();
  checks.push(
    "Studio reload discovers actual live mode without hiding the output",
  );
  // Exercise an actual HTTP outage and a new API instance on the same port.
  await app.close();
  await expect(outputPage.locator("#scene")).toHaveAttribute(
    "data-connection",
    "disconnected",
    { timeout: 15000 },
  );
  await expect(outputPage.frameLocator("iframe").locator("h1")).toBeVisible();
  app = makeApi();
  const recovery = await new PlayoutSessionStore(pool).stopOutputsAfterRestart(
    fixture.workspaceId,
  );
  assert.equal(recovery.stopped, 1);
  address = await app.listen({ host: "127.0.0.1", port: Number(port) });
  await expect
    .poll(async () => (await current()).observed.snapshot.layers.length, {
      timeout: 20000,
    })
    .toBe(0);
  await expect.poll(async () => (await current()).pendingCommandId).toBeNull();
  await expect(outputPage.locator("iframe")).toHaveCount(0);
  const transparent = await outputPage.locator("#scene").evaluate((node) => {
    if (!(node instanceof HTMLCanvasElement)) throw Error("canvas missing");
    const pixels = node
      .getContext("2d")
      ?.getImageData(0, 0, node.width, node.height).data;
    return (
      !!pixels && pixels.every((value, index) => index % 4 !== 3 || value === 0)
    );
  });
  assert.equal(transparent, true);
  await expect(outputPage.locator("#rehearsal-notice")).toBeHidden();
  assert.equal((await current()).renderer?.bootId, boot);
  checks.push(
    "API shutdown retains last frame; new API stop intent clears same renderer on reconnect",
  );
  await outputPage.reload();
  await expect
    .poll(async () => (await current()).renderer?.bootId)
    .not.toBe(boot);
  await expect
    .poll(async () => (await current()).renderer?.restored)
    .toBe(true);
  await expect(outputPage.locator("iframe")).toHaveCount(0);
  await outputPage.screenshot({ path: `${output}/restarted-blank.png` });
  checks.push(
    "renderer reload stays blank and does not restore the previous graphic",
  );
  session = await current();
  await api(`${sessionPath}/lease`, "POST", {
    kind: "claim",
    controllerId,
    expectedEpoch: session.lease.epoch,
  });
  await take();
  await pool.query(
    "UPDATE v2_authoring.playout_renderer_credentials SET revoked=true WHERE workspace_id=$1 AND session_id=$2",
    [fixture.workspaceId, session.identity.sessionId],
  );
  await expect(outputPage.locator("#scene")).toHaveAttribute(
    "data-connection",
    "fenced",
  );
  await expect(outputPage.locator("iframe")).toHaveCount(0);
  await expect(outputPage.locator("#rehearsal-notice")).toBeHidden();
  await new PlayoutSessionStore(pool).stopOutputsAfterRestart(
    fixture.workspaceId,
  );
  checks.push(
    "revoked renderer credentials clear the actual graphic instead of freezing an orphan frame",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    `${output}/acceptance.json`,
    JSON.stringify(
      { workspaceId: fixture.workspaceId, checks, pageErrors: errors },
      null,
      2,
    ),
  );
  console.info(JSON.stringify({ checks, pageErrors: errors }));
} finally {
  await context.close();
  await browser.close();
  await studio.close();
  await renderer.close();
  await app.close();
  await pool.end();
}
