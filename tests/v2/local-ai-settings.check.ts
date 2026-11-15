/** Real Auth/API/Postgres/Studio acceptance; provider replies are explicit fixtures. */
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { type AiSettings, broadcastAiModels } from "@webcg/contracts";
import { createServer } from "vite";
import { AiSettingsService } from "../../apps/api/src/ai-settings";
import { createApi } from "../../apps/api/src/app";
import { supabaseAuthentication } from "../../apps/api/src/auth";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import { fixtureDatabaseUrl } from "./api/fixture-db";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const pool = createPool(fixtureDatabaseUrl()),
  out = resolve(".local/v2/ai-settings/browser");
await mkdir(out, { recursive: true });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string };
assert.equal(secrets.marker, "webcg-v2-local-v1");
const auth = "http://127.0.0.1:56441",
  origin = "http://127.0.0.1:5191";
function jwt(role: string) {
  const encode = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: 2208988800 })}`;
  return `${body}.${createHmac("sha256", secrets.jwt).update(body).digest("base64url")}`;
}
const anon = jwt("anon"),
  admin = jwt("service_role"),
  run = randomUUID().slice(0, 8),
  workspace = `ai-settings-${run}`;
const email = `ai-settings-${run}@webcg.local`,
  password = randomBytes(24).toString("base64url"),
  fakeAiKey = "fixture-browser-key-1234";
let actor: string | undefined,
  token = "";
let providerCalls = 0;
const app = createApi({
  pool,
  authenticate: supabaseAuthentication(auth, anon, fetch, true),
  aiSettings: new AiSettingsService(
    pool,
    {},
    randomBytes(32),
    async (url, options) => {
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
      providerCalls++;
      assert.equal(
        new Headers(options?.headers).get("Authorization"),
        `Bearer ${fakeAiKey}`,
      );
      const request = JSON.parse(String(options?.body)),
        input = JSON.parse(request.messages[1].content);
      assert.equal(request.model, "z-ai/glm-5.3");
      assert.equal(request.max_tokens, 8192);
      const tableRequest = input.request === "득표율 입력 표 추가";
      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                requestId: input.requestId,
                baseRevision: input.document.revision,
                reply: "검증용 밝기 수정",
                patch: tableRequest
                  ? {
                      html: "<h1>득표율 입력 표</h1>",
                      css: null,
                      js: null,
                      fields: [
                        {
                          id: "vote-rows",
                          key: "rows",
                          label: "후보 입력",
                          type: "multiline",
                          options: [],
                        },
                      ],
                      defaults: [
                        {
                          key: "rows",
                          value:
                            '[{"name":"후보 A","percent":55},{"name":"후보 B","percent":45}]',
                        },
                      ],
                      steps: null,
                      controls: [],
                      inputSchema: {
                        fields: [
                          {
                            fieldId: "vote-rows",
                            limits: null,
                            optionsFrom: null,
                            table: {
                              columns: [
                                {
                                  key: "name",
                                  label: "후보",
                                  type: "text",
                                  options: null,
                                  limits: null,
                                  required: true,
                                },
                                {
                                  key: "percent",
                                  label: "득표율",
                                  type: "number",
                                  options: null,
                                  limits: { min: 0, max: 100, integer: false },
                                  required: null,
                                },
                              ],
                              minRows: 1,
                              maxRows: 6,
                              filterColumn: null,
                              maxRowsPerGroup: null,
                              sums: [
                                { column: "percent", groupBy: null, max: 100 },
                              ],
                            },
                          },
                        ],
                        rules: null,
                      },
                    }
                  : {
                      html: null,
                      css: ":host { color: white; }",
                      js: null,
                      fields: null,
                      defaults: null,
                      steps: null,
                    },
              }),
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0 },
      });
    },
  ),
});
let studio: Awaited<ReturnType<typeof createServer>> | undefined,
  browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const checks: string[] = [],
  errors: string[] = [];
try {
  const created = await fetch(`${auth}/auth/v1/admin/users`, {
    method: "POST",
    headers: {
      apikey: anon,
      authorization: `Bearer ${admin}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  assert.equal(created.status, 200);
  actor = (await created.json()).id;
  assert.ok(actor);
  const login = await fetch(`${auth}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200);
  token = (await login.json()).access_token;
  await migrate(pool);
  await bootstrapWorkspace(pool, {
    workspaceId: workspace,
    actorId: actor,
    jobRole: "designer",
    capabilities: [
      "draft.read",
      "draft.edit",
      "cuesheet.edit",
      "asset.use",
      "graphic.publish",
    ],
  });
  await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id=$2,name='AI 설정 검증' WHERE id=$1",
    [workspace, actor],
  );
  const endpoint = await app.listen({ host: "127.0.0.1", port: 0 });
  async function api(path: string, body?: object) {
    const response = await fetch(
      `${endpoint}/api/v2/workspaces/${workspace}${path}`,
      {
        method: body ? "POST" : "GET",
        headers: {
          authorization: `Bearer ${token}`,
          "idempotency-key": randomUUID(),
          "content-type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
    );
    assert.ok(response.ok, `API status ${response.status}`);
    return response.json();
  }
  const snapshot = async () =>
    (await api("/ai/settings")).settings as AiSettings;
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
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${origin}/login/`);
  await page.getByLabel("이메일", { exact: true }).fill(email);
  await page.getByLabel("비밀번호", { exact: true }).fill(password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  await page.goto(`${origin}/settings/ai/?workspace=${workspace}`);
  const menu = page.getByRole("navigation", { name: "AI 관리 메뉴" });
  const tab = async (name: string) => {
    await menu.getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`workspace=${workspace}`));
  };
  const save = async () => {
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "저장", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  await expect(
    page.getByRole("button", { name: "HTML 그래픽 제작 설정", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(out, "assignments-light.png"),
    fullPage: true,
  });
  checks.push(
    "owner sees the reviewed three-tab settings page with workspace context",
  );
  await tab("API 키");
  await page.getByRole("button", { name: "API 키 추가", exact: true }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("키 이름", { exact: true }).fill("제작 전용 키");
  await dialog.getByLabel("API 키", { exact: true }).fill(fakeAiKey);
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "API 키 추가", exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "API 키 추가", exact: true }).click();
  dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("키 이름", { exact: true })).toHaveValue(
    "제작 전용 키",
  );
  await expect(dialog.getByLabel("API 키", { exact: true })).toHaveValue("");
  await dialog.getByLabel("API 키", { exact: true }).fill(fakeAiKey);
  await save();
  await expect(page.getByRole("table")).toContainText("••••••••1234");
  await expect(page.getByRole("table")).toContainText("암호화 저장");
  const key = (await snapshot()).keys.find((k) => k.name === "제작 전용 키");
  assert.ok(key);
  await page.reload();
  await expect(page.getByRole("table")).toContainText("••••••••1234");
  const browserStorage = await page.evaluate(() =>
    JSON.stringify({
      local: { ...localStorage },
      session: { ...sessionStorage },
    }),
  );
  assert.equal(browserStorage.includes(fakeAiKey), false);
  checks.push(
    "password cleared on Escape, non-secret draft/focus retained, encrypted key survives reload and never enters browser storage",
  );
  await tab("AI 모델");
  await page.getByRole("button", { name: "GLM 5.3 설정", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("연결할 API 키").selectOption(key.id);
  await save();
  await tab("작업별 적용");
  await page
    .getByRole("button", { name: "큐시트 초안 생성 설정", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("요청당 최대 출력 토큰").fill("4096");
  const current = await snapshot();
  const html = current.assignments.find((a) => a.id === "html");
  assert.ok(html);
  await api("/ai/settings", {
    revision: current.revision,
    command: {
      type: "save-assignment",
      value: { ...html, maxOutputTokens: 8192 },
    },
  });
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("다른 화면");
  await expect(dialog.getByLabel("요청당 최대 출력 토큰")).toHaveValue("4096");
  await dialog
    .getByRole("button", { name: "입력 유지하고 최신 설정 불러오기" })
    .click();
  await save();
  const stored = await snapshot();
  assert.equal(
    stored.assignments.find((a) => a.id === "cuesheet")?.maxOutputTokens,
    4096,
  );
  assert.equal(
    stored.assignments.find((a) => a.id === "html")?.maxOutputTokens,
    8192,
  );
  checks.push(
    "model/key linking and independent task policies persist; stale save rejected and explicit reload preserves user input",
  );
  await page.getByLabel("AI 설정 검색").fill("존재하지않음");
  await expect(
    page.getByText("검색 결과가 없습니다.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "필터 초기화", exact: true }).click();
  await tab("API 키");
  await page
    .getByRole("button", { name: "제작 전용 키 설정", exact: true })
    .click();
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "삭제", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.screenshot({
    path: resolve(out, "keys-dark.png"),
    fullPage: true,
  });
  checks.push(
    "search empty state/filter reset and reference-aware delete guard work; light/dark desktop screenshots captured",
  );
  // Product HTML editor reads the authenticated HTML policy, never the reference API.
  const htmlConfig = await api("/ai/html/config");
  assert.equal(htmlConfig.defaultModelId, "glm-openrouter");
  assert.equal(htmlConfig.enabled, true);
  const htmlDocument = createHtmlDocument();
  htmlDocument.html = "<h1>검증용 방송 그래픽</h1>";
  const htmlId = randomUUID();
  await api("/catalog/html", {
    id: htmlId,
    scope: "private",
    value: {
      kind: "html",
      title: "AI 설정 연결 검사",
      description: "",
      width: 1920,
      height: 1080,
      html: htmlDocument.html,
      document: htmlDocument,
    },
  });
  await page.goto(
    `${origin}/html-graphics/${htmlId}/edit/?workspace=${workspace}`,
  );
  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  await expect(page.getByLabel("AI 모델", { exact: true })).toHaveValue(
    "glm-openrouter",
  );
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "AI로 수정", exact: true }),
  ).toBeVisible();
  await page.getByRole("textbox", { name: "AI 수정 요청" }).fill("밝게 수정");
  await page.getByRole("button", { name: "AI로 수정", exact: true }).click();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "applied",
    { timeout: 30000 },
  );
  assert.equal(providerCalls, 1);
  await page.screenshot({
    path: resolve(out, "html-policy.png"),
    fullPage: true,
  });
  checks.push(
    "HTML editor uses authenticated task model/key/token limit and applies a locally validated fixture proposal",
  );
  await page
    .getByRole("textbox", { name: "AI 수정 요청" })
    .fill("득표율 입력 표 추가");
  await page.getByRole("button", { name: "AI로 수정", exact: true }).click();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "review",
    { timeout: 30000 },
  );
  await page
    .locator(".hg-turn")
    .last()
    .getByText("입력·단계 변경 내용 확인", { exact: true })
    .click();
  await expect(page.locator(".hg-turn").last()).toContainText(
    "입력 제약 변경: 후보 입력",
  );
  await page
    .getByRole("button", { name: "변경 확인 후 적용", exact: true })
    .click();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "applied",
    { timeout: 30000 },
  );
  assert.equal(providerCalls, 2);
  const table = page.getByRole("table", {
    name: "후보 입력 편집 표",
    exact: true,
  });
  await expect(table).toBeVisible();
  const percent = table.getByRole("spinbutton").first();
  await percent.fill("80");
  await page.getByRole("button", { name: "표 입력 적용", exact: true }).click();
  await expect(page.getByText(/합계는 100 이하여야 합니다/)).toBeVisible();
  await percent.fill("54.5");
  await page.getByRole("button", { name: "표 입력 적용", exact: true }).click();
  await expect(page.getByText("표 입력 적용됨", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await expect
    .poll(async () => {
      const stored = await api(`/catalog/html/${htmlId}`);
      return stored.value.document.fields[0]?.table?.columns[1]?.limits?.max;
    })
    .toBe(100);
  await page.reload();
  await expect(
    page
      .getByRole("table", { name: "후보 입력 편집 표", exact: true })
      .getByRole("spinbutton")
      .first(),
  ).toHaveValue("54.5");
  await page.screenshot({
    path: resolve(out, "html-table-proposal.png"),
    fullPage: true,
  });
  checks.push(
    "AI table metadata crosses authenticated API, requires review, rejects sums above 100 and survives save/reload with decimal input",
  );
  let latest = await snapshot();
  await api("/ai/settings", {
    revision: latest.revision,
    command: {
      type: "save-model",
      value: { ...latest.models.find((m) => m.id === "dots"), keyId: key.id },
    },
  });
  latest = await snapshot();
  await api("/ai/settings", {
    revision: latest.revision,
    command: {
      type: "save-model",
      value: {
        ...latest.models.find((m) => m.id === "glm-openrouter"),
        enabled: false,
      },
    },
  });
  const alternateHtmlId = randomUUID();
  await api("/catalog/html", {
    id: alternateHtmlId,
    scope: "private",
    value: {
      kind: "html",
      title: "모델 명시 선택 검사",
      description: "",
      width: 1920,
      height: 1080,
      html: htmlDocument.html,
      document: htmlDocument,
    },
  });
  await page.goto(
    `${origin}/html-graphics/${alternateHtmlId}/edit/?workspace=${workspace}`,
  );
  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  await expect(page.getByLabel("AI 모델", { exact: true })).toHaveValue("");
  await page.keyboard.press("Escape");
  await page
    .getByRole("textbox", { name: "AI 수정 요청" })
    .fill("모델을 직접 선택하기 전 요청");
  await expect(
    page.getByRole("button", { name: "AI로 수정", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  await page.getByLabel("AI 모델", { exact: true }).selectOption("dots");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "AI로 수정", exact: true }),
  ).toBeEnabled();
  assert.equal(providerCalls, 2);
  checks.push(
    "unavailable default never automatically selects another model; explicit worker selection enables generation",
  );
  await page.goto(`${origin}/settings/api-keys/?workspace=${workspace}`);
  await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id=NULL WHERE id=$1",
    [workspace],
  );
  const rejected = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}/ai/settings`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  assert.equal(rejected.status, 403);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "API 키 추가", exact: true }),
  ).toHaveCount(0);
  checks.push("current owner revocation blocks both API and management UI");
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(out, "acceptance.json"),
    JSON.stringify(
      { checks, errors, providerCalls, fixtureProvider: true },
      null,
      2,
    ),
  );
  console.info(
    `AI settings product browser passed: ${checks.length} checks; pageerror 0.`,
  );
} catch (error) {
  for (const context of browser?.contexts() ?? [])
    for (const page of context.pages())
      await page
        .screenshot({ path: resolve(out, "failure.png"), fullPage: true })
        .catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await studio?.close();
  await app.close();
  await pool.end();
  if (actor) {
    const deleted = await fetch(`${auth}/auth/v1/admin/users/${actor}`, {
      method: "DELETE",
      headers: { apikey: anon, authorization: `Bearer ${admin}` },
    });
    assert.ok(deleted.ok, "fixture Auth account cleanup failed");
  }
}
