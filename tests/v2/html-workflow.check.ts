/** Real HTTP + Studio controls + independent renderer, isolated synthetic DB only. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import type { PlayoutExecutionSession, PlayoutProject } from "@webcg/contracts";
import { createServer } from "vite";
import { createApi } from "../../apps/api/src/app";
import { createPool, migrate } from "../../apps/api/src/db";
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
const output = ".local/v2/html-workflow";
await mkdir(output, { recursive: true });
const errors: string[] = [],
  checks: string[] = [];
let inspectFailure = async () => ({});
const makeApi = () =>
  createApi({
    pool,
    authenticate: fixtureAuthentication,
    htmlValidator: fixtureHtmlValidator,
  });
const app = makeApi();
const address = await app.listen({ host: "127.0.0.1", port: 0 });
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
  document.fields.push({
    id: "score",
    key: "score",
    type: "number",
    label: "점수",
  });
  document.values.score = 0;
  document.steps.push({ id: "third", label: "세 번째" });
  document.controls = [
    {
      id: "score-up",
      label: "점수 +1",
      kind: "action",
      effects: [
        { op: "increment", fieldId: "score", amount: 1, min: 0, max: 99 },
      ],
    },
  ];
  document.html += '<span data-field="score"></span>';
  document.css += "span { display:block; color:white; font-size:90px; }";
  document.js = `export default (graphic) => {
    const record = (event, ctx) => parent.postMessage({fixture:"html-workflow",instance:graphic.instance,event,step:ctx.step,score:ctx.data.score},"*");
    const wait = () => new Promise(r => setTimeout(r, 90));
    return {
      prepare(ctx) { record("prepare",ctx); },
      show(ctx) { record("show",ctx); },
      settle(ctx) { record("settle",ctx); },
      async update(ctx) { record("update:start",ctx); await wait(); record("update:end",ctx); },
      async goto(ctx) { record("goto:start",ctx); await wait(); record("goto:end",ctx); },
      out(ctx) { record("out",ctx); }
    };
  };`;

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
  inspectFailure = async () => ({
    text: await page.locator("body").innerText(),
    session: await current(),
    errors,
  });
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
  await page.route("**/html-workflow-workspace/", (route) =>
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
  await context.addInitScript(() => {
    const events: unknown[] = [];
    Object.assign(window, { htmlWorkflowEvents: events });
    addEventListener("message", (event) => {
      if (event.data?.fixture === "html-workflow") events.push(event.data);
    });
  });
  await page.goto(`${studioOrigin}html-workflow-workspace/`);
  await registered;
  await page.getByRole("button", { name: "조작하기", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  const session = await current();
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
  const pageEvents = (target: typeof page) =>
    target.evaluate(
      () =>
        (
          window as unknown as {
            htmlWorkflowEvents: {
              event: string;
              instance: string;
              step: string;
              score: number;
            }[];
          }
        ).htmlWorkflowEvents,
    );
  await page.getByRole("button", { name: "화면 구성", exact: true }).click();
  await page
    .getByRole("dialog", { name: "화면 구성", exact: true })
    .getByRole("button", { name: "HTML 제어", exact: true })
    .click();
  await page.keyboard.press("Escape");
  const card = page.locator("[data-html-card]").first();
  await expect(card).toBeVisible();
  const pvw = page.locator(".playout-monitor.pvw");
  await expect(
    card.getByRole("button", { name: "PVW → PGM", exact: true }),
  ).toBeDisabled();
  await card.getByRole("button", { name: "PVW 보기", exact: true }).click();
  await expect(pvw.locator("iframe").first()).toBeVisible();
  const previewInstance = await pvw
    .locator("iframe")
    .first()
    .getAttribute("data-instance");
  await card.getByRole("button", { name: "점수 +1", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await pageEvents(page))
          .filter(
            (e) => e.instance === previewInstance && e.event === "update:end",
          )
          .at(-1)?.score,
    )
    .toBe(1);
  assert.equal(
    await pvw.locator("iframe").first().getAttribute("data-instance"),
    previewInstance,
  );
  assert.equal((await current()).observed.snapshot.layers.length, 0);
  await card.getByRole("button", { name: "PVW → PGM", exact: true }).click();
  await expect
    .poll(async () => (await current()).observed.snapshot.layers[0]?.input)
    .toMatchObject({ data: { score: 1 }, step: "first" });
  await expect(
    card.getByRole("button", { name: "PVW·PGM 일치", exact: true }),
  ).toBeVisible();
  checks.push(
    "PVW 선택만 송출 가능·수정한 PVW 값으로 최초 TAKE·입력 변경에도 PVW 인스턴스 유지",
  );
  const instance = await outputPage
    .locator("iframe")
    .getAttribute("data-instance");
  const activation = (await current()).observed.snapshot.layers[0]?.executionId;
  await card.getByRole("button", { name: "점수 +1", exact: true }).click();
  await expect(
    card.getByRole("button", { name: "갱신 필요 · PVW → PGM", exact: true }),
  ).toBeEnabled();
  const unchanged = (await current()).observed.snapshot.layers[0]?.input;
  assert(unchanged && "data" in unchanged);
  assert.equal((unchanged.data as Record<string, unknown>).score, 1);
  await page.screenshot({ path: `${output}/update-needed.png` });
  await card
    .getByRole("button", { name: "갱신 필요 · PVW → PGM", exact: true })
    .click();
  await expect
    .poll(async () => (await current()).observed.snapshot.layers[0]?.input)
    .toMatchObject({ data: { score: 2 }, step: "first" });
  await expect(
    card.getByRole("button", { name: "PVW·PGM 일치", exact: true }),
  ).toBeVisible();
  assert.equal(
    await outputPage.locator("iframe").getAttribute("data-instance"),
    instance,
  );
  assert.equal(
    (await current()).observed.snapshot.layers[0]?.executionId,
    activation,
  );
  checks.push(
    "PGM은 갱신 전 값 유지·갱신 필요 표시·확인 후 해제·출력 인스턴스/실행 ID 보존",
  );
  await card.getByRole("button", { name: "점수 +1", exact: true }).click();
  await card.getByRole("button", { name: "갱신 후 다음", exact: true }).click();
  await expect
    .poll(async () => (await current()).observed.snapshot.layers[0]?.input)
    .toMatchObject({ data: { score: 3 }, step: "second" });
  await expect(
    card.getByRole("button", { name: "PVW·PGM 일치", exact: true }),
  ).toBeVisible();
  const events = (await pageEvents(outputPage)).filter(
    (e) => e.instance === instance,
  );
  const order = events.filter((e) => e.score === 3).map((e) => e.event);
  assert.deepEqual(order, [
    "update:start",
    "update:end",
    "goto:start",
    "goto:end",
  ]);
  assert.equal(events.filter((e) => e.event === "prepare").length, 1);
  assert.equal(
    await pvw.locator("iframe").first().getAttribute("data-instance"),
    previewInstance,
  );
  checks.push(
    "미반영 값+다음 단계는 단일 명령·update 완료→goto 완료·등장/prepare 재실행 없음",
  );
  const updateCount = events.filter((e) => e.event === "update:start").length;
  await card.getByRole("button", { name: "다음", exact: true }).click();
  await expect
    .poll(async () => (await current()).observed.snapshot.layers[0]?.input)
    .toMatchObject({ data: { score: 3 }, step: "third" });
  const afterNext = (await pageEvents(outputPage)).filter(
    (e) => e.instance === instance,
  );
  assert.equal(
    afterNext.filter((e) => e.event === "update:start").length,
    updateCount,
  );
  assert.deepEqual(
    afterNext.slice(-2).map((e) => e.event),
    ["goto:start", "goto:end"],
  );
  checks.push(
    "변경 없는 다음은 goto만 실행·불필요한 update/등장 애니메이션 없음",
  );
  await card.getByRole("button", { name: "송출 종료", exact: true }).click();
  await expect
    .poll(async () => (await current()).observed.snapshot.layers.length)
    .toBe(0);
  await expect(pvw.locator("iframe")).toHaveCount(0);
  checks.push("카드 종료 ACK 후 PVW/PGM 모두 빈 화면");
  await card.getByRole("button", { name: "PVW 보기", exact: true }).click();
  await expect(pvw.locator("iframe").first()).toBeVisible();
  await page.getByRole("button", { name: "송출 중단", exact: true }).click();
  await expect(pvw.locator("iframe")).toHaveCount(0);
  await expect.poll(async () => (await current()).pendingCommandId).toBeNull();
  checks.push("출력이 이미 비어 있어도 송출중단으로 PVW 즉시 비움");
  await page.reload();
  await expect(card).toBeVisible();
  await expect(pvw.locator("iframe")).toHaveCount(0);
  checks.push("중단 뒤 새로고침해도 PVW 그래픽을 자동 복원하지 않음");
  await page.getByRole("button", { name: "조작하기", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  await card.getByRole("button", { name: "PVW 보기", exact: true }).click();
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const entered = new Promise<void>((r) => {
    started = r;
  });
  const pattern = "**/workspace-api/**/output-preparations";
  await page.route(pattern, async (route) => {
    started();
    await gate;
    await route.fallback();
  });
  await card.getByRole("button", { name: "PVW → PGM", exact: true }).click();
  await entered;
  await page.getByRole("button", { name: "송출 중단", exact: true }).click();
  await expect(pvw.locator("iframe")).toHaveCount(0);
  release();
  await expect(
    card.getByRole("button", { name: "PVW → PGM", exact: true }),
  ).toBeDisabled();
  await expect.poll(async () => (await current()).pendingCommandId).toBeNull();
  assert.equal((await current()).desired.snapshot.layers.length, 0);
  await page.unroute(pattern);
  checks.push("느린 송출 준비 중 중단은 이전 TAKE를 폐기·PVW/출력 재등장 차단");
  assert(uiSession);
  assert.deepEqual(errors, []);
  await page.screenshot({ path: `${output}/stopped.png` });
  await writeFile(
    `${output}/acceptance.json`,
    JSON.stringify({ checks, events, errors }, null, 2),
  );
  console.info(JSON.stringify({ checks, errors }));
} catch (error) {
  await writeFile(
    `${output}/failure.json`,
    JSON.stringify(await inspectFailure(), null, 2),
  );
  throw error;
} finally {
  await context.close();
  await browser.close();
  await studio.close();
  await renderer.close();
  await app.close();
  await pool.end();
}
