import { readdir, readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import type { Capability } from "@webcg/contracts";
import { actor, editorFixture, monitorFixture, workspace } from "./fixtures";

async function setup(page: Page, path: string) {
  const fixture = editorFixture();
  const state = {
    delay: 20,
    status: 200,
    unreadDenied: false,
    monitorDenied: false,
    cuesheetDenied: false,
    cuesheetDelay: 0,
    cuesheetFailure: false,
    capabilities: [
      "draft.read",
      "draft.edit",
      "cuesheet.edit",
      "playout.edit",
      "asset.use",
    ] as Capability[],
  };
  const requests: Array<{ path: string; method: string }> = [],
    errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/v2/**", async (route) => {
    const url = new URL(route.request().url());
    requests.push({ path: url.pathname, method: route.request().method() });
    let body: unknown = { items: [], nextCursor: null },
      status = 200;
    if (url.pathname === "/api/v2/session") {
      const delay = state.delay;
      status = state.status;
      await new Promise((resolve) => setTimeout(resolve, delay));
      body =
        status === 200
          ? {
              actorId: actor,
              workspaces: [
                {
                  id: workspace,
                  name: "안정성 검증 공간",
                  jobRole: "reporter",
                  capabilities: state.capabilities,
                },
              ],
              nextCursor: null,
            }
          : { error: { code: "unavailable" } };
    } else if (url.pathname.endsWith("/playout-observations")) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      status = state.monitorDenied ? 403 : 200;
      body =
        status === 200
          ? {
              workspaceId: workspace,
              outlet: url.searchParams.get("outlet"),
              serverNowMs: Date.now(),
              items: [],
              nextCursor: null,
            }
          : { error: { code: "forbidden" } };
    } else if (
      url.pathname.endsWith("/cuesheets/stability-cuesheet/playout-status")
    ) {
      await new Promise((resolve) => setTimeout(resolve, state.cuesheetDelay));
      status = state.cuesheetDenied ? 403 : state.cuesheetFailure ? 503 : 200;
      body =
        status === 200
          ? {
              workspaceId: workspace,
              cuesheetId: "stability-cuesheet",
              cuesheetRevision: 1,
              serverNowMs: Date.now(),
              sessions: [],
              nextCursor: null,
            }
          : { error: { code: "forbidden" } };
    } else if (url.pathname.endsWith("/communication/unread")) {
      status = state.unreadDenied ? 403 : 200;
      body =
        status === 200
          ? { unread: 0, designUnread: 0, sourceUnread: 0 }
          : { error: { code: "forbidden" } };
    } else if (
      url.pathname.endsWith("/communication/news/summary") ||
      url.pathname.endsWith("/communication/tasks")
    ) {
      body = {
        workspaceId: workspace,
        actorId: actor,
        items: [],
        nextCursor: null,
      };
    } else if (url.pathname.endsWith("/playout-projects/stability-project"))
      body = { project: fixture.project, currentSourceRevision: 1 };
    else if (url.pathname.includes("/publications/"))
      body = fixture.publication;
    else if (url.pathname.endsWith("/sessions"))
      body = { sessions: [], serverNowMs: Date.now() };
    await route.fulfill({ status, json: body }).catch(() => {});
  });
  await page.goto(`${path}?workspace=${workspace}`);
  await page.waitForFunction(() => !!window.stabilityHarness);
  return { state, requests, errors };
}
async function signIn(page: Page) {
  await page.evaluate(() => window.stabilityHarness.emit());
  await expect
    .poll(() =>
      page.evaluate(() => window.stabilityHarness.session.snapshot().phase),
    )
    .toBe("ready");
  await expect(page.locator(".app-shell")).toBeVisible();
}
const sessionReads = (requests: Array<{ path: string }>) =>
  requests.filter((r) => r.path === "/api/v2/session").length;
async function retry(page: Page) {
  const response = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/v2/session",
  );
  await page.evaluate(() => window.stabilityHarness.session.retry());
  await response;
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

test("empty observations preserve a confirmed-zero label through polling and resume", async ({
  page,
}) => {
  const f = await setup(page, "/dashboard/");
  await signIn(page);
  const label = page.locator(".broadcast-bottom [role=status]");
  await expect(label).toHaveText("확인된 출력 0개");
  await page.evaluate(() => {
    const labels: string[] = [];
    Object.assign(window.stabilityHarness, { labels });
    const banner = document.querySelector(".broadcast-panel");
    if (!banner) throw Error("Missing broadcast panel");
    new MutationObserver(() =>
      labels.push(
        document.querySelector(".broadcast-bottom [role=status]")
          ?.textContent ?? "",
      ),
    ).observe(banner, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
  await expect
    .poll(
      () =>
        f.requests.filter((r) => r.path.endsWith("/playout-observations"))
          .length,
      { timeout: 12000 },
    )
    .toBeGreaterThanOrEqual(8);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(250);
  const labels = await page.evaluate(
    () =>
      (
        window.stabilityHarness as typeof window.stabilityHarness & {
          labels: string[];
        }
      ).labels,
  );
  expect(labels).not.toContain("출력 상태 확인 중");
  await expect(label).toHaveText("확인된 출력 0개");
  expect(f.errors).toEqual([]);
});

test("same-owner authority and token refresh preserve native PGM and HTML runtimes", async ({
  page,
}) => {
  const f = await setup(page, "/stability-preview/");
  await page.evaluate((frame) => {
    window.stabilityHarness.frame = frame;
  }, monitorFixture());
  await signIn(page);
  await expect(
    page.locator('.playout-preview[data-watch-kind="project"]'),
  ).toHaveAttribute("data-status", "ready");
  await expect
    .poll(() => page.evaluate(() => window.stabilityHarness.htmlStatus?.phase))
    .toBe("ready");
  const before = await page.evaluate(() => ({
    ...window.stabilityHarness.stats,
    instance: window.stabilityHarness.htmlStatus?.instance,
  }));
  for (let i = 0; i < 3; i++)
    await page.evaluate(() => window.stabilityHarness.renderAgain());
  await page.evaluate(() => window.stabilityHarness.changeData());
  await expect
    .poll(() =>
      page.evaluate(() => window.stabilityHarness.htmlStatus?.operation),
    )
    .toBe("update 완료");
  await page.evaluate(() => window.stabilityHarness.session.refreshAccess());
  f.state.delay = 400;
  await retry(page);
  await page.evaluate(() => window.stabilityHarness.emit("TOKEN_REFRESHED", 2));
  await expect
    .poll(() =>
      page.evaluate(() => window.stabilityHarness.session.accessToken()),
    )
    .toBe(`stability-token-${actor}-2`);
  expect(
    await page.evaluate(() => ({
      ...window.stabilityHarness.stats,
      instance: window.stabilityHarness.htmlStatus?.instance,
    })),
  ).toEqual(before);
  expect(await page.evaluate(() => window.stabilityHarness.landingMounts)).toBe(
    0,
  );
  await page.evaluate(() => window.stabilityHarness.changeCode());
  await expect
    .poll(() =>
      page.evaluate(() => window.stabilityHarness.htmlStatus?.instance),
    )
    .not.toBe(before.instance);
  expect(f.errors).toEqual([]);
});

test("project drafts survive unchanged and changed grants, token refresh and same-owner reauthentication", async ({
  page,
}) => {
  const f = await setup(page, "/playout/stability-project/");
  await signIn(page);
  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  await page
    .getByLabel("작업공간 프리셋", { exact: true })
    .selectOption("작업 수정");
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "타임라인 검증 문구", exact: true })
    .click();
  const field = page.getByLabel("프로젝트 문구 제목", { exact: true });
  await expect(field).toHaveValue("저장된 검증 문구");
  await field.fill("계속 보존할 미저장 문구");
  await page.evaluate(() => window.stabilityHarness.session.refreshAccess());
  await expect(field).toHaveValue("계속 보존할 미저장 문구");
  f.state.capabilities.push("font.register");
  await page.evaluate(() => window.stabilityHarness.session.refreshAccess());
  await expect(field).toHaveValue("계속 보존할 미저장 문구");
  await retry(page);
  await expect(field).toHaveValue("계속 보존할 미저장 문구");
  await page.evaluate(() => window.stabilityHarness.emit("TOKEN_REFRESHED", 2));
  await expect
    .poll(() =>
      page.evaluate(() => window.stabilityHarness.session.accessToken()),
    )
    .toBe(`stability-token-${actor}-2`);
  await expect(field).toHaveValue("계속 보존할 미저장 문구");
  expect(await page.evaluate(() => window.stabilityHarness.landingMounts)).toBe(
    0,
  );
  await page.evaluate(() => window.stabilityHarness.session.lock());
  await expect(page.locator(".app-shell")).toBeHidden();
  await page.evaluate(() => window.stabilityHarness.emit("SIGNED_IN", 3));
  await expect(field).toHaveValue("계속 보존할 미저장 문구");
  // Visiting a project registers presence; draft saves and output commands
  // remain forbidden throughout the authority changes above.
  for (const request of f.requests.filter((r) => r.method !== "GET"))
    expect(request).toEqual({
      method: "POST",
      path: `/api/v2/workspaces/${workspace}/playout-projects/stability-project/presence`,
    });
  expect(f.errors).toEqual([]);
});

test("persistent resource 403 stops polling without a global authentication loop and manual PGM retry recovers", async ({
  page,
}) => {
  const f = await setup(page, "/dashboard/");
  f.state.unreadDenied = true;
  await signIn(page);
  await expect.poll(() => sessionReads(f.requests)).toBe(2);
  const reads = sessionReads(f.requests),
    unread = f.requests.filter((r) =>
      r.path.endsWith("/communication/unread"),
    ).length;
  await page.clock.install();
  await page.clock.fastForward(31000);
  await page.waitForTimeout(250);
  expect(sessionReads(f.requests)).toBe(reads);
  expect(
    f.requests.filter((r) => r.path.endsWith("/communication/unread")).length,
  ).toBe(unread);
  expect(await page.evaluate(() => window.stabilityHarness.landingMounts)).toBe(
    0,
  );
  f.state.monitorDenied = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator(".broadcast-bottom [role=status]")).toHaveText(
    "출력 조회 권한 확인 필요",
  );
  await page.evaluate(() =>
    window.stabilityHarness.navigate("/playout/stability-project/"),
  );
  await expect(
    page.getByRole("heading", { name: "안정성 송출 프로젝트", exact: true }),
  ).toBeVisible();
  const refresh = page.getByRole("button", {
    name: "PGM 상태 새로고침",
    exact: true,
  });
  await expect(
    page.locator(".playout-pgm-view .playout-monitor-message"),
  ).toContainText("출력 조회 권한 확인 필요");
  await expect(refresh).toBeEnabled();
  f.state.monitorDenied = false;
  await refresh.click();
  await expect(
    page.locator(".playout-pgm-view .playout-monitor-message"),
  ).toContainText("실행 세션을 연결하면 현재 출력이 표시됩니다.");
  expect(f.errors).toEqual([]);
});

test("cuesheet output denial stops polling and its dialog permits explicit recovery", async ({
  page,
}) => {
  const f = await setup(page, "/stability-cuesheet/");
  f.state.cuesheetDenied = true;
  await signIn(page);
  const summary = page.locator(".connected-cue-playout-summary");
  await expect(summary).toHaveText("출력 확인 필요");
  await expect(summary).toBeEnabled();
  const reads = () =>
    f.requests.filter((r) => r.path.endsWith("/playout-status")).length;
  await page.clock.install();
  await page.clock.fastForward(6000);
  expect(reads()).toBe(1);
  await summary.click();
  const dialog = page.getByRole("dialog", {
    name: "연결된 리허설 출력",
    exact: true,
  });
  await expect(dialog.getByRole("alert")).toContainText("조회 권한");
  await expect(dialog).not.toContainText(
    "이 큐시트에 연결된 리허설 출력이 없습니다.",
  );
  const refresh = dialog.getByRole("button", {
    name: "리허설 출력 다시 확인",
    exact: true,
  });
  await expect(refresh).toBeEnabled();
  f.state.cuesheetDenied = false;
  await refresh.click();
  await expect.poll(reads).toBe(2);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(summary).toHaveText("리허설 출력 없음");
  expect(await page.evaluate(() => window.stabilityHarness.landingMounts)).toBe(
    0,
  );
  expect(f.errors).toEqual([]);
});

test("empty cuesheet output stays stable through polling and distinguishes failed and manual reads", async ({
  page,
}) => {
  const f = await setup(page, "/stability-cuesheet/");
  f.state.cuesheetDelay = 800;
  await signIn(page);
  const summary = page.locator(".connected-cue-playout-summary");
  await expect(summary).toHaveText("출력 상태 확인 중");
  await expect(summary).toHaveText("리허설 출력 없음");
  const before = await summary.boundingBox();
  const reads = () =>
    f.requests.filter((r) => r.path.endsWith("/playout-status")).length;
  await page.clock.install();
  await page.clock.fastForward(2600);
  await expect.poll(reads).toBe(2);
  await expect(summary).toHaveText("리허설 출력 없음");
  expect(await summary.boundingBox()).toEqual(before);
  await summary.click();
  const dialog = page.getByRole("dialog", {
    name: "연결된 리허설 출력",
    exact: true,
  });
  const refresh = dialog.getByRole("button", {
    name: "리허설 출력 다시 확인",
    exact: true,
  });
  await expect(refresh).toBeEnabled();
  await expect(dialog).toContainText(
    "이 큐시트에 연결된 리허설 출력이 없습니다.",
  );
  await page.waitForResponse((response) =>
    response.url().includes("/playout-status"),
  );
  f.state.cuesheetFailure = true;
  await page.clock.fastForward(2600);
  await expect.poll(reads).toBe(3);
  await expect(summary).toHaveText("출력 확인 필요");
  await expect(dialog.getByRole("alert")).toContainText(
    "마지막 관측 내용은 유지",
  );
  f.state.cuesheetFailure = false;
  await refresh.click();
  await expect(refresh).toBeDisabled();
  await expect(refresh).toHaveAttribute("aria-busy", "true");
  await expect(summary).toHaveText("출력 확인 필요");
  await expect(summary).toHaveText("리허설 출력 없음");
  await expect(refresh).toBeEnabled();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  expect(f.errors).toEqual([]);
});

test("an open PGM dialog cannot cover the login screen after authority expires", async ({
  page,
}) => {
  const f = await setup(page, "/playout/stability-project/");
  await signIn(page);
  await page
    .getByRole("button", { name: "PGM 모니터 확대", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "PGM · 안정성 송출 프로젝트",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await page.evaluate(() => window.stabilityHarness.session.lock());
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "로그인", exact: true }),
  ).toBeEnabled();
  await expect(page.locator(".app-shell")).toBeHidden();
  await page.evaluate(() => window.stabilityHarness.emit("SIGNED_IN", 2));
  await expect(
    page.getByRole("heading", { name: "안정성 송출 프로젝트", exact: true }),
  ).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await page
    .getByRole("button", { name: "PGM 모니터 확대", exact: true })
    .click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(f.errors).toEqual([]);
});

test("initial verification, expired authority and every protected route remain fenced", async ({
  page,
}) => {
  const f = await setup(page, "/dashboard/");
  await expect(page.locator(".connected-verification")).toBeVisible();
  await expect(page.locator(".connected-login, .app-shell")).toHaveCount(0);
  await signIn(page);
  const routeFiles = await readdir("apps/studio/src/connected/routes");
  const paths: string[] = [];
  for (const file of routeFiles.filter((f) => f.endsWith(".tsx"))) {
    const source = await readFile(
      `apps/studio/src/connected/routes/${file}`,
      "utf8",
    );
    const raw = source.match(/createFileRoute\("([^"]+)"\)/)?.[1];
    if (raw && !["/", "/login"].includes(raw))
      paths.push(
        `${raw.replaceAll("_", "").replace(/\$[^/]+/g, "fixture-id")}/`,
      );
  }
  expect(paths).toHaveLength(40);
  for (const path of paths) {
    await page.evaluate(
      (path) =>
        window.stabilityHarness.navigate(path, {
          workspace: "foreign-workspace",
        }),
      path,
    );
    await expect(page.locator(".app-shell")).toHaveCount(0);
  }
  expect(
    f.requests.filter((r) => r.path.includes("foreign-workspace")),
  ).toEqual([]);
  await page.evaluate(() => window.stabilityHarness.session.signOut());
  const before = f.requests.length;
  for (const path of paths) {
    await page.evaluate(
      ({ path, workspace }) =>
        window.stabilityHarness.navigate(path, { workspace }),
      { path, workspace },
    );
    await expect(page.locator(".app-shell")).toHaveCount(0);
  }
  expect(f.requests).toHaveLength(before);
  expect(f.errors).toEqual([]);
});
