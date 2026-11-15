import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { fixtureDatabaseUrl, fixtureHtmlValidator } from "../api/fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const tokens = new Map<string, string>();
const app = createApi({
  pool,
  htmlValidator: fixtureHtmlValidator,
  authenticate: async (token) => {
    const id = tokens.get(token);
    return id ? { id, label: "owner@example.test" } : null;
  },
});
test.beforeAll(() => migrate(pool));
test.afterAll(async () => {
  await app.close();
  await pool.end();
});
async function setup(page: Page) {
  const owner = randomUUID(),
    member = randomUUID();
  const token = `${Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: owner, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.synthetic`;
  tokens.set(token, owner);
  tokens.set(member, member);
  const call = async (
    path: string,
    body?: object,
    actor = token,
    method: "GET" | "POST" | "PUT" = body ? "POST" : "GET",
  ) =>
    app.inject({
      method,
      url: `/api/v2${path}`,
      headers: {
        authorization: `Bearer ${actor}`,
        "idempotency-key": randomUUID(),
      },
      ...(body ? { payload: body } : {}),
    });
  const created = await call("/workspaces", {
    name: "자료 보존 시험 공간",
    outlet: "시험",
    jobRole: "designer",
  });
  expect(created.statusCode, created.body).toBe(200);
  const workspace = created.json().workspaceId as string,
    base = `/workspaces/${workspace}`;
  await pool.query(
    "UPDATE v2_authoring.memberships SET actor_label='원작자' WHERE workspace_id=$1 AND actor_id=$2",
    [workspace, owner],
  );
  await pool.query(
    "INSERT INTO v2_authoring.memberships(workspace_id,actor_id,actor_label,capabilities,job_role) VALUES($1,$2,'인계받을 구성원',ARRAY['draft.read','draft.edit','asset.use'],'designer')",
    [workspace, member],
  );
  const ids = {
    grid: { source: randomUUID(), shared: randomUUID() },
    html: { source: randomUUID(), shared: randomUUID() },
  };
  for (const kind of ["grid", "html"] as const) {
    const { source, shared } = ids[kind];
    const value = {
      kind,
      title: kind === "grid" ? "원본 가이드" : "원본 HTML",
      description: "방송에 필요한 원본 설명입니다.",
      width: 1920,
      height: 1080,
      ...(kind === "grid"
        ? { columns: 12, rows: 8, safePercent: 5 }
        : { html: "<p>출처 확인용 HTML</p>" }),
    };
    const result = await call(`${base}/catalog/${kind}`, {
      id: source,
      scope: "private",
      value,
    });
    expect(result.statusCode, result.body).toBe(201);
    const share = await call(`${base}/catalog/${kind}/${source}/shares`, {
      id: shared,
      expectedRevision: 1,
    });
    expect(share.statusCode, share.body).toBe(200);
  }
  const user = {
    id: owner,
    aud: "authenticated",
    role: "authenticated",
    email: "owner@example.test",
    app_metadata: {},
    user_metadata: {},
    created_at: new Date().toISOString(),
  };
  await page.route("https://auth.example.test/**", (route) =>
    route.fulfill({
      json: new URL(route.request().url()).pathname.endsWith("/user")
        ? user
        : {
            access_token: token,
            refresh_token: "fixture-refresh",
            token_type: "bearer",
            expires_in: 3600,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user,
          },
    }),
  );
  let losePath = "";
  const writes: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/v2/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.pathname.endsWith("/events")) return route.fulfill({ status: 204 });
    const method = req.method() as "GET" | "POST" | "PUT" | "PATCH";
    if (method !== "GET") writes.push(url.pathname);
    const result = await app.inject({
      method,
      url: url.pathname + url.search,
      headers: req.headers(),
      ...(req.postData() ? { payload: req.postData() ?? "" } : {}),
    });
    if (
      losePath &&
      method === "POST" &&
      url.pathname.endsWith(losePath) &&
      result.statusCode < 300
    ) {
      losePath = "";
      return route.abort("failed");
    }
    return route.fulfill({
      status: result.statusCode,
      contentType: "application/json",
      body: result.body,
    });
  });
  await page.goto("/login/");
  await page.getByLabel("이메일", { exact: true }).fill("owner@example.test");
  await page.getByLabel("비밀번호", { exact: true }).fill("fixture-password");
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  return {
    owner,
    member,
    workspace,
    base,
    ids,
    call,
    writes,
    errors,
    lose: (path: string) => {
      losePath = path;
    },
  };
}

test("shows frozen original author/date/description in grid and HTML detail panels and keeps the panel scrollable", async ({
  page,
}) => {
  const s = await setup(page);
  await mkdir(".local/v2/asset-governance", { recursive: true });
  for (const [kind, path] of [
    ["grid", "grids"],
    ["html", "html-graphics"],
  ] as const) {
    await page.goto(
      `/${path}/?workspace=${s.workspace}&item=${s.ids[kind].shared}`,
    );
    const provenance = page.getByRole("region", { name: "제작 및 원본 출처" });
    await expect(
      provenance.getByRole("heading", { name: "원본 출처" }),
    ).toBeVisible();
    await expect(provenance).toContainText("원작자");
    await expect(provenance).toContainText("방송에 필요한 원본 설명입니다.");
    await expect(provenance.locator("time").first()).toHaveAttribute(
      "datetime",
      /\d{4}-\d\d-\d\dT/,
    );
    await provenance.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `.local/v2/asset-governance/${kind}-provenance.png`,
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await provenance.scrollIntoViewIfNeeded();
    await expect(provenance).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `.local/v2/asset-governance/${kind}-provenance-dark.png`,
    });
    await page.evaluate(() =>
      document.documentElement.classList.remove("dark"),
    );
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
  expect(s.errors).toEqual([]);
});

test("separates long-term storage from deletion scheduling, cancels scheduling and permanently removes through confirmation", async ({
  page,
}) => {
  const s = await setup(page),
    id = s.ids.grid.source;
  await page.goto(`/grids/?workspace=${s.workspace}&item=${id}`);
  await page.getByRole("button", { name: "원본 가이드 더보기" }).click();
  await page.getByRole("menuitem", { name: "아카이브로 이동" }).click();
  const archive = page.getByRole("dialog", {
    name: "아카이브로 이동",
    exact: true,
  });
  await expect(archive).toContainText("자동 삭제되지 않으며");
  await archive
    .getByRole("button", { name: "아카이브로 이동", exact: true })
    .click();
  await expect(archive).not.toBeVisible();
  await page.goto(`/archive/?workspace=${s.workspace}&kind=grid`);
  await expect(
    page.getByRole("row").filter({ hasText: "원본 가이드" }),
  ).toBeVisible();
  const schedule = async () => {
    await page
      .getByRole("button", { name: "원본 가이드 삭제 예약", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "삭제 예약", exact: true })
      .getByRole("button", { name: "삭제 예약", exact: true })
      .click();
    await page.getByRole("button", { name: "삭제 대기", exact: true }).click();
    await expect(
      page.getByRole("row").filter({ hasText: "원본 가이드" }),
    ).toBeVisible();
  };
  await schedule();
  await page
    .getByRole("button", { name: "원본 가이드 아카이브로 이동" })
    .click();
  await page
    .getByRole("dialog", { name: "아카이브로 이동", exact: true })
    .getByRole("button", { name: "아카이브로 이동", exact: true })
    .click();
  await page.getByRole("button", { name: "장기 보관", exact: true }).click();
  await expect(
    page.getByRole("row").filter({ hasText: "원본 가이드" }),
  ).toBeVisible();
  await schedule();
  await page
    .getByRole("button", { name: "원본 가이드 영구 삭제", exact: true })
    .click();
  const purge = page.getByRole("dialog", { name: "영구 삭제", exact: true });
  await expect(purge).toContainText("기존 방송 저장본");
  await purge.getByRole("button", { name: "영구 삭제", exact: true }).click();
  await expect(purge).not.toBeVisible();
  await expect(
    page.getByRole("row").filter({ hasText: "원본 가이드" }),
  ).toHaveCount(0);
  expect(
    (
      await pool.query(
        "SELECT purged_at FROM v2_authoring.resource_lifecycle WHERE workspace_id=$1 AND resource_id=$2",
        [s.workspace, id],
      )
    ).rows[0].purged_at,
  ).toBeTruthy();
  expect(s.errors).toEqual([]);
});

test("recovers a lost closure response, restores access and hands over ownership through the workspace dialog", async ({
  page,
}) => {
  const s = await setup(page);
  const open = async () => {
    await page.getByText("직종 및 공간 설정", { exact: true }).click();
    await page
      .getByRole("button", { name: "공간 정리·소유권 인계", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "공간 정리·소유권 인계",
      exact: true,
    });
    await expect(dialog.getByLabel("확인할 작업공간 ID")).toBeVisible();
    return dialog;
  };
  await page.goto(`/workspaces/?workspace=${s.workspace}`);
  let dialog = await open();
  await expect(
    dialog.getByRole("button", { name: "공간 폐쇄", exact: true }),
  ).toBeDisabled();
  await dialog.getByLabel("확인할 작업공간 ID").fill(s.workspace);
  s.lose("/workspace-management/close");
  await dialog.getByRole("button", { name: "공간 폐쇄", exact: true }).click();
  await dialog
    .getByRole("button", { name: "같은 요청 결과 확인", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  expect(
    s.writes.filter((path) => path.endsWith("/workspace-management/close")),
  ).toHaveLength(1);
  expect((await s.call(`${s.base}/catalog/grid`)).statusCode).toBe(403);
  dialog = await open();
  await expect(dialog).toContainText("폐쇄·자료 보존");
  await dialog.getByLabel("확인할 작업공간 ID").fill(s.workspace);
  await dialog.getByRole("button", { name: "공간 복원", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "작업공간", exact: true }),
  ).toBeVisible();
  await page.reload();
  dialog = await open();
  await dialog.getByLabel("인계할 구성원").selectOption(s.member);
  await dialog.getByLabel("확인할 작업공간 ID").fill(s.workspace);
  await dialog
    .getByRole("button", { name: "소유권 인계", exact: true })
    .click();
  await expect(dialog).not.toBeVisible();
  await expect(
    page.getByRole("button", { name: "공간 정리·소유권 인계", exact: true }),
  ).toHaveCount(0);
  expect(
    (
      await pool.query(
        "SELECT owner_actor_id FROM v2_authoring.workspaces WHERE id=$1",
        [s.workspace],
      )
    ).rows[0].owner_actor_id,
  ).toBe(s.member);
  expect(s.errors).toEqual([]);
});

test("requires workspace handoff before account deactivation and preserves shared assets after sign-out", async ({
  page,
}) => {
  const s = await setup(page);
  await page.goto(`/workspaces/?workspace=${s.workspace}`);
  await page
    .getByRole("button", { name: "계정 사용 중지", exact: true })
    .click();
  let dialog = page.getByRole("dialog", {
    name: "계정 사용 중지",
    exact: true,
  });
  await expect(dialog.getByRole("alert")).toContainText("먼저 소유권을 인계");
  await expect(
    dialog.getByRole("button", { name: "계정 사용 중지", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  const transfer = await s.call(`${s.base}/workspace-management/transfer`, {
    expectedRevision: 0,
    confirmation: s.workspace,
    successorActorId: s.member,
  });
  expect(transfer.statusCode, transfer.body).toBe(200);
  await page.reload();
  await page
    .getByRole("button", { name: "계정 사용 중지", exact: true })
    .click();
  dialog = page.getByRole("dialog", { name: "계정 사용 중지", exact: true });
  await dialog.getByLabel("확인할 계정 ID").fill(s.owner);
  await dialog
    .getByRole("button", { name: "계정 사용 중지", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "로그인", exact: true }),
  ).toBeVisible();
  expect(
    (
      await s.call(
        `${s.base}/catalog/grid/${s.ids.grid.shared}`,
        undefined,
        s.member,
      )
    ).statusCode,
  ).toBe(200);
  expect((await s.call("/session")).json().suspended).toBe(true);
  expect(s.errors).toEqual([]);
});
