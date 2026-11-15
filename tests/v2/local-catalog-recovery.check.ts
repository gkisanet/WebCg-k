/** Uses existing disposable local Auth accounts and creates fresh catalog/cue records only. */
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect, type Page } from "@playwright/test";
import type { CatalogRecord, HtmlGraphicPublication } from "@webcg/contracts";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/catalog-recovery";
await mkdir(out, { recursive: true });
const fixture = JSON.parse(
  await readFile(".local/v2/playout-execution/browser/fixture.json", "utf8"),
) as {
  workspace: string;
  accounts: Record<"A" | "B", { email: string; password: string }>;
};
assert(/^execution-team-[a-f0-9]+$/.test(fixture.workspace));
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string };
assert.equal(secrets.marker, "webcg-v2-local-v1");
const encode = (v: unknown) =>
  Buffer.from(JSON.stringify(v)).toString("base64url");
const unsigned = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role: "anon", exp: Math.floor(Date.now() / 1000) + 3600 })}`;
const anon = `${unsigned}.${createHmac("sha256", secrets.jwt).update(unsigned).digest("base64url")}`;
const login = await fetch(
  "http://127.0.0.1:56441/auth/v1/token?grant_type=password",
  {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify(fixture.accounts.A),
  },
);
assert.equal(login.status, 200);
const token = ((await login.json()) as { access_token: string }).access_token;
const origin = "http://127.0.0.1:5278";
const run = `catalog-recovery-${randomUUID().slice(0, 8)}`;
const secondLogin = await fetch(
  "http://127.0.0.1:56441/auth/v1/token?grant_type=password",
  {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify(fixture.accounts.B),
  },
);
assert.equal(secondLogin.status, 200);
const secondToken = ((await secondLogin.json()) as { access_token: string })
  .access_token;
async function accountCommand<T>(
  path: string,
  accountToken: string,
  body: unknown,
): Promise<T> {
  const response = await fetch(`http://127.0.0.1:4280/api/v2${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accountToken}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body: JSON.stringify(body),
  });
  assert(response.ok, `${path}: ${response.status}`);
  return response.json() as Promise<T>;
}
// B is intentionally read-only in the old execution fixture. Create a fresh
// workspace and use its normal contributor invitation; never alter that fixture.
const { workspaceId: workspace } = await accountCommand<{
  workspaceId: string;
}>("/workspaces", token, {
  name: run,
  outlet: "복구 검증",
  jobRole: "designer",
});
const invitation = randomBytes(32).toString("hex");
await accountCommand(`/workspaces/${workspace}/invitations`, token, {
  code: invitation,
  access: "contributor",
});
await accountCommand("/workspace-joins", secondToken, {
  code: invitation,
  jobRole: "designer",
});
const base = `/api/v2/workspaces/${workspace}`;
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch(`http://127.0.0.1:4280${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(method === "GET" ? {} : { "idempotency-key": randomUUID() }),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20000),
  });
  assert(
    response.ok,
    `${method} ${path}: ${response.status} ${response.ok ? "" : await response.text()}`,
  );
  return response.json() as Promise<T>;
}
const html = createHtmlDocument();
html.html = '<h1 data-field="headline"></h1>';
html.css = "h1{color:white;background:#234f72;padding:40px}";
html.fields = [
  { id: "headline", key: "headline", label: "검증 문구", type: "text" },
];
html.values = { headline: "시작 문구" };
html.steps = [{ id: "intro", label: "소개" }];
html.js =
  "export default () => ({ prepare(){}, show(){}, goto(){}, update(){}, out(){}, dispose(){} });";
const htmlId = `${run}-html`,
  gridId = `${run}-grid`,
  cueId = `${run}-cue`;
await api("/catalog/html", "POST", {
  id: htmlId,
  scope: "workspace",
  value: {
    kind: "html",
    title: `HTML 복구 ${run}`,
    description: "",
    width: 1920,
    height: 1080,
    html: html.html,
    document: html,
  },
});
await api("/catalog/grid", "POST", {
  id: gridId,
  scope: "workspace",
  value: {
    kind: "grid",
    title: `그리드 복구 ${run}`,
    description: "",
    width: 1920,
    height: 1080,
    columns: 2,
    rows: 1,
    safePercent: 5,
  },
});
const publication = await api<HtmlGraphicPublication>(
  `/catalog/html/${htmlId}/publications`,
  "POST",
  { expectedRevision: 1, programId: null },
);
await api("/cuesheets", "POST", {
  id: cueId,
  title: `HTML 복귀 ${run}`,
  airDate: null,
  items: [
    {
      schemaVersion: 1,
      kind: "html",
      id: "html-item",
      revision: 1,
      workspaceId: workspace,
      cuesheetId: cueId,
      title: "HTML 검증",
      parentId: null,
      ref: { id: publication.id, revision: publication.revision },
      htmlInputs: {},
      htmlStep: "intro",
    },
  ],
});
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
});
const secondContext = await browser.newContext({
  viewport: { width: 1440, height: 900 },
});
const errors: string[] = [],
  checks: string[] = [],
  writes: { path: string; key: string | undefined }[] = [];
const a = await context.newPage(),
  b = await secondContext.newPage();
for (const page of [a, b]) {
  page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (dialog) => void dialog.accept());
  page.on("request", (request) => {
    if (
      request.method() === "PUT" &&
      request.url().includes(`${base}/catalog/`)
    )
      writes.push({
        path: new URL(request.url()).pathname,
        key: request.headers()["idempotency-key"],
      });
  });
}
const save = (page: Page) =>
  page.getByRole("button", { name: "저장", exact: true });
async function editHtml(page: Page, value: string) {
  await page.getByLabel("입력값 편집 대상").selectOption("defaults");
  await page.getByLabel("검증 문구", { exact: true }).fill(value);
  await page.getByLabel("검증 문구", { exact: true }).press("Enter");
}
async function open(page: Page, kind: "html" | "grid") {
  await page.goto(
    `${origin}/${kind === "html" ? "html-graphics" : "grids"}/${kind === "html" ? htmlId : gridId}/edit/?workspace=${workspace}`,
  );
  await expect(
    page.getByLabel(
      kind === "html" ? "HTML 그래픽 제작 작업대" : "그리드 이름",
      { exact: true },
    ),
  ).toBeVisible();
}
try {
  await a.goto(`${origin}/login/`);
  await a.getByLabel("이메일", { exact: true }).fill(fixture.accounts.A.email);
  await a
    .getByLabel("비밀번호", { exact: true })
    .fill(fixture.accounts.A.password);
  await a.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    a.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  await b.goto(`${origin}/login/`);
  await b.getByLabel("이메일", { exact: true }).fill(fixture.accounts.B.email);
  await b
    .getByLabel("비밀번호", { exact: true })
    .fill(fixture.accounts.B.password);
  await b.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    b.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  await open(a, "html");
  await open(b, "html");
  await editHtml(a, "첫 창 저장");
  await editHtml(b, "두 번째 창 초안");
  await save(a).click();
  await expect
    .poll(
      async () =>
        (await api<CatalogRecord>(`/catalog/html/${htmlId}`)).revision,
    )
    .toBe(2);
  await save(b).click();
  await expect(
    b.getByRole("button", { name: "내 초안으로 계속", exact: true }),
  ).toBeVisible();
  await expect(b.getByLabel("검증 문구", { exact: true })).toHaveValue(
    "두 번째 창 초안",
  );
  await b.getByRole("button", { name: "저장본과 비교", exact: true }).click();
  await expect(b.getByRole("dialog")).toContainText(
    "내 초안과 서버 저장본 비교",
  );
  await b.screenshot({ path: `${out}/html-conflict-comparison.png` });
  await b
    .getByRole("dialog")
    .locator('[data-slot="dialog-footer"]')
    .getByRole("button", { name: "닫기", exact: true })
    .click();
  await b
    .getByRole("button", { name: "내 초안으로 계속", exact: true })
    .click();
  await save(b).click();
  await expect
    .poll(
      async () =>
        (await api<CatalogRecord>(`/catalog/html/${htmlId}`)).revision,
    )
    .toBe(3);
  checks.push("HTML two-editor conflict keeps draft and explicitly rebases");
  let dropped = false;
  await b.route(`**${base}/catalog/html/${htmlId}`, async (route) => {
    if (route.request().method() === "PUT" && !dropped) {
      dropped = true;
      await route.fetch();
      await route.abort();
    } else await route.continue();
  });
  await editHtml(b, "응답 유실 저장");
  await save(b).click();
  await expect(
    b.getByRole("button", { name: "저장 결과 확인", exact: true }),
  ).toBeVisible();
  await editHtml(b, "유실 후 추가 편집");
  await expect(save(b)).toBeDisabled();
  await b.screenshot({ path: `${out}/html-save-uncertain.png` });
  const beforeRecovery = writes.length;
  await b.getByRole("button", { name: "저장 결과 확인", exact: true }).click();
  await expect(
    b.getByRole("button", { name: "내 초안으로 계속", exact: true }),
  ).toBeEnabled();
  assert.equal(writes.length, beforeRecovery);
  await expect(b.getByLabel("검증 문구", { exact: true })).toHaveValue(
    "유실 후 추가 편집",
  );
  await b
    .getByRole("button", { name: "내 초안으로 계속", exact: true })
    .click();
  await save(b).click();
  await expect
    .poll(
      async () =>
        (await api<CatalogRecord>(`/catalog/html/${htmlId}`)).revision,
    )
    .toBe(5);
  checks.push(
    "HTML lost-response receipt recovery preserves later edits without replay",
  );
  await b.screenshot({ path: `${out}/html-recovered.png` });
  await open(a, "grid");
  await open(b, "grid");
  await a.getByLabel("그리드 이름", { exact: true }).fill("첫 창 그리드");
  await b
    .getByLabel("그리드 이름", { exact: true })
    .fill("두 번째 그리드 초안");
  await save(a).click();
  await expect
    .poll(
      async () =>
        (await api<CatalogRecord>(`/catalog/grid/${gridId}`)).revision,
    )
    .toBe(2);
  await save(b).click();
  await expect(
    b.getByRole("button", { name: "내 초안으로 계속", exact: true }),
  ).toBeEnabled();
  await b.screenshot({ path: `${out}/grid-conflict.png` });
  await b
    .getByRole("button", { name: "내 초안으로 계속", exact: true })
    .click();
  await expect(b.getByLabel("그리드 이름", { exact: true })).toHaveValue(
    "두 번째 그리드 초안",
  );
  await save(b).click();
  await expect
    .poll(
      async () =>
        (await api<CatalogRecord>(`/catalog/grid/${gridId}`)).revision,
    )
    .toBe(3);
  checks.push(
    "grid two-editor conflict preserves local draft and uses fresh CAS revision",
  );
  await b.screenshot({ path: `${out}/grid-recovered.png` });
  await a.goto(
    `${origin}/html-graphics/${htmlId}/edit/?workspace=${workspace}&cue=${cueId}&revision=r1&fromCueWork=html-item`,
  );
  await expect(
    a.getByRole("link", { name: "큐시트로 돌아가기", exact: true }),
  ).toBeVisible();
  await expect(a.getByText("읽기 전용", { exact: true })).toBeVisible();
  await expect(save(a)).toHaveCount(0);
  await a.screenshot({ path: `${out}/html-fixed-publication.png` });
  await a.getByRole("link", { name: "큐시트로 돌아가기", exact: true }).click();
  await expect
    .poll(() => new URL(a.url()).pathname)
    .toBe(`/cuesheets/${cueId}/`);
  assert.equal(new URL(a.url()).searchParams.get("workspace"), workspace);
  assert.equal(new URL(a.url()).searchParams.get("selection"), "html-item");
  checks.push(
    "fixed HTML publication remains read-only and returns to exact cue selection/workspace",
  );
  await a.getByLabel("검증 문구", { exact: true }).fill("큐시트 미저장 보존");
  await a.getByLabel("검증 문구", { exact: true }).blur();
  await expect(
    a.getByText("저장하지 않은 입력", { exact: true }),
  ).toBeVisible();
  await a.getByRole("link", { name: "HTML 게시본 열기", exact: true }).click();
  await expect(
    a.getByRole("link", { name: "큐시트로 돌아가기", exact: true }),
  ).toBeVisible();
  await expect(a.getByText("읽기 전용", { exact: true })).toBeVisible();
  await a.getByRole("link", { name: "큐시트로 돌아가기", exact: true }).click();
  await expect(a.getByLabel("검증 문구", { exact: true })).toHaveValue(
    "큐시트 미저장 보존",
  );
  await a.screenshot({ path: `${out}/cue-return.png` });
  checks.push(
    "cue unsaved HTML input survives publication inspection and return",
  );
  await a.route(`**${base}/catalog/grid/${gridId}`, (route) =>
    route.fulfill({
      status: 503,
      json: { error: { code: "temporarily_unavailable" } },
    }),
  );
  await open(a, "html");
  await expect(
    a.getByText(
      "일부 그리드를 불러오지 못했습니다. 현재 제작 영역은 유지됩니다.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(a.getByLabel("검증 문구", { exact: true })).toBeVisible();
  await a.screenshot({ path: `${out}/html-grid-load-failure.png` });
  checks.push("unrelated grid read failure leaves HTML workbench usable");
  assert.deepEqual(errors, []);
} catch (cause) {
  await a
    .screenshot({ path: `${out}/failure-a.png`, fullPage: true })
    .catch(() => {});
  await b
    .screenshot({ path: `${out}/failure-b.png`, fullPage: true })
    .catch(() => {});
  throw cause;
} finally {
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      {
        run,
        workspace,
        actors: 2,
        checks,
        errors,
        writes,
        outputCommands: 0,
      },
      null,
      2,
    ),
  );
  await browser.close();
}
console.info(
  JSON.stringify({ checks, errors, writes: writes.length, outputCommands: 0 }),
);
