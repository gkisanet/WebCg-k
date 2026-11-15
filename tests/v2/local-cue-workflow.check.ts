/** Isolated fixture acceptance for existing preparation and previous-handoff UI. */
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
const out = resolve(".local/v2/cue-workflow-contract/browser");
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
  workspace = `cue-workflow-${run}`;
const email = `cue-workflow-${run}@webcg.local`,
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
    capabilities: ["draft.read", "cuesheet.edit"],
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
  const cueUrl = `${origin}/cuesheets/cue/?workspace=${workspace}`;
  async function open() {
    await page.goto(cueUrl);
    await page.getByText("이전 인계", { exact: true }).click();
    await page.getByRole("button", { name: "의뢰·검토", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  }
  await open();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("필요한 작업·전달사항")
    .fill("원래 인계 흐름과 저장 결과 복구를 확인합니다.");
  const write = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().endsWith("/handoff"),
  );
  await dialog.getByRole("button", { name: "의뢰 저장", exact: true }).click();
  const response = await write;
  assert.equal(response.status(), 200);
  const body = await response.json(),
    key = response.request().headers()["idempotency-key"];
  assert.ok(key);
  assert.deepEqual(
    (await api(`/operations/cuesheet.handoff/${key}`)).result,
    body,
  );
  checks.push(
    "existing previous-handoff UI saves request; actor receipt matches exact response",
  );
  const stageWrite = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().endsWith("/graphics"),
  );
  await dialog
    .getByRole("button", { name: "그래픽 준비 진행 중", exact: true })
    .click();
  const stage = await stageWrite;
  assert.equal(stage.status(), 200);
  const stageResult = await stage.json(),
    stageKey = stage.request().headers()["idempotency-key"];
  assert.ok(stageKey);
  assert.deepEqual(
    (await api(`/operations/cuesheet.workflow/${stageKey}`)).result,
    stageResult,
  );
  checks.push(
    "workflow step updates independently and exposes its own receipt",
  );
  await open();
  await expect(
    page.getByRole("dialog").getByLabel("필요한 작업·전달사항"),
  ).toHaveValue("원래 인계 흐름과 저장 결과 복구를 확인합니다.");
  await expect(
    page
      .getByRole("dialog")
      .getByText("그래픽 준비 · 진행 중", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(out, "workflow-reopened.png"),
    fullPage: true,
  });
  checks.push("reload preserves section handoff and workflow stage");
  const preparation = await api("/cuesheets/cue/preparation"),
    status = await api("/cuesheets/cue/playout-status");
  assert.equal(preparation.cue.revision, 2);
  assert.deepEqual(status.sessions, []);
  assert.equal((await api("/playout-observations?outlet=1TV")).items.length, 0);
  checks.push(
    "preparation and workflow do not create execution sessions or change cue content revision",
  );
  const notices = await api("/handoff-notifications");
  assert.equal(notices.items.length, 1);
  await api(`/handoff-notifications/${notices.items[0].id}/read`, "PUT");
  await api(`/handoff-notifications/${notices.items[0].id}/read`, "PUT");
  checks.push("self designer delivery and repeatable read acknowledgement");
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read']::text[] WHERE workspace_id=$1 AND actor_id=$2",
    [workspace, actor],
  );
  const denied = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}/operations/cuesheet.workflow/${stageKey}`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  assert.equal(denied.status, 403);
  checks.push("current write permission revocation blocks receipt recovery");
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(out, "acceptance.json"),
    JSON.stringify({ workspace, checks, errors }, null, 2),
  );
  console.info(`Cue workflow browser passed: ${checks.length} checks.`);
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
