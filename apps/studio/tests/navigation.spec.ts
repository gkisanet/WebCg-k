import { expect, type Page, test } from "@playwright/test";
import { allowed, pages, people, roleHomes } from "../src/model";
import { openMenuPage } from "./workspace-navigation";

async function switchPerson(page: Page, name: string) {
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}
async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
}

test("역할별 홈·허용 메뉴·직접 URL, 전체 경로와 404", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  const apiRequests: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    const url = new URL(r.url());
    const localAiSettings =
      url.pathname === "/api/ai-admin/state" &&
      url.origin === new URL(page.url()).origin &&
      r.method() === "GET" &&
      ["admin", "engineer"].includes(r.headers()["x-webcg-person"] ?? "");
    const localCueConfiguration =
      url.pathname === "/api/ai/cuesheet/config" &&
      url.origin === "http://127.0.0.1:5280" &&
      url.origin === new URL(page.url()).origin &&
      r.method() === "GET" &&
      r.headers()["x-webcg-html-ai"] === "1" &&
      ["producer", "reviewer", "hybrid", "admin"].includes(
        r.headers()["x-webcg-person"] ?? "",
      );
    if (localAiSettings || localCueConfiguration) return;
    if (/\/api\/|\/v1\//.test(r.url())) apiRequests.push(r.url());
  });
  await page.goto("/");
  for (const person of people) {
    await switchPerson(page, person.name);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      roleHomes[person.roles[0] ?? "production"].title,
    );
    await page.screenshot({
      path: `../../.local/v2/navigation-preview/role-${person.id}.png`,
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await noOverflow(page);
    await page.setViewportSize({ width: 1440, height: 1000 });
    const links = await page
      .locator('nav[aria-label="업무 메뉴"] a')
      .evaluateAll((links) => links.map((a) => a.getAttribute("href")));
    for (const href of links)
      expect(pages.some((p) => p.path === href && allowed(p, person))).toBe(
        true,
      );
    await page.goto("/pages/");
    const directory = page.locator(".directory-card > a");
    await expect(directory).toHaveCount(
      pages.filter((p) => allowed(p, person) && p.id !== "all-pages").length,
    );
    if (person.id !== "admin") {
      await page.goto("/settings/members/");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "접근할 수 없는 페이지입니다",
      );
      await expect(page.getByText("한유진", { exact: true })).toHaveCount(0);
    }
  }
  await switchPerson(page, "한유진");
  for (const destination of pages) {
    await page.goto(destination.path);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      destination.id === "dashboard"
        ? roleHomes.admin.title
        : destination.title,
    );
    await noOverflow(page);
  }
  await page.goto("/cuesheets/example/edit/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "페이지를 찾을 수 없습니다",
  );
  expect(errors).toEqual([]);
  expect(apiRequests).toEqual([]);
});

test("PD·기자 홈·내용 작성 메뉴·송출 프로젝트 열람", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/dashboard/");
  await switchPerson(page, "박서윤");
  await expect(
    page.getByRole("button", { name: "예시 사용자 전환" }),
  ).toContainText("PD·기자");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "방송의 순서와 내용을 준비해요.",
  );
  await expect(page.getByRole("heading", { name: "내 작업" })).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "내 작업" })
      .getByText("준비 완료", { exact: true }),
  ).toBeVisible();
  const nav = page.getByRole("navigation", { name: "업무 메뉴" });
  for (const name of ["프로그램", "큐시트", "송출 프로젝트", "보도정보"]) {
    await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
  }
  await expect(
    nav.getByRole("link", { name: "검토함", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/editorial-home.png",
    fullPage: true,
  });
  await page.locator('[data-home-key="cuesheets:cuesheets-1"]').click();
  await expect(page.locator("#cue-detail")).toContainText(
    "09.26 저녁 종합뉴스",
  );
  await nav.getByRole("link", { name: "큐시트", exact: true }).click();
  await page.getByRole("button", { name: "새 큐시트", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await nav.getByRole("link", { name: "프로그램", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "새 프로그램", exact: true }),
  ).toHaveCount(0);
  await nav.getByRole("link", { name: "송출 프로젝트", exact: true }).click();
  await expect(page.locator("tbody tr")).toHaveCount(6);
  await page
    .getByRole("button", { name: "뉴스투데이 · 본방송", exact: true })
    .click();
  await expect(page.locator("#playout-detail .usage-preview")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto("/settings/devices/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "접근할 수 없는 페이지입니다",
  );
  expect(errors).toEqual([]);
});

test("알림 읽음 수가 메뉴·홈에 반영되고 다른 사용자와 분리됨", async ({
  page,
}) => {
  await page.goto("/communication/?tab=news");
  await expect(page.locator(".nav-count")).toHaveText("3");
  await page
    .getByRole("button", { name: /^뉴스 디자인 업데이트 안내/ })
    .click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".nav-count")).toHaveText("2");
  await page
    .getByRole("button", { name: "폰트 이용 정보 확인 예정", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".nav-count")).toHaveText("1");
  await page.getByRole("button", { name: "모두 읽음", exact: true }).click();
  await expect(page.locator(".nav-count")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "모두 읽음", exact: true }),
  ).toBeDisabled();
  await page
    .locator(".sidebar")
    .getByRole("link", { name: "대시보드", exact: true })
    .click();
  await expect(page.locator(".notice-panel .unread-dot")).toHaveCount(0);
  await switchPerson(page, "이지안");
  await expect(page.locator(".nav-count")).toHaveText("2");
});

test("메뉴 개인화·계정/공간 격리·새로고침·복원", async ({ page }) => {
  await page.goto("/preferences/");
  await page
    .getByRole("button", { name: "프로그램 아래로", exact: true })
    .click();
  const navigationNames = await page
    .locator(".sidebar nav a")
    .allTextContents();
  expect(navigationNames.indexOf("큐시트")).toBeLessThan(
    navigationNames.indexOf("프로그램"),
  );
  await page
    .getByRole("button", { name: "큐시트 숨기기", exact: true })
    .click();
  await expect(
    page.locator(".sidebar").getByRole("link", { name: "큐시트", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "그래픽 원본 즐겨찾기", exact: true })
    .click();
  await expect(
    page
      .locator(".sidebar")
      .getByRole("link", { name: "그래픽 원본", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "어둡게", exact: true }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveClass("dark");
  await expect(
    page.locator(".sidebar").getByRole("link", { name: "큐시트", exact: true }),
  ).toHaveCount(0);
  await switchPerson(page, "이지안");
  await expect(page.locator("html")).not.toHaveClass("dark");
  await switchPerson(page, "김하늘");
  await expect(page.locator("html")).toHaveClass("dark");
  await page
    .getByRole("button", { name: "작업공간 선택", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "문화 제작팀" }).click();
  await expect(
    page.locator(".sidebar").getByRole("link", { name: "큐시트", exact: true }),
  ).toBeVisible();
  await page.goto("/preferences/");
  await page.getByRole("button", { name: "기본값 복원" }).click();
  await expect(page.locator("html")).not.toHaveClass("dark");
});

test("큐시트 목록 전용·필터·상세·뒤로 복귀, 0/1/32건과 긴 제목, 입력 보존", async ({
  page,
}) => {
  await page.goto("/cuesheets/");
  await page.getByRole("textbox", { name: "큐시트 검색" }).fill("09.26 토요일");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: /^(카드 보기|썸네일 보기|목록 보기)$/ }),
  ).toHaveCount(0);
  await expect(page.locator(".resource-card")).toHaveCount(0);
  await page
    .getByRole("button", { name: "09.26 토요일 본방송", exact: true })
    .click();
  await expect(
    page.getByRole("complementary", { name: "큐시트 상세 패널" }),
  ).toContainText("적용 디자인 테마");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "09.26 토요일 본방송", exact: true }),
  ).toBeFocused();
  await page
    .locator(".sidebar")
    .getByRole("link", { name: "프로그램", exact: true })
    .click();
  await page.goBack();
  await expect(page.getByRole("textbox", { name: "큐시트 검색" })).toHaveValue(
    "09.26 토요일",
  );
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await page.getByRole("textbox", { name: "큐시트 검색" }).fill("없는검색어");
  await expect(
    page.getByRole("heading", { name: "검색 결과가 없습니다" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "새 큐시트", exact: true }).click();
  await page
    .getByLabel("이름", { exact: true })
    .fill("아직 추가하지 않은 이름");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "새 큐시트", exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "새 큐시트", exact: true }).click();
  await expect(page.getByLabel("이름", { exact: true })).toHaveValue(
    "아직 추가하지 않은 이름",
  );
  await page.getByRole("button", { name: "목록에 추가" }).click();
  for (let i = 0; i < 26; i++) {
    await page.getByRole("button", { name: "새 큐시트", exact: true }).click();
    await page
      .getByLabel("이름", { exact: true })
      .fill(
        i === 0 ? "아주긴제목_한글_English123_".repeat(6) : `검토용 회차 ${i}`,
      );
    await page.getByRole("button", { name: "목록에 추가" }).click();
  }
  await expect(page.locator("tbody tr")).toHaveCount(10);
  await expect(page.getByLabel("현재 페이지", { exact: true })).toHaveText(
    "1 / 4",
  );
  await page
    .getByRole("button", { name: "마지막 페이지", exact: true })
    .click();
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await expect(
    page.getByRole("button", { name: "다음 페이지", exact: true }),
  ).toBeDisabled();
  await page.getByLabel("페이지당 항목 수").selectOption("50");
  await expect(page.locator("tbody tr")).toHaveCount(32);
  await expect(page.locator(".resource-card")).toHaveCount(0);
  await noOverflow(page);
  await page
    .getByRole("button", { name: "작업공간 선택", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "새 작업공간" }).click();
  await expect(
    page.getByRole("heading", { name: "아직 등록된 항목이 없습니다" }),
  ).toBeVisible();
});

test("사이드바 완전 숨김·사용자별 유지·모바일 메뉴·복원", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/dashboard/");
  const sidebar = page.getByRole("complementary", { name: "사이드바" });
  const hide = page.getByRole("button", { name: "사이드바 접기" });
  const show = page.getByRole("button", { name: "사이드바 펼치기" });
  await expect(sidebar).toBeVisible();
  await expect(hide).toHaveText("");
  const edge = await hide.boundingBox();
  const side = await sidebar.boundingBox();
  expect(edge && side && edge.x + edge.width / 2).toBe(
    side && side.x + side.width,
  );
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/sidebar-edge-open.png",
    fullPage: true,
  });
  await hide.focus();
  await page.keyboard.press("Enter");
  await expect(sidebar).toBeHidden();
  await expect(show).toBeFocused();
  await expect(show).toHaveText("");
  expect((await show.boundingBox())?.x).toBe(0);
  await expect(show).toHaveAttribute("aria-expanded", "false");
  expect((await page.locator(".app-column").boundingBox())?.x).toBe(0);
  await noOverflow(page);
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/sidebar-hidden.png",
    fullPage: true,
  });
  await openMenuPage(page, "큐시트");
  await expect(page).toHaveURL(/\/cuesheets\/$/);
  await expect(sidebar).toBeHidden();
  await page.reload();
  await expect(show).toBeVisible();
  await expect(sidebar).toBeHidden();
  await switchPerson(page, "이지안");
  await expect(sidebar).toBeVisible();
  await switchPerson(page, "김하늘");
  await expect(sidebar).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(show).toBeHidden();
  const mobileMenu = page.getByRole("button", { name: "메뉴 열기" });
  await mobileMenu.click();
  await expect(page.getByRole("dialog").getByRole("navigation")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(mobileMenu).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(sidebar).toBeHidden();
  await show.focus();
  await page.keyboard.press("Space");
  await expect(sidebar).toBeVisible();
  await expect(hide).toHaveAttribute("aria-expanded", "true");
  await expect(hide).toBeFocused();
  await page.reload();
  await expect(sidebar).toBeVisible();
  await hide.click();
  await page.goto("/preferences/");
  await page.getByRole("button", { name: "기본값 복원" }).click();
  await expect(sidebar).toBeVisible();
  expect(errors).toEqual([]);
});

test("화면 폭·모바일 메뉴·포커스·밝기·전체 메뉴 이동", async ({ page }) => {
  await page.goto("/dashboard/");
  for (const [width, height] of [
    [1920, 1080],
    [1440, 900],
    [1280, 720],
    [960, 640],
    [820, 1000],
    [390, 844],
  ]) {
    await page.setViewportSize({ width: width ?? 1440, height: height ?? 900 });
    await noOverflow(page);
    await page.screenshot({
      path: `../../.local/v2/navigation-preview/dashboard-${width}.png`,
      fullPage: true,
    });
  }
  const menu = page.getByRole("button", { name: "메뉴 열기" });
  await menu.click();
  const drawer = page.getByRole("dialog");
  await expect(
    drawer.getByRole("navigation", { name: "업무 메뉴" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await menu.click();
  await drawer.getByRole("link", { name: "큐시트", exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await noOverflow(page);
  await page.getByRole("button", { name: "새 큐시트", exact: true }).click();
  await noOverflow(page);
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/mobile-dialog.png",
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await openMenuPage(page, "폰트");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("폰트");
  await page.setViewportSize({ width: 1440, height: 900 });
  await switchPerson(page, "이지안");
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/designer.png",
    fullPage: true,
  });
  await page.goto("/graphics/");
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/graphics.png",
    fullPage: true,
  });
  await page.goto("/preferences/");
  await page.getByRole("button", { name: "어둡게" }).click();
  await page.goto("/dashboard/");
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/dark.png",
    fullPage: true,
  });
});
