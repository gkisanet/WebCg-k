import { expect, type Page, test } from "@playwright/test";

const opener = (page: Page) =>
  page.getByRole("button", { name: "새 송출 프로젝트", exact: true });
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "새 송출 프로젝트", exact: true });
const panel = (page: Page) => page.locator("#playout-detail");
async function person(page: Page, name: string) {
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}
async function projects(page: Page) {
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name: "송출 프로젝트", exact: true })
    .click();
}

test("프로젝트 생성 모달 취소·필터/입력 보존·송출매체별 동일 큐시트 연결", async ({
  page,
}) => {
  const errors: string[] = [],
    api: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (/\/api\/|\/v1\//.test(r.url())) api.push(r.url());
  });
  await page.goto("/playout/");
  await expect(
    page.getByRole("columnheader", { name: "송출매체" }),
  ).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "스튜디오" }),
  ).toHaveCount(0);
  await expect(page.locator('[data-column="outlet"]')).toHaveText([
    "1TV",
    "2TV",
    "1TV",
    "2TV",
    "2TV",
    "1TV",
  ]);
  const search = page.getByRole("textbox", { name: "송출 프로젝트 검색" });
  await search.fill("저녁 본방송");
  await opener(page).click();
  const create = dialog(page).getByRole("button", { name: "프로젝트 만들기" });
  await expect(create).toBeDisabled();
  await dialog(page)
    .getByLabel("프로젝트명", { exact: true })
    .fill("특집 방송 · 2TV");
  await expect(create).toBeDisabled();
  await dialog(page)
    .getByLabel("프로그램", { exact: true })
    .selectOption("programs-1");
  await dialog(page)
    .getByLabel("연결할 큐시트 (선택)")
    .selectOption("cuesheets-1");
  await dialog(page)
    .getByLabel("프로그램", { exact: true })
    .selectOption("programs-0");
  await expect(dialog(page).getByLabel("연결할 큐시트 (선택)")).toHaveValue("");
  await expect(
    dialog(page).getByLabel("연결할 큐시트 (선택)").locator("option"),
  ).toHaveCount(3);
  await dialog(page)
    .getByLabel("연결할 큐시트 (선택)")
    .selectOption("cuesheets-0");
  await dialog(page)
    .getByLabel("송출매체", { exact: true })
    .selectOption("2TV");
  await expect(
    dialog(page).getByLabel("송출매체", { exact: true }).locator("option"),
  ).toHaveText(["1TV", "2TV"]);
  await expect(dialog(page).getByTestId("creation-project-theme")).toHaveText(
    "2026 기본 · v1",
  );
  await page.mouse.click(8, 150);
  await expect(dialog(page)).toHaveCount(0);
  await expect(opener(page)).toBeFocused();
  await expect(search).toHaveValue("저녁 본방송");
  await expect(page.locator("h1 .title-count")).toHaveText("6");
  await opener(page).click();
  await expect(
    dialog(page).getByLabel("프로젝트명", { exact: true }),
  ).toHaveValue("특집 방송 · 2TV");
  await expect(
    dialog(page).getByLabel("송출매체", { exact: true }),
  ).toHaveValue("2TV");
  await dialog(page).getByRole("button", { name: "취소", exact: true }).click();
  await opener(page).click();
  await page.keyboard.press("Escape");
  await expect(opener(page)).toBeFocused();
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name: "대시보드", exact: true })
    .click();
  await expect(
    page.locator(".broadcast-card-source > span:first-child"),
  ).toHaveText(["1TV", "2TV", "1TV", "2TV"]);
  await projects(page);
  await opener(page).click();
  await expect(dialog(page).getByLabel("연결할 큐시트 (선택)")).toHaveValue(
    "cuesheets-0",
  );
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/project-create-desktop.png",
    fullPage: true,
  });
  await create.click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(search).toHaveValue("");
  await expect(page.locator("tbody tr")).toHaveCount(7);
  await expect(
    panel(page).getByRole("heading", { name: "특집 방송 · 2TV" }),
  ).toBeFocused();
  const added = page.locator("tbody tr").filter({
    has: page.getByRole("button", { name: "특집 방송 · 2TV", exact: true }),
  });
  await expect(added.locator('[data-column="outlet"]')).toHaveText("2TV");
  await expect(added.locator('[data-column="status"]')).toHaveText("준비 중");
  await expect(panel(page).getByTestId("project-cue")).toHaveText(
    "09.26 토요일 본방송",
  );
  await expect(panel(page).getByTestId("project-theme")).toHaveText(
    "2026 기본 · v1",
  );
  await opener(page).click();
  await expect(
    dialog(page).getByLabel("프로젝트명", { exact: true }),
  ).toHaveValue("");
  await dialog(page)
    .getByLabel("프로젝트명", { exact: true })
    .fill("특집 방송 · 1TV");
  await dialog(page)
    .getByLabel("프로그램", { exact: true })
    .selectOption("programs-0");
  await dialog(page)
    .getByLabel("연결할 큐시트 (선택)")
    .selectOption("cuesheets-0");
  await create.click();
  await expect(page.locator("tbody tr")).toHaveCount(8);
  await expect(
    panel(page).getByRole("heading", { name: "특집 방송 · 1TV" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "카드 보기" }).click();
  await expect(
    page.locator(".resource-card").filter({ hasText: "특집 방송 · 1TV" }),
  ).toContainText("1TV");
  await panel(page).getByRole("link", { name: "연결된 큐시트 열기" }).click();
  await person(page, "최도현");
  await projects(page);
  await expect(page.locator("tbody tr")).toHaveCount(8);
  await page
    .getByRole("button", { name: "특집 방송 · 1TV", exact: true })
    .click();
  await panel(page).getByRole("link", { name: "연결된 큐시트 열기" }).click();
  await page
    .locator("#cue-detail")
    .getByRole("button", { name: /송출 프로젝트 확인/ })
    .click();
  const links = page.getByRole("dialog", { name: "연결된 송출 프로젝트" });
  await expect(links.getByRole("link")).toHaveCount(4);
  await expect(
    links.locator(".cue-related-items > div").filter({
      hasText: "특집 방송 · 1TV",
    }),
  ).toContainText("1TV · 일자 미정 · 시간 미정");
  await expect(
    links.locator(".cue-related-items > div").filter({
      hasText: "특집 방송 · 2TV",
    }),
  ).toContainText("2TV · 일자 미정 · 시간 미정");
  expect(errors).toEqual([]);
  expect(api).toEqual([]);
});

test("프로젝트 생성 모바일·선택 프로그램·큐시트 없이 준비·권한/작업공간 분리", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/playout/?program=programs-1");
  await opener(page).click();
  await expect(
    dialog(page).getByLabel("프로그램", { exact: true }),
  ).toHaveValue("programs-1");
  await dialog(page)
    .getByLabel("프로젝트명", { exact: true })
    .fill("모바일 준비 프로젝트");
  await dialog(page)
    .getByLabel("송출매체", { exact: true })
    .selectOption("2TV");
  await dialog(page)
    .getByLabel("연결할 큐시트 (선택)")
    .selectOption("cuesheets-1");
  await page.setViewportSize({ width: 390, height: 844 });
  const bounds = await dialog(page).boundingBox();
  expect(bounds?.x).toBeGreaterThanOrEqual(0);
  expect(bounds?.y).toBeGreaterThanOrEqual(0);
  expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(390);
  expect((bounds?.y ?? 0) + (bounds?.height ?? 0)).toBeLessThanOrEqual(844);
  await dialog(page)
    .getByRole("button", { name: "프로젝트 만들기" })
    .scrollIntoViewIfNeeded();
  await expect(
    dialog(page).getByRole("button", { name: "프로젝트 만들기" }),
  ).toBeInViewport();
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/project-create-mobile.png",
    fullPage: true,
  });
  await page.mouse.click(3, 50);
  await expect(dialog(page)).toHaveCount(0);
  await expect(opener(page)).toBeFocused();
  await opener(page).click();
  await expect(
    dialog(page).getByLabel("프로젝트명", { exact: true }),
  ).toHaveValue("모바일 준비 프로젝트");
  await dialog(page).getByLabel("연결할 큐시트 (선택)").selectOption("");
  await dialog(page).getByRole("button", { name: "프로젝트 만들기" }).click();
  await expect(
    panel(page)
      .locator(".resource-detail-heading")
      .getByRole("heading", { name: "모바일 준비 프로젝트" }),
  ).toBeVisible();
  await expect(panel(page).getByTestId("project-cue")).toHaveText(
    "연결된 큐시트가 없습니다",
  );
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await opener(page).click();
  await dialog(page)
    .getByLabel("프로젝트명", { exact: true })
    .fill("보도 미완성 입력");
  await page.keyboard.press("Escape");
  for (const name of ["박서윤", "정민준"]) {
    await person(page, name);
    await projects(page);
    await expect(opener(page)).toHaveCount(0);
  }
  for (const name of ["최도현", "한유진"]) {
    await person(page, name);
    await projects(page);
    await opener(page).click();
    await expect(
      dialog(page).getByLabel("프로젝트명", { exact: true }),
    ).toHaveValue("");
    await page.keyboard.press("Escape");
  }
  await person(page, "김하늘");
  await projects(page);
  await page
    .getByRole("button", { name: "작업공간 선택", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "문화 제작팀" }).click();
  await projects(page);
  await expect(page.locator("tbody tr")).toHaveCount(6);
  await opener(page).click();
  await expect(
    dialog(page).getByLabel("프로젝트명", { exact: true }),
  ).toHaveValue("");
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "작업공간 선택", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "새 작업공간" }).click();
  await projects(page);
  await opener(page).click();
  await expect(
    dialog(page).getByLabel("프로그램", { exact: true }),
  ).toBeDisabled();
  await expect(
    dialog(page).getByRole("button", { name: "프로젝트 만들기" }),
  ).toBeDisabled();
  await expect(dialog(page)).toContainText("프로그램을 먼저 만든 뒤");
  await page.keyboard.press("Escape");
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name: "프로그램", exact: true })
    .click();
  await page.getByRole("button", { name: "새 프로그램", exact: true }).click();
  await page.getByLabel("이름", { exact: true }).fill("신규 프로그램");
  await page.getByRole("button", { name: "목록에 추가" }).click();
  await projects(page);
  await opener(page).click();
  await dialog(page)
    .getByLabel("프로젝트명", { exact: true })
    .fill("신규 방송 준비");
  await dialog(page)
    .getByLabel("프로그램", { exact: true })
    .selectOption({ label: "신규 프로그램" });
  await expect(dialog(page)).toContainText("이 프로그램에 큐시트가 없습니다");
  await dialog(page).getByRole("button", { name: "프로젝트 만들기" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(
    panel(page).getByRole("heading", { name: "신규 방송 준비" }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});
