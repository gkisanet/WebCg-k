import { expect, type Page, test } from "@playwright/test";

async function person(page: Page, name: string) {
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}
async function go(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name, exact: true })
    .click();
}
const opener = (page: Page, id: string) =>
  page.locator(`button[data-edit-id="${id}"]`);
const row = (page: Page, id: string) =>
  page
    .locator("tbody tr")
    .filter({ has: page.locator(`button[data-resource-id="${id}"]`) });
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: /기본 정보 수정$/ });
async function edit(page: Page, id: string) {
  await opener(page, id).click();
  await page
    .getByRole("menuitem", { name: "기본 정보 수정", exact: true })
    .click();
  await expect(dialog(page).locator("input").first()).toBeFocused();
}
async function save(page: Page) {
  await dialog(page).getByRole("button", { name: "저장", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
}

test("프로그램 정보 수정·취소·중복 이름과 연결 목록/대시보드 반영", async ({
  page,
}) => {
  const errors: string[] = [],
    api: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (/\/api\/|\/v1\//.test(request.url())) api.push(request.url());
  });
  await page.goto("/cuesheets/");
  await page.getByLabel("프로그램 필터").selectOption("뉴스투데이");
  await go(page, "프로그램");
  await page.getByLabel("프로그램 필터").selectOption("뉴스투데이");
  await edit(page, "programs-0");
  await expect(
    dialog(page).getByRole("button", { name: "저장", exact: true }),
  ).toBeDisabled();
  await dialog(page)
    .getByLabel("프로그램명", { exact: true })
    .fill("뉴스투데이 개편");
  await dialog(page)
    .getByLabel("담당자", { exact: true })
    .selectOption("오수빈");
  await page.mouse.click(8, 160);
  await expect(dialog(page)).toHaveCount(0);
  await expect(opener(page, "programs-0")).toBeFocused();
  await expect(
    row(page, "programs-0").locator('[data-column="owner"]'),
  ).toHaveText("김하늘");
  await edit(page, "programs-0");
  await expect(
    dialog(page).getByLabel("프로그램명", { exact: true }),
  ).toHaveValue("뉴스투데이 개편");
  await dialog(page).getByRole("button", { name: "취소", exact: true }).click();
  await expect(opener(page, "programs-0")).toBeFocused();
  await go(page, "대시보드");
  await go(page, "프로그램");
  await edit(page, "programs-0");
  await dialog(page)
    .getByLabel("프로그램명", { exact: true })
    .fill("이브닝 뉴스");
  await expect(dialog(page).getByRole("alert")).toContainText("같은 이름");
  await expect(
    dialog(page).getByRole("button", { name: "저장", exact: true }),
  ).toBeDisabled();
  await dialog(page).getByLabel("프로그램명", { exact: true }).fill("   ");
  await expect(
    dialog(page).getByRole("button", { name: "저장", exact: true }),
  ).toBeDisabled();
  await dialog(page)
    .getByLabel("프로그램명", { exact: true })
    .fill("뉴스투데이 개편");
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/basic-info-desktop.png",
    fullPage: true,
  });
  await save(page);
  await expect(opener(page, "programs-0")).toBeFocused();
  await expect(
    row(page, "programs-0").locator('[data-column="owner"]'),
  ).toHaveText("오수빈");
  await expect(page.getByLabel("프로그램 필터")).toHaveValue("뉴스투데이 개편");
  await expect(
    row(page, "programs-0").locator('[data-column="theme"]'),
  ).toHaveText("2026 기본 · v1");
  await go(page, "큐시트");
  await expect(page.getByLabel("프로그램 필터")).toHaveValue("뉴스투데이 개편");
  await expect(page.locator('[data-column="program"]')).toHaveText([
    "뉴스투데이 개편",
    "뉴스투데이 개편",
  ]);
  await go(page, "송출 프로젝트");
  await expect(
    row(page, "playout-0").locator('[data-column="program"]'),
  ).toHaveText("뉴스투데이 개편");
  await page.locator('button[data-resource-id="playout-0"]').click();
  await expect(page.getByTestId("project-cue")).toHaveText(
    "09.26 토요일 본방송",
  );
  await expect(page.getByTestId("project-theme")).toHaveText("2026 기본 · v1");
  await go(page, "대시보드");
  await expect(page.locator(".broadcast-card").first()).toContainText(
    "뉴스투데이 개편",
  );
  await person(page, "이지안");
  await go(page, "그래픽 원본");
  await page.getByRole("button", { name: "목록 보기", exact: true }).click();
  await expect(
    row(page, "graphics-0").locator('[data-column="program"]'),
  ).toHaveText("뉴스투데이 개편");
  expect(errors).toEqual([]);
  expect(api).toEqual([]);
});

test("PD·기자의 회차·담당자·방송 일시 수정과 기존 송출 적용본 유지", async ({
  page,
}) => {
  await page.goto("/cuesheets/?item=cuesheets-0");
  await person(page, "박서윤");
  await go(page, "큐시트");
  await page.locator('button[data-resource-id="cuesheets-0"]').click();
  const panel = page.locator("#cue-detail");
  const preview = panel.locator(".usage-preview");
  await expect(preview.getByRole("img")).toHaveAttribute(
    "data-fonts-ready",
    "true",
  );
  const graphicRef = await preview.getAttribute("data-graphic-ref");
  const text = await preview.locator("[data-text-id]").allTextContents();
  expect(graphicRef).toBeTruthy();
  expect(text.length).toBeGreaterThan(0);
  await edit(page, "cuesheets-0");
  await expect(
    dialog(page).getByLabel("방송 일자", { exact: true }),
  ).toHaveValue("2026-09-26");
  await dialog(page)
    .getByLabel("회차명", { exact: true })
    .fill("09.28 월요일 특집");
  await dialog(page)
    .getByLabel("담당자", { exact: true })
    .selectOption("박서윤");
  await dialog(page)
    .getByLabel("방송 일자", { exact: true })
    .fill("2026-09-28");
  await dialog(page).getByLabel("방송 시간", { exact: true }).fill("19:30");
  await page.keyboard.press("Escape");
  await expect(opener(page, "cuesheets-0")).toBeFocused();
  await expect(panel).toBeVisible();
  await expect(row(page, "cuesheets-0")).toContainText("09.26 토요일 본방송");
  await edit(page, "cuesheets-0");
  await save(page);
  await expect(panel).toContainText("09.28 월요일 특집");
  await expect(preview).toHaveAttribute("data-graphic-ref", graphicRef ?? "");
  await expect(preview.locator("[data-text-id]")).toHaveText(text);
  await expect(
    row(page, "cuesheets-0").locator('[data-column="owner"]'),
  ).toHaveText("박서윤");
  await expect(
    row(page, "cuesheets-0").locator('[data-column="airDate"]'),
  ).toContainText("2026.09.28");
  await expect(
    row(page, "cuesheets-0").locator('[data-column="airDate"]'),
  ).toContainText("19:30");
  await edit(page, "cuesheets-0");
  await dialog(page).getByLabel("방송 일자", { exact: true }).fill("");
  await save(page);
  await expect(
    row(page, "cuesheets-0").locator('[data-column="airDate"]'),
  ).toHaveText("미정");
  await go(page, "대시보드");
  await expect(page.getByRole("region", { name: "내 작업" })).not.toContainText(
    "09.28 월요일 특집",
  );
  await go(page, "송출 프로젝트");
  await expect(page.locator("button[data-edit-id]")).toHaveCount(0);
  await page.locator('button[data-resource-id="playout-0"]').click();
  await expect(page.getByTestId("project-cue")).toHaveText(
    "09.26 토요일 본방송",
  );
  await expect(page.locator("#playout-detail")).toContainText(
    "큐시트에 변경 사항이 있습니다",
  );
  await expect(page.getByTestId("project-theme")).toHaveText("2026 기본 · v1");
});

test("송출 프로젝트의 송출 중 매체 잠금·익일 시간·모바일 입력/포커스", async ({
  page,
}) => {
  await page.goto("/playout/");
  await person(page, "최도현");
  await go(page, "송출 프로젝트");
  await edit(page, "playout-0");
  await expect(
    dialog(page).getByLabel("송출매체", { exact: true }),
  ).toBeDisabled();
  await expect(dialog(page)).toContainText(
    "송출 중에는 송출매체를 변경할 수 없습니다",
  );
  await dialog(page)
    .getByLabel("프로젝트명", { exact: true })
    .fill("뉴스투데이 · 긴급 방송");
  await dialog(page).getByLabel("종료 시간", { exact: true }).fill("14:45");
  await save(page);
  await expect(
    row(page, "playout-0").locator('[data-column="outlet"]'),
  ).toHaveText("1TV");
  await expect(
    row(page, "playout-0").locator('[data-column="time"]'),
  ).toHaveText("14:00 — 14:45");
  await go(page, "대시보드");
  await expect(page.locator(".broadcast-card").first()).toContainText(
    "뉴스투데이 · 긴급 방송",
  );
  await expect(page.locator(".broadcast-card").first()).toContainText(
    "14:00 — 14:45",
  );
  await go(page, "송출 프로젝트");
  await page
    .getByRole("textbox", { name: "송출 프로젝트 검색" })
    .fill("저녁 본방송");
  await page.setViewportSize({ width: 390, height: 844 });
  await edit(page, "playout-4");
  await dialog(page)
    .getByLabel("프로젝트명", { exact: true })
    .fill("심야 특집");
  await dialog(page)
    .getByLabel("송출매체", { exact: true })
    .selectOption("1TV");
  await dialog(page).getByLabel("시작 시간", { exact: true }).fill("23:30");
  await dialog(page).getByLabel("종료 시간", { exact: true }).fill("");
  await expect(
    dialog(page).getByRole("button", { name: "저장", exact: true }),
  ).toBeDisabled();
  await dialog(page).getByLabel("종료 시간", { exact: true }).fill("23:30");
  await expect(
    dialog(page).getByRole("button", { name: "저장", exact: true }),
  ).toBeDisabled();
  await dialog(page).getByLabel("종료 시간", { exact: true }).fill("00:15");
  await expect(dialog(page)).toContainText("종료 시간은 다음 날입니다");
  const bounds = await dialog(page).boundingBox();
  expect(bounds?.x).toBeGreaterThanOrEqual(0);
  expect(bounds?.y).toBeGreaterThanOrEqual(0);
  expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(390);
  await expect(
    dialog(page).getByRole("button", { name: "저장", exact: true }),
  ).toBeInViewport();
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/basic-info-mobile.png",
    fullPage: false,
  });
  await page.mouse.click(6, 120);
  await expect(dialog(page)).toHaveCount(0);
  await expect(opener(page, "playout-4")).toBeFocused();
  await expect(
    page.getByRole("textbox", { name: "송출 프로젝트 검색" }),
  ).toHaveValue("저녁 본방송");
  await edit(page, "playout-4");
  await expect(
    dialog(page).getByLabel("프로젝트명", { exact: true }),
  ).toHaveValue("심야 특집");
  await save(page);
  await expect(page.locator(".collection-page")).toBeFocused();
  await expect(page.locator(".inline-notice")).toContainText("심야 특집");
  await page.getByRole("textbox", { name: "송출 프로젝트 검색" }).fill("");
  await expect(
    row(page, "playout-4").locator('[data-column="outlet"]'),
  ).toHaveText("1TV");
  await expect(
    row(page, "playout-4").locator('[data-column="time"]'),
  ).toHaveText("23:30 — 익일 00:15");
  await edit(page, "playout-4");
  await expect(
    dialog(page).getByLabel("종료 시간", { exact: true }),
  ).toHaveValue("00:15");
  await dialog(page).getByLabel("시작 시간", { exact: true }).fill("");
  await dialog(page).getByLabel("종료 시간", { exact: true }).fill("");
  await save(page);
  await expect(
    row(page, "playout-4").locator('[data-column="time"]'),
  ).toHaveText("미정");
});

test("수정 권한·사용자/공간별 임시 입력과 페이지·정렬 보존", async ({
  page,
}) => {
  await page.goto("/programs/");
  await edit(page, "programs-0");
  await dialog(page)
    .getByLabel("프로그램명", { exact: true })
    .fill("제작자 임시 이름");
  await page.keyboard.press("Escape");
  await person(page, "이지안");
  await go(page, "프로그램");
  await edit(page, "programs-0");
  await expect(
    dialog(page).getByLabel("프로그램명", { exact: true }),
  ).toHaveValue("뉴스투데이");
  await dialog(page)
    .getByLabel("담당자", { exact: true })
    .selectOption("이지안");
  await save(page);
  await person(page, "김하늘");
  await go(page, "프로그램");
  await edit(page, "programs-0");
  await expect(
    dialog(page).getByLabel("프로그램명", { exact: true }),
  ).toHaveValue("제작자 임시 이름");
  await expect(dialog(page).getByLabel("담당자", { exact: true })).toHaveValue(
    "이지안",
  );
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "작업공간 선택" }).click();
  await page.getByRole("menuitem", { name: /문화 제작팀/ }).click();
  await go(page, "프로그램");
  await edit(page, "programs-0");
  await expect(
    dialog(page).getByLabel("프로그램명", { exact: true }),
  ).not.toHaveValue("제작자 임시 이름");
  await page.keyboard.press("Escape");
  await person(page, "박서윤");
  await go(page, "프로그램");
  await expect(page.locator("button[data-edit-id]")).toHaveCount(0);
  await go(page, "큐시트");
  await expect(page.locator("button[data-edit-id]")).toHaveCount(5);
  await person(page, "최도현");
  await go(page, "큐시트");
  await expect(page.locator("button[data-edit-id]")).toHaveCount(0);
  await go(page, "송출 프로젝트");
  await expect(page.locator("button[data-edit-id]")).toHaveCount(6);
  await person(page, "정민준");
  await go(page, "송출 프로젝트");
  await expect(page.locator("button[data-edit-id]")).toHaveCount(0);
  await person(page, "한유진");
  await go(page, "송출 프로젝트");
  await expect(page.locator("button[data-edit-id]")).toHaveCount(6);
  await go(page, "큐시트");
  for (let i = 0; i < 7; i++) {
    await page.getByRole("button", { name: "새 큐시트", exact: true }).click();
    const create = page.getByRole("dialog");
    await create.getByLabel("이름", { exact: true }).fill(`추가 회차 ${i}`);
    await create.getByRole("button", { name: "목록에 추가" }).click();
  }
  await page.getByRole("button", { name: "회차 정렬", exact: true }).click();
  await page.getByRole("button", { name: "다음 페이지", exact: true }).click();
  const target = page.locator("button[data-edit-id]").first();
  const id = await target.getAttribute("data-edit-id");
  await target.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Home");
  await expect(
    page.getByRole("menuitem", { name: "기본 정보 수정", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  await dialog(page)
    .getByLabel("담당자", { exact: true })
    .selectOption("박서윤");
  await save(page);
  await expect(page.getByLabel("현재 페이지", { exact: true })).toHaveText(
    "2 / 2",
  );
  await expect(opener(page, id ?? "")).toBeFocused();
  await expect(
    page.getByRole("columnheader", { name: "회차", exact: true }),
  ).toHaveAttribute("aria-sort", "ascending");
});
