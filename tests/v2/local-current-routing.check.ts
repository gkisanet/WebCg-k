/** Current product routes with real isolated local Auth/API and new fixtures only. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, expect, type Page } from "@playwright/test";
import {
  type Capability,
  findElement,
  type GraphicPublication,
  type PlayoutProject,
} from "@webcg/contracts";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import type {
  CuesheetRecord,
  RegisteredFont,
  StoredAsset,
} from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { authoringFixture } from "./fixtures/authoring";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/current-routing/browser";
await mkdir(out, { recursive: true });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as {
  marker: string;
  jwt: string;
  apiDb: string;
};
assert.equal(secrets.marker, "webcg-v2-local-v1");
const origin =
    process.env.WEBCG_V2_ROUTING_STUDIO_ORIGIN ?? "http://127.0.0.1:5278",
  endpoint = "http://127.0.0.1:4184",
  auth = "http://127.0.0.1:56441/auth/v1";
const studioOrigin = new URL(origin);
assert.equal(studioOrigin.protocol, "http:");
assert.equal(studioOrigin.hostname, "127.0.0.1");
assert.equal(
  studioOrigin.origin,
  origin,
  "isolated loopback Studio origin required",
);
// Keep the Auth service's approved browser origin while serving an immutable
// product build instead of the actively edited development server.
const staticOrigin = process.env.WEBCG_V2_ROUTING_STATIC_ORIGIN;
if (staticOrigin) {
  const target = new URL(staticOrigin);
  assert.equal(target.protocol, "http:");
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(
    target.origin,
    staticOrigin,
    "isolated loopback static origin required",
  );
}
const jwt = (role: string) => {
  const encode = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  const signing = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: 2208988800 })}`;
  return `${signing}.${createHmac("sha256", secrets.jwt).update(signing).digest("base64url")}`;
};
const anon = jwt("anon"),
  admin = jwt("service_role"),
  run = randomUUID().slice(0, 8);
const workspace = `routes-main-${run}`,
  secondWorkspace = `routes-other-${run}`,
  deniedWorkspace = `routes-private-${run}`;
type Account = { id: string; email: string; password: string; token: string };
async function account(role: string): Promise<Account> {
  const email = `routing-${run}-${role}@webcg.local`,
    password = randomBytes(20).toString("base64url");
  const created = await fetch(`${auth}/admin/users`, {
    method: "POST",
    headers: {
      apikey: anon,
      authorization: `Bearer ${admin}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  assert.equal(created.status, 200, "create isolated routing account");
  const id = ((await created.json()) as { id: string }).id;
  const login = await fetch(`${auth}/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200, "actual local Auth password grant");
  return {
    id,
    email,
    password,
    token: ((await login.json()) as { access_token: string }).access_token,
  };
}
const owner = await account("owner"),
  outsider = await account("outsider");
const capabilities: Capability[] = [
  "draft.read",
  "draft.edit",
  "graphic.publish",
  "cuesheet.edit",
  "asset.use",
  "font.register",
  "playout.edit",
];
const pool = createPool(
  `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
);

async function startApi() {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(4184, "127.0.0.1", () =>
      probe.close((e) => (e ? reject(e) : resolve())),
    );
  });
  const log = createWriteStream(`${out}/api-process.log`, { flags: "a" });
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: `${process.cwd()}/apps/api`,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      WEBCG_V2_DATABASE_URL: `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
      WEBCG_V2_AUTH_URL: "http://127.0.0.1:56441",
      WEBCG_V2_AUTH_PUBLIC_KEY: anon,
      WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
      WEBCG_V2_API_PORT: "4184",
      WEBCG_V2_ASSET_ROOT: `${process.cwd()}/.local/v2/assets`,
      WEBCG_V2_FONT_CATALOG: `${process.cwd()}/.local/v2/registered-fonts.json`,
    },
  });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
      try {
        await exited;
      } finally {
        clearTimeout(timeout);
      }
    }
    log.end();
  };
  try {
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null)
        throw Error("API process exited; see local process log");
      try {
        if ((await fetch(`${endpoint}/api/v2/session`)).status === 401)
          return { close };
      } catch {
        /* Starting the disposable local API child. */
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw Error("Local API readiness timeout");
  } catch (error) {
    await close();
    throw error;
  }
}

let server: Awaited<ReturnType<typeof startApi>> | undefined,
  browser: Browser | undefined;
const checks: string[] = [],
  errors: string[] = [],
  resourceRequests: string[] = [],
  responses: Array<{ path: string; status: number }> = [];
const check = (name: string) => {
  checks.push(name);
  console.log(name);
};
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  workspaceId = workspace,
  actor = owner,
): Promise<T> {
  const response = await fetch(
    `${endpoint}/api/v2/workspaces/${workspaceId}${path}`,
    {
      method,
      headers: {
        authorization: `Bearer ${actor.token}`,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  );
  assert(response.ok, `${method} fixture API ${path}: ${response.status}`);
  return response.json() as Promise<T>;
}
const url = (
  path: string,
  workspaceId = workspace,
  query: Record<string, string> = {},
) =>
  `${origin}${path}?${new URLSearchParams({ workspace: workspaceId, ...query })}`;
const locationOf = (page: Page) => {
  const current = new URL(page.url());
  return {
    path: current.pathname,
    search: Object.fromEntries(current.searchParams),
  };
};
async function credentials(page: Page) {
  await page.getByLabel("이메일", { exact: true }).fill(owner.email);
  await page.getByLabel("비밀번호", { exact: true }).fill(owner.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
}
async function navigation(page: Page, name: string) {
  await page
    .getByRole("button", { name: "전체 메뉴 열기", exact: true })
    .click();
  await page.getByRole("link", { name, exact: true }).click();
}
async function cancelledNavigation(page: Page) {
  await page
    .getByRole("button", { name: "전체 메뉴 열기", exact: true })
    .click();
  const event = page.waitForEvent("dialog");
  const click = page
    .getByRole("link", { name: "대시보드", exact: true })
    .click();
  const dialog = await event;
  assert.equal(dialog.type(), "confirm");
  assert.match(dialog.message(), /저장하지 않은/);
  await dialog.dismiss();
  await click;
  await page.keyboard.press("Escape");
}
async function acceptDialog(page: Page, action: () => Promise<unknown>) {
  page.once("dialog", (dialog) => void dialog.accept());
  await action();
}

try {
  await migrate(pool);
  for (const id of [workspace, secondWorkspace])
    await bootstrapWorkspace(pool, {
      workspaceId: id,
      actorId: owner.id,
      jobRole: "producer",
      capabilities,
    });
  await bootstrapWorkspace(pool, {
    workspaceId: deniedWorkspace,
    actorId: outsider.id,
    jobRole: "reporter",
    capabilities: ["draft.read", "asset.use", "cuesheet.edit"],
  });
  server = await startApi();
  browser = await chromium.launch({ headless: true });
  // Each resource is newly created through the real scoped API. Existing
  // accounts, cuesheets, projects and published graphics are never altered.
  const fonts = await api<{ items: RegisteredFont[] }>("/registered-fonts");
  const fontKey = fonts.items.find(
    (f) => f.key.includes("suit") && f.weight === 400 && f.style === "normal",
  )?.key;
  assert(fontKey, "registered local SUIT regular fixture font");
  const font = await api<StoredAsset>("/assets/fonts", "POST", {
    registeredKey: fontKey,
  });
  assert(font.kind === "font");
  const draft = authoringFixture().draft,
    text = findElement(draft.scene.elements, "title");
  assert(text?.type === "text");
  draft.workspaceId = workspace;
  draft.id = "route-draft";
  draft.graphicId = "route-graphic";
  draft.metadata.title = "라우팅 검증 방송 문구";
  draft.metadata.programIds = [];
  text.font = { id: font.id, revision: font.revision };
  text.text = "저장된 문구";
  text.x = 100;
  text.y = 720;
  text.width = 1600;
  text.height = 180;
  text.fontSize = 68;
  draft.scene.elements = [text];
  draft.scene.fonts = [font.descriptor];
  draft.scene.assets = [];
  draft.scene.assetFamilies = [];
  draft.scene.background = "#00000000";
  draft.scene.fields = draft.scene.fields.filter((f) => f.id === "title-field");
  draft.form = draft.form.filter((f) => f.fieldId === "title-field");
  draft.elementMetadata = [
    { nodeId: text.id, label: "라우팅 제목", locked: false },
  ];
  draft.exposedProperties = [];
  await api("/drafts", "POST", { draft });
  const publication = (
    await api<{ publication: GraphicPublication }>(
      `/drafts/${draft.id}/publish`,
      "POST",
      { expectedRevision: 1 },
    )
  ).publication;
  const cueTitle = `직접 열기 큐시트 ${run}`,
    projectTitle = `직접 열기 프로젝트 ${run}`;
  await api("/cuesheets", "POST", {
    id: "route-cue",
    title: cueTitle,
    airDate: "2026-10-03",
  });
  const usage = newUsage(
    "route-cue",
    workspace,
    publication,
    "route-item",
    "라우팅 문구",
  );
  usage.data.values["title-field"] = "저장된 문구";
  await api("/cuesheets/route-cue", "PUT", {
    expectedRevision: 1,
    title: cueTitle,
    airDate: "2026-10-03",
    items: [
      newSection("route-cue", workspace, "route-section", "라우팅 섹션"),
      usage,
    ],
  });
  // The home intentionally merges an assigned cue and its source project. Leave
  // this newly created fixture cue unassigned to exercise the project home link.
  await api("/cuesheets/route-cue/basic-info", "PATCH", {
    expectedRevision: 2,
    changes: { assigneeActorId: null },
  });
  const cue = await api<CuesheetRecord>("/cuesheets/route-cue");
  const { project } = await api<{ project: PlayoutProject }>(
    "/playout-projects",
    "POST",
    {
      id: "route-project",
      title: projectTitle,
      outlet: "1TV",
      cuesheet: { id: "route-cue", expectedRevision: cue.cuesheet.revision },
      layout: {},
    },
  );
  const secondTitle = `다른 작업공간 큐시트 ${run}`;
  await api(
    "/cuesheets",
    "POST",
    { id: "route-cue", title: secondTitle, airDate: null },
    secondWorkspace,
  );
  await api(
    "/cuesheets",
    "POST",
    { id: "route-cue", title: "접근할 수 없는 비공개 큐시트", airDate: null },
    deniedWorkspace,
    outsider,
  );
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
  });
  if (staticOrigin) {
    // Fulfilled document responses have no network address-space metadata.
    // Grant only this disposable context access to the local Auth fixture.
    await context.grantPermissions(["local-network-access"], { origin });
    await context.route(`${origin}/**`, async (route) => {
      const response = await route.fetch({
        url: route.request().url().replace(origin, staticOrigin),
      });
      await route.fulfill({ response });
    });
  }
  await context.route("**/api/v2/**", (route) => {
    resourceRequests.push(new URL(route.request().url()).pathname);
    return route.continue({
      url: route.request().url().replace(origin, endpoint),
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith("/api/v2/"))
      responses.push({ path, status: response.status() });
  });
  const cueUrl = url("/cuesheets/route-cue/", workspace, {
      section: "route-section",
    }),
    projectUrl = url(`/playout/${project.id}/`);
  const cueHeading = () =>
      page.getByRole("heading", { name: cueTitle, exact: true }),
    projectHeading = () =>
      page.getByRole("heading", { name: projectTitle, exact: true });
  const readyCue = async () => {
    const handoff = page.getByRole("dialog", {
      name: "라우팅 섹션 · 의뢰·검토",
      exact: true,
    });
    await expect(handoff).toBeVisible();
    assert.deepEqual(locationOf(page).search, {
      workspace,
      section: "route-section",
    });
    await handoff
      .getByRole("button", { name: "의뢰 창 닫기", exact: true })
      .click();
    await expect(handoff).toHaveCount(0);
    assert.deepEqual(locationOf(page).search, {
      workspace,
      section: "route-section",
    });
    await expect(cueHeading()).toBeVisible();
  };

  await page.goto(cueUrl);
  await expect(
    page.getByRole("heading", { name: "로그인", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".app-shell")).toHaveCount(0);
  assert.deepEqual(locationOf(page), {
    path: "/cuesheets/route-cue/",
    search: { workspace, section: "route-section" },
  });
  await credentials(page);
  await readyCue();
  await page.reload();
  await readyCue();
  assert.deepEqual(locationOf(page).search, {
    workspace,
    section: "route-section",
  });
  await page.goto(projectUrl);
  await expect(projectHeading()).toBeVisible();
  await page.reload();
  await expect(projectHeading()).toBeVisible();
  assert.deepEqual(locationOf(page), {
    path: `/playout/${project.id}/`,
    search: { workspace },
  });
  await expect(page.locator('.app-shell[data-layout="work"]')).toBeVisible();
  await expect(
    page.locator(".mockup-badge, .studio-shell, [data-ui-direction=precision]"),
  ).toHaveCount(0);
  await page.screenshot({ path: `${out}/direct-project.png`, fullPage: true });
  check(
    "Actual Auth admits direct cuesheet/project URLs; detail refresh retains workspace and validated search",
  );

  await page.goto(cueUrl);
  await readyCue();
  await navigation(page, "대시보드");
  await expect(
    page.getByRole("heading", {
      name: "오늘의 방송, 함께 준비해요.",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("link", { name: new RegExp(projectTitle) }).click();
  await expect(projectHeading()).toBeVisible();
  const dashboardProjectUrl = page.url();
  await page.goBack();
  await expect(
    page.getByRole("heading", {
      name: "오늘의 방송, 함께 준비해요.",
      exact: true,
    }),
  ).toBeVisible();
  await page.goBack();
  await readyCue();
  assert.deepEqual(locationOf(page).search, {
    workspace,
    section: "route-section",
  });
  await page.goForward();
  await expect(
    page.getByRole("heading", {
      name: "오늘의 방송, 함께 준비해요.",
      exact: true,
    }),
  ).toBeVisible();
  await page.goForward();
  await expect(projectHeading()).toBeVisible();
  await page.goto(url("/cuesheets/route-cue/", secondWorkspace));
  await expect(
    page.getByRole("heading", { name: secondTitle, exact: true }),
  ).toBeVisible();
  await expect(cueHeading()).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: secondTitle, exact: true }),
  ).toBeVisible();
  assert.equal(locationOf(page).search.workspace, secondWorkspace);
  await page.goBack();
  await expect(projectHeading()).toBeVisible();
  assert.equal(locationOf(page).search.workspace, workspace);
  check(
    "Back/forward retain detail history; the same cuesheet ID resolves independently in each authorized workspace",
  );

  await page.getByRole("button", { name: "계정 메뉴", exact: true }).click();
  await page.getByRole("menuitem", { name: "로그아웃", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "로그인", exact: true }),
  ).toBeVisible();
  await expect(projectHeading()).toHaveCount(0);
  assert.deepEqual(locationOf(page), {
    path: `/playout/${project.id}/`,
    search: { workspace, fromDashboard: "playout:route-project" },
  });
  await credentials(page);
  await expect(projectHeading()).toBeVisible();
  assert.equal(page.url(), dashboardProjectUrl);
  check(
    "Explicit signout hides protected details; same-account actual login resumes the intended project URL",
  );

  const denied = await fetch(
    `${endpoint}/api/v2/workspaces/${deniedWorkspace}/cuesheets/route-cue`,
    {
      headers: { authorization: `Bearer ${owner.token}` },
    },
  );
  assert.equal(denied.status, 403);
  const requestStart = resourceRequests.length;
  await page.goto(url("/cuesheets/route-cue/", deniedWorkspace));
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "이 작업공간에 접근할 권한을 확인하지 못했습니다." }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".app-shell")).toHaveCount(0);
  await expect(
    page.getByText("접근할 수 없는 비공개 큐시트", { exact: true }),
  ).toHaveCount(0);
  assert(
    !resourceRequests
      .slice(requestStart)
      .some((path) =>
        path.startsWith(`/api/v2/workspaces/${deniedWorkspace}/`),
      ),
    "auth gate must not fetch protected workspace resources",
  );
  await page.screenshot({
    path: `${out}/workspace-denied.png`,
    fullPage: true,
  });
  check(
    "A real foreign workspace returns API 403 and remains outside the protected route tree",
  );

  await page.goto(cueUrl);
  await readyCue();
  await page
    .getByRole("button", { name: "그래픽 라우팅 문구", exact: true })
    .click();
  const cueField = page.getByLabel("방송 문구 제목", { exact: true });
  await expect(cueField).toHaveValue("저장된 문구");
  await cueField.fill("큐시트 미저장 입력 보존");
  await expect(cueField).toHaveCount(1);
  const currentCueUrl = page.url();
  await cancelledNavigation(page);
  assert.equal(page.url(), currentCueUrl);
  await expect(cueField).toHaveValue("큐시트 미저장 입력 보존");
  const savedCue = await api<CuesheetRecord>("/cuesheets/route-cue");
  assert.deepEqual(
    savedCue,
    cue,
    "cancelled navigation must not save or discard server inputs",
  );
  await acceptDialog(page, () =>
    page.getByRole("button", { name: "입력 취소", exact: true }).click(),
  );
  await expect(cueField).toHaveValue("저장된 문구");
  await page.goto(projectUrl);
  await expect(projectHeading()).toBeVisible();
  await page
    .getByLabel("작업공간 프리셋", { exact: true })
    .selectOption("작업 수정");
  await page
    .getByRole("button", { name: "타임라인 라우팅 문구", exact: true })
    .click();
  const projectField = page.getByLabel("프로젝트 문구 제목", { exact: true });
  await expect(projectField).toHaveValue("저장된 문구");
  await projectField.fill("프로젝트 미저장 입력 보존");
  await cancelledNavigation(page);
  assert.equal(page.url(), projectUrl);
  await expect(projectField).toHaveValue("프로젝트 미저장 입력 보존");
  assert.deepEqual(
    (await api<{ project: PlayoutProject }>(`/playout-projects/${project.id}`))
      .project,
    project,
  );
  await page.screenshot({
    path: `${out}/dirty-project-cancel.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "초안 버리기", exact: true }).click();
  check(
    "Cuesheet and project route blockers retain unsaved drafts after cancelled navigation and leave API originals unchanged",
  );

  await page.goto(url("/handoff/"));
  await expect(
    page.getByRole("heading", { name: "알림·소통", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() => locationOf(page))
    .toEqual({ path: "/communication/", search: { workspace, tab: "tasks" } });
  await expect(
    page.getByRole("tab", { name: "내 할 일", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "소식", exact: true }).click();
  await expect
    .poll(() => locationOf(page).search)
    .toEqual({ workspace, tab: "news" });
  await page.reload();
  await expect(
    page.getByRole("tab", { name: "소식", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await page.goBack();
  await expect(
    page.getByRole("tab", { name: "내 할 일", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await page.goForward();
  await expect(
    page.getByRole("tab", { name: "소식", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await page.screenshot({
    path: `${out}/communication-news.png`,
    fullPage: true,
  });
  check(
    "Handoff alias replaces its history entry with communication tasks; tab search survives refresh and back/forward",
  );
  await page.goto(url("/cuesheets/"));
  const openBasicInfo = async (title: string) => {
    await page
      .getByRole("button", { name: `${title} 더보기`, exact: true })
      .click();
    await page
      .getByRole("menuitem", { name: "기본 정보 수정", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "큐시트 기본 정보 수정",
      exact: true,
    });
    await expect(dialog.getByLabel("회차명", { exact: true })).toBeEnabled();
    return dialog;
  };
  let basic = await openBasicInfo(cueTitle);
  await expect(basic.getByLabel("담당자", { exact: true })).toHaveValue("");
  const renamed = `담당 방송 ${run}`;
  await basic.getByLabel("회차명", { exact: true }).fill(renamed);
  await basic.getByLabel("담당자", { exact: true }).selectOption(owner.id);
  await basic.getByLabel("방송 일자", { exact: true }).fill("2030-10-03");
  await basic.getByLabel("방송 시간", { exact: true }).fill("18:30");
  const beforeBasic = await api<CuesheetRecord>("/cuesheets/route-cue");
  const remoteTitle = `동시 수정 ${run}`;
  const remoteBasic = await api<CuesheetRecord>(
    "/cuesheets/route-cue/basic-info",
    "PATCH",
    {
      expectedRevision: beforeBasic.cuesheet.revision,
      changes: { title: remoteTitle },
    },
  );
  await basic.getByRole("button", { name: "저장", exact: true }).click();
  await expect(basic.getByRole("alert")).toContainText(
    "다른 사용자가 수정했습니다.",
  );
  await expect(basic.getByLabel("회차명", { exact: true })).toHaveValue(
    renamed,
  );
  await basic
    .getByRole("button", { name: "최신 기본 정보 다시 확인", exact: true })
    .click();
  await expect(basic.getByText(remoteTitle, { exact: true })).toBeVisible();
  await expect(
    basic.getByRole("button", { name: "저장", exact: true }),
  ).toBeEnabled();
  let lostKey: string | undefined;
  await page.route(
    "**/cuesheets/route-cue/basic-info",
    async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      lostKey = route.request().headers()["idempotency-key"];
      const committed = await route.fetch({
        url: route.request().url().replace(origin, endpoint),
      });
      assert.equal(committed.status(), 200);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await basic.getByRole("button", { name: "저장", exact: true }).click();
  await expect(
    basic.getByRole("button", { name: "저장 결과 확인", exact: true }),
  ).toBeEnabled();
  await expect(basic.getByLabel("회차명", { exact: true })).toBeDisabled();
  await page.screenshot({
    path: `${out}/basic-info-recover.png`,
    fullPage: true,
  });
  await basic
    .getByRole("button", { name: "저장 결과 확인", exact: true })
    .click();
  await expect(basic).toHaveCount(0);
  assert(lostKey, "PATCH recovery keeps its operation key");
  const afterBasic = await api<CuesheetRecord>("/cuesheets/route-cue");
  assert.equal(afterBasic.cuesheet.revision, remoteBasic.cuesheet.revision + 1);
  assert.equal(afterBasic.cuesheet.title, renamed);
  assert.equal(afterBasic.cuesheet.assigneeActorId, owner.id);
  assert.equal(afterBasic.cuesheet.airDate, "2030-10-03");
  assert.equal(afterBasic.cuesheet.airTime, "18:30");
  assert.deepEqual(afterBasic.items, beforeBasic.items);
  assert.deepEqual(
    (await api<{ project: PlayoutProject }>(`/playout-projects/${project.id}`))
      .project,
    project,
  );
  basic = await openBasicInfo(renamed);
  await expect(basic.getByLabel("방송 시간", { exact: true })).toHaveValue(
    "18:30",
  );
  await basic.getByLabel("방송 일자", { exact: true }).fill("");
  await expect(basic.getByLabel("방송 시간", { exact: true })).toHaveValue("");
  await expect(basic.getByLabel("방송 시간", { exact: true })).toBeDisabled();
  await basic.getByRole("button", { name: "저장", exact: true }).click();
  await expect(basic).toHaveCount(0);
  const undated = await api<CuesheetRecord>("/cuesheets/route-cue");
  assert.equal(undated.cuesheet.airDate, null);
  assert.equal(undated.cuesheet.airTime, null);
  assert.equal(undated.cuesheet.assigneeActorId, owner.id);
  await page.reload();
  basic = await openBasicInfo(renamed);
  await expect(basic.getByLabel("담당자", { exact: true })).toHaveValue(
    owner.id,
  );
  await basic.getByRole("button", { name: "취소", exact: true }).click();
  check(
    "Original basic-info form stores actual assignment/date/time, preserves fields through 409 review and lost-response recovery, clears dependent time, and leaves frozen project untouched",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify(
      {
        checks,
        errors,
        workspace,
        secondWorkspace,
        deniedWorkspace,
        cuesheetId: "route-cue",
        projectId: project.id,
      },
      null,
      2,
    ),
  );
  // Retain resource references for review without account passwords or JWTs.
  await writeFile(
    `${out}/fixture.json`,
    JSON.stringify(
      {
        workspace,
        secondWorkspace,
        deniedWorkspace,
        cuesheetId: "route-cue",
        projectId: project.id,
        actorId: owner.id,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  console.log(`Passed ${checks.length} current product routing scenarios.`);
} catch (error) {
  for (const [i, context] of (browser?.contexts() ?? []).entries())
    for (const [j, page] of context.pages().entries()) {
      await writeFile(
        `${out}/failure-${i}-${j}.json`,
        JSON.stringify(
          {
            ...locationOf(page),
            body: await page
              .locator("body")
              .innerText()
              .catch(() => "unavailable"),
            errors,
            responses,
          },
          null,
          2,
        ),
      );
      await page
        .screenshot({ path: `${out}/failure-${i}-${j}.png`, fullPage: true })
        .catch(() => {});
    }
  throw error;
} finally {
  try {
    await browser?.close();
  } finally {
    try {
      await server?.close();
    } finally {
      await pool.end();
    }
  }
}
