import { expect, type Page, test } from "@playwright/test";

async function fixture(page: Page, query = "") {
  const writes: Array<{ path: string; body: unknown }> = [],
    errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/preferences-api/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (request.method() === "POST") {
      writes.push({ path, body: request.postDataJSON() });
      return route.fulfill({
        status: 409,
        json: { error: { code: "revision_conflict" } },
      });
    }
    if (path.includes("/ai/"))
      return route.fulfill({
        json: {
          enabled: true,
          defaultModelId: "workspace-model",
          models: [
            {
              id: "workspace-model",
              label: "공간 기본 모델",
              configured: true,
            },
            { id: "personal-model", label: "개인 선택 모델", configured: true },
            {
              id: "unavailable-model",
              label: "미연결 모델",
              configured: false,
            },
          ],
        },
      });
    if (path.endsWith("/cuesheets"))
      return route.fulfill({
        json: {
          items: [
            {
              id: "fixture-cue",
              title: "검증 큐시트",
              revision: 1,
              programId: "fixture-program",
            },
          ],
          nextCursor: null,
        },
      });
    if (path.endsWith("/playout-projects"))
      return route.fulfill({ json: { items: [], nextCursor: null } });
    throw Error(`Unexpected preferences request ${path}`);
  });
  await page.route(/\/work-preferences-fixture\/?(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/tests/fixtures/work-preferences.tsx"></script></body></html>',
    }),
  );
  await page.goto(`/work-preferences-fixture/${query}`);
  await expect(
    page.getByRole("navigation", { name: "개인설정 분류" }),
  ).toBeVisible();
  return { writes, errors };
}
const category = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "개인설정 분류" })
    .getByRole("button", { name, exact: true })
    .click();
async function number(page: Page, label: string, value: string) {
  const input = page.getByRole("spinbutton", { name: label, exact: true });
  await input.fill(value);
  await input.press("Enter");
}

test("personal defaults simplify project creation and snapshot the chosen spacing", async ({
  page,
}) => {
  const state = await fixture(page);
  await expect(page.locator(".settings-footnote")).toHaveCount(1);
  await expect(page.locator(".settings-footnote")).toContainText(
    "메뉴·송출·큐시트 배치와 AI 모델은 작업공간별로 적용됩니다.",
  );
  await category(page, "송출");
  await number(page, "블록 사이 간격", "7");
  await number(page, "부모 안쪽 여유", "4");
  await page.reload();
  await category(page, "송출");
  await expect(
    page.getByRole("spinbutton", { name: "블록 사이 간격", exact: true }),
  ).toHaveValue("7");
  for (const width of [1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({
      path: `../../.local/v2/preferences-playout-${width}.png`,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await page
    .getByRole("button", { name: "프로젝트 생성 검사", exact: true })
    .click();
  await page.getByRole("button", { name: "새 프로젝트", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByText("기본 타임라인 간격", { exact: true }),
  ).toHaveCount(0);
  await expect(
    dialog.getByLabel("블록 사이 간격", { exact: true }),
  ).toHaveCount(0);
  await dialog.getByLabel("프로젝트명", { exact: true }).fill("개인 간격 확인");
  await dialog
    .getByLabel("프로젝트 원본 큐시트", { exact: true })
    .selectOption("fixture-cue");
  await dialog
    .getByRole("button", { name: "프로젝트 만들기", exact: true })
    .click();
  await expect.poll(() => state.writes.length).toBe(1);
  expect(state.writes[0]?.body).toMatchObject({
    title: "개인 간격 확인",
    layout: { gapGu: 7, paddingGu: 4, blockGu: 2, unit: "gu" },
  });
  expect(state.errors).toEqual([]);
});

test("panel, list and pen preferences survive reload and reset only their own section", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.getByLabel("페이지당 항목 수", { exact: true }).selectOption("20");
  await category(page, "큐시트");
  await page.getByLabel("그래픽 라이브러리 표시", { exact: true }).uncheck();
  await number(page, "상세 패널 너비", "510");
  await category(page, "그래픽·HTML");
  await page.getByLabel("애니메이션 패널 접기", { exact: true }).check();
  await page.getByLabel("데스크톱 대화 패널 표시", { exact: true }).uncheck();
  await category(page, "판서");
  await page.getByLabel("판서 색", { exact: true }).fill("#ff0000");
  await page.getByLabel("판서 두께", { exact: true }).selectOption("18");
  await page
    .getByRole("button", { name: "편집 화면 검사", exact: true })
    .click();
  await expect(
    page.getByLabel("예시 페이지당 항목 수", { exact: true }),
  ).toHaveValue("20");
  const cue = JSON.parse(await page.getByLabel("큐시트 개인 배치").innerText());
  expect(cue).toMatchObject({ hideLibrary: true, detailWidth: 510 });
  await expect(
    page.getByRole("button", { name: "애니메이션 펼치기", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("판서 색", { exact: true })).toHaveValue(
    "#ff0000",
  );
  await expect(page.getByLabel("판서 두께", { exact: true })).toHaveValue("18");
  expect(
    JSON.parse(await page.getByLabel("판서 저장 내용").innerText()).strokes,
  ).toEqual([]);
  await page.reload();
  await category(page, "그래픽·HTML");
  await page
    .getByRole("button", { name: "HTML 편집기 기본값 복원", exact: true })
    .click();
  await expect(
    page.getByLabel("데스크톱 대화 패널 표시", { exact: true }),
  ).toBeChecked();
  await expect(
    page.getByLabel("애니메이션 패널 접기", { exact: true }),
  ).toBeChecked();
  await page.screenshot({ path: "../../.local/v2/preferences-editor.png" });
  expect(state.writes).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("preferences isolate accounts and workspaces, update another tab and reject unavailable models", async ({
  page,
  context,
}) => {
  const state = await fixture(page);
  await page.getByLabel("페이지당 항목 수", { exact: true }).selectOption("50");
  await category(page, "송출");
  await number(page, "블록 사이 간격", "6");
  await category(page, "AI");
  await expect(
    page.getByLabel("HTML 제작 기본 모델", { exact: true }),
  ).toBeEnabled();
  await page
    .getByLabel("HTML 제작 기본 모델", { exact: true })
    .selectOption("personal-model");
  await expect(
    page
      .getByLabel("HTML 제작 기본 모델", { exact: true })
      .locator('option[value="unavailable-model"]'),
  ).toHaveJSProperty("disabled", true);
  await page.reload();
  await category(page, "AI");
  await expect(
    page.getByLabel("HTML 제작 기본 모델", { exact: true }),
  ).toHaveValue("personal-model");
  const other = await context.newPage();
  await fixture(other, "?workspace=other-space");
  await expect(
    other.getByLabel("페이지당 항목 수", { exact: true }),
  ).toHaveValue("50");
  await category(other, "송출");
  await expect(
    other.getByRole("spinbutton", { name: "블록 사이 간격", exact: true }),
  ).toHaveValue("1");
  await category(other, "AI");
  await expect(
    other.getByLabel("HTML 제작 기본 모델", { exact: true }),
  ).toHaveValue("");
  await category(page, "화면·목록");
  await category(other, "화면·목록");
  await other
    .getByLabel("페이지당 항목 수", { exact: true })
    .selectOption("20");
  await expect(
    page.getByLabel("페이지당 항목 수", { exact: true }),
  ).toHaveValue("20");
  // A cached section must also catch changes made while that section was unmounted.
  await category(page, "AI");
  await other
    .getByLabel("페이지당 항목 수", { exact: true })
    .selectOption("10");
  await category(page, "화면·목록");
  await expect(
    page.getByLabel("페이지당 항목 수", { exact: true }),
  ).toHaveValue("10");
  const account = await context.newPage();
  await fixture(account, "?owner=another-editor");
  await expect(
    account.getByLabel("페이지당 항목 수", { exact: true }),
  ).toHaveValue("10");
  expect(state.writes).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("invalid values and blocked storage preserve usable preferences with a clear message", async ({
  page,
}) => {
  const state = await fixture(page);
  await category(page, "송출");
  await number(page, "블록 사이 간격", "0");
  await expect(
    page.getByText("표시된 범위 안의 정수를 입력하세요."),
  ).toBeVisible();
  await number(page, "블록 사이 간격", "5");
  await expect(
    page.getByText("표시된 범위 안의 정수를 입력하세요."),
  ).toBeHidden();
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("blocked", "QuotaExceededError");
    };
  });
  await number(page, "블록 사이 간격", "8");
  await expect(
    page.getByText(
      "설정을 브라우저에 저장하지 못했습니다. 현재 창에서만 유지됩니다.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("spinbutton", { name: "블록 사이 간격", exact: true }),
  ).toHaveValue("8");
  expect(state.writes).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("preference categories retain the selected section across reload and browser history", async ({
  page,
}) => {
  const state = await fixture(page, "?workspace=kept-space&section=playout");
  const nav = page.getByRole("navigation", { name: "개인설정 분류" });
  await expect(
    nav.getByRole("button", { name: "송출", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await category(page, "큐시트");
  await expect
    .poll(() => new URL(page.url()).searchParams.get("section"))
    .toBe("cuesheet");
  expect(new URL(page.url()).searchParams.get("workspace")).toBe("kept-space");
  await page.reload();
  await expect(
    nav.getByRole("button", { name: "큐시트", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(
    nav.getByRole("button", { name: "송출", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await page.goForward();
  await expect(
    nav.getByRole("button", { name: "큐시트", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  expect(state.errors).toEqual([]);
});

test("restoring a preference section clears invalid drafts even when the saved value already equals the default", async ({
  page,
}) => {
  const state = await fixture(page);
  await category(page, "송출");
  const gap = page.getByRole("spinbutton", {
    name: "블록 사이 간격",
    exact: true,
  });
  for (const invalid of ["0", ""]) {
    await number(page, "블록 사이 간격", invalid);
    await expect(gap).toHaveAttribute("aria-invalid", "true");
    await page
      .getByRole("button", {
        name: "새 프로젝트 기본값 기본값 복원",
        exact: true,
      })
      .click();
    await expect(gap).toHaveValue("1");
    await expect(gap).toHaveAttribute("aria-invalid", "false");
    await expect(page.getByRole("alert")).toHaveCount(0);
  }
  expect(state.writes).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("all-menu search matches the displayed language and ignores surrounding spaces and case", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.getByLabel("표시 언어", { exact: true }).selectOption("en");
  await expect(
    page.getByLabel("Display language", { exact: true }),
  ).toHaveValue("en");
  await page
    .getByRole("button", { name: "메뉴 검색 검사", exact: true })
    .click();
  await expect(page.locator(".later-pages > p")).toHaveCount(0);
  await expect(page.locator(".later-pages > div > span")).not.toHaveCount(0);
  const search = page.locator(".directory-search input");
  await search.fill("  html  ");
  await expect(page.locator(".directory-card")).not.toHaveCount(0);
  await expect(page.locator(".directory-card").first()).toContainText("HTML");
  await search.fill(" PRODUCTION ");
  await expect(page.locator(".directory-section h2")).toContainText([
    "Production",
  ]);
  await search.fill("   ");
  await expect(page.locator(".directory-section")).toHaveCount(6);
  expect(state.errors).toEqual([]);
});

test("empty resource tables omit paging controls and retain the empty state on mobile", async ({
  page,
}, testInfo) => {
  const state = await fixture(page, "?empty=1");
  await page.getByLabel("페이지당 항목 수", { exact: true }).selectOption("20");
  await page
    .getByRole("button", { name: "편집 화면 검사", exact: true })
    .click();
  await page.setViewportSize({ width: 390, height: 844 });
  const table = page.getByRole("table", { name: "예시 목록", exact: true });
  await expect(table).toContainText("표시할 항목이 없습니다.");
  await expect(
    page.getByRole("navigation", { name: "예시 페이지 이동", exact: true }),
  ).toHaveCount(0);
  await page
    .locator(".connected-table")
    .screenshot({ path: testInfo.outputPath("empty-resource-table-390.png") });
  await page.goto("/work-preferences-fixture/?view=examples");
  await expect(
    page.getByRole("navigation", { name: "예시 페이지 이동", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByLabel("예시 페이지당 항목 수", { exact: true }),
  ).toHaveValue("20");
  expect(state.writes).toEqual([]);
  expect(state.errors).toEqual([]);
});
