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
import { chromiumHtmlValidator } from "../../apps/api/src/html-validation-renderer";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import { fixtureDatabaseUrl } from "./api/fixture-db";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const pool = createPool(fixtureDatabaseUrl());
const out = resolve(".local/v2/product-production-20261104");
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
  workspace = `production-${run}`;
const email = `production-${run}@webcg.local`,
  password = randomBytes(24).toString("base64url");
let actor: string | undefined,
  token = "";
const app = createApi({
  pool,
  htmlValidator: chromiumHtmlValidator(`${origin}/html-validation.html`),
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
  await page.goto(`${origin}/programs/?workspace=${workspace}`);
  await page.getByRole("button", { name: "새 프로그램", exact: true }).click();
  const create = page.getByRole("dialog", { name: "새 프로그램", exact: true });
  await create.getByLabel("이름", { exact: true }).fill("통합 검증 프로그램");
  await create
    .getByRole("button", { name: "프로그램 만들기", exact: true })
    .click();
  await expect(create).toBeHidden();
  const programs = await api("/programs");
  const program = programs.items.find(
    (p: { title: string }) => p.title === "통합 검증 프로그램",
  );
  assert.ok(program);
  checks.push(
    "Real login creates a program through the current Studio and persists it",
  );
  const document = createHtmlDocument();
  document.fields = [];
  document.values = {};
  document.controls = [];
  document.html = "<h1>통합 검증 HTML</h1>";
  document.js = "";
  await api("/catalog/html", "POST", {
    id: "production-html",
    scope: "workspace",
    value: {
      kind: "html",
      title: "통합 HTML",
      description: "",
      width: 1920,
      height: 1080,
      html: document.html,
      document,
    },
  });
  await api("/catalog/html/production-html/publications", "POST", {
    expectedRevision: 1,
    programId: program.id,
  });
  await page.goto(
    `${origin}/programs/${program.id}/?workspace=${workspace}&tab=design`,
  );
  await page.getByRole("button", { name: "새 테마", exact: true }).click();
  const naming = page.getByRole("dialog", {
    name: "새 디자인 테마",
    exact: true,
  });
  await naming.getByLabel("새 테마 이름").fill("통합 테마");
  await naming.getByRole("button", { name: "테마 추가", exact: true }).click();
  await expect(naming).toBeHidden();
  await page.getByRole("button", { name: "용도 추가", exact: true }).click();
  const slot = page.getByRole("dialog", {
    name: "그래픽 용도 추가",
    exact: true,
  });
  await slot.getByLabel("새 그래픽 용도").fill("제목 자막");
  await slot.getByRole("button", { name: "추가", exact: true }).click();
  await expect(slot).toBeHidden();
  await page
    .getByLabel("제목 자막 그래픽", { exact: true })
    .selectOption(JSON.stringify(["html", "production-html"]));
  await expect(
    page.getByRole("button", { name: "테마 게시", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "테마 게시", exact: true }).click();
  await expect(
    page.getByText(
      "테마 게시본을 만들었습니다. 기본 테마와 기존 큐시트는 유지됩니다.",
      { exact: true },
    ),
  ).toBeVisible();
  checks.push(
    "Current theme UI adds a role, pins a real validated HTML publication and publishes a theme",
  );
  await page.reload();
  await expect(
    page.getByLabel("제목 자막 그래픽", { exact: true }),
  ).toHaveValue(JSON.stringify(["html", "production-html"]));
  checks.push("Published theme and graphic pin survive full reload");
  await page.goto(`${origin}/cuesheets/?workspace=${workspace}`);
  await page.getByRole("button", { name: "새 큐시트", exact: true }).click();
  const cueCreate = page.getByRole("dialog", {
    name: "새 큐시트",
    exact: true,
  });
  await cueCreate.getByLabel("이름", { exact: true }).fill("통합 검증 회차");
  await cueCreate
    .getByLabel("프로그램", { exact: true })
    .selectOption(program.id);
  await cueCreate
    .getByRole("button", { name: "목록에 추가", exact: true })
    .click();
  await expect(cueCreate).toBeHidden();
  const cues = await api("/cuesheets");
  const cue = cues.items.find(
    (c: { title: string }) => c.title === "통합 검증 회차",
  );
  assert.ok(cue);
  const before = await api(`/cuesheets/${cue.id}`);
  assert.equal(before.cuesheet.designRef, null);
  await page.goto(
    `${origin}/programs/${program.id}/?workspace=${workspace}&tab=cuesheets`,
  );
  await page.getByRole("button", { name: "테마 변경", exact: true }).click();
  const apply = page.getByRole("dialog", {
    name: "큐시트 디자인 테마 변경",
    exact: true,
  });
  await expect(
    apply.getByRole("button", { name: "이 큐시트에 적용", exact: true }),
  ).toBeEnabled();
  await apply
    .getByRole("button", { name: "이 큐시트에 적용", exact: true })
    .click();
  await expect(apply).toBeHidden();
  const after = await api(`/cuesheets/${cue.id}`);
  assert.ok(after.cuesheet.designRef);
  assert.deepEqual(after.items, before.items);
  checks.push(
    "New episode has no implicit theme; explicit UI apply atomically stores the chosen theme and preserves its section",
  );
  await page.reload();
  const reopened = await api(`/cuesheets/${cue.id}`);
  assert.deepEqual(reopened, after);
  await page.screenshot({
    path: resolve(out, "program-episode-theme.png"),
    fullPage: true,
  });
  checks.push(
    "Applied episode theme persists after reload without rewriting other cue content",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(out, "acceptance.json"),
    JSON.stringify({ workspace, checks, errors }, null, 2),
  );
  console.info(`Production program browser passed: ${checks.length} checks.`);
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
