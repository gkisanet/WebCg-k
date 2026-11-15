import { expect, type Page, test } from "@playwright/test";
import { openMenuPage } from "./workspace-navigation";

async function person(page: Page, name: string) {
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}
async function cues(page: Page) {
  await openMenuPage(page, "큐시트");
}
const panel = (page: Page) => page.locator("#cue-detail");
const row = (page: Page, index: number) =>
  page.locator(`button[data-resource-id="cuesheets-${index}"]`);

const cueRow = (page: Page, index: number) =>
  page.locator("tbody tr").filter({ has: row(page, index) });

test("큐시트 상세·섹션 작업 화면 입력 보존·역할 공유·관련 소통 왕복", async ({
  page,
}) => {
  const errors: string[] = [];
  const api: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (/\/api\/|\/v1\//.test(r.url())) api.push(r.url());
  });
  await page.goto("/cuesheets/");
  await person(page, "박서윤");
  await cues(page);
  await page.getByRole("textbox", { name: "큐시트 검색" }).fill("09.26 저녁");
  await row(page, 1).click();
  await expect(page.getByRole("columnheader")).toHaveText([
    "회차",
    "프로그램",
    "담당자",
    "그래픽 준비",
    "방송 일시",
    "내용",
    "디자인",
    "송출",
    "상세",
  ]);
  await expect(cueRow(page, 1).locator('[data-column="program"]')).toHaveText(
    "이브닝 뉴스",
  );
  await expect(cueRow(page, 1).locator('[data-column="owner"]')).toHaveText(
    "박서윤",
  );
  await expect(cueRow(page, 1).locator('[data-column="content"]')).toHaveText(
    "준비 완료",
  );
  await expect(cueRow(page, 1).locator('[data-column="design"]')).toHaveText(
    "작업 중",
  );
  await expect(cueRow(page, 1).locator('[data-column="playout"]')).toHaveText(
    "준비 전",
  );
  await expect(
    cueRow(page, 1).locator('[data-column="airDate"]'),
  ).toContainText("2026.09.26");
  await expect(row(page, 1)).not.toContainText("박서윤");
  await expect(panel(page).getByRole("term")).toHaveCount(0);
  await expect(
    panel(page).getByRole("region", { name: "준비 상태" }),
  ).toHaveCount(0);
  await expect(panel(page)).not.toContainText("2026.09.26 · 18:00");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    panel(page).getByRole("button", { name: "디자인 요청", exact: true }),
  ).toHaveCount(0);
  await panel(page).getByRole("link", { name: "큐시트 작업하기" }).click();
  const message =
    "인터뷰 자막의 긴 이름을 두 줄 안에 배치해 주세요.\n이름과 직함의 크기를 구분해 주세요.";
  await page.getByLabel("필요한 작업", { exact: true }).fill(message);
  await page.getByRole("link", { name: "큐시트 목록으로 돌아가기" }).click();
  await expect(page.getByRole("textbox", { name: "큐시트 검색" })).toHaveValue(
    "09.26 저녁",
  );
  await expect(cueRow(page, 1).locator('[data-column="design"]')).toHaveText(
    "작업 중",
  );
  await panel(page).getByRole("link", { name: "큐시트 작업하기" }).click();
  await expect(page.getByLabel("필요한 작업", { exact: true })).toHaveValue(
    message,
  );
  await page.getByRole("button", { name: "내용 저장", exact: true }).click();
  await page
    .getByRole("button", { name: "디자인 요청 보내기", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "디자인 요청", exact: true })
    .getByRole("button", { name: "요청 보내기", exact: true })
    .click();
  await page.getByRole("link", { name: "큐시트 목록으로 돌아가기" }).click();
  await expect(cueRow(page, 1).locator('[data-column="design"]')).toHaveText(
    "요청됨",
  );
  await expect(
    panel(page).getByRole("link", { name: /관련 소통/ }),
  ).toContainText("1");
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/cue-detail-editorial.png",
    fullPage: true,
  });
  await person(page, "이지안");
  await cues(page);
  await row(page, 1).click();
  await expect(
    panel(page).getByRole("button", { name: "디자인 요청", exact: true }),
  ).toHaveCount(0);
  const designerProjects = panel(page).getByRole("button", {
    name: /송출 프로젝트 확인/,
  });
  await expect(designerProjects).toBeVisible();
  await designerProjects.click();
  const linkedProjects = page.getByRole("dialog", {
    name: "연결된 송출 프로젝트",
  });
  await expect(linkedProjects).toContainText(
    "이 회차에 연결된 송출 프로젝트가 없습니다",
  );
  await expect(linkedProjects.getByRole("link")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(designerProjects).toBeFocused();
  await expect(
    panel(page).getByRole("button", { name: "테마 변경" }),
  ).toHaveCount(0);
  await panel(page)
    .getByRole("link", { name: /관련 소통/ })
    .click();
  await page.locator("button[data-resource-id]").first().click();
  await expect(
    page.getByRole("dialog", { name: "디자인 요청", exact: true }),
  ).toContainText(message);
  await expect(
    page.getByRole("dialog", { name: "디자인 요청", exact: true }),
  ).toContainText("박서윤");
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "큐시트로 돌아가기" }).click();
  await panel(page)
    .getByRole("button", { name: /연결 그래픽 열기/ })
    .click();
  const graphics = page.getByRole("dialog", {
    name: "연결 그래픽",
    exact: true,
  });
  await expect(graphics.getByRole("link")).toHaveCount(2);
  await graphics.getByRole("link").first().click();
  await expect(page.getByLabel("미리볼 그래픽 게시본")).toHaveValue("1");
  await page.getByRole("link", { name: "큐시트 목록으로 돌아가기" }).click();
  await expect(
    panel(page).getByRole("heading", { name: "09.26 저녁 종합뉴스" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "작업공간 선택", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "문화 제작팀" }).click();
  await cues(page);
  await row(page, 1).click();
  await expect(
    panel(page).getByRole("link", { name: /관련 소통/ }),
  ).toContainText("0");
  expect(errors).toEqual([]);
  expect(api).toEqual([]);
});

test("송출 역할의 회차별 프로젝트·다중 연결·미연결 및 직접 URL", async ({
  page,
}) => {
  await page.goto("/dashboard/");
  await person(page, "최도현");
  await cues(page);
  await row(page, 0).click();
  await expect(
    panel(page).getByRole("button", { name: "테마 변경" }),
  ).toHaveCount(0);
  await expect(
    panel(page).getByRole("button", { name: /디자인 요청|연결 그래픽 열기/ }),
  ).toHaveCount(0);
  await panel(page)
    .getByRole("button", { name: /송출 프로젝트 확인/ })
    .click();
  const projects = page.getByRole("dialog", { name: "연결된 송출 프로젝트" });
  await expect(projects.getByRole("link")).toHaveCount(2);
  await expect(projects).toContainText("뉴스투데이 · 온라인 방송");
  await projects
    .getByRole("link", { name: "뉴스투데이 · 온라인 방송 확인" })
    .click();
  await expect(page).toHaveURL(/project=playout-3/);
  await expect(page.locator("#playout-detail")).toContainText(
    "뉴스투데이 · 온라인 방송",
  );
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "큐시트로 돌아가기" }).click();
  await expect(row(page, 0)).toHaveAttribute("aria-pressed", "true");
  await row(page, 1).click();
  await panel(page)
    .getByRole("button", { name: /송출 프로젝트 확인/ })
    .click();
  await expect(projects).toContainText(
    "이 회차에 연결된 송출 프로젝트가 없습니다",
  );
  await expect(projects.getByRole("link")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(
    panel(page).getByRole("button", { name: /송출 프로젝트 확인/ }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(row(page, 1)).toBeFocused();
  await page.goto("/cuesheets/?item=missing");
  await expect(
    page.getByRole("status").filter({ hasText: "큐시트를 찾을 수 없습니다" }),
  ).toBeVisible();
  await page.goto("/communication/?resourcePage=cuesheets&resource=missing");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "페이지를 찾을 수 없습니다",
  );
  await person(page, "정민준");
  await page.goto(
    "/communication/?resourcePage=cuesheets&resource=cuesheets-0",
  );
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "접근할 수 없는 페이지",
  );
});

test("큐시트 반응형·중첩 모달·테마 변경·빈 회차·목록 선택 유지", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/cuesheets/?item=cuesheets-1");
  for (const width of [1920, 1440, 1280, 960, 820, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(panel(page)).toBeVisible();
    const bounds = await panel(page).boundingBox();
    expect(bounds?.x).toBeGreaterThanOrEqual(0);
    expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(
      width + 1,
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
  }
  await panel(page).getByRole("button", { name: "테마 변경" }).click();
  const theme = page.getByRole("dialog", { name: "큐시트 디자인 테마 변경" });
  await theme
    .getByLabel("적용할 디자인 테마")
    .selectOption({ label: "창사 기념 · v1" });
  await theme.getByRole("button", { name: "이 큐시트에 적용" }).click();
  await expect(panel(page).getByTestId("cue-theme")).toHaveText(
    "창사 기념 · v1",
  );
  await expect(
    panel(page).getByRole("link", { name: "큐시트 작업하기" }),
  ).toBeVisible();
  await panel(page).evaluate((node) => {
    node.scrollTop = 0;
  });
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/cue-detail-mobile.png",
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(row(page, 1)).toBeFocused();
  const tableScroller = page.locator(
    '.collection-data-table [data-slot="table-container"]',
  );
  const nameX = (await row(page, 1).boundingBox())?.x ?? -1;
  await tableScroller.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  await expect
    .poll(() => tableScroller.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
  expect((await row(page, 1).boundingBox())?.x).toBeCloseTo(nameX, 0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await expect(
    page.getByRole("columnheader", { name: "송출", exact: true }),
  ).toBeInViewport();
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/cue-table-mobile-scroll.png",
    fullPage: true,
  });
  await tableScroller.evaluate((element) => {
    element.scrollLeft = 0;
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await row(page, 1).click();
  await expect(
    page.getByRole("button", { name: /^(카드 보기|썸네일 보기|목록 보기)$/ }),
  ).toHaveCount(0);
  await expect(page.locator(".resource-card")).toHaveCount(0);
  await page.getByRole("button", { name: "회차 정렬", exact: true }).click();
  await expect(row(page, 1)).toHaveAttribute("aria-pressed", "true");
  await panel(page).getByRole("button", { name: "큐시트 상세 닫기" }).click();
  await page
    .getByRole("button", { name: "작업공간 선택", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "새 작업공간" }).click();
  await cues(page);
  await expect(
    page.getByRole("heading", { name: "아직 등록된 항목이 없습니다" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "새 큐시트", exact: true }).click();
  await page.getByLabel("이름", { exact: true }).fill("편성 미정 회차");
  await page.getByRole("button", { name: "목록에 추가" }).click();
  await page
    .getByRole("button", { name: "편성 미정 회차", exact: true })
    .click();
  await expect(page.locator('tbody [data-column="airDate"]')).toHaveText(
    "미정",
  );
  await expect(panel(page)).toContainText("테마 미지정");
  await expect(panel(page)).toContainText("연결된 그래픽 게시본이 없습니다");
  await panel(page)
    .getByRole("button", { name: /연결 그래픽 열기/ })
    .click();
  await expect(page.getByRole("dialog")).toContainText(
    "아직 연결된 그래픽이 없습니다",
  );
  expect(errors).toEqual([]);
});
