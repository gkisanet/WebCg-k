/** Isolated fixture acceptance for existing AI review UI; only an explicitly injected deterministic gateway is used. */
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { type GraphicPublication, isCuesheetGraphic } from "@webcg/contracts";
import { createServer } from "vite";
import { createApi } from "../../apps/api/src/app";
import { supabaseAuthentication } from "../../apps/api/src/auth";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { fixtureDatabaseUrl } from "./api/fixture-db";
import { authoringFixture } from "./fixtures/authoring";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const pool = createPool(fixtureDatabaseUrl());
const out = resolve(".local/v2/ai-contract/browser");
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
  workspace = `ai-contract-${run}`;
const email = `ai-contract-${run}@webcg.local`,
  password = randomBytes(24).toString("base64url");
let actor: string | undefined,
  token = "";
let providerCalls = 0;
const app = createApi({
  cueAi: {
    config: () => [
      { id: "glm-openrouter", label: "로컬 검증 전용", configured: true },
    ],
    generate: async (input, _signal, _max, report) => {
      providerCalls++;
      const source = JSON.parse(input.messages[1]?.content ?? "{}");
      const usage = { inputTokens: 10, outputTokens: 5, costUsd: 0 };
      report?.(usage);
      return {
        usage,
        proposal: {
          requestId: source.requestId,
          changes: [
            {
              id: source.texts[0].id,
              before: source.texts[0].text,
              after: source.texts[0].text.replace("뵈요", "봬요"),
              reason: "맞춤법",
            },
          ],
        },
      };
    },
  },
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
  const draft = authoringFixture().draft;
  draft.workspaceId = workspace;
  draft.metadata.programIds = [];
  await api("/drafts", "POST", { draft });
  const publication = (
    await api(`/drafts/${draft.id}/publish`, "POST", { expectedRevision: 1 })
  ).publication as GraphicPublication;
  const item = newUsage(
    "cue",
    workspace,
    publication,
    "caption",
    "교정할 문구",
  );
  item.data.values["title-field"] = "내일 뵈요. 3명";
  await api("/cuesheets", "POST", {
    id: "cue",
    title: "AI 계약 검증",
    airDate: null,
    items: [newSection("cue", workspace, "section", "기사"), item],
    itemDesignSources: { caption: null },
  });
  const original = await api("/cuesheets/cue");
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
  await page.goto(cueUrl);
  await page
    .getByRole("button", { name: "방송 문구 교정", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("교정 범위").selectOption("all");
  await expect(dialog.getByLabel("교정 모델")).toHaveValue("glm-openrouter");
  let requestId = "";
  await page.route(
    "**/cuesheets/cue/proofread",
    async (route) => {
      requestId = route.request().postDataJSON().requestId;
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await dialog
    .getByRole("button", { name: "교정안 만들기", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "처리 결과 확인", exact: true }),
  ).toBeEnabled();
  assert.deepEqual(await api("/cuesheets/cue"), original);
  assert.equal(providerCalls, 1);
  checks.push(
    "lost proposal response preserves saved cue; only the explicit fixture gateway runs",
  );
  await page.reload();
  await page
    .getByRole("button", { name: "방송 문구 교정", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "처리 결과 확인", exact: true })
    .click();
  await expect(
    dialog.getByText("내일 봬요. 3명", { exact: true }),
  ).toBeVisible();
  assert.equal(providerCalls, 1);
  assert.equal((await api(`/ai/executions/${requestId}`)).status, "success");
  assert.deepEqual(await api("/cuesheets/cue"), original);
  checks.push(
    "reload recovers the original request through the real API without another provider call or automatic apply",
  );
  await dialog.getByRole("checkbox").check();
  await page.screenshot({ path: resolve(out, "review.png"), fullPage: true });
  await dialog
    .getByRole("button", { name: "선택 적용·저장", exact: true })
    .click();
  await expect
    .poll(async () => (await api("/cuesheets/cue")).cuesheet.revision)
    .toBe(original.cuesheet.revision + 1);
  await page.reload();
  const saved = (await api("/cuesheets/cue")) as CuesheetRecord;
  const updated = saved.items.find((v) => v.id === "caption");
  assert.ok(updated && isCuesheetGraphic(updated));
  assert.equal(updated.data.values["title-field"], "내일 봬요. 3명");
  assert.equal(providerCalls, 1);
  checks.push(
    "explicit selected apply saves through field CAS and survives reopening",
  );
  const history = await api("/ai/executions");
  assert.equal(history.items[0].id, requestId);
  assert.equal(history.items[0].status, "success");
  assert.equal(history.items[0].usage.costUsd, 0);
  checks.push(
    "actor-scoped history reports the original execution and fixture usage",
  );
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id=$2",
    [workspace, actor],
  );
  const denied = await fetch(
    `${endpoint}/api/v2/workspaces/${workspace}/ai/executions/${requestId}`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  assert.equal(denied.status, 403);
  checks.push("current permission revocation blocks recovery with real Auth");
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(out, "acceptance.json"),
    JSON.stringify(
      {
        workspace,
        gateway: "explicit local fixture; no external provider calls",
        providerCalls,
        checks,
        errors,
      },
      null,
      2,
    ),
  );
  console.info(`AI contract browser passed: ${checks.length} checks.`);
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
