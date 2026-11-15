import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { createApi } from "../../../apps/api/src/app";
import { bootstrapWorkspace } from "../../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../../apps/api/src/db";
import { fixtureDatabaseUrl } from "../api/fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const tokens = new Map<string, string>();
const app = createApi({
  pool,
  authenticate: async (token) =>
    tokens.has(token) ? { id: tokens.get(token) as string } : null,
});
let origin = "";
test.beforeAll(async () => {
  await migrate(pool);
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
  await mkdir(".impeccable/review", { recursive: true });
});
test.afterAll(async () => {
  await app.close();
  await pool.end();
});

async function setup(page: Page, member = true) {
  const actorId = randomUUID();
  const workspaceId = `개발 검증 작업공간-${randomUUID().slice(0, 8)}`;
  if (member)
    await bootstrapWorkspace(pool, {
      actorId,
      workspaceId,
      capabilities: ["draft.read", "asset.use"],
    });
  let serial = 0;
  let refreshes = 0;
  let passwordReject = false;
  const user = {
    id: actorId,
    aud: "authenticated",
    role: "authenticated",
    email: "editor@example.test",
    app_metadata: {},
    user_metadata: {},
    created_at: new Date().toISOString(),
  };
  await page.route("https://auth.example.test/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/logout")) {
      await route.fulfill({ status: 204 });
      return;
    }
    if (url.pathname.endsWith("/token")) {
      const body = route.request().postDataJSON();
      if (url.searchParams.get("grant_type") === "password" && passwordReject) {
        await route.fulfill({
          status: 400,
          json: {
            error_code: "invalid_credentials",
            msg: "Invalid credentials",
          },
        });
        return;
      }
      if (url.searchParams.get("grant_type") === "refresh_token") {
        expect(body.refresh_token).toBe("synthetic-refresh");
        refreshes++;
      }
      const payload = {
        sub: actorId,
        exp: Math.floor(Date.now() / 1000) + 3600,
        serial: serial++,
      };
      const token = `${Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.synthetic-signature`;
      tokens.set(token, actorId);
      await route.fulfill({
        json: {
          access_token: token,
          refresh_token: "synthetic-refresh",
          token_type: "bearer",
          expires_in: 3600,
          expires_at: payload.exp,
          user,
        },
      });
      return;
    }
    if (url.pathname.endsWith("/user")) {
      await route.fulfill({ json: user });
      return;
    }
    throw new Error(`Unexpected Auth fixture request: ${url.pathname}`);
  });
  await page.route("**/api/v2/**", async (route) => {
    const url = new URL(route.request().url());
    const response = await route.fetch({
      url: `${origin}${url.pathname}${url.search}`,
      maxRedirects: 0,
    });
    await route.fulfill({ response });
  });
  await page.goto("/auth.html");
  return {
    actorId,
    workspaceId,
    refreshes: () => refreshes,
    rejectPassword: (value: boolean) => {
      passwordReject = value;
    },
  };
}
async function login(page: Page) {
  await page.getByLabel("이메일", { exact: true }).fill("editor@example.test");
  await page.getByLabel("비밀번호", { exact: true }).fill("synthetic-password");
  await page.getByRole("button", { name: "로그인", exact: true }).click();
}

test("current product Login, SDK membership, reload, refresh and logout", async ({
  page,
}) => {
  const f = await setup(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(
    page.getByRole("heading", { name: "로그인", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: ".impeccable/review/auth-login-1440.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: ".impeccable/review/auth-login-390.png",
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await login(page);
  await expect(page.getByText(f.workspaceId, { exact: true })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  await expect(
    page.getByText("draft.read · asset.use", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(page.getByText(f.workspaceId, { exact: true })).toBeVisible();
  await page.evaluate(() => window.sessionHarness.refresh());
  await expect(page.getByText(f.workspaceId, { exact: true })).toBeVisible();
  expect(f.refreshes()).toBe(1);
  await page.screenshot({
    path: ".impeccable/review/auth-workspaces-390.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({
    path: ".impeccable/review/auth-workspaces-1440.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "로그아웃", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "로그인", exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("이메일", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() =>
      localStorage.getItem("webcg-v2:auth.example.test:auth"),
    ),
  ).toBeNull();
});

test("failed login is recoverable and an authenticated account is not auto-enrolled", async ({
  page,
}) => {
  const f = await setup(page, false);
  f.rejectPassword(true);
  await login(page);
  await expect(page.getByRole("alert")).toContainText(
    "로그인 정보와 연결 상태를 확인해 주세요",
  );
  await expect(page.getByLabel("비밀번호", { exact: true })).toHaveValue(
    "synthetic-password",
  );
  f.rejectPassword(false);
  await login(page);
  await expect(
    page.getByText(/로그인은 완료되었지만 연결된 워크스페이스가 없습니다/),
  ).toBeVisible();
  expect(
    (
      await pool.query(
        "SELECT 1 FROM v2_authoring.memberships WHERE actor_id=$1",
        [f.actorId],
      )
    ).rowCount,
  ).toBe(0);
});

test("current membership revocation disappears on verification without losing the authenticated identity", async ({
  page,
}) => {
  const f = await setup(page);
  await login(page);
  await expect(page.getByText(f.workspaceId, { exact: true })).toBeVisible();
  await pool.query("DELETE FROM v2_authoring.memberships WHERE actor_id=$1", [
    f.actorId,
  ]);
  await page.getByRole("button", { name: "권한 새로 확인" }).click();
  await expect(page.getByText(/연결된 워크스페이스가 없습니다/)).toBeVisible();
  await expect(page.getByText(f.workspaceId, { exact: true })).toHaveCount(0);
});

test("API 401 locks, same-account login recovers, and API failure offers retry", async ({
  page,
}) => {
  const f = await setup(page);
  await login(page);
  await expect(page.getByText(f.workspaceId, { exact: true })).toBeVisible();
  const token = await page.evaluate(() =>
    window.sessionHarness.session.accessToken(),
  );
  tokens.delete(token as string);
  await page.getByRole("button", { name: "권한 새로 확인" }).click();
  await expect(
    page.getByRole("heading", { name: "다시 로그인" }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => window.sessionHarness.session.snapshot().ownerId),
  ).toBe(f.actorId);
  await login(page);
  await expect(page.getByText(f.workspaceId, { exact: true })).toBeVisible();
  await page.route("**/api/v2/session", (route) =>
    route.fulfill({
      status: 503,
      json: { error: { code: "auth_unavailable" } },
    }),
  );
  await page.getByRole("button", { name: "권한 새로 확인" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "서버에서 접근 권한을 확인하지 못했습니다",
  );
  expect(
    await page.evaluate(() => window.sessionHarness.session.accessToken()),
  ).toBeNull();
  await page.screenshot({
    path: ".impeccable/review/auth-unavailable-1440.png",
    fullPage: true,
  });
});
