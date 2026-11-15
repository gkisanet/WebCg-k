import { expect, type Page, test } from "@playwright/test";
import { type JobRole, jobRoleLabels } from "@webcg/contracts";
import { actor, monitorFixture, workspace } from "./fixtures";

async function setup(page: Page, jobRole?: JobRole, canRender = true) {
  const detail = monitorFixture().contributors[0]?.detail;
  if (!detail) throw Error("Missing observed output fixture");
  detail.observation.identity.kind = "live";
  const state = { output: "visible" as "visible" | "empty" | "denied" };
  const requests: Array<{ path: string; method: string }> = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/v2/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    requests.push({ path: url.pathname, method: request.method() });
    let status = request.method() === "GET" ? 200 : 405;
    let body: unknown = { items: [], nextCursor: null };
    if (url.pathname === "/api/v2/session")
      body = {
        actorId: actor,
        workspaces: [
          {
            id: workspace,
            name: "방송 미리보기 검증 공간",
            jobRole,
            canManage: jobRole === undefined,
            capabilities: canRender
              ? ["draft.read", "asset.use"]
              : ["draft.read"],
          },
        ],
        nextCursor: null,
      };
    else if (url.pathname.endsWith("/communication/unread"))
      body = { unread: 0, designUnread: 0, sourceUnread: 0 };
    else if (
      url.pathname.endsWith("/communication/tasks") ||
      url.pathname.endsWith("/communication/news/summary")
    )
      body = {
        workspaceId: workspace,
        actorId: actor,
        items: [],
        nextCursor: null,
        ...(url.pathname.endsWith("/communication/tasks")
          ? { canDesign: false }
          : {}),
      };
    else if (url.pathname.endsWith("/playout-observations")) {
      status = state.output === "denied" ? 403 : 200;
      const now = Date.now();
      detail.observation.confirmation.lastConfirmedAtMs = now;
      body =
        status === 403
          ? { error: { code: "forbidden" } }
          : {
              workspaceId: workspace,
              outlet: url.searchParams.get("outlet"),
              serverNowMs: now,
              items:
                state.output === "visible" &&
                url.searchParams.get("outlet") === "1TV"
                  ? [detail.observation]
                  : [],
              nextCursor: null,
            };
    } else if (url.pathname.endsWith("/playout-observations/session")) {
      const now = Date.now();
      detail.serverNowMs = now;
      detail.observation.confirmation.lastConfirmedAtMs = now;
      body = detail;
    }
    await route.fulfill({ status, json: body });
  });
  await page.goto(`/dashboard/?workspace=${workspace}`);
  await page.waitForFunction(() => !!window.stabilityHarness);
  await page.evaluate(() => window.stabilityHarness.emit());
  const section = page.getByRole("region", {
    name: "지금 방송 중",
    exact: true,
  });
  const card = section.getByRole("article", {
    name: detail.observation.project.title,
  });
  return { section, card, requests, errors, state };
}

for (const jobRole of [...Object.keys(jobRoleLabels), undefined] as (
  | JobRole
  | undefined
)[]) {
  test(`${jobRole ? jobRoleLabels[jobRole] : "직종 미지정 관리자"} 대시보드에서 송출 중인 방송 그래픽을 재현한다`, async ({
    page,
  }) => {
    const f = await setup(page, jobRole);
    await expect(f.card).toBeVisible();
    await expect(f.card.locator(".playout-preview")).toHaveAttribute(
      "data-confirmation",
      "confirmed",
    );
    const canvas = f.card.getByRole("img", {
      name: "PGM 출력 상태 재현",
      exact: true,
    });
    await expect(canvas).toBeVisible();
    expect(
      await canvas.evaluate((node: HTMLCanvasElement) => {
        const pixels = node
          .getContext("2d")
          ?.getImageData(0, 0, node.width, node.height).data;
        return (
          pixels?.some((value, index) => index % 4 === 3 && value > 0) ?? false
        );
      }),
    ).toBe(true);
    await expect(f.section.getByRole("status")).toHaveText("확인된 출력 1개");
    expect(
      f.requests.some((request) =>
        request.path.endsWith("/playout-observations/session"),
      ),
    ).toBe(true);
    expect(f.requests.every((request) => request.method === "GET")).toBe(true);
    expect(f.errors).toEqual([]);
  });
}

test("디자이너 미리보기는 화면 폭·PGM 확대/복귀·조회 거부 복구·출력 없음에 대응한다", async ({
  page,
}) => {
  const f = await setup(page, "designer");
  const preview = f.card.locator(".playout-preview");
  await expect(preview).toHaveAttribute("data-status", "ready");
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(f.card.getByRole("img")).toBeVisible();
    await expect(preview).toHaveAttribute("data-confirmation", "confirmed");
    const bounds = await preview.boundingBox();
    expect(bounds).not.toBeNull();
    expect((bounds?.width ?? 0) / (bounds?.height ?? 1)).toBeCloseTo(16 / 9, 1);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `.local/v2/dashboard-broadcast/designer-${width}.png`,
      fullPage: true,
    });
  }
  const opener = f.card.getByRole("button", { name: /PGM 확인$/ });
  await opener.click();
  const dialog = page.getByRole("dialog", {
    name: "PGM 확인 · 1TV",
    exact: true,
  });
  await expect(dialog.locator(".playout-preview")).toHaveAttribute(
    "data-confirmation",
    "confirmed",
  );
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  f.state.output = "denied";
  const refresh = f.section.getByRole("button", {
    name: "홈 출력 상태 새로고침",
    exact: true,
  });
  await refresh.click();
  await expect(f.section.getByRole("status")).toHaveText(
    "출력 조회 권한 확인 필요",
  );
  await expect(f.card).toHaveCount(0);
  f.state.output = "visible";
  await refresh.click();
  await expect(preview).toHaveAttribute("data-confirmation", "confirmed");
  f.state.output = "empty";
  await refresh.click();
  await expect(f.card).toHaveCount(0);
  await expect(f.section).toContainText("현재 확인된 그래픽 출력이 없습니다");
  expect(f.requests.every((request) => request.method === "GET")).toBe(true);
  expect(f.errors).toEqual([]);
});

test("자산 사용 권한이 없는 디자이너는 미리보기 권한 안내와 방송 정보만 조회한다", async ({
  page,
}) => {
  const f = await setup(page, "designer", false);
  await expect(f.card).toBeVisible();
  await expect(f.card).toContainText(
    "출력 상태를 재현하려면 자산 사용 권한이 필요합니다.",
  );
  await expect(f.card.getByRole("img")).toBeHidden();
  expect(
    f.requests.some((request) =>
      request.path.endsWith("/playout-observations/session"),
    ),
  ).toBe(false);
  expect(f.requests.every((request) => request.method === "GET")).toBe(true);
  expect(f.errors).toEqual([]);
});
