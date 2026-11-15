/** Current graphic workflow with actual local Auth/API and new fixtures only. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, expect, type Page } from "@playwright/test";
import type {
  Capability,
  GraphicPublication,
  ProgramDesignVersion,
} from "@webcg/contracts";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import { emptyStaticEditorDraft } from "../../apps/studio/src/connected/graphic-editor/static-editor-save";
import { connectedSearchParams } from "../../apps/studio/src/connected/shell/route-search";
import type {
  Page as ApiPage,
  DraftRecord,
  Program,
} from "../../apps/studio/src/services/api";
import { verifyCurrentGraphicOutput } from "./local-current-graphic-output";
import { verifyLinkedCueEditing } from "./local-linked-cue-editing";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/current-graphic/browser";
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
  endpoint = "http://127.0.0.1:4186",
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
const workspace = `graphic-main-${run}`;
type Account = { id: string; email: string; password: string; token: string };
async function account(role: string): Promise<Account> {
  const email = `graphic-${run}-${role}@webcg.local`,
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
  assert.equal(created.status, 200, "create isolated graphic account");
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
  reader = await account("reader");
const capabilities: Capability[] = [
  "draft.read",
  "draft.edit",
  "graphic.publish",
  "asset.upload",
  "asset.use",
  "font.register",
  "cuesheet.edit",
  "playout.edit",
];
const pool = createPool(
  `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
);

async function startApi() {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(4186, "127.0.0.1", () =>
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
      WEBCG_V2_API_PORT: "4186",
      WEBCG_V2_ASSET_ROOT: `${process.cwd()}/.local/v2/assets`,
      WEBCG_V2_FONT_CATALOG: `${process.cwd()}/.local/v2/registered-fonts.json`,
    },
  });
  const closed = once(child, "close");
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
      try {
        await closed;
      } finally {
        clearTimeout(timeout);
      }
    } else await closed;
    log.end();
    await finished(log);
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
    search: Object.fromEntries(connectedSearchParams(current.search)),
  };
};
async function credentials(page: Page) {
  await page.getByLabel("이메일", { exact: true }).fill(owner.email);
  await page.getByLabel("비밀번호", { exact: true }).fill(owner.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
}
async function designVersion(programId: string, themeId: string) {
  const catalog = await api<{ versions: ProgramDesignVersion[] }>(
    `/programs/${programId}/designs`,
  );
  const design = catalog.versions.find((value) => value.id === themeId);
  assert(
    design && design.programId === programId,
    "exact selected design exists in the actual catalog",
  );
  return design;
}

async function saved(page: Page, draftId: string) {
  const response = page.waitForResponse(
    (value) =>
      value.request().method() === "PUT" &&
      new URL(value.url()).pathname.endsWith(`/drafts/${draftId}`),
  );
  await page.getByRole("button", { name: "저장", exact: true }).click();
  assert.equal((await response).status(), 200);
  await expect(page.locator(".ga-save-actions")).toContainText("저장됨");
  return api<DraftRecord>(`/drafts/${draftId}`);
}
async function addContent(
  page: Page,
  text: string,
  file = "guide-photo-640.png",
) {
  await page.getByRole("button", { name: "텍스트", exact: true }).click();
  await page.getByRole("textbox", { name: "문구", exact: true }).fill(text);
  await connectInput(page, "방송 문구");
  await page.getByRole("button", { name: "이미지", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "이미지 선택", exact: true });
  await expect(dialog).toBeVisible();
  await dialog
    .getByLabel("내 이미지 파일", { exact: true })
    .setInputFiles(`tests/v2/fixtures/assets/${file}`);
  const apply = dialog.getByRole("button", {
    name: "이미지 적용",
    exact: true,
  });
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(dialog).toHaveCount(0);
  await connectInput(page, "방송 사진");
  await page.getByRole("spinbutton", { name: "X", exact: true }).fill("1080");
  await page.getByRole("spinbutton", { name: "X", exact: true }).blur();
  await expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "true",
  );
}
async function connectInput(page: Page, label: string) {
  await page
    .getByRole("button", { name: "큐시트 입력 관리", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "새 입력 만들기", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "큐시트 입력 만들기",
    exact: true,
  });
  await dialog.getByLabel("입력 이름", { exact: true }).fill(label);
  await dialog.getByRole("button", { name: "입력 연결", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("status", { name: "이번만 편집 범위" }),
  ).toContainText("내용과 디자인을 수정");
  await expect(page.locator(".ga-exposed-options")).toHaveCount(0);
}
async function editTextSelection(page: Page) {
  await page
    .getByRole("button", { name: "레이어 선택: 텍스트 1", exact: true })
    .click();
}
async function editText(page: Page, text: string) {
  await editTextSelection(page);
  await page.getByRole("textbox", { name: "문구", exact: true }).fill(text);
}
async function loseResponse(
  page: Page,
  path: string,
  method: string,
  commit: boolean,
) {
  const captured = { key: "", body: null as unknown, dropped: false };
  const pattern = `**/api/v2/workspaces/${workspace}${path}`;
  await page.route(pattern, async (route) => {
    if (captured.dropped || route.request().method() !== method)
      return route.fallback();
    captured.dropped = true;
    captured.key = route.request().headers()["idempotency-key"] ?? "";
    captured.body = JSON.parse(route.request().postData() ?? "null");
    if (commit) {
      const response = await route.fetch({
        url: route.request().url().replace(origin, endpoint),
      });
      assert.equal(
        response.status(),
        path.endsWith("/publish") ? 201 : 200,
        "the actual server committed before the response was lost",
      );
    }
    await route.abort("failed");
  });
  return { captured, close: () => page.unroute(pattern) };
}
async function publication(page: Page, draftId: string) {
  await page.getByRole("button", { name: "게시", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "그래픽 게시", exact: true });
  await expect(
    dialog.getByRole("button", { name: "게시본 만들기", exact: true }),
  ).toBeEnabled();
  const response = page.waitForResponse(
    (value) =>
      value.request().method() === "POST" &&
      new URL(value.url()).pathname.endsWith(`/drafts/${draftId}/publish`),
  );
  await dialog
    .getByRole("button", { name: "게시본 만들기", exact: true })
    .click();
  const actual = await response;
  assert.equal(actual.status(), 201);
  await expect(dialog).toHaveCount(0);
  return ((await actual.json()) as { publication: GraphicPublication })
    .publication;
}

try {
  await migrate(pool);
  await bootstrapWorkspace(
    pool,
    {
      workspaceId: workspace,
      actorId: owner.id,
      jobRole: "designer",
      capabilities,
    },
    [
      {
        workspaceId: workspace,
        actorId: reader.id,
        jobRole: "reporter",
        capabilities: ["draft.read", "asset.use"],
      },
    ],
  );
  server = await startApi();
  const programId = "graphic-program",
    slotId = "headline",
    themeId = randomUUID();
  const program = (
    await api<{ program: Program }>("/programs", "POST", {
      id: programId,
      title: `제작 검증 프로그램 ${run}`,
      slots: [{ id: slotId, name: "긴급 제목" }],
    })
  ).program;
  await api(`/programs/${programId}/designs`, "POST", {
    id: themeId,
    title: "실제 제작 디자인",
  });
  const gridId = randomUUID(),
    gridTitle = `실제 제작 그리드 ${run}`;
  const gridRecord = await api(`/catalog/grid`, "POST", {
    id: gridId,
    scope: "workspace",
    value: {
      kind: "grid",
      title: gridTitle,
      description: "이 검사 작업공간의 편집용 가이드",
      width: 1920,
      height: 1080,
      columns: 4,
      rows: 3,
      safePercent: 5,
    },
  });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
  });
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
  await page.goto(url("/graphics/"));
  await expect(
    page.getByRole("heading", { name: "로그인", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".app-shell")).toHaveCount(0);
  await credentials(page);
  await expect(
    page.getByRole("heading", { name: /^그래픽 원본\s+\d+$/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: "아직 등록된 항목이 없습니다",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.locator(".resource-detail-placeholder")).toBeVisible();
  await expect(
    page.locator(".mockup-badge, .studio-shell, [data-ui-direction=precision]"),
  ).toHaveCount(0);
  check(
    "Actual local login preserves the graphics URL; a new workspace displays the approved empty collection and detail placeholder",
  );

  await page.goto(
    url("/graphics/new/edit/", workspace, {
      program: programId,
      theme: themeId,
      slot: slotId,
    }),
  );
  const bookmarkCreation = page.getByRole("dialog", {
    name: "새 그래픽",
    exact: true,
  });
  await expect(bookmarkCreation).toBeVisible();
  assert.equal(locationOf(page).path, "/graphics/");
  assert.equal(locationOf(page).search.workspace, workspace);
  await expect(
    bookmarkCreation.getByLabel("프로그램", { exact: true }),
  ).toHaveValue(programId);
  await expect(
    bookmarkCreation.getByLabel("디자인 테마 (선택)", { exact: true }),
  ).toHaveValue(themeId);
  await expect(
    bookmarkCreation.getByLabel("그래픽 용도", { exact: true }),
  ).toHaveValue(slotId);
  assert.equal(
    (await api<ApiPage<unknown>>("/drafts?limit=100")).items.length,
    0,
  );
  await bookmarkCreation
    .getByRole("button", { name: "취소", exact: true })
    .click();
  await expect(bookmarkCreation).toHaveCount(0);
  assert.equal(
    (await api<ApiPage<unknown>>("/drafts?limit=100")).items.length,
    0,
  );
  check(
    "The new-graphic bookmark opens the existing creation dialog with program/theme/slot preserved and creates no source when cancelled",
  );

  await page.getByRole("button", { name: "새 그래픽", exact: true }).click();
  const creation = page.getByRole("dialog", { name: "새 그래픽", exact: true });
  const title = `실제 정적 제작 ${run}`;
  await creation.getByLabel("그래픽 이름", { exact: true }).fill(title);
  await creation
    .getByLabel("프로그램", { exact: true })
    .selectOption(program.id);
  await creation
    .getByLabel("디자인 테마 (선택)", { exact: true })
    .selectOption(themeId);
  await creation
    .getByLabel("그래픽 용도", { exact: true })
    .selectOption(slotId);
  const createdResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/drafts"),
  );
  await creation
    .getByRole("button", { name: "그래픽 만들기", exact: true })
    .click();
  const created = await createdResponse;
  assert.equal(created.status(), 201);
  const initial = (await created.json()) as DraftRecord;
  const draftId = initial.draft.id,
    graphicId = initial.draft.graphicId;
  await expect(
    page.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
  assert.match(
    locationOf(page).path,
    new RegExp(`/graphics/${draftId}/edit/?$`),
  );
  assert.equal(locationOf(page).search.workspace, workspace);
  assert.equal(initial.access.scope, "workspace");
  assert.equal(initial.draft.editorSource?.document.elements.length, 0);
  const pending = await designVersion(programId, themeId);
  assert.deepEqual(pending.pendingMappings, [
    { key: slotId, title: "긴급 제목", graphicId, revision: null },
  ]);
  check(
    "The original creation dialog saves an empty real source and selected program/theme/slot as a next-publication pending binding",
  );

  await addContent(page, "웹 리허설 실제 방송 문구");
  let record = await saved(page, draftId);
  assert.equal(record.draft.editorSource?.document.elements.length, 2);
  const photo = record.draft.editorSource?.document.elements.find(
    (node) => node.type === "image",
  );
  assert(
    photo?.type === "image" &&
      photo.source.includes(`/api/v2/workspaces/${workspace}/assets/`),
  );
  assert.equal(
    record.draft.editorSource?.document.elements.find(
      (node) => node.type === "text",
    )?.text,
    "웹 리허설 실제 방송 문구",
  );
  await page.screenshot({
    path: `${out}/actual-static-editor.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "사각형", exact: true }).click();
  await page.getByRole("spinbutton", { name: "X", exact: true }).fill("1450");
  await page.getByRole("spinbutton", { name: "X", exact: true }).blur();
  await expect(
    page.getByRole("status", { name: "이번만 편집 범위" }),
  ).toContainText("고정 요소");
  record = await saved(page, draftId);
  const linkedIds =
    record.draft.editorSource?.document.elements
      .filter((n) => n.fieldId)
      .map((n) => n.id) ?? [];
  assert.equal(linkedIds.length, 2);
  assert(
    record.draft.editorExposedProperties?.every((p) =>
      linkedIds.includes(p.nodeId),
    ),
  );
  assert(
    record.draft.editorExposedProperties?.some(
      (p) => p.property === "fontFamily",
    ),
  );
  assert(
    record.draft.editorExposedProperties?.some(
      (p) => p.property === "imageCrop",
    ),
  );
  const beforeReopen = record;
  await page.reload();
  await expect(
    page.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
  assert.deepEqual(await api<DraftRecord>(`/drafts/${draftId}`), beforeReopen);
  await expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "true",
  );
  check(
    "Approved text/image controls upload an actual image, save Source and Scene, and reopen the exact static document",
  );

  await page
    .locator(".ga-layers")
    .getByRole("button", {
      name: "자산",
      exact: true,
    })
    .click();
  const actualImageCard = page.locator(".ga-assets").getByRole("button", {
    name: "guide-photo-640.png",
    exact: true,
  });
  await expect(actualImageCard).toBeVisible();
  await expect
    .poll(() =>
      actualImageCard
        .locator("img")
        .evaluate((node) => (node as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  await page.getByRole("button", { name: "그리드 선택", exact: true }).click();
  const gridDialog = page.getByRole("dialog", {
    name: "그리드 선택",
    exact: true,
  });
  await gridDialog.getByRole("button", { name: new RegExp(gridTitle) }).click();
  await gridDialog
    .getByRole("button", { name: "그리드 적용", exact: true })
    .click();
  await expect(gridDialog).toHaveCount(0);
  await expect(page.locator(".ga-grid-guide > div")).toHaveCount(12);
  await expect(
    page.getByRole("button", { name: "그리드 변경", exact: true }),
  ).toBeFocused();
  await expect(
    page.getByRole("button", { name: "저장", exact: true }),
  ).toBeDisabled();
  assert.deepEqual(await api<DraftRecord>(`/drafts/${draftId}`), beforeReopen);
  assert.deepEqual(await api(`/catalog/grid/${gridId}`), gridRecord);
  await page
    .locator(".ga-layers")
    .getByRole("button", {
      name: "레이어",
      exact: true,
    })
    .click();
  check(
    "The existing asset tab loads the authenticated uploaded photo and a real 4×3 grid guide without changing Source, Scene or the catalog record",
  );

  await editText(page, "응답 유실 뒤 보존할 문구");
  const lostSave = await loseResponse(page, `/drafts/${draftId}`, "PUT", true);
  const saveBefore = record.draft.revision;
  await page.getByRole("button", { name: "저장", exact: true }).click();
  const confirmSave = page.getByRole("button", {
    name: "결과 확인",
    exact: true,
  });
  await expect(confirmSave).toBeEnabled();
  await expect(
    page.getByRole("textbox", { name: "문구", exact: true }),
  ).toBeDisabled();
  await confirmSave.click();
  await expect(
    page.getByRole("button", { name: "저장", exact: true }),
  ).toBeDisabled();
  assert(lostSave.captured.key);
  record = await api<DraftRecord>(`/drafts/${draftId}`);
  assert.equal(record.draft.revision, saveBefore + 1);
  assert.equal(
    record.draft.editorSource?.document.elements.find(
      (node) => node.type === "text",
    )?.text,
    "응답 유실 뒤 보존할 문구",
  );
  await lostSave.close();
  check(
    "A committed save with a lost response locks editing and resolves the exact receipt without saving twice",
  );

  await editText(page, "접수되지 않은 요청을 같은 키로 재시도");
  const unknownSave = await loseResponse(
    page,
    `/drafts/${draftId}`,
    "PUT",
    false,
  );
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect(confirmSave).toBeEnabled();
  await confirmSave.click();
  const retry = page.getByRole("button", {
    name: "같은 요청 재시도",
    exact: true,
  });
  await expect(retry).toBeEnabled();
  await expect(
    page.getByRole("textbox", { name: "문구", exact: true }),
  ).toBeDisabled();
  const retryRequest = page.waitForRequest(
    (request) =>
      request.method() === "PUT" &&
      new URL(request.url()).pathname.endsWith(`/drafts/${draftId}`),
  );
  await retry.click();
  const replay = await retryRequest;
  assert.equal(replay.headers()["idempotency-key"], unknownSave.captured.key);
  assert.deepEqual(
    JSON.parse(replay.postData() ?? "null"),
    unknownSave.captured.body,
  );
  await expect(
    page.getByRole("button", { name: "저장", exact: true }),
  ).toBeDisabled();
  record = await api<DraftRecord>(`/drafts/${draftId}`);
  await unknownSave.close();
  check(
    "An unknown save is replayed only after receipt lookup, with the same immutable body and operation key",
  );

  const mainPublication = await publication(page, draftId);
  assert.equal(mainPublication.definition.revision, 1);
  const actualDesign = await designVersion(programId, themeId);
  assert.deepEqual(actualDesign.pendingMappings, []);
  assert.equal(
    actualDesign.mappings.find((mapping) => mapping.key === slotId)?.revision,
    1,
  );
  check(
    "Publishing pins r1 and resolves only the user's selected pending theme slot to that exact publication",
  );

  checks.push(
    ...(await verifyLinkedCueEditing({
      page,
      publication: mainPublication,
      request: api,
      url,
      out,
    })),
  );
  await page.goto(url(`/graphics/${draftId}/edit/`));
  await expect(
    page.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible({ timeout: 20000 });
  record = await api<DraftRecord>(`/drafts/${draftId}`);
  const immutableSource = structuredClone(record);
  const target = {
    kind: "graphic",
    id: graphicId,
    source: "draft",
    revision: record.draft.revision,
  };
  const announcementTitle = "실제 제작 공지",
    questionTitle = "실제 제작 문의";
  await api("/communication/commands", "POST", {
    command: "create",
    target,
    kind: "announcement",
    title: announcementTitle,
    body: "실제 서버에 저장한 공지 본문",
    effectiveDate: null,
  });
  await api(
    "/communication/commands",
    "POST",
    {
      command: "create",
      target,
      kind: "question",
      title: questionTitle,
      body: "실제 서버에 저장한 문의 본문",
      effectiveDate: null,
    },
    workspace,
    reader,
  );
  await page
    .getByRole("link", { name: "그래픽 원본 목록으로 돌아가기", exact: true })
    .click();
  const detail = page.locator("aside#resource-detail");
  await expect(detail).toBeVisible();
  await expect(
    detail.getByRole("heading", { name: title, exact: true }),
  ).toBeFocused();
  await expect(detail.getByLabel("공유 범위", { exact: true })).toHaveValue(
    "workspace",
  );
  assert.equal(await detail.locator('option[value="none"]').isDisabled(), true);
  assert.equal(await detail.locator('option[value="all"]').isDisabled(), true);
  await expect(
    detail.getByRole("link", { name: "관련 소통 보기", exact: true }),
  ).toContainText("2건");
  const descriptionText =
    "리허설에 사용할 실제 설명\n원본과 고정 게시본은 유지합니다.";
  await detail.getByRole("button", { name: "설명 편집", exact: true }).click();
  const description = detail.getByLabel("설명", { exact: true });
  await expect(description).toBeEditable();
  const lostDescription = await loseResponse(
    page,
    `/drafts/${draftId}/resource-info`,
    "PUT",
    true,
  );
  await description.fill(descriptionText);
  await description.blur();
  await expect
    .poll(
      async () =>
        (await api<{ description: string }>(`/drafts/${draftId}/resource-info`))
          .description,
    )
    .toBe(descriptionText);
  await expect(detail.locator(".resource-field-footer")).toContainText(
    "서버에 자동 저장",
  );
  assert(lostDescription.captured.key);
  assert(
    resourceRequests.some((path) =>
      path.endsWith(
        `/operations/graphic.resource.metadata/${lostDescription.captured.key}`,
      ),
    ),
  );
  await lostDescription.close();
  assert.deepEqual(
    await api<DraftRecord>(`/drafts/${draftId}`),
    immutableSource,
  );
  assert.deepEqual(
    await api<GraphicPublication>(`/publications/${graphicId}/revisions/1`),
    mainPublication,
  );
  check(
    "Existing detail fields show actual sharing and two communication threads; description recovers a lost response without altering Source or pinned publication",
  );

  const large = detail.getByRole("button", { name: "크게 보기", exact: true });
  await large.click();
  await expect(
    page.getByRole("dialog", { name: `${title} 미리보기`, exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(detail).toBeVisible();
  await expect(large).toBeFocused();
  await detail
    .getByRole("link", { name: "관련 소통 보기", exact: true })
    .click();
  assert.deepEqual(locationOf(page).search, {
    workspace,
    resourcePage: "graphics",
    resource: graphicId,
    source: "draft",
    revision: String(record.draft.revision),
  });
  await expect(
    page.getByRole("heading", { name: "알림·소통", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: announcementTitle, exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: questionTitle, exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("실제 서버에 저장한 공지 본문", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("실제 서버에 저장한 문의 본문", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("link", { name: "자료로 돌아가기", exact: true })
    .click();
  assert.deepEqual(locationOf(page).search, { workspace, item: draftId });
  await expect(description).toHaveValue(descriptionText);
  await expect(detail.locator(".graphic-artwork")).toHaveAttribute(
    "data-fonts-ready",
    "true",
  );
  await expect(detail.getByLabel("프로그램", { exact: true })).toHaveValue(
    programId,
  );
  await expect(detail.locator(".graphic-theme-links")).toContainText(
    "실제 제작 디자인",
  );
  await expect(detail.locator(".graphic-theme-links")).toContainText("r1");
  await detail.getByRole("button", { name: "설명 편집", exact: true }).click();
  await expect(
    detail.locator(".resource-field-footer [role=status]"),
  ).toHaveText("서버에 자동 저장");
  await expect(
    detail.getByRole("link", { name: "관련 소통 보기", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(`[data-resource-id="${draftId}"] .graphic-artwork`),
  ).toHaveAttribute("data-fonts-ready", "true");
  // Open the collection in a fresh page: editor-only CSS must not be needed.
  const coldList = await context.newPage();
  coldList.on("pageerror", (error) => errors.push(error.message));
  await coldList.goto(url("/graphics/"));
  const cardPreview = coldList.locator(
    `.resource-card[data-resource-id="${draftId}"] .graphic-document-preview`,
  );
  await expect(cardPreview.locator(".graphic-artwork")).toHaveAttribute(
    "data-fonts-ready",
    "true",
  );
  await expect(cardPreview).toHaveCSS("background-color", "rgb(24, 36, 31)");
  await expect(
    cardPreview.locator("[data-image-status]").first(),
  ).toHaveAttribute("data-image-status", "ready");
  const previewSize = await cardPreview.boundingBox();
  const artworkSize = await cardPreview
    .locator("svg.graphic-artwork")
    .boundingBox();
  assert(previewSize && artworkSize);
  assert(Math.abs(previewSize.width / previewSize.height - 16 / 9) < 0.02);
  assert(Math.abs(artworkSize.width - previewSize.width) < 1);
  assert(Math.abs(artworkSize.height - previewSize.height) < 1);
  await coldList.screenshot({ path: `${out}/graphic-card-direct-entry.png` });
  await coldList
    .getByRole("button", { name: "목록 보기", exact: true })
    .click();
  const tablePreview = coldList.locator(
    `[data-resource-id="${draftId}"] .graphic-document-preview`,
  );
  await expect(tablePreview).toBeVisible();
  await expect(tablePreview).toHaveCSS("background-color", "rgb(24, 36, 31)");
  await coldList.close();
  check(
    "Direct collection entry renders transparent graphic cards against the preview background at 16:9, with matching table thumbnails and no editor visit",
  );
  await page.screenshot({
    path: `${out}/actual-resource-detail.png`,
    fullPage: true,
  });
  check(
    "Large preview restores its opener; the original related-communication link reads actual announcement/question bodies and returns to the same selected source",
  );

  await page.setViewportSize({ width: 1199, height: 900 });
  const sheet = page.locator(".resource-detail-sheet");
  await expect(sheet).toBeVisible();
  await expect(page.locator("aside#resource-detail")).toHaveCount(0);
  await sheet
    .getByRole("button", { name: "상세 패널 닫기", exact: true })
    .click();
  await expect(sheet).toHaveCount(0);
  const selectedRow = page.locator(`[data-resource-id="${draftId}"]`);
  await expect(selectedRow).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await selectedRow.click();
  await expect(detail).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
  await expect(selectedRow).toBeFocused();
  check(
    "The original 1200px aside/Sheet breakpoint and Escape/close focus restoration remain intact",
  );

  const privateTitle = `개인 원본 공유 안내 ${run}`;
  const privateRecord = await api<DraftRecord>("/drafts", "POST", {
    draft: emptyStaticEditorDraft(workspace, privateTitle),
    access: { scope: "private" },
  });
  const privateId = privateRecord.draft.id;
  await page.goto(url(`/graphics/${privateId}/edit/`));
  await expect(
    page.getByRole("heading", { name: privateTitle, exact: true }),
  ).toBeVisible();
  await addContent(
    page,
    "개인 원본의 실제 게시 문구",
    "guide-alternate-photo-1280.png",
  );
  const privateSaved = await saved(page, privateId);
  await page.getByRole("button", { name: "게시", exact: true }).click();
  const publishDialog = page.getByRole("dialog", {
    name: "그래픽 게시",
    exact: true,
  });
  await expect(
    publishDialog.getByRole("region", { name: "게시 공유 범위", exact: true }),
  ).toContainText("개인 원본은 비공개로 유지됩니다.");
  await expect(
    publishDialog.getByRole("button", { name: "게시본 만들기", exact: true }),
  ).toBeEnabled();
  await expect(
    publishDialog.getByRole("region", { name: "게시 공유 범위", exact: true }),
  ).toContainText("게시 후 팀에서 사용 가능");
  const lostPublication = await loseResponse(
    page,
    `/drafts/${privateId}/publish`,
    "POST",
    true,
  );
  await publishDialog
    .getByRole("button", { name: "게시본 만들기", exact: true })
    .click();
  const confirmPublication = publishDialog.getByRole("button", {
    name: "결과 확인",
    exact: true,
  });
  await expect(confirmPublication).toBeEnabled();
  await expect(
    publishDialog.getByRole("button", { name: "취소", exact: true }),
  ).toBeDisabled();
  assert(lostPublication.captured.key);
  assert.equal(
    (lostPublication.captured.body as { expectedRevision: number })
      .expectedRevision,
    privateSaved.draft.revision,
  );
  assert.equal(
    typeof (
      lostPublication.captured.body as {
        disclosure: { candidateDigest: unknown };
      }
    ).disclosure.candidateDigest,
    "string",
  );
  await page.screenshot({
    path: `${out}/private-publication-recovery.png`,
    fullPage: true,
  });
  await confirmPublication.click();
  await expect(publishDialog).toHaveCount(0);
  await lostPublication.close();
  const privatePublished = await api<DraftRecord>(`/drafts/${privateId}`);
  assert.equal(privatePublished.access.scope, "private");
  assert.equal(privatePublished.draft.basePublication?.revision, 1);
  const privatePublication = await api<GraphicPublication>(
    `/publications/${privatePublished.draft.graphicId}/revisions/1`,
  );
  assert.equal(
    (
      await api<ApiPage<unknown>>(
        `/publications/${privatePublished.draft.graphicId}/revisions`,
      )
    ).items.length,
    1,
  );
  const denied = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}/drafts/${privateId}`,
    { headers: { authorization: `Bearer ${reader.token}` } },
  );
  assert.equal(denied.status, 404);
  assert.deepEqual(
    await api<GraphicPublication>(
      `/publications/${privatePublished.draft.graphicId}/revisions/1`,
      "GET",
      undefined,
      workspace,
      reader,
    ),
    privatePublication,
  );
  check(
    "Private publication review shows actual disclosure; a lost publication receipt creates r1 once and preserves private-source access while allowing team output",
  );

  const output = await verifyCurrentGraphicOutput({
    browser,
    endpoint,
    workspace,
    token: owner.token,
    publication: privatePublication,
    out,
  });
  checks.push(...output.checks);

  // Metadata-only remote save exercises the existing draft CAS contract. It
  // leaves Source, Scene and the pinned publication unchanged.
  await page.goto(url(`/graphics/${draftId}/edit/`));
  await expect(
    page.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
  const beforeConflict = await api<DraftRecord>(`/drafts/${draftId}`),
    localConflictText = "409 충돌에서도 유지할 미저장 문구",
    remoteTitle = `${title} · 다른 저장본`;
  await editText(page, localConflictText);
  const remoteRecord = await api<DraftRecord>(`/drafts/${draftId}`, "PUT", {
    expectedRevision: beforeConflict.draft.revision,
    draft: {
      ...beforeConflict.draft,
      metadata: { ...beforeConflict.draft.metadata, title: remoteTitle },
    },
  });
  assert.deepEqual(
    remoteRecord.draft.editorSource,
    beforeConflict.draft.editorSource,
  );
  assert.deepEqual(remoteRecord.draft.scene, beforeConflict.draft.scene);
  const conflictingSave = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      new URL(response.url()).pathname.endsWith(`/drafts/${draftId}`),
  );
  await page.getByRole("button", { name: "저장", exact: true }).click();
  assert.equal((await conflictingSave).status(), 409);
  await expect(page.locator(".ga-conflict")).toContainText(
    "내 편집은 유지됩니다.",
  );
  await expect(
    page.getByRole("textbox", { name: "문구", exact: true }),
  ).toHaveValue(localConflictText);
  await expect(
    page.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "저장본 불러오기", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: remoteTitle, exact: true }),
  ).toBeVisible();
  await editTextSelection(page);
  const serverText = remoteRecord.draft.editorSource?.document.elements.find(
    (node) => node.type === "text",
  )?.text;
  assert.equal(typeof serverText, "string");
  await expect(
    page.getByRole("textbox", { name: "문구", exact: true }),
  ).toHaveValue(serverText as string);
  await expect(page.locator(".ga-conflict")).toHaveCount(0);
  assert.deepEqual(await api<DraftRecord>(`/drafts/${draftId}`), remoteRecord);
  assert.deepEqual(
    await api<GraphicPublication>(`/publications/${graphicId}/revisions/1`),
    mainPublication,
  );
  check(
    "A real concurrent metadata save returns 409, preserves local text until explicit saved-source acceptance and leaves the publication immutable",
  );

  await page.goto(url("/graphics/"));
  await expect(page.locator("[data-resource-id]")).toHaveCount(2);
  await page
    .getByRole("textbox", { name: "목록 검색", exact: true })
    .fill(privateTitle);
  await expect(page.locator("[data-resource-id]")).toHaveCount(1);
  await expect(page.locator(`[data-resource-id="${privateId}"]`)).toBeVisible();
  await page.getByRole("button", { name: "검색 지우기", exact: true }).click();
  await expect(page.locator("[data-resource-id]")).toHaveCount(2);
  await page
    .getByLabel("프로그램 필터", { exact: true })
    .selectOption(program.title);
  await expect(page.locator("[data-resource-id]")).toHaveCount(1);
  await expect(page.locator(`[data-resource-id="${draftId}"]`)).toBeVisible();
  await page.getByLabel("프로그램 필터", { exact: true }).selectOption("all");
  await page.getByLabel("상태 필터", { exact: true }).selectOption("팀 게시");
  await expect(page.locator("[data-resource-id]")).toHaveCount(2);
  await expect(page.locator(".results-caption")).toContainText("필터 적용됨");
  await page.getByRole("button", { name: "필터 초기화", exact: true }).click();
  await page.getByRole("button", { name: "목록 보기", exact: true }).click();
  await expect(page.locator(".resource-card")).toHaveCount(0);
  await expect(page.locator("[data-resource-id]")).toHaveCount(2);
  await page.getByRole("button", { name: "카드 보기", exact: true }).click();
  await expect(page.locator(".resource-card")).toHaveCount(2);
  assert.deepEqual(await api<DraftRecord>(`/drafts/${draftId}`), remoteRecord);
  assert.deepEqual(
    await api<DraftRecord>(`/drafts/${privateId}`),
    privatePublished,
  );
  check(
    "The actual two-source collection supports text/program/status filters and list/card views without mutating saved originals",
  );

  await page.goto(
    url(`/cuesheets/${output.cueId}/`, workspace, {
      selection: "output-item",
    }),
  );
  const selectedCue = page.getByRole("region", {
    name: "선택 항목 상세",
    exact: true,
  });
  await expect(
    selectedCue.getByRole("heading", { name: "이후 제작 제목", exact: true }),
  ).toBeVisible();
  await selectedCue.getByRole("link", { name: "그래픽 원본 열기" }).click();
  await expect(
    page.getByRole("heading", { name: privateTitle, exact: true }),
  ).toBeVisible();
  assert.equal(locationOf(page).path, `/graphics/${privateId}/edit/`);
  assert.equal(locationOf(page).search.cue, output.cueId);
  assert.equal(locationOf(page).search.fromCueWork, "output-item");
  assert.equal(locationOf(page).search.revision, "r1");
  await expect(
    page.getByLabel("미리볼 그래픽 게시본", { exact: true }),
  ).toHaveValue("1");
  await expect(
    page.getByRole("button", { name: "텍스트", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("link", { name: "큐시트로 돌아가기", exact: true })
    .click();
  assert.equal(locationOf(page).path, `/cuesheets/${output.cueId}/`);
  assert.equal(locationOf(page).search.selection, "output-item");
  await expect(
    selectedCue.getByRole("heading", { name: "이후 제작 제목", exact: true }),
  ).toBeVisible();
  assert.deepEqual(
    await api<DraftRecord>(`/drafts/${privateId}`),
    privatePublished,
  );
  check(
    "The real cue source link opens its exact r1 publication read-only and returns to the same cue and selected usage item",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify(
      {
        checks,
        errors,
        workspace,
        draftId,
        graphicId,
        privateDraftId: privateId,
        programId,
        themeId,
        output,
      },
      null,
      2,
    ),
  );
  await writeFile(
    `${out}/fixture.json`,
    JSON.stringify(
      {
        workspace,
        draftId,
        graphicId,
        privateDraftId: privateId,
        privateGraphicId: privatePublished.draft.graphicId,
        programId,
        themeId,
        actorId: owner.id,
        readerId: reader.id,
        output,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  console.log(`Passed ${checks.length} actual graphic workflow scenarios.`);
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
    console.log("Graphic fixture cleanup: browser closed");
  } finally {
    try {
      await server?.close();
      console.log("Graphic fixture cleanup: API child closed");
    } finally {
      await pool.end();
      console.log("Graphic fixture cleanup: database pool closed");
      console.log(
        "Graphic fixture remaining resource types:",
        process.getActiveResourcesInfo(),
      );
    }
  }
}
