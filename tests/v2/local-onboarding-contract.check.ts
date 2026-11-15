/** Isolated Auth/Studio acceptance of the existing onboarding UI and recovery contract. */
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect, type Response } from "@playwright/test";
import { createServer } from "vite";
import { createApi } from "../../apps/api/src/app";
import { supabaseAuthentication } from "../../apps/api/src/auth";
import { createPool, migrate } from "../../apps/api/src/db";
import { fixtureDatabaseUrl } from "./api/fixture-db";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const pool = createPool(fixtureDatabaseUrl());
const out = resolve(".local/v2/onboarding-contract/browser");
await mkdir(out, { recursive: true });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string };
assert.equal(secrets.marker, "webcg-v2-local-v1");
const auth = "http://127.0.0.1:56441",
  origin = "http://127.0.0.1:5191";
function jwt(role: string) {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: 2208988800 })}`;
  return `${body}.${createHmac("sha256", secrets.jwt).update(body).digest("base64url")}`;
}
const anon = jwt("anon"),
  admin = jwt("service_role"),
  run = randomUUID().slice(0, 8);
const accounts: {
  id: string;
  email: string;
  password: string;
  token: string;
}[] = [];
const app = createApi({
  pool,
  authenticate: supabaseAuthentication(auth, anon, fetch, true),
});
let studio: Awaited<ReturnType<typeof createServer>> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const checks: string[] = [],
  errors: string[] = [];
try {
  for (const suffix of ["owner", "viewer"]) {
    const email = `onboarding-${run}-${suffix}@webcg.local`,
      password = randomBytes(24).toString("base64url");
    const response = await fetch(`${auth}/auth/v1/admin/users`, {
      method: "POST",
      headers: {
        apikey: anon,
        authorization: `Bearer ${admin}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ email, password, email_confirm: true }),
    });
    assert.equal(response.status, 200);
    const account = {
      id: (await response.json()).id as string,
      email,
      password,
      token: "",
    };
    accounts.push(account);
    const login = await fetch(`${auth}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: anon, "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(login.status, 200);
    account.token = (await login.json()).access_token;
  }
  const ownerAccount = accounts[0],
    viewerAccount = accounts[1];
  assert.ok(ownerAccount);
  assert.ok(viewerAccount);
  await migrate(pool);
  const endpoint = await app.listen({ host: "127.0.0.1", port: 0 });
  async function get(path: string, account = ownerAccount) {
    assert.ok(account);
    return fetch(`${endpoint}/api/v2${path}`, {
      headers: { authorization: `Bearer ${account.token}` },
    });
  }
  async function receipt(
    response: Response,
    action: string,
    account = ownerAccount,
  ) {
    assert.equal(response.status(), 200);
    const result = await response.json(),
      key = response.request().headers()["idempotency-key"];
    assert.ok(key);
    for (const path of [
      `/onboarding-operations/${key}`,
      `/workspaces/${result.workspaceId}/operations/${action}/${key}`,
    ]) {
      const recovered = await get(path, account);
      assert.equal(recovered.status, 200);
      assert.deepEqual(await recovered.json(), {
        status: "committed",
        action,
        key,
        result,
      });
    }
    return { result, key };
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
  async function pageFor(account: (typeof accounts)[number]) {
    const page = await browser!.newPage({
      viewport: { width: 1440, height: 1000 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(20000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}/login/`);
    await page.getByLabel("이메일", { exact: true }).fill(account.email);
    await page.getByLabel("비밀번호", { exact: true }).fill(account.password);
    await page.getByRole("button", { name: "로그인", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "워크스페이스 확인" }),
    ).toBeVisible();
    return page;
  }
  const owner = await pageFor(ownerAccount);
  await owner.getByRole("button", { name: "새 공간 만들기" }).click();
  await owner
    .getByLabel("워크스페이스 이름", { exact: true })
    .fill(`온보딩 계약 ${run}`);
  await owner.getByLabel("매체 이름", { exact: true }).fill("시험 매체");
  await owner.getByLabel("내 직종", { exact: true }).selectOption("producer");
  // Commit once, then deliberately lose only the response to the browser.
  let lostKey = "",
    workspace = "";
  await owner.route(
    "**/api/v2/workspaces",
    async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      workspace = (await response.json()).workspaceId;
      const requestKey = route.request().headers()["idempotency-key"];
      assert.ok(requestKey);
      lostKey = requestKey;
      await route.abort("failed");
    },
    { times: 1 },
  );
  await owner.getByRole("button", { name: "공간 생성", exact: true }).click();
  await expect(
    owner.getByRole("button", { name: "기존 요청 확인" }),
  ).toBeVisible();
  assert.ok(lostKey);
  const recovered = await get(`/onboarding-operations/${lostKey}`);
  assert.equal(recovered.status, 200);
  assert.equal((await recovered.json()).result.workspaceId, workspace);
  const retry = owner.waitForResponse(
    (r) =>
      r.request().method() === "POST" && r.url().endsWith("/api/v2/workspaces"),
  );
  await owner.getByRole("button", { name: "기존 요청 확인" }).click();
  assert.equal((await receipt(await retry, "workspace.create")).key, lostKey);
  await expect(
    owner.getByText(`온보딩 계약 ${run}`, { exact: true }),
  ).toBeVisible();
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM v2_authoring.workspaces WHERE owner_actor_id=$1",
        [ownerAccount.id],
      )
    ).rows[0].count,
    1,
  );
  checks.push(
    "create response loss: key-only recovery and existing UI retry preserve one workspace",
  );
  await owner.getByText("직종 및 공간 설정", { exact: true }).click();
  await owner
    .getByRole("button", { name: "멤버 초대 관리", exact: true })
    .click();
  const invite = owner.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/invitations"),
  );
  await owner.getByRole("button", { name: "초대 코드 만들기" }).click();
  const invitation = await receipt(await invite, "workspace.invite");
  await expect(owner.getByLabel("새 초대 코드")).toBeVisible();
  const code = await owner.getByLabel("새 초대 코드").inputValue();
  assert.equal(code.length, 64);
  const invitations = await get(`/workspaces/${workspace}/invitations`);
  const listed = await invitations.json();
  assert.equal(listed.items[0].id, invitation.result.invitationId);
  assert.ok(!JSON.stringify(listed).includes(code));
  checks.push(
    "owner issues viewer invitation; list and both receipts omit original code",
  );
  const viewer = await pageFor(viewerAccount);
  await viewer
    .getByRole("button", { name: "초대로 참여", exact: true })
    .click();
  await viewer.getByLabel("초대 코드", { exact: true }).fill(code);
  await viewer.getByLabel("내 직종", { exact: true }).selectOption("designer");
  const join = viewer.waitForResponse(
    (r) =>
      r.request().method() === "POST" && r.url().endsWith("/workspace-joins"),
  );
  await viewer.getByRole("button", { name: "공간 참여", exact: true }).click();
  await receipt(await join, "workspace.join", viewerAccount);
  await expect(
    viewer.getByText(`온보딩 계약 ${run}`, { exact: true }),
  ).toBeVisible();
  await viewer.getByText("직종 및 공간 설정", { exact: true }).click();
  await expect(
    viewer.getByRole("button", { name: "멤버 초대 관리", exact: true }),
  ).toHaveCount(0);
  assert.equal(
    (await get(`/workspaces/${workspace}/invitations`, viewerAccount)).status,
    403,
  );
  const grants = (
    await pool.query(
      "SELECT capabilities FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
      [workspace, viewerAccount.id],
    )
  ).rows[0].capabilities;
  assert.deepEqual(grants.sort(), ["asset.use", "draft.read"]);
  checks.push(
    "designer job label does not elevate viewer grants or expose invite management",
  );
  await viewer.getByLabel("내 직종", { exact: true }).selectOption("reporter");
  const job = viewer.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/my-job"),
  );
  await viewer.getByRole("button", { name: "직종 저장", exact: true }).click();
  await receipt(await job, "membership.job", viewerAccount);
  await viewer.reload();
  await expect(viewer.getByText("기자 · 열람", { exact: true })).toBeVisible();
  checks.push(
    "job update survives reload while viewer authority remains unchanged",
  );
  // Reload hides the locally retained code before saving any screenshot.
  await owner.reload();
  await owner.getByText("직종 및 공간 설정", { exact: true }).click();
  await owner
    .getByRole("button", { name: "멤버 초대 관리", exact: true })
    .click();
  const nextInvite = owner.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/invitations"),
  );
  await owner.getByRole("button", { name: "초대 코드 만들기" }).click();
  await receipt(await nextInvite, "workspace.invite");
  const revoke = owner.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/revoke"),
  );
  await owner.getByRole("button", { name: "초대 취소", exact: true }).click();
  await receipt(await revoke, "workspace.invite-revoke");
  await expect(owner.getByLabel("새 초대 코드")).toHaveCount(0);
  await expect(
    owner.getByRole("button", { name: "초대 취소", exact: true }),
  ).toHaveCount(0);
  await owner.screenshot({
    path: resolve(out, "invitations-revoked.png"),
    fullPage: true,
  });
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
        [workspace, viewerAccount.id],
      )
    ).rows[0].count,
    1,
  );
  checks.push(
    "revoke removes usable invitation without removing existing viewer membership",
  );
  await pool.query(
    "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
    [workspace, ownerAccount.id],
  );
  assert.equal((await get(`/onboarding-operations/${lostKey}`)).status, 403);
  assert.equal(
    (await get(`/onboarding-operations/${invitation.key}`)).status,
    403,
  );
  checks.push(
    "current membership revocation blocks global creation and invitation recovery",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(out, "acceptance.json"),
    JSON.stringify({ workspace, checks, errors }, null, 2),
  );
  console.info(`Onboarding browser passed: ${checks.length} checks.`);
} finally {
  await browser?.close();
  await studio?.close();
  await app.close();
  await pool.end();
  for (const account of accounts) {
    const response = await fetch(`${auth}/auth/v1/admin/users/${account.id}`, {
      method: "DELETE",
      headers: { apikey: anon, authorization: `Bearer ${admin}` },
    });
    assert.ok(response.ok, "fixture Auth account cleanup failed");
  }
}
