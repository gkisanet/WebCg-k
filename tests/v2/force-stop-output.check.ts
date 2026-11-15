/** Real HTTP + Studio controls + independent renderer, isolated synthetic DB only. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import type {
  PlayoutExecutionSession,
  PlayoutMonitorPage,
  PlayoutOutputPreparation,
  PlayoutProject,
} from "@webcg/contracts";
import { isHtmlPlayoutInput } from "@webcg/contracts";
import { createServer } from "vite";
import { createApi } from "../../apps/api/src/app";
import { createPool, migrate } from "../../apps/api/src/db";
import { PlayoutSessionStore } from "../../apps/api/src/playout-sessions";
import { homeBroadcastCounts } from "../../apps/studio/src/connected/dashboard/home-broadcast";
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
  "UPDATE v2_authoring.memberships SET job_role='designer',capabilities=capabilities || ARRAY['playout.edit','program.manage','asset.use'] WHERE workspace_id=$1 AND actor_id='editor'",
  [fixture.workspaceId],
);
const output = ".local/v2/force-stop-output";
await mkdir(output, { recursive: true });
let inspectFailure = async () => ({});
const errors: string[] = [],
  checks: string[] = [];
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
  requestKey: string = randomUUID(),
): Promise<T> {
  const response = await fetch(address + fixture.base + path, {
    method,
    headers: {
      authorization: "Bearer fixture-editor",
      "content-type": "application/json",
      "idempotency-key": requestKey,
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
  inspectFailure = async () => ({
    text: await page.locator("body").innerText(),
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
  await page.route("**/force-stop-workspace/", (route) =>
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
  await page.goto(`${studioOrigin}force-stop-workspace/`);
  await registered;
  await expect(
    page.getByText("인계 가능자 없음", { exact: true }),
  ).toBeVisible();
  const dock = page.locator(".playout-operator-dock");
  const main = page.locator(".playout-workspace");
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(dock).toBeVisible();
    await expect
      .poll(async () => {
        const bounds = await dock.boundingBox();
        const workspaceBounds = await main.boundingBox();
        assert(bounds && workspaceBounds);
        return Math.abs(
          bounds.x +
            bounds.width / 2 -
            workspaceBounds.x -
            workspaceBounds.width / 2,
        );
      })
      .toBeLessThan(2);
    await page.screenshot({ path: `${output}/operator-dock-${width}.png` });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "조작하기", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  checks.push(
    "별도 저장 권한 없는 디자이너의 조작권 획득·중앙 조작 바 1280/1440/1920px 정렬",
  );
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
  await page.bringToFront();
  // Actual product controls: focus/hover can prepare but cannot execute.
  await page.getByRole("button", { name: "화면 구성", exact: true }).click();
  await page
    .getByRole("dialog", { name: "화면 구성", exact: true })
    .getByRole("button", { name: "HTML 제어", exact: true })
    .click();
  await page.keyboard.press("Escape");
  const card = page.getByRole("article", {
    name: `${block.usage.title} 제어 카드`,
    exact: true,
  });
  await card.getByRole("button", { name: "PVW 보기", exact: true }).click();
  const nextButton = card.getByRole("button", { name: "다음", exact: true });
  await expect(nextButton).toBeEnabled();
  let preparationPosts = 0;
  const recordPreparation = (request: import("@playwright/test").Request) => {
    if (
      request.method() === "POST" &&
      request.url().endsWith("/output-preparations")
    )
      preparationPosts++;
  };
  page.on("request", recordPreparation);
  const nextReady = outputPage.waitForResponse(
    (response) =>
      response.url().endsWith("/stage-ready") && response.status() === 200,
  );
  const beforeWarm = (await current()).progress;
  await nextButton.hover();
  await nextReady;
  assert.equal((await current()).progress, beforeWarm);
  const warmPosts = preparationPosts;
  assert.equal(warmPosts, 1);
  await nextButton.click();
  await expect
    .poll(async () => {
      const input = (await current()).observed.snapshot.layers[0]?.input;
      return input && isHtmlPlayoutInput(input) ? input.step : null;
    })
    .toBe("second");
  await expect.poll(async () => (await current()).pendingCommandId).toBeNull();
  assert.equal(
    preparationPosts,
    warmPosts,
    "Click repeated the warmed HTML preparation",
  );
  page.off("request", recordPreparation);
  checks.push(
    "HTML 카드 다음 버튼 hover 준비는 PGM을 변경하지 않음·명시 클릭에서 준비본 재사용/단계 갱신",
  );
  await card
    .getByRole("button", { name: "입력·시작 단계", exact: true })
    .click();
  const headline = card.getByRole("textbox", {
    name: `${block.usage.title} 입력 제목`,
    exact: true,
  });
  await headline.fill("이전 준비 문구");
  await headline.press("Enter");
  const updateButton = card.getByRole("button", {
    name: "갱신 필요 · PVW → PGM",
    exact: true,
  });
  await expect(updateButton).toBeEnabled();
  const updateReady = outputPage.waitForResponse(
    (response) =>
      response.url().endsWith("/stage-ready") && response.status() === 200,
  );
  const updateProgress = (await current()).progress;
  await updateButton.hover();
  await updateReady;
  assert.equal((await current()).progress, updateProgress);
  await headline.fill("클릭 전 새 문구");
  await headline.press("Enter");
  await expect(updateButton).toBeEnabled();
  await updateButton.click();
  await expect
    .poll(async () => {
      const input = (await current()).observed.snapshot.layers[0]?.input;
      return input && isHtmlPlayoutInput(input) ? input.data.headline : null;
    })
    .toBe("클릭 전 새 문구");
  checks.push(
    "UPDATE 준비 뒤 입력 변경은 이전 준비본을 무효화하고 클릭 시 최신 PVW만 적용",
  );
  const outButton = card.getByRole("button", {
    name: "송출 종료",
    exact: true,
  });
  await expect(outButton).toBeEnabled();
  const outReady = outputPage.waitForResponse(
    (response) =>
      response.url().endsWith("/stage-ready") && response.status() === 200,
  );
  await outButton.hover();
  await outReady;
  assert.equal((await current()).observed.snapshot.layers.length, 1);
  await outButton.click();
  await expect
    .poll(async () => (await current()).observed.snapshot.layers.length)
    .toBe(0);
  checks.push("HTML 카드 OUT 사전 준비 뒤 현재 출력 유지·명시 클릭에서 종료");
  await page.getByRole("button", { name: "화면 구성", exact: true }).click();
  await page
    .getByRole("dialog", { name: "화면 구성", exact: true })
    .getByRole("button", { name: "송출", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await take();
  const observation = structuredClone((await current()).observed);
  await outputPage.route("**/api/v2/playout-renderer/**", (route) =>
    route.abort("failed"),
  );
  await expect
    .poll(
      async () =>
        Date.now() - ((await current()).renderer?.lastSeenAtMs ?? Date.now()),
      { timeout: 20000 },
    )
    .toBeGreaterThan(6000);
  await expect
    .poll(
      async () =>
        (await api<PlayoutMonitorPage>("/playout-observations?outlet=1TV"))
          .items[0]?.confirmation.state,
      { timeout: 25000 },
    )
    .not.toBe("confirmed");
  const before = await api<PlayoutMonitorPage>(
    "/playout-observations?outlet=1TV",
  );
  assert.equal(before.items.length, 1);
  const counts = (value: PlayoutMonitorPage) =>
    homeBroadcastCounts(
      value.items.map((summary) => ({
        summary,
        serverNowMs: value.serverNowMs,
        receivedAtMs: Date.now(),
        roundTripMs: 0,
      })),
      Date.now(),
      false,
    );
  assert.equal(counts(before).unconfirmed, 1);
  await expect(
    page.getByRole("button", { name: "송출 중단", exact: true }),
  ).toBeEnabled();
  const sent = page.waitForRequest(
    (request) =>
      request.method() === "POST" && request.url().endsWith("/force-stop"),
  );
  await page.getByRole("button", { name: "송출 중단", exact: true }).click();
  const forceRequest = await sent;
  const body = forceRequest.postDataJSON();
  const key = forceRequest.headers()["idempotency-key"];
  assert(key);
  await expect.poll(async () => !!(await current()).forcedStop).toBe(true);
  await expect(page.locator(".playout-monitors iframe")).toHaveCount(0);
  assert.deepEqual((await current()).observed, observation);
  const after = await api<PlayoutMonitorPage>(
    "/playout-observations?outlet=1TV",
  );
  assert.equal(after.items.length, 0);
  assert.deepEqual(
    {
      confirmed: counts(after).confirmed,
      unconfirmed: counts(after).unconfirmed,
      pending: counts(after).pending,
    },
    { confirmed: 0, unconfirmed: 0, pending: 0 },
  );
  await page.screenshot({ path: `${output}/forced-stopped.png` });
  checks.push(
    "출력 통신 단절 상태의 강제 중단·PVW/PGM 비움·기존 관측 보존·대시보드 송출/확인 필요 0",
  );
  // An offline device cannot receive a server action. Its old credential is
  // fenced as soon as transport returns, without restoring the preceding frame.
  await expect(outputPage.locator("iframe")).toHaveCount(1);
  await outputPage.unroute("**/api/v2/playout-renderer/**");
  await expect(outputPage.locator("iframe")).toHaveCount(0, { timeout: 20000 });
  checks.push(
    "오프라인 실제 화면을 완료로 위조하지 않음·재연결 시 폐기한 자격으로 종료·이전 그래픽 복원 차단",
  );
  const oldId = (await current()).identity.sessionId;
  await page.getByRole("button", { name: "조작하기", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  const fresh = (await api<{ sessions: PlayoutExecutionSession[] }>(base))
    .sessions;
  assert.equal(fresh.length, 1);
  assert.notEqual(fresh[0]?.identity.sessionId, oldId);
  await api(`${sessionPath}/force-stop`, "POST", body, key);
  assert.equal((await api<{ sessions: unknown[] }>(base)).sessions.length, 1);
  const stale = await fetch(
    `${address}${fixture.base}${sessionPath}/force-stop`,
    {
      method: "POST",
      headers: {
        authorization: "Bearer fixture-editor",
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify(body),
    },
  );
  assert.equal(stale.status, 409);
  checks.push(
    "명시적 조작 재시작은 새 실행 세션·과거 강제 종료 영수증 재시도/새 키로 새 출력 종료 불가",
  );
  await expect(
    page.getByRole("button", { name: "송출 중단", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "송출 중단", exact: true }).click();
  await expect
    .poll(
      async () => (await api<{ sessions: unknown[] }>(base)).sessions.length,
    )
    .toBe(0);
  assert.equal(
    (await api<PlayoutMonitorPage>("/playout-observations?outlet=1TV")).items
      .length,
    0,
  );
  checks.push(
    "출력창을 한 번도 연결하지 않은 새 세션도 강제 종료·활성/확인 필요 목록에서 제외",
  );
  await new PlayoutSessionStore(pool).stopOutputsAfterRestart(
    fixture.workspaceId,
  );
  assert.equal(
    (await api<PlayoutMonitorPage>("/playout-observations?outlet=1TV")).items
      .length,
    0,
  );
  assert.deepEqual((await current()).observed, observation);
  checks.push(
    "API 시작 정리가 강제 종료를 되살리지 않으며 과거 관측과 이력을 보존",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    `${output}/acceptance.json`,
    JSON.stringify(
      {
        checks,
        countsBefore: { unconfirmed: counts(before).unconfirmed },
        countsAfter: { confirmed: 0, unconfirmed: 0, pending: 0 },
        errors,
      },
      null,
      2,
    ),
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
