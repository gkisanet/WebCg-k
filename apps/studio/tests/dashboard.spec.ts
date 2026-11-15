import { expect, type Page, test } from "@playwright/test";
import { dashboardItems } from "../src/features/dashboard/dashboard-data";
import type { ProgramData } from "../src/features/program/program-data";
import { people } from "../src/model";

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
const homeItem = (page: Page, key: string) =>
  page.locator(`[data-home-key="${key}"]`);
const work = (page: Page) =>
  page.getByRole("region", { name: "내 작업", exact: true });
const schedule = (page: Page) =>
  page.getByRole("region", { name: "방송 예정", exact: true });
async function back(page: Page) {
  await page
    .getByRole("link", { name: "대시보드로 돌아가기", exact: true })
    .click();
}
async function edit(page: Page, id: string) {
  await page.locator(`button[data-edit-id="${id}"]`).click();
  await page
    .getByRole("menuitem", { name: "기본 정보 수정", exact: true })
    .click();
  return page.getByRole("dialog", { name: /기본 정보 수정$/ });
}
async function noDuplicates(page: Page) {
  const keys = await page
    .locator("[data-home-key]")
    .evaluateAll((items) =>
      items.map((item) => item.getAttribute("data-home-key")),
    );
  expect(new Set(keys).size).toBe(keys.length);
  await expect(
    page.locator(".quick-links, .team-note, .resume-list, .summary-strip"),
  ).toHaveCount(0);
}

test("내 담당 큐시트·방송 일정의 중복 제거와 정보 변경·역할 이동·상세 복귀", async ({
  page,
}) => {
  const errors: string[] = [],
    api: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (/\/api\/|\/v1\//.test(request.url())) api.push(request.url());
  });
  await page.goto("/dashboard/");
  await expect(work(page).locator("[data-home-key]")).toHaveCount(2);
  await expect(work(page)).not.toContainText("김하늘");
  await expect(work(page)).not.toContainText("오늘 14:32");
  await expect(homeItem(page, "cuesheets:cuesheets-0")).toHaveCount(0);
  await expect(
    schedule(page).locator('[data-home-cue="cuesheets-2"]'),
  ).toHaveCount(0);
  await noDuplicates(page);
  await homeItem(page, "cuesheets:cuesheets-2").click();
  await expect(page.locator("#cue-detail")).toContainText(
    "09.27 일요일 브리핑",
  );
  let modal = await edit(page, "cuesheets-2");
  await modal.getByLabel("회차명", { exact: true }).fill("주말 특별 편성");
  await modal.getByLabel("방송 일자", { exact: true }).fill("2026-09-29");
  await modal.getByLabel("방송 시간", { exact: true }).fill("19:10");
  await modal.getByRole("button", { name: "저장", exact: true }).click();
  await back(page);
  await expect(homeItem(page, "cuesheets:cuesheets-2")).toBeFocused();
  await expect(homeItem(page, "cuesheets:cuesheets-2")).toContainText(
    "주말 특별 편성",
  );
  await expect(homeItem(page, "cuesheets:cuesheets-2")).toContainText(
    "2026.09.29 · 19:10",
  );
  await homeItem(page, "cuesheets:cuesheets-2").click();
  modal = await edit(page, "cuesheets-2");
  await modal.getByLabel("담당자", { exact: true }).selectOption("박서윤");
  await modal.getByRole("button", { name: "저장", exact: true }).click();
  await back(page);
  await expect(
    work(page).locator('[data-home-key="cuesheets:cuesheets-2"]'),
  ).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await person(page, "박서윤");
  await expect(work(page)).toContainText("주말 특별 편성");
  await expect(work(page).locator("[data-home-key]")).toHaveCount(2);
  await expect(
    schedule(page).locator('[data-home-cue="cuesheets-2"]'),
  ).toHaveCount(0);
  await noDuplicates(page);
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/dashboard-work-editorial.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "작업공간 선택" }).click();
  await page
    .getByRole("menuitem", { name: "새 작업공간", exact: true })
    .click();
  await expect(work(page)).toContainText("현재 맡은 작업이 없습니다");
  await expect(page.locator("[data-home-key]")).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(api).toEqual([]);
});

test("디자인 요청은 회차별 하나로 모으고 담당 그래픽·겸업·모바일 상세로 연결", async ({
  page,
}) => {
  await page.goto("/dashboard/");
  await homeItem(page, "cuesheets:cuesheets-4").click();
  await page
    .locator("#cue-detail")
    .getByRole("link", { name: "큐시트 작업하기" })
    .click();
  for (const text of [
    "첫 디자인 요청",
    "마지막 요청: 헤드라인의 긴 문구를 확인해 주세요.",
  ]) {
    await page.getByLabel("필요한 작업", { exact: true }).fill(text);
    await page.getByRole("button", { name: "내용 저장", exact: true }).click();
  }
  await page
    .getByRole("button", { name: "디자인 요청 보내기", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "디자인 요청", exact: true })
    .getByRole("button", { name: "요청 보내기", exact: true })
    .click();
  await page.getByRole("link", { name: "큐시트 목록으로 돌아가기" }).click();
  await back(page);
  await expect(homeItem(page, "cuesheets:cuesheets-4")).toContainText(
    "마지막 요청",
  );
  await expect(homeItem(page, "cuesheets:cuesheets-4")).not.toContainText(
    "첫 디자인 요청",
  );
  await person(page, "이지안");
  await expect(work(page).locator("[data-home-key]")).toHaveCount(2);
  await expect(homeItem(page, "cuesheets:cuesheets-4")).toContainText(
    "팀 큐시트",
  );
  await expect(work(page)).not.toContainText("이지안");
  // Designers can inspect projects; their job role does not grant a live lease.
  await expect(page.locator('main a[href^="/playout/"]').first()).toBeVisible();
  await go(page, "그래픽 원본");
  await page
    .getByRole("textbox", { name: "그래픽 원본 검색" })
    .fill("검색 결과 없음");
  await go(page, "대시보드");
  await homeItem(page, "graphics:graphics-1").click();
  await expect(
    page.getByRole("textbox", { name: "그래픽 원본 검색" }),
  ).toHaveValue("");
  await expect(page.locator("#resource-detail")).toBeVisible();
  await back(page);
  await expect(homeItem(page, "graphics:graphics-1")).toBeFocused();
  await person(page, "김하늘");
  await homeItem(page, "cuesheets:cuesheets-4").click();
  const modal = await edit(page, "cuesheets-4");
  await modal.getByLabel("담당자", { exact: true }).selectOption("오수빈");
  await modal.getByRole("button", { name: "저장", exact: true }).click();
  await person(page, "오수빈");
  await expect(homeItem(page, "cuesheets:cuesheets-4")).toHaveCount(1);
  await expect(homeItem(page, "cuesheets:cuesheets-4")).toContainText(
    "마지막 요청",
  );
  await expect(homeItem(page, "cuesheets:cuesheets-4")).not.toContainText(
    "팀 큐시트",
  );
  await noDuplicates(page);
  await person(page, "이지안");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/dashboard-work-mobile.png",
    fullPage: true,
  });
  await homeItem(page, "cuesheets:cuesheets-4").click();
  await expect(
    page.getByRole("dialog").filter({ hasText: "추석 특집 사전 제작" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await back(page);
  await expect(homeItem(page, "cuesheets:cuesheets-4")).toBeFocused();
});

test("송출 담당의 준비 항목·시간/매체 변경과 운영·알림 상세 진입", async ({
  page,
}) => {
  await page.goto("/dashboard/");
  await person(page, "최도현");
  await expect(work(page).locator("[data-home-key]")).toHaveCount(1);
  await expect(work(page)).toContainText("큐시트 연결 필요");
  await expect(work(page)).not.toContainText("송출 중");
  await noDuplicates(page);
  await homeItem(page, "playout:playout-4").click();
  const modal = await edit(page, "playout-4");
  await modal.getByLabel("송출매체", { exact: true }).selectOption("1TV");
  await modal.getByLabel("시작 시간", { exact: true }).fill("23:30");
  await modal.getByLabel("종료 시간", { exact: true }).fill("00:30");
  await modal.getByRole("button", { name: "저장", exact: true }).click();
  await back(page);
  await expect(homeItem(page, "playout:playout-4")).toBeFocused();
  await expect(homeItem(page, "playout:playout-4")).toContainText(
    "1TV · 2026.09.26 · 23:30 — 익일 00:30",
  );
  await expect(page.locator(".broadcast-card")).toHaveCount(4);
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/dashboard-work-playout.png",
    fullPage: true,
  });
  await person(page, "한유진");
  await homeItem(page, "programs:programs-0").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "뉴스투데이",
  );
  await page
    .getByRole("navigation", { name: "프로그램 상세 메뉴" })
    .getByRole("link", { name: /큐시트/ })
    .click();
  await back(page);
  await expect(homeItem(page, "programs:programs-0")).toBeFocused();
  await person(page, "정민준");
  await homeItem(page, "devices:devices-1").click();
  await expect(page.getByRole("dialog")).toContainText("장비");
  await page.keyboard.press("Escape");
  await back(page);
  await expect(homeItem(page, "devices:devices-1")).toBeFocused();
  await homeItem(page, "communication:communication-3").click();
  await expect(page.getByRole("dialog")).toContainText(
    "폰트 이용 정보 확인 예정",
  );
  await page.keyboard.press("Escape");
  await back(page);
  await expect(homeItem(page, "communication:communication-3")).toBeFocused();
  await expect(
    homeItem(page, "communication:communication-3").locator(".unread-dot"),
  ).toHaveCount(0);
});

test("일정순 제한과 큐시트 중복 제거는 서로 다른 송출 프로젝트를 합치지 않는다", () => {
  const operator =
    people.find((person) => person.id === "operator") ?? people[0];
  const data: ProgramData = {
    programs: [],
    graphics: [],
    grids: [],
    htmlGraphics: [],
    themes: [],
    cues: [],
    projects: [],
  };
  data.projects = Array.from({ length: 8 }, (_, i) => ({
    id: `project-${i}`,
    title: `프로젝트 ${i}`,
    program: "예시",
    owner: operator.name,
    date: "방금",
    detail: "",
    variant: 0,
    outlet: i % 2 ? "1TV" : "2TV",
    broadcastDate: i === 7 ? "" : "2026-09-26",
    time: i === 7 ? "미정" : `${String(10 + i).padStart(2, "0")}:00 — 18:00`,
    resolution: "1920 × 1080",
    status: "준비 중",
    programId: "program",
    previewEntryId: null,
    source: {
      cueId: "same-cue",
      cueTitle: "같은 큐시트",
      theme: null,
      entries: [],
    },
  }));
  const result = dashboardItems(data, operator, "news");
  expect(result.total).toBe(8);
  expect(result.work.map((entry) => entry.item.id)).toEqual(
    Array.from({ length: 6 }, (_, i) => `project-${i}`),
  );
  expect(result.schedule.map((entry) => entry.item.id)).toEqual(["project-6"]);
  expect(
    new Set([...result.work, ...result.schedule].map((entry) => entry.key))
      .size,
  ).toBe(7);
});

test("내 작업 유형 필터는 다크 화면·그래픽 상세 왕복에서 유지하고 사용자를 구분한다", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "webcg-mockup-v1",
      JSON.stringify({
        person: "designer",
        workspace: "news",
        themes: { designer: "dark" },
        menus: {},
        sidebarHidden: {},
      }),
    );
  });
  await page.goto("/dashboard/");
  await expect(page.locator("html")).toHaveClass(/dark/);
  const graphicFilter = work(page).getByRole("button", { name: /그래픽.*1/ });
  await graphicFilter.focus();
  await page.keyboard.press("Enter");
  await expect(graphicFilter).toHaveAttribute("aria-pressed", "true");
  await expect(work(page).locator(".home-work-row")).toHaveCount(1);
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.screenshot({
      path: `../../.local/v2/dashboard-structured/reference-dark-${width}.png`,
      fullPage: true,
    });
  }
  await homeItem(page, "graphics:graphics-1").click();
  await back(page);
  await expect(homeItem(page, "graphics:graphics-1")).toBeFocused();
  await expect(
    work(page).getByRole("button", { name: /그래픽.*1/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await person(page, "김하늘");
  await expect(
    work(page).getByRole("button", { name: /전체/ }),
  ).toHaveAttribute("aria-pressed", "true");
});
