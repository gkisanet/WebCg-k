/** Product UI acceptance against disposable records in the isolated v2 test DB. */
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, expect, type Page } from "@playwright/test";
import type { CatalogRecord } from "@webcg/contracts";
import { createServer } from "vite";
import { AiSettingsService } from "../../apps/api/src/ai-settings";
import { createApi } from "../../apps/api/src/app";
import { supabaseAuthentication } from "../../apps/api/src/auth";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import { gridLayout } from "../../apps/studio/src/features/grid/grid-model";
import {
  createHtmlDocument,
  portraitExample,
} from "../../apps/studio/src/features/html-editor/html-graphic-document";
import { fixtureDatabaseUrl } from "./api/fixture-db";

const out = resolve(".local/v2/html-ui-audit/product");
await mkdir(out, { recursive: true });
const pool = createPool(fixtureDatabaseUrl());
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string };
assert.equal(secrets.marker, "webcg-v2-local-v1");
const accounts = JSON.parse(
  await readFile(".local/v2/playout-execution/browser/fixture.json", "utf8"),
) as { accounts: Record<"A" | "B", { email: string; password: string }> };
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const unsigned = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role: "anon", exp: Math.floor(Date.now() / 1000) + 3600 })}`;
const anon = `${unsigned}.${createHmac("sha256", secrets.jwt).update(unsigned).digest("base64url")}`;
const auth = "http://127.0.0.1:56441";
// This dedicated verification port is already allowed by the local Auth CORS gateway.
const origin = "http://127.0.0.1:5191";
async function login(account: "A" | "B") {
  const response = await fetch(`${auth}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify(accounts.accounts[account]),
  });
  assert.equal(response.status, 200);
  return response.json() as Promise<{
    access_token: string;
    user: { id: string };
  }>;
}
const [editor, viewer] = await Promise.all([login("A"), login("B")]);
const workspace = `html-ui-audit-${randomUUID().slice(0, 8)}`;
const id = randomUUID();
const checks: string[] = [],
  errors: string[] = [];
let providerCalls = 0;
const app = createApi({
  pool,
  authenticate: supabaseAuthentication(auth, anon, fetch, true),
  aiSettings: new AiSettingsService(
    pool,
    { WEBCG_HTML_AI_DISABLED: "1" },
    randomBytes(32),
    async () => {
      providerCalls++;
      throw new Error("Provider calls are forbidden in this UI audit");
    },
  ),
});
let studio: Awaited<ReturnType<typeof createServer>> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let page: Page | undefined;
let releaseSave: (() => void) | undefined;
const result: {
  status: string;
  workspace: string;
  id: string;
  checks: string[];
  errors: string[];
  failure?: string;
  providerCalls?: number;
} = { status: "running", workspace, id, checks, errors };
const recordCheck = async (message: string) => {
  checks.push(message);
  await writeFile(`${out}/result.json`, JSON.stringify(result, null, 2));
  console.log(message);
};
try {
  await migrate(pool);
  await bootstrapWorkspace(
    pool,
    {
      workspaceId: workspace,
      actorId: editor.user.id,
      jobRole: "designer",
      capabilities: [
        "draft.read",
        "draft.edit",
        "graphic.publish",
        "asset.use",
      ],
    },
    [
      {
        workspaceId: workspace,
        actorId: viewer.user.id,
        jobRole: "designer",
        capabilities: ["draft.read", "asset.use"],
      },
    ],
  );
  await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id=$2,name='HTML UI 검증' WHERE id=$1",
    [workspace, editor.user.id],
  );
  const endpoint = await app.listen({ host: "127.0.0.1", port: 0 });
  async function api(path: string, body?: object): Promise<CatalogRecord> {
    const response = await fetch(
      `${endpoint}/api/v2/workspaces/${workspace}${path}`,
      {
        method: body ? "POST" : "GET",
        headers: {
          authorization: `Bearer ${editor.access_token}`,
          "content-type": "application/json",
          "idempotency-key": randomUUID(),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
    );
    assert(response.ok, `${path}: ${response.status}`);
    return response.json() as Promise<CatalogRecord>;
  }
  const doc = createHtmlDocument();
  doc.layout.grid.root = {
    kind: "layout",
    cells: gridLayout(doc.layout.grid.root).areas.map((a) => ({
      kind: "area",
      id: a.node.id,
      name: a.node.name,
      x: a.x,
      y: a.y,
      width: a.width,
      height: a.height,
    })),
  };
  doc.fields.push({
    id: "photo",
    key: "photo",
    label: "시험 사진",
    type: "image",
  });
  doc.values.photo = portraitExample();
  await api("/catalog/html", {
    id,
    scope: "workspace",
    value: {
      kind: "html",
      title: "HTML UI 전체 점검",
      description: "격리된 검증용 원본",
      width: 1920,
      height: 1080,
      html: doc.html,
      document: doc,
    },
  });
  process.env.WEBCG_V2_API_PROXY = endpoint;
  process.env.VITE_WEBCG_V2_AUTH_URL = auth;
  process.env.VITE_WEBCG_V2_AUTH_PUBLIC_KEY = anon;
  process.env.VITE_WEBCG_V2_ALLOW_LOCAL_AUTH = "1";
  studio = await createServer({
    root: resolve("apps/studio"),
    configFile: resolve("apps/studio/vite.config.ts"),
    cacheDir: resolve(out, "vite"),
    server: {
      host: "127.0.0.1",
      port: 5191,
      strictPort: true,
      watch: null,
      hmr: false,
    },
  });
  await studio.listen();
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => errors.push(e.message));
  const p = page;
  const button = (name: string) => p.getByRole("button", { name, exact: true });
  const editUrl = `${origin}/html-graphics/${id}/edit/?workspace=${workspace}`;
  async function loginPage(p: Page, account: "A" | "B") {
    const authRequests: string[] = [];
    p.on("requestfailed", (r) => {
      if (r.url().includes("/auth/v1/"))
        authRequests.push(
          `${new URL(r.url()).pathname}: ${r.failure()?.errorText}`,
        );
    });
    p.on("response", (r) => {
      if (r.url().includes("/auth/v1/token"))
        authRequests.push(`${new URL(r.url()).pathname}: HTTP ${r.status()}`);
    });
    await p.goto(`${origin}/login/`);
    await p
      .getByLabel("이메일", { exact: true })
      .fill(accounts.accounts[account].email);
    await p
      .getByLabel("비밀번호", { exact: true })
      .fill(accounts.accounts[account].password);
    await p.getByRole("button", { name: "로그인", exact: true }).click();
    try {
      await expect(
        p.getByRole("heading", { name: "워크스페이스 확인" }),
      ).toBeVisible({ timeout: 20000 });
    } catch (cause) {
      console.log(authRequests);
      throw cause;
    }
    await p.goto(editUrl);
    await expect(p.locator(".hg-preview-panel > .hg-viewport")).toHaveAttribute(
      "data-phase",
      "ready",
      { timeout: 20_000 },
    );
  }
  await loginPage(p, "A");
  assert.equal(
    await p
      .locator('label[for="hg-photo"]')
      .evaluate((label: HTMLLabelElement) => label.control?.id),
    "hg-photo",
  );
  await button("서체 자산").click();
  let dialog = p.getByRole("dialog", { name: "HTML 서체 자산", exact: true });
  await expect(
    dialog.getByLabel("HTML 기본 서체", { exact: true }),
  ).toBeEnabled();
  await dialog.getByLabel("HTML 서체 검색", { exact: true }).fill("없는 서체");
  await p.keyboard.press("Escape");
  await expect(button("서체 자산")).toBeFocused();
  await button("사진 선택").click();
  dialog = p.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await p.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await recordCheck(
    "Real Auth/isolated DB: product editor, font search/default and photo chooser open/cancel without mutation",
  );
  await p.getByText("타이머·스코어보드 예제", { exact: true }).click();
  await button("스코어보드").click();
  await expect(p.locator(".hg-preview-panel > .hg-viewport")).toHaveAttribute(
    "data-phase",
    "ready",
    { timeout: 20_000 },
  );
  await p.getByLabel("입력값 편집 대상").selectOption("defaults");
  await button("홈 +1").click();
  let hold = true,
    reject = false,
    writes = 0;
  let captured: (() => void) | undefined;
  const waiting = new Promise<void>((resolve) => {
    captured = resolve;
  });
  const release = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  await p.route(
    `**/api/v2/workspaces/${workspace}/catalog/html/${id}`,
    async (route) => {
      if (route.request().method() !== "PUT") {
        await route.continue();
        return;
      }
      writes++;
      if (hold) {
        captured?.();
        await release;
      }
      if (reject)
        await route.fulfill({
          status: 503,
          json: { error: "service_unavailable" },
        });
      else await route.continue();
    },
  );
  await button("저장").click();
  await waiting;
  await expect(button("저장 중…")).toBeVisible();
  await expect(button("저장 중…")).toBeDisabled();
  await expect(p.locator(".hg-save-state").first()).toHaveText("저장 중…");
  await p.screenshot({ path: `${out}/saving.png` });
  hold = false;
  releaseSave?.();
  await expect(p.locator(".hg-status")).toContainText("서버에 저장했습니다");
  let stored = await api(`/catalog/html/${id}`);
  assert.equal(stored.revision, 2);
  assert.equal(stored.value.kind, "html");
  if (stored.value.kind !== "html") throw new Error("Expected HTML record");
  assert.equal(stored.value.document?.values.home, 1);
  assert(stored.value.document?.controls?.length);
  await recordCheck(
    "Product save retains a disabled saving button/status and stores generated controls/defaults in the current API contract",
  );
  await button("홈 +1").click();
  reject = true;
  await button("저장").click();
  await expect(button("저장 결과 확인")).toBeEnabled();
  await expect(button("저장")).toBeDisabled();
  assert.equal((await api(`/catalog/html/${id}`)).revision, 2);
  await expect(p.getByLabel("홈 점수 현재 값", { exact: true })).toHaveText(
    "2",
  );
  reject = false;
  await button("저장 결과 확인").click();
  await expect(button("같은 요청 다시 시도")).toBeEnabled();
  await button("같은 요청 다시 시도").click();
  await expect(button("저장본 불러오기")).toBeEnabled();
  await button("저장본 불러오기").click();
  await expect(button("저장")).toBeDisabled();
  stored = await api(`/catalog/html/${id}`);
  assert.equal(stored.revision, 3);
  assert.equal(writes, 3);
  await recordCheck(
    "HTTP save failure preserves input/revision; result check and explicit same-request retry recover without duplicate writes",
  );
  await button("라이브러리에 게시").click();
  dialog = p.getByRole("dialog", { name: "HTML 그래픽 게시", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await button("다른 이름으로 저장").click();
  dialog = p.getByRole("dialog", { name: "다른 이름으로 저장", exact: true });
  await dialog
    .getByLabel("새 원본 이름", { exact: true })
    .fill("HTML UI 점검 사본");
  await dialog
    .getByRole("button", { name: "새 원본으로 저장", exact: true })
    .click();
  await expect(p).not.toHaveURL(editUrl);
  await expect(p.locator(".hg-preview-panel > .hg-viewport")).toHaveAttribute(
    "data-phase",
    "ready",
    { timeout: 20_000 },
  );
  const copiedId = new URL(p.url()).pathname.split("/")[2];
  assert(copiedId && copiedId !== id);
  const copy = await api(`/catalog/html/${copiedId}`);
  assert.equal(copy.value.title, "HTML UI 점검 사본");
  await expect(p.locator(".hg-save-state").first()).toHaveText("서버 저장본");
  await expect(button("저장본 불러오기")).toHaveCount(0);
  await expect(button("되돌리기")).toBeDisabled();
  await expect(p.getByLabel("홈 점수 현재 값", { exact: true })).toHaveText(
    "2",
  );
  assert.equal((await api(`/catalog/html/${id}`)).revision, 3);
  await recordCheck(
    "Publication review cancels without publishing; save-as opens a real new record while preserving the source",
  );
  const photoId = randomUUID();
  await api("/catalog/html", {
    id: photoId,
    scope: "workspace",
    value: {
      kind: "html",
      title: "사진 입력 잠금 점검",
      description: "검증용",
      width: 1920,
      height: 1080,
      html: doc.html,
      document: doc,
    },
  });
  await p.goto(
    `${origin}/html-graphics/${photoId}/edit/?workspace=${workspace}`,
  );
  await expect(p.locator(".hg-preview-panel > .hg-viewport")).toHaveAttribute(
    "data-phase",
    "ready",
    { timeout: 20_000 },
  );
  const photoSave = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  await p.route(
    `**/api/v2/workspaces/${workspace}/catalog/html/${photoId}`,
    async (route) => {
      if (route.request().method() === "PUT") await photoSave;
      await route.continue();
    },
  );
  await p.getByLabel("입력값 편집 대상").selectOption("defaults");
  await p.getByLabel("제목", { exact: true }).fill("사진 저장 중");
  await p.getByLabel("제목", { exact: true }).press("Enter");
  await button("저장").click();
  await expect(button("저장 중…")).toBeVisible();
  await expect(button("사진 선택")).toBeDisabled();
  releaseSave?.();
  await expect(p.locator(".hg-status")).toContainText("서버에 저장했습니다");
  await expect(button("사진 선택")).toBeEnabled();
  await recordCheck(
    "Image field labels target the real chooser button and product photo input locks for the full save operation",
  );
  const readOnly = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    reducedMotion: "reduce",
  });
  readOnly.on("pageerror", (e) => errors.push(e.message));
  await loginPage(readOnly, "B");
  await expect(readOnly.locator(".hg-save-state").first()).toHaveText(
    "읽기 전용",
  );
  await expect(
    readOnly.getByRole("button", { name: "코드 가져오기", exact: true }),
  ).toBeDisabled();
  await expect(
    readOnly.getByRole("button", { name: "홈 +1", exact: true }),
  ).toBeDisabled();
  await readOnly.getByRole("tab", { name: "코드 보기", exact: true }).click();
  await expect(
    readOnly.getByRole("textbox", { name: "HTML 코드 보기", exact: true }),
  ).toHaveAttribute("aria-readonly", "true");
  await readOnly.screenshot({ path: `${out}/readonly.png` });
  await readOnly.close();
  await recordCheck(
    "Separate read-only account can inspect source/runtime while import, generated controls and editing remain disabled",
  );
  assert.equal(providerCalls, 0);
  assert.deepEqual(errors, []);
  result.providerCalls = providerCalls;
  result.status = "passed";
} catch (cause) {
  result.status = "failed";
  result.failure = cause instanceof Error ? cause.stack : String(cause);
  console.error(result.failure);
  await page
    ?.screenshot({ path: `${out}/failure.png`, fullPage: true })
    .catch(() => {});
  process.exitCode = 1;
} finally {
  releaseSave?.();
  await writeFile(`${out}/result.json`, JSON.stringify(result, null, 2));
  await browser?.close();
  await studio?.close();
  await app.close();
  await pool.end();
}
