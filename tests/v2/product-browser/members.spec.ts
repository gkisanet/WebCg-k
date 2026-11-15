import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { fixtureDatabaseUrl } from "../api/fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const tokens = new Map<string, string>();
const app = createApi({
  pool,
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
  async function api(path: string, body?: unknown, actor = token) {
    const result = await app.inject({
      method: body === undefined ? "GET" : "POST",
      url: `/api/v2${path}`,
      headers: {
        authorization: `Bearer ${actor}`,
        "idempotency-key": randomUUID(),
      },
      ...(body === undefined ? {} : { payload: body as object }),
    });
    expect(result.statusCode, result.body).toBeLessThan(400);
    return result.json();
  }
  const workspace = (
    await api("/workspaces", {
      name: "구성원 시험 공간",
      outlet: "시험",
      jobRole: "producer",
    })
  ).workspaceId as string;
  const base = `/workspaces/${workspace}`;
  const code = randomUUID().replaceAll("-", "").repeat(2);
  await api(`${base}/invitations`, { code, access: "contributor" });
  await api("/workspace-joins", { code, jobRole: "designer" }, member);
  await pool.query(
    "UPDATE v2_authoring.memberships SET actor_label='참여 구성원' WHERE workspace_id=$1 AND actor_id=$2",
    [workspace, member],
  );
  const user = {
    id: owner,
    aud: "authenticated",
    role: "authenticated",
    email: "owner@example.test",
    app_metadata: {},
    user_metadata: {},
    created_at: new Date().toISOString(),
  };
  await page.route("https://auth.example.test/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/user")) return route.fulfill({ json: user });
    return route.fulfill({
      json: {
        access_token: token,
        refresh_token: "fixture-refresh",
        token_type: "bearer",
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user,
      },
    });
  });
  const writes: string[] = [];
  let losePath = "",
    missPath = "",
    failList = false;
  await page.route("**/api/v2/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    const method = req.method() as "GET" | "POST" | "PUT" | "DELETE";
    if (method !== "GET") writes.push(url.pathname);
    if (
      failList &&
      method === "GET" &&
      url.pathname.endsWith("/member-management")
    ) {
      failList = false;
      return route.fulfill({
        status: 503,
        json: { error: { code: "temporarily_unavailable" } },
      });
    }
    if (method === "POST" && url.pathname.endsWith(missPath) && missPath) {
      missPath = "";
      return route.abort("failed");
    }
    if (url.pathname.endsWith("/events")) return route.fulfill({ status: 204 });
    const result = await app.inject({
      method,
      url: url.pathname + url.search,
      headers: req.headers(),
      ...(req.postData() ? { payload: req.postData() ?? "" } : {}),
    });
    if (
      method === "POST" &&
      url.pathname.endsWith(losePath) &&
      losePath &&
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
  await page.goto(`/settings/members/?workspace=${workspace}`);
  await expect(
    page.getByRole("button", { name: "참여 구성원 권한 보기" }),
  ).toBeVisible();
  return {
    api,
    base,
    workspace,
    member,
    owner,
    token,
    writes,
    lose: (path: string) => {
      losePath = path;
    },
    miss: (path: string) => {
      missPath = path;
    },
    failList: () => {
      failList = true;
    },
  };
}

test("invites, joins, cancels and manages actual fixture memberships through the product page", async ({
  page,
}) => {
  const s = await setup(page);
  await page.getByRole("button", { name: "구성원 초대", exact: true }).click();
  const invite = page.getByRole("dialog", { name: "구성원 초대", exact: true });
  await invite.getByLabel("초대 권한").selectOption("contributor");
  await invite.getByRole("button", { name: "초대 코드 만들기" }).click();
  const code = await invite.getByLabel("새 초대 코드").inputValue();
  expect(code).toMatch(/^[a-f0-9]{64}$/);
  const joined = randomUUID();
  tokens.set(joined, joined);
  await s.api("/workspace-joins", { code, jobRole: "reporter" }, joined);
  await page.keyboard.press("Escape");
  await expect(invite).not.toBeVisible();
  await page.getByRole("button", { name: "새로고침", exact: true }).click();
  await expect(
    page.getByRole("button", { name: `${joined} 권한 보기` }),
  ).toBeVisible();
  await page.getByRole("button", { name: "구성원 초대", exact: true }).click();
  await invite.getByRole("button", { name: "초대 코드 만들기" }).click();
  // The previous code remains visible while the next request is in flight.
  // Wait for the new receipt and the refresh before dismissing the busy dialog.
  await expect(invite.getByLabel("새 초대 코드")).not.toHaveValue(code);
  await expect(
    invite.getByRole("button", { name: "초대 코드 만들기" }),
  ).toBeEnabled();
  const canceledCode = await invite.getByLabel("새 초대 코드").inputValue();
  await page.keyboard.press("Escape");
  await expect(invite).not.toBeVisible();
  await page.getByRole("button", { name: "초대 취소", exact: true }).click();
  await expect(page.getByText("사용 가능한 초대가 없습니다.")).toBeVisible();
  const canceled = await app.inject({
    method: "POST",
    url: "/api/v2/workspace-joins",
    headers: {
      authorization: `Bearer ${joined}`,
      "idempotency-key": randomUUID(),
    },
    payload: { code: canceledCode, jobRole: "other" },
  });
  expect(canceled.statusCode).toBe(409);
  await page.getByLabel("구성원 검색").fill("참여 구성원");
  await page.getByRole("button", { name: "참여 구성원 권한 보기" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("구성원 직종").selectOption("reporter");
  await dialog.getByLabel("방송 그래픽 편집", { exact: true }).uncheck();
  await dialog.getByRole("button", { name: "권한 저장", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole("table", { name: "구성원 목록" })).toContainText(
    "기자",
  );
  await page.reload();
  await page.getByRole("button", { name: "참여 구성원 권한 보기" }).click();
  await expect(
    page.getByLabel("방송 그래픽 편집", { exact: true }),
  ).not.toBeChecked();
  await page.getByRole("button", { name: "접근 회수", exact: true }).click();
  await page
    .getByRole("button", { name: "접근 회수 확인", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "참여 구성원 권한 보기" }),
  ).toHaveCount(0);
});

test("recovers committed invitation and member writes after response loss and full reload with one POST", async ({
  page,
}) => {
  const s = await setup(page);
  s.lose("/invitations");
  await page.getByRole("button", { name: "구성원 초대", exact: true }).click();
  await page.getByRole("button", { name: "초대 코드 만들기" }).click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("button", { name: "결과 확인", exact: true }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "결과 확인", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "구성원 초대", exact: true });
  await expect(dialog.getByLabel("새 초대 코드")).toHaveValue(/^[a-f0-9]{64}$/);
  expect(s.writes.filter((path) => path.endsWith("/invitations"))).toHaveLength(
    1,
  );
  await page.keyboard.press("Escape");
  s.lose(`/member-management/${s.member}`);
  await page.getByRole("button", { name: "참여 구성원 권한 보기" }).click();
  await page.getByLabel("구성원 직종").selectOption("engineer");
  await page.getByRole("button", { name: "권한 저장", exact: true }).click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("button", { name: "결과 확인", exact: true }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "결과 확인", exact: true }).click();
  await expect(page.getByText("구성원 권한을 저장했습니다.")).toBeVisible();
  expect(
    s.writes.filter((path) => path.endsWith(`/member-management/${s.member}`)),
  ).toHaveLength(1);
});

test("handles stale edits, missing requests, empty search and list failures; protects owner and keyboard focus", async ({
  page,
}) => {
  const s = await setup(page);
  const opener = page.getByRole("button", { name: "참여 구성원 권한 보기" });
  await opener.click();
  await page.getByLabel("구성원 직종").selectOption("engineer");
  await page.getByLabel("방송 그래픽 게시", { exact: true }).uncheck();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(page.getByLabel("구성원 직종")).toHaveValue("engineer");
  await expect(
    page.getByLabel("방송 그래픽 게시", { exact: true }),
  ).not.toBeChecked();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "owner@example.test 권한 보기" })
    .click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("button", { name: "권한 저장", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await opener.click();
  await s.api(`${s.base}/member-management/${s.member}`, {
    expectedRevision: 0,
    expectedAuthorityRevision: 0,
    jobRole: "reporter",
    capabilities: ["draft.read", "asset.use"],
  });
  await page.getByRole("button", { name: "권한 저장", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "다른 창",
  );
  await page.keyboard.press("Escape");
  await opener.click();
  s.miss(`/member-management/${s.member}`);
  await page.getByRole("button", { name: "권한 저장", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "결과 확인", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "같은 요청 재시도", exact: true })
    .click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  s.failList();
  await page.getByRole("button", { name: "새로고침", exact: true }).click();
  await page
    .getByRole("button", { name: "다시 불러오기", exact: true })
    .click();
  await page.getByLabel("구성원 검색").fill("검색 결과 없음");
  await expect(page.getByText("조건에 맞는 구성원이 없습니다.")).toBeVisible();
  await page.getByLabel("구성원 검색").fill("");
  await page.getByLabel("직종 필터").selectOption("reporter");
  await expect(opener).toBeVisible();
  await page.getByLabel("직종 필터").selectOption("all");
  await mkdir(".local/v2/members", { recursive: true });
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: `.local/v2/members/list-${width}.png` });
  }
  await page.evaluate(() => {
    document.documentElement.classList.add("dark");
    document.documentElement.dataset.theme = "dark";
  });
  await opener.click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("button", { name: "권한 저장", exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: ".local/v2/members/dialog-dark.png" });
});
