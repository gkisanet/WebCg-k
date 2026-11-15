/** Reviewed product home/menu with real isolated local Auth/API and new fixtures only. */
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
  type JobRole,
  type PlayoutProject,
  type WorkflowCatalog,
} from "@webcg/contracts";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import type {
  CuesheetRecord,
  CuesheetSummary,
  RegisteredFont,
  StoredAsset,
} from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { authoringFixture } from "./fixtures/authoring";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/current-menu/browser";
const designerOnly = process.argv.includes("--designer");
await mkdir(out, { recursive: true });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as {
  marker: string;
  jwt: string;
  apiDb: string;
};
assert.equal(secrets.marker, "webcg-v2-local-v1");
const origin = "http://127.0.0.1:5278",
  endpoint = "http://127.0.0.1:4185",
  auth = "http://127.0.0.1:56441/auth/v1";
const jwt = (role: string) => {
  const encode = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  const signing = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: 2208988800 })}`;
  return `${signing}.${createHmac("sha256", secrets.jwt).update(signing).digest("base64url")}`;
};
const anon = jwt("anon"),
  admin = jwt("service_role"),
  run = randomUUID().slice(0, 8);
const workspace = `menu-main-${run}`,
  secondWorkspace = `menu-other-${run}`;
type Account = { id: string; email: string; password: string; token: string };
async function account(role: string): Promise<Account> {
  const email = `menu-${run}-${role}@webcg.local`,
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
const roles: JobRole[] = [
  "reporter",
  "producer",
  "designer",
  "operator",
  "engineer",
  "other",
];
const accounts = {} as Record<JobRole | "readonly", Account>;
let owner: Account;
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
    probe.listen(4185, "127.0.0.1", () =>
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
      WEBCG_V2_API_PORT: "4185",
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
const homes: Record<JobRole, string> = {
  reporter: "방송의 순서와 내용을 준비해요.",
  producer: "오늘의 방송, 함께 준비해요.",
  designer: "좋은 화면을 만드는 시간.",
  operator: "오늘의 방송을 이어갑니다.",
  engineer: "안정적인 방송의 시작.",
  other: "함께 방송을 준비합니다.",
};
const defaultMenus: Record<JobRole, string[]> = {
  reporter: ["프로그램", "큐시트", "송출 프로젝트", "보도정보", "구성원·권한"],
  producer: ["프로그램", "큐시트", "송출 프로젝트", "그래픽 묶음", "보도정보"],
  designer: [
    "프로그램",
    "큐시트",
    "송출 프로젝트",
    "그래픽 원본",
    "HTML 그래픽",
    "그래픽 묶음",
    "이미지·자산",
    "폰트",
    "그리드 가이드",
  ],
  operator: ["큐시트", "송출 프로젝트", "연동·출력 장비"],
  engineer: [
    "송출 프로젝트",
    "데이터 소스",
    "AI 작업 설정",
    "AI 모델 관리",
    "API 키 관리",
    "연동·출력 장비",
    "기술 진단·기록",
    "설치 관리",
  ],
  other: [],
};
let current: Account | undefined;
async function enter(
  page: Page,
  actor: Account,
  path = "/dashboard/",
  space = workspace,
) {
  if (current && current.id !== actor.id) {
    await page.getByRole("button", { name: "계정 메뉴", exact: true }).click();
    await page.getByRole("menuitem", { name: "로그아웃", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "로그인", exact: true }),
    ).toBeVisible();
    current = undefined;
  }
  await page.goto(url(path, space));
  if (!current) {
    await expect(
      page.getByRole("heading", { name: "로그인", exact: true }),
    ).toBeVisible();
    await page.getByLabel("이메일", { exact: true }).fill(actor.email);
    await page.getByLabel("비밀번호", { exact: true }).fill(actor.password);
    await page.getByRole("button", { name: "로그인", exact: true }).click();
    current = actor;
  }
}
async function homeReady(page: Page, job: JobRole) {
  await expect(
    page.getByRole("heading", { name: homes[job], exact: true }),
  ).toBeVisible({ timeout: 20000 });
  await expect(
    page.locator('.dashboard [role="status"][aria-label$="불러오는 중"]'),
  ).toHaveCount(0, { timeout: 20000 });
  await expect(page.locator('.dashboard [role="alert"]')).toHaveCount(0);
}
const sidebar = (page: Page) =>
  page.getByRole("complementary", { name: "사이드바", exact: true });
const work = (page: Page) => page.locator(".home-work-panel");
async function switchWorkspace(page: Page, name: string) {
  await page
    .getByRole("button", { name: "작업공간 선택", exact: true })
    .click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
async function refreshGrants(page: Page) {
  await page.getByRole("button", { name: "계정 메뉴", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "권한 새로 확인", exact: true })
    .click();
}
const menuKey = (actor: Account, space = workspace) =>
  `webcg:menu:${JSON.stringify([actor.id, space])}`;
async function preferences(page: Page, actor: Account, space = workspace) {
  return page.evaluate(
    (key) =>
      JSON.parse(localStorage.getItem(key) ?? "null") as {
        hidden: string[];
        favorites: string[];
        order: string[];
      } | null,
    menuKey(actor, space),
  );
}
async function cueFixture(
  actor: Account,
  id: string,
  title: string,
  publication: GraphicPublication,
  airDate: string | null,
) {
  await api("/cuesheets", "POST", { id, title, airDate }, workspace, actor);
  const usage = newUsage(id, workspace, publication, `${id}-item`, "검증 문구");
  await api(
    `/cuesheets/${id}`,
    "PUT",
    {
      expectedRevision: 1,
      title,
      airDate,
      items: [
        newSection(id, workspace, `${id}-section`, `팀 디자인 요청 ${id}`),
        usage,
      ],
    },
    workspace,
    actor,
  );
  return api<CuesheetRecord>(
    `/cuesheets/${id}`,
    "GET",
    undefined,
    workspace,
    actor,
  );
}

async function verify() {
  await migrate(pool);
  for (const role of [...roles, "readonly"])
    accounts[role as JobRole | "readonly"] = await account(role);
  owner = accounts.reporter;
  for (const space of [workspace, secondWorkspace]) {
    await bootstrapWorkspace(
      pool,
      {
        workspaceId: space,
        actorId: owner.id,
        jobRole: "reporter",
        capabilities,
      },
      [
        ...roles
          .filter((role) => role !== "reporter")
          .map((role) => ({
            workspaceId: space,
            actorId: accounts[role].id,
            jobRole: role,
            capabilities,
          })),
        {
          workspaceId: space,
          actorId: accounts.readonly.id,
          jobRole: "designer",
          capabilities: ["draft.read"],
        },
      ],
    );
    // Operator bootstrap creates only new fixture workspaces. Their labels and
    // owner reproduce actual onboarding metadata without touching any existing grant.
    await pool.query(
      "UPDATE v2_authoring.workspaces SET name=$2,outlet='1TV',owner_actor_id=$3 WHERE id=$1",
      [
        space,
        space === workspace
          ? `메뉴 검증 주공간 ${run}`
          : `메뉴 검증 보조공간 ${run}`,
        owner.id,
      ],
    );
  }
  server = await startApi();
  const fonts = await api<{ items: RegisteredFont[] }>("/registered-fonts"),
    fontKey = fonts.items.find(
      (f) => f.key.includes("suit") && f.weight === 400 && f.style === "normal",
    )?.key;
  assert(fontKey);
  const font = await api<StoredAsset>("/assets/fonts", "POST", {
    registeredKey: fontKey,
  });
  assert(font.kind === "font");
  const draft = authoringFixture().draft,
    text = findElement(draft.scene.elements, "title");
  assert(text?.type === "text");
  draft.workspaceId = workspace;
  draft.id = "menu-draft";
  draft.graphicId = "menu-graphic";
  draft.metadata.title = "실제 홈 검증 그래픽";
  draft.metadata.programIds = [];
  text.font = { id: font.id, revision: font.revision };
  text.text = "홈 검증 문구";
  draft.scene.elements = [text];
  draft.scene.fonts = [font.descriptor];
  draft.scene.assets = [];
  draft.scene.assetFamilies = [];
  draft.scene.background = "#00000000";
  draft.scene.fields = draft.scene.fields.filter((f) => f.id === "title-field");
  draft.form = draft.form.filter((f) => f.fieldId === "title-field");
  draft.elementMetadata = [
    { nodeId: text.id, label: "홈 검증 문구", locked: false },
  ];
  draft.exposedProperties = draft.exposedProperties.filter(
    (property) =>
      property.nodeId === text.id && property.property === "fontSize",
  );
  await api("/drafts", "POST", { draft });
  const publication = (
    await api<{ publication: GraphicPublication }>(
      `/drafts/${draft.id}/publish`,
      "POST",
      { expectedRevision: 1 },
    )
  ).publication;
  const cueTitles = {} as Record<JobRole, string>,
    projectTitles = {} as Record<JobRole, string>;
  for (const role of roles) {
    cueTitles[role] = `실제 담당 ${role} 큐시트 ${run}`;
    projectTitles[role] = `실제 담당 ${role} 프로젝트 ${run}`;
    const cue = await cueFixture(
      accounts[role],
      `cue-${role}`,
      cueTitles[role],
      publication,
      "2088-10-03",
    );
    assert.equal(cue.cuesheet.assigneeActorId, accounts[role].id);
    const created = await api<{ project: PlayoutProject }>(
      "/playout-projects",
      "POST",
      {
        id: `project-${role}`,
        title: projectTitles[role],
        outlet: "1TV",
        cuesheet: {
          id: `cue-${role}`,
          expectedRevision: cue.cuesheet.revision,
        },
        layout: {},
      },
      workspace,
      accounts[role],
    );
    assert.equal(created.project.assigneeActorId, accounts[role].id);
  }
  let reporterCue = await api<CuesheetRecord>("/cuesheets/cue-reporter");
  reporterCue = await api<CuesheetRecord>(
    "/cuesheets/cue-reporter/basic-info",
    "PATCH",
    {
      expectedRevision: reporterCue.cuesheet.revision,
      changes: { airTime: "09:30" },
    },
  );
  reporterCue = await api<CuesheetRecord>("/cuesheets/cue-reporter", "PUT", {
    expectedRevision: reporterCue.cuesheet.revision,
    title: reporterCue.cuesheet.title,
    airDate: reporterCue.cuesheet.airDate,
    items: [
      ...reporterCue.items,
      newSection(
        "cue-reporter",
        workspace,
        "cue-reporter-new-section",
        "최신 팀 디자인 요청",
      ),
      newUsage(
        "cue-reporter",
        workspace,
        publication,
        "reporter-new-item",
        "새 요청 문구",
      ),
    ],
  });
  const legacyCue = await cueFixture(
    owner,
    "cue-legacy",
    `미배정 과거형 원본 ${run}`,
    publication,
    null,
  );
  await pool.query(
    "UPDATE v2_authoring.cuesheets SET document=document-'assigneeActorId' WHERE workspace_id=$1 AND id='cue-legacy'",
    [workspace],
  );
  const unassigned = await cueFixture(
    owner,
    "cue-unassigned",
    `담당 해제 원본 ${run}`,
    publication,
    null,
  );
  await api("/cuesheets/cue-unassigned/basic-info", "PATCH", {
    expectedRevision: unassigned.cuesheet.revision,
    changes: { assigneeActorId: null },
  });
  const legacyProject = (
    await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
      id: "project-legacy",
      title: `미배정 과거형 프로젝트 ${run}`,
      outlet: "1TV",
      cuesheet: {
        id: "cue-legacy",
        expectedRevision: legacyCue.cuesheet.revision,
      },
      layout: {},
    })
  ).project;
  await pool.query(
    "UPDATE v2_authoring.playout_preparations SET document=document-'assigneeActorId' WHERE workspace_id=$1 AND id=$2",
    [workspace, legacyProject.id],
  );
  const workflow = await api<WorkflowCatalog>(
      "/cuesheets/cue-reporter/workflow",
    ),
    section = workflow.sections.find(
      (item) => item.sectionId === "cue-reporter-section",
    );
  assert(section);
  await api(
    "/cuesheets/cue-reporter/workflow/cue-reporter-section/handoff",
    "PUT",
    {
      action: "request",
      expectedRevision: 0,
      fingerprint: section.fingerprint,
      body: "목업 내 할 일 위치에서 실제 의뢰를 확인합니다.",
      attachments: [],
    },
  );
  const newerSection = workflow.sections.find(
    (item) => item.sectionId === "cue-reporter-new-section",
  );
  assert(newerSection);
  await api(
    "/cuesheets/cue-reporter/workflow/cue-reporter-new-section/handoff",
    "PUT",
    {
      action: "request",
      expectedRevision: 0,
      fingerprint: newerSection.fingerprint,
      body: "같은 회차의 별도 섹션 요청은 홈에서 최신 요청 하나로 표시합니다.",
      attachments: [],
    },
  );
  const noticeTitle = `실제 팀 공지 ${run}`;
  await api("/communication/commands", "POST", {
    command: "create",
    kind: "announcement",
    title: noticeTitle,
    body: "실제 게시 원본의 팀 공지",
    effectiveDate: null,
    target: {
      kind: "graphic",
      id: publication.definition.id,
      source: "publication",
      revision: publication.definition.revision,
    },
  });

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
  });
  let failOwnCues = false;
  await context.route("**/api/v2/**", (route) => {
    const currentUrl = new URL(route.request().url());
    resourceRequests.push(currentUrl.pathname);
    if (
      failOwnCues &&
      currentUrl.pathname.endsWith("/cuesheets") &&
      currentUrl.searchParams.has("assigneeActorId")
    )
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "fixture_unavailable" } }),
      });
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
  for (const role of designerOnly ? (["designer"] as const) : roles) {
    await enter(page, accounts[role]);
    await homeReady(page, role);
    const links = await sidebar(page)
      .getByRole("navigation", { name: "업무 메뉴" })
      .getByRole("link")
      .evaluateAll((items) =>
        items.map((item) => item.getAttribute("aria-label") ?? ""),
      );
    assert.deepEqual(
      links.map((item) => item.trim()).sort(),
      ["대시보드", "아카이브", "알림·소통", ...defaultMenus[role]].sort(),
      `${role} default menus`,
    );
    if (designerOnly) {
      await page.screenshot({
        path: `${out}/home-${role}.png`,
        fullPage: true,
      });
      check("Designer default sidebar includes cuesheets and playout projects");
      continue;
    }
    await expect(page.locator(".home-work-panel")).toBeVisible();
    await expect(
      page.locator(".dashboard-aside .home-schedule-panel"),
    ).toBeVisible();
    await expect(page.locator(".dashboard-aside .notice-panel")).toBeVisible();
    await expect(page.getByText(noticeTitle, { exact: true })).toBeVisible();
    await expect(
      page.getByText("확인된 출력 0개", { exact: true }),
    ).toBeVisible();
    if (role === "operator")
      await expect(
        work(page).getByText(projectTitles[role], { exact: true }),
      ).toBeVisible();
    else if (role !== "engineer") {
      await expect(
        work(page).getByText(cueTitles[role], { exact: true }),
      ).toBeVisible();
      await expect(
        work(page).getByText(projectTitles[role], { exact: true }),
      ).toHaveCount(0);
    } else
      await expect(
        work(page).getByText("장비 점검 연결 준비", { exact: true }),
      ).toBeVisible();
    await expect(
      work(page).getByText("미배정 과거형", { exact: false }),
    ).toHaveCount(0);
    await expect(
      work(page).getByText("담당 해제 원본", { exact: false }),
    ).toHaveCount(0);
    if (role === "designer")
      await expect(
        work(page).getByText("팀 디자인 요청 cue-reporter", { exact: true }),
      ).toHaveCount(0);
    if (role === "designer") {
      await expect(
        work(page).getByText("최신 팀 디자인 요청", { exact: true }),
      ).toBeVisible();
      await expect(
        work(page).locator('[data-home-key^="request:"]'),
      ).toHaveCount(1);
    }
    await page.screenshot({ path: `${out}/home-${role}.png`, fullPage: true });
  }

  const designerCuePath = "/cuesheets/cue-designer";
  const designerCue = await api<CuesheetRecord>(designerCuePath);
  const second = newUsage(
    "cue-designer",
    workspace,
    publication,
    "designer-second",
    "디자이너 순서 검증",
  );
  await api(designerCuePath, "PUT", {
    expectedRevision: designerCue.cuesheet.revision,
    title: designerCue.cuesheet.title,
    airDate: designerCue.cuesheet.airDate,
    items: [...designerCue.items, second],
  });
  const pinnedProject = await api<{ project: PlayoutProject }>(
    "/playout-projects/project-designer",
  );
  if (current?.id !== accounts.designer.id)
    await enter(page, accounts.designer);
  await homeReady(page, "designer");
  await sidebar(page)
    .getByRole("link", { name: "송출 프로젝트", exact: true })
    .click();
  await expect(
    page.getByRole("link", { name: projectTitles.designer, exact: true }),
  ).toBeVisible();
  await sidebar(page)
    .getByRole("link", { name: "큐시트", exact: true })
    .click();
  await page
    .getByLabel("큐시트 검색", { exact: true })
    .fill(cueTitles.designer);
  await page
    .getByRole("link", { name: cueTitles.designer, exact: true })
    .click();
  await page
    .getByRole("button", { name: `그래픽 ${second.title}`, exact: true })
    .click();
  await page
    .getByRole("button", { name: "선택 항목 위로", exact: true })
    .click();
  const move = page.getByRole("dialog", {
    name: "배치 변경 확인",
    exact: true,
  });
  await move.getByRole("button", { name: "배치 저장", exact: true }).click();
  await expect(move).not.toBeVisible();
  assert.deepEqual(
    (await api<CuesheetRecord>(designerCuePath)).items.map((item) => item.id),
    ["cue-designer-section", second.id, "cue-designer-item"],
  );
  await page.getByRole("button", { name: "이번만 편집", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "이번만 편집", exact: true });
  await editor
    .getByRole("button", { name: "레이어 선택: 홈 검증 문구", exact: true })
    .click();
  await editor
    .getByLabel("홈 검증 문구 · 글자 크기", { exact: true })
    .fill("72");
  await editor
    .getByRole("button", { name: "이번 항목에 적용", exact: true })
    .click();
  await expect(editor).not.toBeVisible();
  await page.getByRole("button", { name: "항목 저장", exact: true }).click();
  await expect(
    page.getByText(
      "항목을 저장했습니다. 기존 송출 프로젝트의 고정본은 유지됩니다.",
      {
        exact: true,
      },
    ),
  ).toBeVisible();
  const savedDesignerCue = await api<CuesheetRecord>(designerCuePath);
  const edited = savedDesignerCue.items.find((item) => item.id === second.id);
  assert(edited && !("kind" in edited));
  assert.equal(edited.instance.overrides["title-size"], 72);
  assert.deepEqual(
    savedDesignerCue.items.find((item) => item.id === "cue-designer-item"),
    designerCue.items.find((item) => item.id === "cue-designer-item"),
  );
  assert.deepEqual(
    (
      await api<{ project: PlayoutProject }>(
        "/playout-projects/project-designer",
      )
    ).project,
    pinnedProject.project,
  );
  assert.deepEqual(
    await api<GraphicPublication>(
      `/publications/${publication.definition.id}/revisions/1`,
    ),
    publication,
  );
  await page.reload();
  await page
    .getByRole("button", { name: `그래픽 ${second.title}`, exact: true })
    .click();
  await page.getByRole("button", { name: "이번만 편집", exact: true }).click();
  await editor
    .getByRole("button", { name: "레이어 선택: 홈 검증 문구", exact: true })
    .click();
  await expect(
    editor.getByLabel("홈 검증 문구 · 글자 크기", { exact: true }),
  ).toHaveValue("72");
  await expect(editor.locator(".playout-preview")).toHaveAttribute(
    "data-status",
    "ready",
    { timeout: 20000 },
  );
  await page.screenshot({
    path: `${out}/designer-cue-edit.png`,
    fullPage: true,
  });
  await editor.getByRole("button", { name: "닫기", exact: true }).click();
  check(
    "Designer default menus open playout/cuesheets; graphic order and this-use-only edits persist while the other item, publication and pinned project remain unchanged",
  );

  await enter(page, accounts.readonly, "/cuesheets/cue-designer/");
  await page
    .getByRole("button", { name: `그래픽 ${second.title}`, exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "선택 항목 위로", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "항목 저장", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "이번만 편집", exact: true }).click();
  await editor
    .getByRole("button", { name: "레이어 선택: 홈 검증 문구", exact: true })
    .click();
  await expect(
    editor.getByLabel("홈 검증 문구 · 글자 크기", { exact: true }),
  ).toBeDisabled();
  await expect(
    editor.getByRole("button", { name: "이번 항목에 적용", exact: true }),
  ).toBeDisabled();
  await editor.getByRole("button", { name: "닫기", exact: true }).click();
  const readonlyEdit = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}${designerCuePath}`,
    {
      method: "PUT",
      headers: {
        authorization: `Bearer ${accounts.readonly.token}`,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify({
        expectedRevision: savedDesignerCue.cuesheet.revision,
        title: savedDesignerCue.cuesheet.title,
        airDate: savedDesignerCue.cuesheet.airDate,
        items: savedDesignerCue.items,
      }),
    },
  );
  assert.equal(readonlyEdit.status, 403);
  assert.deepEqual(
    await api<CuesheetRecord>(designerCuePath),
    savedDesignerCue,
  );
  check(
    "Read-only designer access keeps graphic ordering and this-use-only editing disabled in UI and denied by the server",
  );

  if (designerOnly) {
    assert.deepEqual(errors, []);
    await writeFile(
      `${out}/designer-acceptance.json`,
      JSON.stringify({ run, workspace, checks, errors }, null, 2),
    );
    console.log(`Passed ${checks.length} designer access/editing scenarios.`);
    return;
  }

  await enter(page, accounts.readonly);
  await homeReady(page, "designer");
  for (const label of ["이미지·자산", "폰트", "구성원·권한"])
    await expect(
      sidebar(page).getByRole("link", { name: label, exact: true }),
    ).toHaveCount(0);
  await page.goto(url("/settings/members/"));
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "이 페이지에 접근할 권한이 없습니다." }),
  ).toBeVisible();
  await expect(page.getByText("공간·초대 관리", { exact: true })).toHaveCount(
    0,
  );
  check(
    "Six actual job roles retain their reviewed home and default menus; management and read-only capabilities do not invent another job home",
  );

  await enter(page, owner);
  await homeReady(page, "reporter");
  await expect(
    work(page).getByText(cueTitles.designer, { exact: true }),
  ).toHaveCount(0);
  await expect(
    work(page).getByText("2088-10-03 · 09:30", { exact: true }),
  ).toBeVisible();
  const ownRow = work(page).locator('[data-home-key="cuesheets:cue-reporter"]');
  const ownHref = await ownRow.getAttribute("href");
  assert(ownHref);
  assert.equal(
    new URL(ownHref, origin).searchParams.get("fromDashboard"),
    "cuesheets:cue-reporter",
  );
  await page.goto(
    url("/dashboard/", workspace, { item: "cuesheets:cue-reporter" }),
  );
  await homeReady(page, "reporter");
  await expect
    .poll(() =>
      page.evaluate(() =>
        document.activeElement?.getAttribute("data-home-key"),
      ),
    )
    .toBe("cuesheets:cue-reporter");
  const mine = await api<{ items: CuesheetSummary[] }>(
    `/cuesheets?assigneeActorId=${owner.id}&limit=1`,
  );
  assert.equal(mine.items.length, 1);
  assert.equal(mine.items[0]?.assigneeActorId, owner.id);
  failOwnCues = true;
  await page.reload();
  await expect(
    work(page)
      .getByRole("alert")
      .filter({ hasText: "내 큐시트 자료를 불러오지 못했습니다." }),
  ).toBeVisible();
  await expect(
    work(page).getByText("현재 맡은 작업이 없습니다", { exact: true }),
  ).toHaveCount(0);
  failOwnCues = false;
  await work(page)
    .getByRole("button", { name: "다시 확인", exact: true })
    .click();
  await homeReady(page, "reporter");
  await expect(
    work(page).getByText(cueTitles.reporter, { exact: true }),
  ).toBeVisible();
  check(
    "Home projects exact actor assignment, rejects legacy/unassigned and other assignees, deduplicates source cues and distinguishes real service failure from an empty list",
  );

  await page.goto(url("/preferences/"));
  await expect(
    page.getByRole("heading", { name: "개인 설정", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "어둡게", exact: true }).click();
  await page.getByRole("button", { name: "청록", exact: true }).click();
  await page
    .getByRole("button", { name: "큐시트 숨기기", exact: true })
    .click();
  await page
    .getByRole("button", { name: "이미지·자산 즐겨찾기", exact: true })
    .click();
  await page
    .getByRole("button", { name: "프로그램 아래로", exact: true })
    .click();
  await page
    .getByRole("button", { name: "프로그램 아래로", exact: true })
    .click();
  await expect(
    sidebar(page).getByRole("link", { name: "큐시트", exact: true }),
  ).toHaveCount(0);
  await expect(
    sidebar(page)
      .locator(".nav-group")
      .filter({ hasText: "즐겨찾기" })
      .getByRole("link", { name: "이미지·자산", exact: true }),
  ).toBeVisible();
  await expect
    .poll(async () => {
      const saved = await preferences(page, owner);
      return (
        saved?.hidden.includes("cuesheets") &&
        saved.favorites.includes("images") &&
        saved.order.indexOf("playout") < saved.order.indexOf("programs")
      );
    })
    .toBe(true);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "어둡게", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("button", { name: "청록", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    sidebar(page).getByRole("link", { name: "큐시트", exact: true }),
  ).toHaveCount(0);
  await page.goto(url("/pages/"));
  await expect(
    page.locator(".directory-card").getByRole("link", { name: /^큐시트 / }),
  ).toBeVisible();
  await page
    .locator(".directory-card")
    .getByRole("link", { name: /^큐시트 / })
    .click();
  await expect(
    page.getByRole("heading", { name: "큐시트", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: `${out}/hidden-menu-still-authorized.png`,
    fullPage: true,
  });
  check(
    "Reviewed preference controls persist hide/favorite/group order/theme/color; hiding a menu leaves its authorized directory route available",
  );

  await switchWorkspace(page, `메뉴 검증 보조공간 ${run}`);
  await homeReady(page, "reporter");
  assert.equal(locationOf(page).search.workspace, secondWorkspace);
  await expect(
    sidebar(page).getByRole("link", { name: "큐시트", exact: true }),
  ).toBeVisible();
  await expect(
    sidebar(page).getByRole("link", { name: "이미지·자산", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.locator(".app-shell")).toHaveCSS(
    "--identity",
    "oklch(0.48 0.025 260)",
  );
  await expect(
    work(page).getByText("현재 맡은 작업이 없습니다", { exact: true }),
  ).toBeVisible();
  await expect(
    work(page).getByText(cueTitles.reporter, { exact: true }),
  ).toHaveCount(0);
  await switchWorkspace(page, `메뉴 검증 주공간 ${run}`);
  await homeReady(page, "reporter");
  await expect(
    sidebar(page).getByRole("link", { name: "큐시트", exact: true }),
  ).toHaveCount(0);
  await enter(page, accounts.designer);
  await homeReady(page, "designer");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await expect(page.locator(".app-shell")).toHaveCSS(
    "--identity",
    "oklch(0.48 0.17 295)",
  );
  assert.deepEqual(await preferences(page, accounts.designer), {
    favorites: [],
    hidden: [],
    order: [],
  });
  await enter(page, owner);
  await homeReady(page, "reporter");
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.locator(".app-shell")).toHaveCSS(
    "--identity",
    "oklch(0.48 0.025 260)",
  );
  await expect(
    sidebar(page).getByRole("link", { name: "큐시트", exact: true }),
  ).toHaveCount(0);
  check(
    "The actual workspace selector isolates per-workspace menus while retaining account theme/color; different-account login keeps its own profile and menu",
  );

  for (const path of ["/dashboard/", "/preferences/", "/pages/"]) {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(url(path));
    if (path === "/dashboard/") await homeReady(page, "reporter");
    else await expect(page.locator("main h1")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      )
      .toBeLessThanOrEqual(1);
    await page.screenshot({
      path: `${out}/mobile-${path.split("/")[1]}.png`,
      fullPage: true,
    });
  }
  await page.getByRole("button", { name: "메뉴 열기", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "WebCG", exact: true });
  await expect(drawer).toBeVisible();
  await drawer
    .getByRole("button", { name: "작업공간 선택", exact: true })
    .click();
  await expect(page.getByRole("menu")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(
    drawer.getByRole("link", { name: "큐시트", exact: true }),
  ).toHaveCount(0);
  await drawer.getByRole("link", { name: "개인 설정", exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "개인 설정", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
  check(
    "Reviewed dashboard, preference and directory panels fit 390px; the mobile drawer honors the same customized menu and keyboard-safe route close",
  );

  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'asset.use') WHERE workspace_id=$1 AND actor_id=$2",
    [workspace, owner.id],
  );
  await refreshGrants(page);
  await expect(
    sidebar(page).getByRole("link", { name: "이미지·자산", exact: true }),
  ).toHaveCount(0);
  assert(
    (await preferences(page, owner))?.favorites.includes("images"),
    "saved favorite remains a preference, never an authorization grant",
  );
  await page.goto(url("/assets/"));
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "이 페이지에 접근할 권한이 없습니다." }),
  ).toBeVisible();
  await expect(
    page.getByText("이미지·자산 기능은 실제 서버 연결을 준비 중입니다.", {
      exact: true,
    }),
  ).toHaveCount(0);
  await page.goto(url("/pages/"));
  await page.getByLabel("전체 메뉴 검색", { exact: true }).fill("이미지·자산");
  await expect(
    page.getByRole("heading", { name: "검색 결과가 없습니다", exact: true }),
  ).toBeVisible();
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities='{}' WHERE workspace_id=$1 AND actor_id=$2",
    [workspace, owner.id],
  );
  // Background unread polling may already revoke the shell and its account
  // menu. A direct refresh always asks actual Auth/API for current access.
  await page.reload();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "이 작업공간에 접근할 권한을 확인하지 못했습니다." }),
  ).toBeVisible();
  await expect(page.locator(".app-shell")).toHaveCount(0);
  const before = resourceRequests.length;
  await page.goto(url("/preferences/"));
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "이 작업공간에 접근할 권한을 확인하지 못했습니다." }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "개인 설정", exact: true }),
  ).toHaveCount(0);
  assert(
    !resourceRequests
      .slice(before)
      .some((path) => path.startsWith(`/api/v2/workspaces/${workspace}/`)),
  );
  const denied = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}/cuesheets/cue-reporter`,
    { headers: { authorization: `Bearer ${owner.token}` } },
  );
  assert.equal(denied.status, 403);
  await page.screenshot({
    path: `${out}/revoked-workspace.png`,
    fullPage: true,
  });
  check(
    "Real capability revocation removes a saved asset favorite and blocks its direct URL; confirmed read revocation clears the shell and denies protected API resources",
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
        actorIds: Object.fromEntries(
          Object.entries(accounts).map(([role, actor]) => [role, actor.id]),
        ),
      },
      null,
      2,
    ),
  );
  console.log(`Passed ${checks.length} current product home/menu scenarios.`);
}
try {
  await verify();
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
