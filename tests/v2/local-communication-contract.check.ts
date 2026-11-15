/** Isolated fixture acceptance for existing communication UI. */
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";
import { createApi } from "../../apps/api/src/app";
import { supabaseAuthentication } from "../../apps/api/src/auth";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import { newSection } from "../../apps/studio/src/services/usage";
import { fixtureDatabaseUrl } from "./api/fixture-db";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const pool = createPool(fixtureDatabaseUrl());
const out = resolve(".local/v2/communication-contract/browser");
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
  workspace = `communication-${run}`;
const email = `communication-${run}@webcg.local`,
  password = randomBytes(24).toString("base64url");
let actor: string | undefined,
  token = "";
const app = createApi({
  pool,
  authenticate: supabaseAuthentication(auth, anon, fetch, true),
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
  const endpoint = await app.listen({ host: "127.0.0.1", port: 0 });
  async function api(
    path: string,
    method = "GET",
    body?: unknown,
    key = randomUUID(),
  ) {
    const response = await fetch(
      `${endpoint}/api/v2/workspaces/${workspace}${path}`,
      {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          "idempotency-key": key,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    assert.ok(response.ok, `${method} ${path}: ${response.status}`);
    return response.json();
  }
  await api("/cuesheets", "POST", {
    id: "cue",
    title: "API 업무 계약 검사",
    airDate: null,
  });
  await api("/cuesheets/cue", "PUT", {
    expectedRevision: 1,
    title: "API 업무 계약 검사",
    airDate: null,
    items: [newSection("cue", workspace, "section", "계약 검사 꼭지")],
  });
  process.env.WEBCG_V2_API_PROXY = endpoint;
  process.env.VITE_WEBCG_V2_AUTH_URL = auth;
  process.env.VITE_WEBCG_V2_AUTH_PUBLIC_KEY = anon;
  process.env.VITE_WEBCG_V2_ALLOW_LOCAL_AUTH = "1";
  studio = await createServer({
    root: resolve("apps/studio"),
    configFile: resolve("apps/studio/vite.config.ts"),
    cacheDir: resolve(out, "vite"),
    server: { host: "127.0.0.1", port: 5191, strictPort: true },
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
  async function checkReceipt(
    response: import("@playwright/test").Response,
    action: string,
  ) {
    assert.equal(response.status(), 200);
    const result = await response.json(),
      key = response.request().headers()["idempotency-key"];
    assert.ok(key);
    assert.deepEqual(await api(`/operations/${action}/${key}`), {
      status: "committed",
      result,
    });
    return result;
  }
  const newsUrl = `${origin}/communication/?workspace=${workspace}&tab=news`;
  await page.goto(newsUrl);
  await page.getByRole("button", { name: "새 공지", exact: true }).click();
  await page.getByLabel("공지 제목", { exact: true }).fill("계약 검증 공지");
  await page
    .getByLabel("공지 내용", { exact: true })
    .fill("저장 직후 응답 유실과 원래 결과 복구를 확인합니다.");
  let noticeId = "",
    lostKey = "";
  await page.route(
    "**/communication/notices/commands",
    async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      noticeId = (await response.json()).noticeId;
      const key = route.request().headers()["idempotency-key"];
      assert.ok(key);
      lostKey = key;
      await route.abort("failed");
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "공지 게시", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "결과 확인", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "결과 확인", exact: true }).click();
  assert.equal(
    (await api(`/operations/communication.notice.write/${lostKey}`)).result
      .noticeId,
    noticeId,
  );
  const notice = await api(`/communication/notices/${noticeId}`);
  await page.goto(`${newsUrl}&item=notice:${notice.notice.sequence}`);
  await expect(
    page
      .getByRole("dialog")
      .getByText("저장 직후 응답 유실과 원래 결과 복구를 확인합니다.", {
        exact: true,
      }),
  ).toBeVisible();
  const pin = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && r.url().endsWith("/notices/commands"),
  );
  await page.getByRole("button", { name: "고정 해제", exact: true }).click();
  await checkReceipt(await pin, "communication.notice.write");
  await expect(
    page.getByRole("button", { name: "상단에 고정", exact: true }),
  ).toBeVisible();
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM v2_authoring.communication_notices WHERE workspace_id=$1",
        [workspace],
      )
    ).rows[0].count,
    1,
  );
  checks.push(
    "existing notice composer recovers a lost response without duplication; pin change has audited receipt",
  );
  await page.reload();
  await expect(
    page.getByRole("button", { name: "상단에 고정", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(out, "notice-reopened.png"),
    fullPage: true,
  });
  checks.push("notice detail and pin state survive reload");

  await api("/catalog/grid", "POST", {
    id: "contract-grid",
    scope: "workspace",
    value: {
      kind: "grid",
      title: "소통 검사 그리드",
      description: "",
      width: 1920,
      height: 1080,
      columns: 12,
      rows: 8,
      safePercent: 5,
    },
  });
  const resourceUrl = `${origin}/communication/?workspace=${workspace}&resourcePage=grids&resource=contract-grid&source=catalog&revision=1`;
  await page.goto(resourceUrl);
  await page.getByRole("button", { name: "새 문의", exact: true }).click();
  await page.getByLabel("문의 제목", { exact: true }).fill("원래 자료 문의");
  await page
    .getByLabel("문의 내용", { exact: true })
    .fill("현재 게시 일정 확인");
  const question = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      r.url().endsWith("/communication/commands"),
  );
  await page.getByRole("button", { name: "문의 보내기", exact: true }).click();
  const thread = await checkReceipt(await question, "communication.write");
  await page.goto(resourceUrl);
  await page
    .getByRole("button", { name: "대화 전체 보기", exact: true })
    .click();
  await page
    .getByLabel("답변 내용", { exact: true })
    .fill("현재 자료 담당자의 확인 답변");
  const reply = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      r.url().endsWith("/communication/commands"),
  );
  await page.getByRole("button", { name: "답변 등록", exact: true }).click();
  assert.equal(
    (await checkReceipt(await reply, "communication.write")).revision,
    2,
  );
  await expect(
    page
      .getByRole("dialog")
      .getByText("현재 자료 담당자의 확인 답변", { exact: true }),
  ).toBeVisible();
  assert.equal(
    (await api(`/communication/threads/${thread.threadId}`)).thread.status,
    "answered",
  );
  checks.push(
    "resource conversation UI creates question and versioned manager reply with receipt recovery",
  );

  const task = await api("/communication/tasks/commands", "POST", {
    command: "create",
    cuesheetId: "cue",
    expectedCuesheetRevision: 2,
    target: { kind: "section", id: "section" },
    body: "실제 할 일 상세에서 작업과 대화를 확인합니다.",
    assigneeId: actor,
    due: null,
  });
  const taskUrl = `${origin}/communication/?workspace=${workspace}&tab=tasks&item=${task.taskId}`;
  await page.goto(taskUrl);
  const start = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && r.url().endsWith("/tasks/commands"),
  );
  await page.getByRole("button", { name: "작업 맡기", exact: true }).click();
  await checkReceipt(await start, "design.task.write");
  await page
    .getByLabel("댓글", { exact: true })
    .fill("초안 준비를 시작했습니다.");
  const comment = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && r.url().endsWith("/tasks/commands"),
  );
  await page.getByRole("button", { name: "댓글 보내기", exact: true }).click();
  assert.equal(
    (await checkReceipt(await comment, "design.task.write")).revision,
    3,
  );
  await page.reload();
  await expect(
    page
      .getByRole("dialog")
      .getByText("초안 준비를 시작했습니다.", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(out, "task-reopened.png"),
    fullPage: true,
  });
  const detail = await api(`/communication/tasks/${task.taskId}`);
  assert.equal(detail.task.status, "working");
  assert.equal((await api("/cuesheets/cue")).cuesheet.revision, 2);
  checks.push(
    "task claim/comment survive reload without changing cue content revision",
  );
  await api(`/communication/tasks/${task.taskId}/read`, "PUT", { revision: 3 });
  const news = await api("/communication/news");
  await api("/communication/news/read", "PUT", { through: news.through });
  assert.equal((await api("/communication/unread")).unread, 0);
  checks.push(
    "displayed revision and mixed-stream cutoff acknowledgements remain repeatable",
  );
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY[]::text[] WHERE workspace_id=$1 AND actor_id=$2",
    [workspace, actor],
  );
  const denied = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}/operations/communication.notice.write/${lostKey}`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  assert.equal(denied.status, 403);
  checks.push(
    "current read permission revocation blocks historical operation recovery",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(out, "acceptance.json"),
    JSON.stringify({ workspace, checks, errors }, null, 2),
  );
  console.info(`Communication browser passed: ${checks.length} checks.`);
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
    const response = await fetch(`${auth}/auth/v1/admin/users/${actor}`, {
      method: "DELETE",
      headers: { apikey: anon, authorization: `Bearer ${admin}` },
    });
    assert.ok(response.ok, "fixture Auth account cleanup failed");
  }
}
