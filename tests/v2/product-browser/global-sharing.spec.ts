import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { createApi } from "../../../apps/api/src/app";
import { sha256 } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { imageFixture } from "../api/asset-fixtures";
import { fixtureDatabaseUrl, fixtureHtmlValidator } from "../api/fixture-db";
import { authoringRect, emptyAuthoringDraft } from "../fixtures/authoring";

const pool = createPool(fixtureDatabaseUrl()),
  tokens = new Map<string, string>(),
  bytes = new Map<string, Buffer>();
const app = createApi({
  pool,
  htmlValidator: fixtureHtmlValidator,
  assetFiles: {
    put: async (b) => {
      const key = sha256(b);
      bytes.set(key, b);
      return key;
    },
    read: async (key) => {
      const b = bytes.get(key);
      if (!b) throw Error("fixture file missing");
      return b;
    },
  },
  authenticate: async (token) =>
    tokens.has(token)
      ? { id: tokens.get(token) as string, label: "공유 제작자" }
      : null,
});
test.beforeAll(() => migrate(pool));
test.afterAll(async () => {
  await app.close();
  await pool.end();
});
async function setup(page: Page) {
  const actor = randomUUID(),
    token = `${Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: actor, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.synthetic`;
  tokens.set(token, actor);
  const call = (
    path: string,
    body?: object,
    method: "GET" | "POST" | "PUT" = body ? "POST" : "GET",
  ) =>
    app.inject({
      method,
      url: `/api/v2${path}`,
      headers: {
        authorization: `Bearer ${token}`,
        "idempotency-key": randomUUID(),
      },
      ...(body ? { payload: body } : {}),
    });
  const createWorkspace = async (name: string) => {
    const r = await call("/workspaces", {
      name,
      outlet: "검사",
      jobRole: "designer",
    });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().workspaceId as string;
  };
  const a = await createWorkspace("공유 제작 공간"),
    b = await createWorkspace("가져오기 공간");
  const user = {
    id: actor,
    aud: "authenticated",
    role: "authenticated",
    email: "global@example.test",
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
  let lostPath = "";
  const writes: string[] = [],
    errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/v2/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.pathname.endsWith("/events")) return route.fulfill({ status: 204 });
    if (req.method() !== "GET") writes.push(`${req.method()} ${url.pathname}`);
    const result = await app.inject({
      method: req.method() as "GET" | "POST" | "PUT",
      url: url.pathname + url.search,
      headers: req.headers(),
      ...(req.postDataBuffer()
        ? { payload: req.postDataBuffer() as Buffer }
        : {}),
    });
    if (
      lostPath &&
      url.pathname.endsWith(lostPath) &&
      req.method() !== "GET" &&
      result.statusCode < 300
    ) {
      lostPath = "";
      return route.abort("failed");
    }
    return route.fulfill({
      status: result.statusCode,
      headers: Object.fromEntries(
        Object.entries(result.headers)
          .filter(([key]) =>
            [
              "content-type",
              "cache-control",
              "x-content-type-options",
            ].includes(key),
          )
          .map(([k, v]) => [k, String(v)]),
      ),
      body: result.rawPayload,
    });
  });
  await page.goto("/login/");
  await page.getByLabel("이메일", { exact: true }).fill("global@example.test");
  await page.getByLabel("비밀번호", { exact: true }).fill("fixture-password");
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  await mkdir(".local/v2/global-sharing", { recursive: true });
  return {
    a,
    b,
    actor,
    token,
    call,
    writes,
    errors,
    lose: (path: string) => {
      lostPath = path;
    },
  };
}
test("grid sharing, exact version preview, cross-workspace import and lost-response recovery after withdrawal", async ({
  page,
}) => {
  const s = await setup(page),
    id = randomUUID(),
    title = `공용 안전 가이드 ${id.slice(0, 8)}`;
  const value = {
    kind: "grid",
    title,
    description: "방송 공용 안전 영역",
    width: 1920,
    height: 1080,
    columns: 12,
    rows: 8,
    safePercent: 5,
  };
  expect(
    (
      await s.call(`/workspaces/${s.a}/catalog/grid`, {
        id,
        scope: "workspace",
        value,
      })
    ).statusCode,
  ).toBe(201);
  await page.goto(`/grids/?workspace=${s.a}&item=${id}`);
  const scope = page
    .locator(".resource-detail-body")
    .getByRole("combobox", { name: "공유 범위", exact: true });
  await expect(scope).toHaveValue("workspace");
  await expect(
    page
      .locator(".resource-detail-body")
      .getByRole("button", { name: "전체 공유", exact: true }),
  ).toHaveCount(0);
  await scope.selectOption("all");
  const confirmation = page.getByRole("dialog", { name: "전체 공유하기" });
  await confirmation.getByRole("button", { name: "취소", exact: true }).click();
  await expect(scope).toHaveValue("workspace");
  expect(
    s.writes.filter(
      (p) => p.startsWith("PUT ") && p.includes("/global-shares/"),
    ),
  ).toHaveLength(0);
  await scope.selectOption("all");
  const settings = page.getByRole("dialog", { name: "전체 공유하기" });
  await expect(
    settings.getByRole("button", { name: "공유하기", exact: true }),
  ).toBeEnabled();
  await expect(settings.getByRole("checkbox")).toHaveCount(0);
  await expect(settings.locator("pre")).toHaveCount(0);
  await page.screenshot({ path: ".local/v2/global-sharing/simple-share.png" });
  await settings.getByRole("button", { name: "공유하기", exact: true }).click();
  await expect(settings).toBeHidden();
  await expect(scope).toHaveValue("all");
  await page.reload();
  await expect(scope).toHaveValue("all");
  await expect(page.locator(".resource-card-meta")).toContainText("전체 공유");
  await page.screenshot({ path: ".local/v2/global-sharing/scope-menu.png" });
  const sourcePath = `/workspaces/${s.a}/global-shares/manage/grid/${id}/revisions/1`,
    share = (await s.call(sourcePath)).json();
  expect(share.active).toBe(true);
  await page.goto(`/grids/?workspace=${s.b}`);
  await page.getByRole("button", { name: "전체 공유", exact: true }).click();
  const browser = page.getByRole("dialog", { name: "그리드 전체 공유" });
  await browser.getByRole("textbox", { name: "전체 공유 검색" }).fill(title);
  await browser.getByRole("button", { name: title, exact: true }).click();
  await expect(
    browser.getByRole("img", { name: `${title} 그리드 예시 미리보기` }),
  ).toBeVisible();
  await browser.getByLabel("가져올 이름").fill("방송실 독립 가이드");
  await browser.getByLabel("저장 범위").selectOption("workspace");
  s.lose(`/global-shares/${share.id}/imports`);
  await browser
    .getByRole("button", { name: "내 작업공간으로 가져오기", exact: true })
    .click();
  await expect(
    browser.getByRole("button", { name: "가져오기 결과 확인", exact: true }),
  ).toBeEnabled();
  expect(
    (
      await s.call(
        sourcePath,
        {
          expectedShareRevision: 1,
          active: false,
          allowFork: true,
          allowReshare: false,
        },
        "PUT",
      )
    ).statusCode,
  ).toBe(200);
  await page.keyboard.press("Escape");
  await expect(browser).toBeVisible();
  await browser
    .getByRole("button", { name: "가져오기 결과 확인", exact: true })
    .click();
  const link = browser.getByRole("link", { name: "가져온 자료 열기" });
  await expect(link).toBeVisible();
  await page.screenshot({
    path: ".local/v2/global-sharing/grid-import-recovery.png",
  });
  const target = new URL(
    (await link.getAttribute("href")) as string,
    "http://fixture",
  ).searchParams.get("item");
  expect(
    (await s.call(`/workspaces/${s.b}/catalog/grid/${target}`)).json().value
      .title,
  ).toBe("방송실 독립 가이드");
  expect(
    s.writes.filter((p) => p.endsWith(`/global-shares/${share.id}/imports`)),
  ).toHaveLength(1);
  await link.click();
  await expect(
    page.getByRole("heading", {
      name: "방송실 독립 가이드",
      exact: true,
      level: 2,
    }),
  ).toBeVisible();
  expect(s.errors).toEqual([]);
});
test("image approval, binary preview and durable import after source owner and workspace access end", async ({
  page,
}) => {
  const s = await setup(page),
    name = `공용 사진 ${randomUUID().slice(0, 8)}`;
  const response = await app.inject({
    method: "POST",
    url: `/api/v2/workspaces/${s.a}/assets/images?name=${encodeURIComponent(name)}&scope=private`,
    headers: {
      authorization: `Bearer ${s.token}`,
      "idempotency-key": randomUUID(),
      "content-type": "image/png",
    },
    payload: await imageFixture(),
  });
  expect(response.statusCode, response.body).toBe(201);
  const asset = response.json();
  await page.goto(`/assets/?workspace=${s.a}&item=${asset.id}`);
  await page
    .getByRole("button", { name: "이미지 정보 수정", exact: true })
    .click();
  const info = page.getByRole("dialog", {
    name: "이미지 정보 수정",
    exact: true,
  });
  await info
    .getByRole("combobox", { name: "공유 범위", exact: true })
    .selectOption("all");
  const settings = page.getByRole("dialog", { name: "전체 공유하기" });
  await expect(
    settings.getByText(
      "포함 파일을 다른 작업공간에 제공할 수 있는지 확인해 주세요.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    settings.getByRole("button", { name: "허가 확인 후 공유", exact: true }),
  ).toBeDisabled();
  await settings
    .getByLabel("파일 이용 근거")
    .fill("직접 제작한 검사 이미지의 전체 제공 허가");
  await settings
    .getByRole("button", { name: "허가 확인 후 공유", exact: true })
    .click();
  await expect(settings).toBeHidden();
  await expect(
    info.getByRole("combobox", { name: "공유 범위", exact: true }),
  ).toHaveValue("all");
  await info.getByRole("button", { name: "취소", exact: true }).click();
  await expect(page.locator(".image-asset-brief")).toContainText("전체 공유");
  await pool.query(
    "UPDATE v2_authoring.memberships SET revoked_at=now(),capabilities='{}' WHERE workspace_id=$1 AND actor_id=$2",
    [s.a, s.actor],
  );
  await pool.query(
    "UPDATE v2_authoring.workspaces SET lifecycle_state='purged' WHERE id=$1",
    [s.a],
  );
  await page.goto(`/assets/?workspace=${s.b}`);
  await page.getByRole("button", { name: "전체 공유", exact: true }).click();
  const browser = page.getByRole("dialog", { name: "이미지 전체 공유" });
  await browser.getByRole("textbox", { name: "전체 공유 검색" }).fill(name);
  await browser.getByRole("button", { name, exact: true }).click();
  const image = browser.getByRole("img", { name, exact: true });
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await browser
    .getByRole("button", { name: "내 작업공간으로 가져오기", exact: true })
    .click();
  await expect(
    browser.getByRole("link", { name: "가져온 자료 열기" }),
  ).toBeVisible();
  await page.screenshot({
    path: ".local/v2/global-sharing/image-ownerless.png",
  });
  expect(s.errors).toEqual([]);
});
test("native publication sharing and canvas preview use the frozen scene", async ({
  page,
}) => {
  const s = await setup(page),
    draft = emptyAuthoringDraft(s.a, `공용 도형 ${randomUUID().slice(0, 8)}`);
  draft.scene.elements.push(authoringRect());
  expect(
    (
      await s.call(`/workspaces/${s.a}/drafts`, {
        draft,
        access: { scope: "workspace" },
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (
      await s.call(`/workspaces/${s.a}/drafts/${draft.id}/publish`, {
        expectedRevision: 1,
      })
    ).statusCode,
  ).toBe(201);
  await page.goto(`/graphics/?workspace=${s.a}&item=${draft.id}`);
  await page
    .locator(".resource-detail-body")
    .getByRole("combobox", { name: "공유 범위", exact: true })
    .selectOption("all");
  const settings = page.getByRole("dialog", { name: "전체 공유하기" });
  await expect(
    settings.getByRole("button", { name: "공유하기", exact: true }),
  ).toBeEnabled();
  await settings.getByRole("button", { name: "공유하기", exact: true }).click();
  await expect(settings).toBeHidden();
  await page.goto(`/graphics/?workspace=${s.b}`);
  await page.getByRole("button", { name: "전체 공유", exact: true }).click();
  const browser = page.getByRole("dialog", { name: "방송 그래픽 전체 공유" });
  await browser
    .getByRole("textbox", { name: "전체 공유 검색" })
    .fill(draft.metadata.title);
  await browser
    .getByRole("button", { name: draft.metadata.title, exact: true })
    .click();
  await expect(
    browser.locator('.global-share-preview[data-ready="true"]'),
  ).toBeVisible();
  await expect(browser.locator("canvas")).toHaveJSProperty("width", 480);
  await browser
    .getByRole("button", { name: "내 작업공간으로 가져오기", exact: true })
    .click();
  await expect(
    browser.getByRole("link", { name: "가져온 자료 열기" }),
  ).toBeVisible();
  expect(s.errors).toEqual([]);
});

test("shared resources expose only a withdrawal confirmation and keep the fixed copy", async ({
  page,
}) => {
  const s = await setup(page),
    id = randomUUID(),
    title = "공유 해제 확인 가이드";
  const value = {
    kind: "grid",
    title,
    description: "",
    width: 1920,
    height: 1080,
    columns: 12,
    rows: 8,
    safePercent: 5,
  };
  expect(
    (
      await s.call(`/workspaces/${s.a}/catalog/grid`, {
        id,
        scope: "private",
        value,
      })
    ).statusCode,
  ).toBe(201);
  const path = `/workspaces/${s.a}/global-shares/manage/grid/${id}/revisions/1`,
    settings = { expectedShareRevision: 0, active: true };
  const prepared = (await s.call(`${path}/prepare`, settings)).json();
  expect(
    (
      await s.call(
        path,
        { ...settings, candidateDigest: prepared.candidateDigest },
        "PUT",
      )
    ).statusCode,
  ).toBe(200);
  await page.goto(`/grids/?workspace=${s.a}&item=${id}`);
  const scope = page
    .locator(".resource-detail-body")
    .getByRole("combobox", { name: "공유 범위", exact: true });
  await expect(scope).toHaveValue("all");
  await scope.selectOption("private");
  const dialog = page.getByRole("dialog", { name: "전체 공유 해제" });
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await expect(scope).toHaveValue("all");
  expect((await s.call(path)).json().active).toBe(true);
  await scope.selectOption("private");
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  await expect(dialog.locator("textarea")).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "공유 해제", exact: true }),
  ).toBeEnabled();
  await page.screenshot({
    path: ".local/v2/global-sharing/simple-withdraw.png",
  });
  s.lose(`/global-shares/manage/grid/${id}/revisions/1`);
  await dialog.getByRole("button", { name: "공유 해제", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "처리 결과 확인", exact: true }),
  ).toBeEnabled();
  await expect(
    page.locator(".resource-detail-body select.global-share-scope"),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("button", { name: "처리 결과 확인", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  expect((await s.call(path)).json().active).toBe(false);
  await expect(scope).toHaveValue("private");
  expect(
    (await s.call(`/workspaces/${s.a}/catalog/grid/${id}`)).statusCode,
  ).toBe(200);
  expect(
    s.writes.filter(
      (p) => p.includes("/global-shares/") && p.endsWith("/prepare"),
    ),
  ).toHaveLength(0);
  expect(s.errors).toEqual([]);
});

test("HTML workspace sharing and global sharing use the same scope menu", async ({
  page,
}) => {
  const s = await setup(page),
    id = randomUUID();
  const value = {
    kind: "html",
    title: "공유 범위 HTML",
    description: "",
    width: 1920,
    height: 1080,
    html: "<p>공유 범위 검사</p>",
  };
  expect(
    (
      await s.call(`/workspaces/${s.a}/catalog/html`, {
        id,
        scope: "private",
        value,
      })
    ).statusCode,
  ).toBe(201);
  await page.goto(`/html-graphics/?workspace=${s.a}&item=${id}`);
  const scope = page
    .locator(".resource-detail-body")
    .getByRole("combobox", { name: "공유 범위", exact: true });
  await expect(scope).toHaveValue("private");
  await scope.selectOption("workspace");
  const workspace = page.getByRole("dialog", {
    name: "워크스페이스에 공유",
    exact: true,
  });
  await workspace
    .getByRole("button", { name: "고정본 공유", exact: true })
    .click();
  await expect(workspace).toBeHidden();
  await expect(scope).toHaveValue("workspace");
  await scope.selectOption("all");
  const global = page.getByRole("dialog", {
    name: "전체 공유하기",
    exact: true,
  });
  await global.getByRole("button", { name: "공유하기", exact: true }).click();
  await expect(global).toBeHidden();
  await expect(scope).toHaveValue("all");
  await scope.selectOption("workspace");
  const withdraw = page.getByRole("dialog", {
    name: "전체 공유 해제",
    exact: true,
  });
  await withdraw
    .getByRole("button", { name: "공유 해제", exact: true })
    .click();
  await expect(withdraw).toBeHidden();
  await expect(scope).toHaveValue("workspace");
  const copies = (await s.call(`/workspaces/${s.a}/catalog/html`)).json().items;
  expect(
    copies.some(
      (r: { sharedFrom?: { id: string } }) => r.sharedFrom?.id === id,
    ),
  ).toBe(true);
  expect(s.errors).toEqual([]);
});

test("font scope menu preserves private access after cancelling and withdrawing global sharing", async ({
  page,
}) => {
  const s = await setup(page),
    name = `메뉴 서체 ${randomUUID().slice(0, 8)}`;
  const uploaded = await app.inject({
    method: "POST",
    url: `/api/v2/workspaces/${s.a}/assets/fonts/upload?name=${encodeURIComponent(name)}&scope=private&license=OFL&rightsConfirmed=true`,
    headers: {
      authorization: `Bearer ${s.token}`,
      "idempotency-key": randomUUID(),
      "content-type": "application/octet-stream",
    },
    payload: await readFile(
      new URL("../fixtures/assets/SUIT-Regular.woff2", import.meta.url),
    ),
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const asset = uploaded.json();
  await page.goto(
    `/fonts/?workspace=${s.a}#font=uploaded-${asset.id}-${asset.revision}`,
  );
  const scope = page.getByRole("combobox", { name: "공유 범위", exact: true });
  await expect(scope).toHaveValue("private");
  await scope.selectOption("all");
  const dialog = page.getByRole("dialog", {
    name: "전체 공유하기",
    exact: true,
  });
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await expect(scope).toHaveValue("private");
  await scope.selectOption("all");
  await dialog.getByLabel("파일 이용 근거").fill("검사용 OFL 서체 제공 확인");
  await dialog
    .getByRole("button", { name: "허가 확인 후 공유", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  await expect(scope).toHaveValue("all");
  await scope.selectOption("private");
  const withdraw = page.getByRole("dialog", {
    name: "전체 공유 해제",
    exact: true,
  });
  await withdraw
    .getByRole("button", { name: "공유 해제", exact: true })
    .click();
  await expect(withdraw).toBeHidden();
  await expect(scope).toHaveValue("private");
  expect(
    (await s.call(`/workspaces/${s.a}/assets/${asset.id}/revisions/1`)).json()
      .access.scope,
  ).toBe("private");
  expect(s.errors).toEqual([]);
});
