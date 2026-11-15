/** Real public signup and onboarding on the isolated loopback Auth/database only. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { chromium, expect, type Page } from "@playwright/test";
import { createPool, migrate } from "../../apps/api/src/db";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/current-onboarding/browser";
await mkdir(out, { recursive: true });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string; apiDb: string };
assert.equal(secrets.marker, "webcg-v2-local-v1");
const encode = (v: unknown) =>
  Buffer.from(JSON.stringify(v)).toString("base64url");
const signing = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role: "anon", exp: 2208988800 })}`;
const anon = `${signing}.${createHmac("sha256", secrets.jwt).update(signing).digest("base64url")}`;
const origin = "http://127.0.0.1:5278",
  endpoint = "http://127.0.0.1:4184",
  auth = "http://127.0.0.1:56441/auth/v1";
const pool = createPool(
  `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
);
await migrate(pool);
async function startApi() {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(4184, "127.0.0.1", () =>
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
      WEBCG_V2_API_PORT: "4184",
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
      // This disposable child belongs to the test. Bound shutdown so a lingering
      // transport handle cannot hang CI; restart also covers abrupt process loss.
      const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
      try {
        await exited;
      } finally {
        clearTimeout(timeout);
      }
    }
    log.end();
  };
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error("API process exited; see log");
    try {
      if ((await fetch(`${endpoint}/api/v2/session`)).status === 401)
        return { close, pid: child.pid };
    } catch {
      /* Starting. */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  await close();
  throw new Error("API readiness timeout");
}
let server = await startApi();
const browser = await chromium.launch({ headless: true });
const run = randomUUID().slice(0, 8),
  checks: string[] = [],
  errors: string[] = [];
const accounts = ["owner", "viewer"].map((role) => ({
  email: `onboarding-${run}-${role}@webcg.local`,
  password: randomBytes(20).toString("base64url"),
  token: "",
  id: "",
}));
function accountAt(index: number) {
  const account = accounts[index];
  assert(account);
  return account;
}
const A = accountAt(0),
  B = accountAt(1);
const check = (s: string) => {
  checks.push(s);
  console.log(s);
};
const request = async (path: string, body?: unknown, account = A) =>
  fetch(`${endpoint}/api/v2${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      authorization: `Bearer ${account.token}`,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
async function pageFor() {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    reducedMotion: "reduce",
  });
  await context.route("**/api/v2/**", (route) =>
    route.continue({ url: route.request().url().replace(origin, endpoint) }),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => errors.push(e.message));
  return page;
}
async function login(page: Page, account = A, heading = "워크스페이스 확인") {
  await page.getByLabel("이메일", { exact: true }).fill(account.email);
  await page.getByLabel("비밀번호", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: heading, exact: true }),
  ).toBeVisible();
}
async function signup(page: Page, account = A) {
  await page.goto(`${origin}/login/`);
  await page.getByRole("button", { name: "새 계정 가입" }).click();
  await page.getByLabel("이메일", { exact: true }).fill(account.email);
  await page.getByLabel("비밀번호", { exact: true }).fill(account.password);
  await page.getByLabel("비밀번호 확인").fill(account.password);
  await page.getByRole("button", { name: "계정 만들기" }).click();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  const r = await fetch(`${auth}/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify({ email: account.email, password: account.password }),
  });
  assert.equal(r.status, 200);
  const result = (await r.json()) as {
    access_token: string;
    user: { id: string };
  };
  account.token = result.access_token;
  account.id = result.user.id;
}
let a: Page | undefined;
try {
  a = await pageFor();
  await a.goto(`${origin}/login/`);
  await a.screenshot({ path: `${out}/login.png` });
  await signup(a, A);
  await expect(
    a.getByText("첫 작업공간을 만들거나 전달받은 초대 코드로 참여하세요."),
  ).toBeVisible();
  check("public signup uses actual Auth; account starts without memberships");
  await a.getByRole("button", { name: "새 공간 만들기" }).click();
  await a
    .getByLabel("워크스페이스 이름", { exact: true })
    .fill(`뉴스 제작 ${run}`);
  await a.getByLabel("매체 이름").fill("리허설 채널");
  await a.getByLabel("내 직종", { exact: true }).selectOption("producer");
  // Commit the first request but deliberately lose its response.
  let lost = false;
  const keys: string[] = [];
  await a.route("**/api/v2/workspaces", async (route) => {
    keys.push(route.request().headers()["idempotency-key"] ?? "");
    if (!lost) {
      lost = true;
      await route.fetch({ url: `${endpoint}/api/v2/workspaces` });
      await route.abort("failed");
    } else await route.fallback();
  });
  await a.getByRole("button", { name: "공간 생성", exact: true }).click();
  await a.getByRole("button", { name: "기존 요청 확인" }).click();
  await expect(a.getByText(`뉴스 제작 ${run}`, { exact: true })).toBeVisible();
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  const spaces = await pool.query(
    "SELECT id FROM v2_authoring.workspaces WHERE name=$1",
    [`뉴스 제작 ${run}`],
  );
  assert.equal(spaces.rowCount, 1);
  const workspace = spaces.rows[0].id as string;
  await a.unroute("**/api/v2/workspaces");
  await a.screenshot({ path: `${out}/workspace-created.png` });
  check(
    "create workspace + outlet + producer role; response loss retries one creation",
  );
  await a.getByRole("link", { name: "작업공간 열기" }).click();
  await expect(
    a.getByRole("heading", {
      name: "오늘의 방송, 함께 준비해요.",
      exact: true,
    }),
  ).toBeVisible();
  await expect(a.getByRole("contentinfo")).toContainText(`뉴스 제작 ${run}`);
  await expect(a.getByRole("contentinfo")).toContainText("PD·제작 화면");
  await a.screenshot({ path: `${out}/dashboard.png` });
  await a.getByRole("button", { name: "계정 메뉴", exact: true }).click();
  await a.getByRole("menuitem", { name: "작업공간 선택", exact: true }).click();
  await a.getByText("직종 및 공간 설정", { exact: true }).click();
  await a.getByLabel("내 직종", { exact: true }).selectOption("designer");
  await a.getByRole("button", { name: "직종 저장" }).click();
  await expect(
    a.getByText("디자이너 · 공간 관리자", { exact: true }),
  ).toBeVisible();
  await a.getByRole("button", { name: "멤버 초대 관리", exact: true }).click();
  await a.getByRole("button", { name: "초대 코드 만들기" }).click();
  const code = await a.getByLabel("새 초대 코드").inputValue();
  assert.match(code, /^[a-f0-9]{64}$/);
  await expect(
    a.getByRole("button", { name: "초대 취소", exact: true }),
  ).toHaveCount(1);
  check(
    "named workspace opens dashboard; primary job persists independently of grants",
  );
  const b = await pageFor();
  await signup(b, B);
  await b.getByRole("button", { name: "초대로 참여" }).click();
  await b.getByLabel("초대 코드", { exact: true }).fill(code);
  await b.getByLabel("내 직종", { exact: true }).selectOption("engineer");
  await b.getByRole("button", { name: "공간 참여", exact: true }).click();
  await expect(b.getByText("기술 운영 · 열람", { exact: true })).toBeVisible();
  await b.getByText("직종 및 공간 설정", { exact: true }).click();
  await expect(
    b.getByRole("button", { name: "멤버 초대 관리", exact: true }),
  ).toHaveCount(0);
  const members = await pool.query(
    "SELECT actor_id,capabilities,job_role FROM v2_authoring.memberships WHERE workspace_id=$1",
    [workspace],
  );
  assert.deepEqual(members.rows.find((m) => m.actor_id === B.id).capabilities, [
    "draft.read",
    "asset.use",
  ]);
  assert.equal(
    (
      await request(
        `/workspaces/${workspace}/invitations`,
        { code: randomBytes(32).toString("hex"), access: "contributor" },
        B,
      )
    ).status,
    403,
  );
  assert.equal(
    (await request("/workspace-joins", { code, jobRole: "operator" }, B))
      .status,
    409,
  );
  check(
    "second public signup joins with single-use invite; technical job never grants write or management",
  );
  await b.getByRole("button", { name: "로그아웃", exact: true }).click();
  await login(b, B);
  await expect(b.getByText("기술 운영 · 열람", { exact: true })).toBeVisible();
  await b.setViewportSize({ width: 390, height: 844 });
  await b.screenshot({ path: `${out}/mobile-workspace.png`, fullPage: true });
  assert(
    await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  check(
    "logout/relogin restores workspace + job; 390px form fits without horizontal overflow",
  );
  // 401 keeps the frozen invite request for this owner across explicit login.
  await a.reload();
  await a.getByText("직종 및 공간 설정", { exact: true }).click();
  await a.getByRole("button", { name: "멤버 초대 관리", exact: true }).click();
  const invitePath = `**/api/v2/workspaces/${workspace}/invitations`;
  let expired = false;
  const inviteKeys: string[] = [];
  await a.route(invitePath, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    inviteKeys.push(route.request().headers()["idempotency-key"] ?? "");
    if (!expired) {
      expired = true;
      return route.fulfill({
        status: 401,
        json: { error: { code: "unauthenticated" } },
      });
    }
    return route.fallback();
  });
  await a.getByRole("button", { name: "초대 코드 만들기" }).click();
  await expect(a.getByRole("heading", { name: "다시 로그인" })).toBeVisible();
  await login(a, A, "작업공간");
  await a.getByRole("button", { name: "기존 요청 확인" }).click();
  await expect(a.getByLabel("새 초대 코드")).toBeVisible();
  assert.equal(inviteKeys[0], inviteKeys[1]);
  const cancelled = await a.getByLabel("새 초대 코드").inputValue();
  await a.getByRole("button", { name: "초대 취소", exact: true }).click();
  await expect(
    a.getByRole("button", { name: "초대 취소", exact: true }),
  ).toHaveCount(0);
  await expect(a.getByLabel("새 초대 코드")).toHaveCount(0);
  assert.equal(
    (
      await request(
        "/workspace-joins",
        { code: cancelled, jobRole: "other" },
        B,
      )
    ).status,
    409,
  );
  await a.unroute(invitePath);
  check(
    "401/login preserves same-owner request; owner can revoke the issued invitation",
  );
  await expect(
    a.getByRole("button", { name: "초대 코드 만들기" }),
  ).toBeEnabled();
  await expect(a.getByLabel("내 직종", { exact: true })).toHaveValue(
    "designer",
  );
  // Real server-side competing job revision; UI must ask for a fresh choice.
  const competingJob = await request(`/workspaces/${workspace}/my-job`, {
    jobRole: "reporter",
    expectedRevision: 1,
  });
  assert.equal(competingJob.status, 200);
  await a.getByLabel("내 직종", { exact: true }).selectOption("operator");
  await a.getByRole("button", { name: "직종 저장" }).click();
  await expect(
    a.getByRole("alert").filter({ hasText: "다른 창에서 직종" }),
  ).toBeVisible();
  await expect(a.getByLabel("내 직종", { exact: true })).toHaveValue(
    "reporter",
  );
  check("concurrent job edit is rejected and refreshes the current choice");
  const firstPid = server.pid;
  await server.close();
  server = await startApi();
  assert.notEqual(firstPid, server.pid);
  await a.reload();
  await expect(
    a.getByText("기자 · 공간 관리자", { exact: true }),
  ).toBeVisible();
  check("API restart retains workspace, membership and current job");
  await a.getByText("직종 및 공간 설정", { exact: true }).click();
  await a.getByRole("button", { name: "멤버 초대 관리", exact: true }).click();
  await a.route(invitePath, (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 401,
          json: { error: { code: "unauthenticated" } },
        })
      : route.fallback(),
  );
  await a.getByRole("button", { name: "초대 코드 만들기" }).click();
  await expect(a.getByRole("heading", { name: "다시 로그인" })).toBeVisible();
  await login(a, B, "작업공간");
  await expect(a.getByRole("button", { name: "기존 요청 확인" })).toHaveCount(
    0,
  );
  await expect(a.getByLabel("새 초대 코드")).toHaveCount(0);
  await expect(a.getByText("기술 운영 · 열람", { exact: true })).toBeVisible();
  check(
    "signing into a different account discards the former owner's pending invitation and code",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify({ passed: true, checks, sizes: [1280, 390] }, null, 2),
  );
  await writeFile(
    `${out}/fixture.json`,
    JSON.stringify({ workspace, accounts }, null, 2),
    { mode: 0o600 },
  );
} catch (error) {
  if (a)
    await a
      .screenshot({ path: `${out}/failure.png`, fullPage: true })
      .catch(() => {});
  throw error;
} finally {
  await browser.close();
  await server.close();
  await pool.end();
}
