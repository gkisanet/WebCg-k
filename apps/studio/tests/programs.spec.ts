import { expect, type Page, test } from "@playwright/test";
import {
  applyTheme,
  type ProgramData,
} from "../src/features/program/program-data";

async function person(page: Page, name: string) {
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}
async function program(page: Page) {
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name: "프로그램", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: /^(카드 보기|썸네일 보기|목록 보기)$/ }),
  ).toHaveCount(0);
  await expect(page.locator(".resource-card")).toHaveCount(0);
  await expect(page.getByRole("columnheader")).toHaveText([
    "프로그램",
    "담당자",
    "상태",
    "기본 디자인 테마",
    "최근 변경",
    "상세",
  ]);
  await expect(
    page
      .getByRole("button", { name: "뉴스투데이", exact: true })
      .locator("strong"),
  ).toHaveText("뉴스투데이");
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/program-table-columns.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "뉴스투데이", exact: true }).click();
}
async function tab(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "프로그램 상세 메뉴" })
    .getByRole("link", { name: new RegExp(name) })
    .click();
}

test("디자인 테마 생성 → 그래픽 매핑·게시 → 기본 테마·큐시트 일괄 전환", async ({
  page,
}) => {
  const errors: string[] = [];
  const requests: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (/\/api\//.test(r.url())) requests.push(r.url());
  });
  await page.goto("/dashboard/");
  await expect(page.locator(".broadcast-card")).toHaveCount(4);
  const broadcast = await page.locator(".broadcast-card").allTextContents();
  await person(page, "이지안");
  await program(page);
  await expect(page.getByRole("region", { name: "테마 구성" })).toBeVisible();
  await page.getByRole("button", { name: "새 테마", exact: true }).click();
  await page.getByLabel("새 테마 이름").fill("가을 개편");
  await page.getByRole("button", { name: "테마 추가" }).click();
  await expect(
    page.getByRole("button", { name: "테마 게시", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("combobox", { name: "보조 화면 그래픽", exact: true })
    .selectOption("graphics-3");
  await page
    .locator(".theme-binding")
    .filter({ hasText: "주요 화면" })
    .getByRole("link", { name: /그래픽 만들기$/ })
    .click();
  await expect(page.getByLabel("디자인 테마 (선택)")).not.toHaveValue("");
  await page.getByLabel("그래픽 이름").fill("가을 헤드라인");
  await page
    .getByRole("dialog", { name: "새 그래픽", exact: true })
    .getByRole("button", { name: "취소", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .locator(".theme-binding")
    .filter({ hasText: "주요 화면" })
    .getByRole("link", { name: /그래픽 만들기$/ })
    .click();
  await expect(page.getByLabel("그래픽 이름")).toHaveValue("가을 헤드라인");
  await page
    .getByRole("button", { name: "그래픽 만들기", exact: true })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "가을 헤드라인",
  );
  const graphicUrl = page.url();
  await expect(page.locator(".graphic-theme-links")).toContainText("게시 대기");
  await page.getByRole("button", { name: "시작 구성", exact: true }).click();
  await page.getByRole("button", { name: "구성 적용", exact: true }).click();
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await page.getByRole("button", { name: "게시", exact: true }).click();
  await page
    .getByRole("button", { name: "게시본 만들기", exact: true })
    .click();
  await expect(page.locator(".graphic-theme-links")).toContainText("r1");
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/program-graphic-mapping.png",
    fullPage: true,
  });
  await page.getByRole("link", { name: "프로그램의 테마 관리" }).click();
  await expect(
    page
      .getByRole("combobox", { name: "테마", exact: true })
      .locator("option:checked"),
  ).toHaveText("가을 개편");
  await page.getByRole("button", { name: "테마 게시", exact: true }).click();
  await expect(page.getByTestId("default-theme")).toHaveText("2026 기본 · v1");
  await page.getByRole("button", { name: "기본 테마로 지정 v1" }).click();
  await expect(page.getByTestId("default-theme")).toHaveText("가을 개편 · v1");
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/program-design-themes.png",
    fullPage: true,
  });
  // Draft edits are isolated from the published theme and the program default.
  await page.getByLabel("보조 화면 게시본").selectOption("1");
  await page.getByRole("button", { name: "테마 게시", exact: true }).click();
  await expect(page.getByTestId("default-theme")).toHaveText("가을 개편 · v1");
  await person(page, "박서윤");
  await program(page);
  const firstCue = page.locator(".program-cue").first();
  await expect(firstCue.getByTestId("cue-theme")).toHaveText("2026 기본 · v1");
  await firstCue.getByRole("button", { name: "테마 변경" }).click();
  const dialog = page.getByRole("dialog", { name: "큐시트 디자인 테마 변경" });
  const original = await dialog
    .getByTestId("cue-entry")
    .evaluateAll((entries) =>
      entries.map((entry) => ({
        id: entry.getAttribute("data-entry-id"),
        headline: entry.querySelector("strong")?.textContent,
        image: entry.querySelector(":scope > span")?.textContent,
      })),
    );
  await dialog
    .getByLabel("적용할 디자인 테마")
    .selectOption({ label: "가을 개편 · v1" });
  await expect(dialog).toContainText("오프닝 · 프로그램 타이틀 · r2");
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/cue-theme-change.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  const mobileBounds = await dialog.boundingBox();

  expect(mobileBounds?.x).toBeGreaterThanOrEqual(0);
  expect(mobileBounds?.y).toBeGreaterThanOrEqual(0);
  expect(mobileBounds?.height).toBeLessThanOrEqual(804);
  expect(
    (mobileBounds?.x ?? 0) + (mobileBounds?.width ?? 0),
  ).toBeLessThanOrEqual(390);
  await expect(
    dialog.getByRole("button", { name: "이 큐시트에 적용" }),
  ).toBeInViewport();
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/cue-theme-mobile.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await dialog.getByRole("button", { name: "이 큐시트에 적용" }).click();
  await expect(firstCue.getByTestId("cue-theme")).toHaveText("가을 개편 · v1");
  await expect(
    page.locator(".program-cue").nth(1).getByTestId("cue-theme"),
  ).toHaveText("2026 기본 · v1");
  await firstCue.getByRole("button", { name: "테마 변경" }).click();
  expect(
    await dialog.getByTestId("cue-entry").evaluateAll((entries) =>
      entries.map((entry) => ({
        id: entry.getAttribute("data-entry-id"),
        headline: entry.querySelector("strong")?.textContent,
        image: entry.querySelector(":scope > span")?.textContent,
      })),
    ),
  ).toEqual(original);
  await page.keyboard.press("Escape");
  await expect(
    firstCue.getByRole("button", { name: "테마 변경" }),
  ).toBeFocused();
  await page.getByRole("link", { name: "큐시트 목록", exact: true }).click();
  await expect(page.getByLabel("프로그램 필터")).toHaveValue("뉴스투데이");
  await page.getByRole("button", { name: "새 큐시트", exact: true }).click();
  await page.getByLabel("이름", { exact: true }).fill("새 테마 방송");
  await page.getByRole("button", { name: "목록에 추가" }).click();
  await page.getByRole("button", { name: "새 테마 방송", exact: true }).click();
  await expect(page.locator("#cue-detail").getByTestId("cue-theme")).toHaveText(
    "테마 미지정",
  );
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "뉴스투데이 프로그램으로" }).click();
  await tab(page, "디자인 테마");
  await expect(
    page.getByRole("combobox", { name: "주요 화면 그래픽", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "새 테마", exact: true }),
  ).toHaveCount(0);
  await person(page, "김하늘");
  expect(await page.locator(".broadcast-card").allTextContents()).toEqual(
    broadcast,
  );
  expect(graphicUrl).toContain("/edit/");
  expect(errors).toEqual([]);
  expect(requests).toEqual([]);
});

test("프로그램 상세의 역할·필터 왕복·모바일·직접 접근", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/programs/programs-0/");
  await expect(
    page.getByRole("heading", { name: "프로그램 현황" }),
  ).toBeVisible();
  await tab(page, "송출");
  await expect(page.locator(".program-playout-card")).toHaveCount(2);
  await page.locator(".program-playout-card").first().click();
  await expect(page.locator("#playout-detail")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("프로그램 필터")).toHaveValue("뉴스투데이");
  await page.getByRole("link", { name: "뉴스투데이 프로그램으로" }).click();
  await person(page, "이지안");
  await program(page);
  await page.getByRole("link", { name: "그래픽 원본 목록" }).click();
  await expect(page.locator(".resource-card")).toHaveCount(2);
  await page.locator('[data-resource-id="graphics-0"]').click();
  await page
    .locator(
      ".resource-card-wrapper:has(> .resource-card[aria-pressed=true]), tr[data-state=selected]",
    )
    .getByRole("link", { name: "그래픽 에디터 열기" })
    .click();
  await page
    .getByRole("button", { name: "프로그램·테마", exact: true })
    .click();
  await expect(
    page.getByRole("combobox", { name: "프로그램", exact: true }),
  ).toHaveValue("programs-0");
  await page.setViewportSize({ width: 820, height: 1024 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/graphic-mapping-tablet.png",
    fullPage: false,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole("link", { name: "프로그램의 테마 관리" }).click();
  for (const width of [1920, 1440, 1280, 960, 820, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
  }
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/program-theme-mobile.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await person(page, "최도현");
  await page.goto("/programs/programs-0/");
  await expect(
    page.getByRole("heading", { name: "송출 프로젝트", exact: true }),
  ).toBeVisible();
  await person(page, "정민준");
  await page.goto("/programs/programs-0/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "접근할 수 없는 페이지입니다",
  );
  await person(page, "이지안");
  await page.goto("/programs/missing/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "페이지를 찾을 수 없습니다",
  );
  await page.goto("/programs/programs-0/");
  await page.getByRole("button", { name: "작업공간 선택" }).click();
  await page.getByRole("menuitem", { name: /문화/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "오늘의 문화",
  );
  expect(errors).toEqual([]);
});

test("새 프로그램에 자유 용도·테마 생성, 빈 작업공간 격리", async ({
  page,
}) => {
  await page.goto("/dashboard/");
  await person(page, "이지안");
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name: "프로그램", exact: true })
    .click();
  await page.getByRole("button", { name: "새 프로그램" }).click();
  await page.getByLabel("이름", { exact: true }).fill("신규 예능 프로그램");
  await page.getByRole("button", { name: "목록에 추가" }).click();
  await page
    .getByRole("button", { name: "신규 예능 프로그램", exact: true })
    .click();
  await page.getByRole("button", { name: "새 테마", exact: true }).click();
  await page.getByLabel("새 테마 이름").fill("첫 시즌");
  await page.getByRole("button", { name: "테마 추가" }).click();
  await expect(
    page.getByRole("button", { name: "테마 게시", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "용도 추가", exact: true }).click();
  await page.getByLabel("새 그래픽 용도").fill("출연자 소개");
  await page
    .getByRole("dialog", { name: "그래픽 용도 추가" })
    .getByRole("button", { name: "추가", exact: true })
    .click();
  await expect(
    page.getByRole("combobox", { name: "출연자 소개 그래픽", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: /그래픽 만들기$/ }).click();
  await expect(
    page
      .getByRole("combobox", { name: "프로그램", exact: true })
      .locator("option:checked"),
  ).toHaveText("신규 예능 프로그램");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "작업공간 선택" }).click();
  await page.getByRole("menuitem", { name: /새 작업공간/ }).click();
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name: "그래픽 원본", exact: true })
    .click();
  await page.getByRole("button", { name: "새 그래픽", exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "프로그램", exact: true }),
  ).toHaveValue("");
  await expect(page.getByLabel("디자인 테마 (선택)")).toBeDisabled();
});

test("테마 전환은 누락·비호환 시 전체 차단하고 게시 참조만 교체한다", () => {
  const item = {
    title: "예시",
    program: "프로그램",
    status: "작성 중",
    owner: "작성자",
    date: "오늘",
    detail: "",
    variant: 0,
  };
  const data: ProgramData = {
    grids: [],
    htmlGraphics: [],
    projects: [],
    programs: [
      {
        ...item,
        id: "p",
        slots: [
          { id: "one", name: "첫 화면" },
          { id: "two", name: "두 번째" },
        ],
        defaultTheme: null,
      },
    ],
    graphics: [
      {
        ...item,
        id: "g",
        programId: "p",
        publications: [
          { revision: 1, variant: 0, fields: ["headline", "image"] },
          { revision: 2, variant: 1, fields: ["headline"] },
        ],
      },
    ],
    themes: [
      {
        id: "t",
        name: "새 테마",
        programId: "p",
        bindings: {},
        publications: [
          { revision: 1, bindings: { one: { graphicId: "g", revision: 1 } } },
        ],
      },
    ],
    cues: [
      {
        ...item,
        id: "c",
        programId: "p",
        workflow: {
          airDate: "미정",
          content: "작성 중",
          design: "대기",
          requests: [],
        },
        theme: null,
        entries: ["one", "two"].map((slotId) => ({
          id: slotId,
          slotId,
          ref: { graphicId: "old", revision: 1 },
          headline: "사용자 문구",
          image: "사용자 사진",
        })),
      },
    ],
  };
  const before = structuredClone(data.cues);
  expect(applyTheme(data, "c", { themeId: "t", revision: 1 })).toBe(false);
  expect(data.cues).toEqual(before);
  const bindings = data.themes[0]?.publications[0]?.bindings;
  if (!bindings) throw new Error("fixture missing");
  bindings.two = { graphicId: "g", revision: 2 };
  expect(applyTheme(data, "c", { themeId: "t", revision: 1 })).toBe(false);
  expect(data.cues).toEqual(before);
  bindings.two.revision = 1;
  expect(applyTheme(data, "c", { themeId: "t", revision: 1 })).toBe(true);
  expect(data.cues[0]?.entries.map(({ ref: _ref, ...entry }) => entry)).toEqual(
    before[0]?.entries.map(({ ref: _ref, ...entry }) => entry),
  );
  expect(
    data.cues[0]?.entries.every((entry) => entry.ref.graphicId === "g"),
  ).toBe(true);
});

test("간결한 테마 구성·행 미리보기·원본 아이콘·이력·추가 모달", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/dashboard/");
  await person(page, "이지안");
  await program(page);
  const composer = page.getByRole("region", { name: "테마 구성" });
  await expect(
    page.getByRole("heading", { name: "연결된 그래픽·묶음" }),
  ).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /게시 이력/ })).toHaveCount(0);
  await expect(page.getByLabel("새 테마 이름")).toHaveCount(0);
  await expect(page.getByLabel("새 그래픽 용도")).toHaveCount(0);
  await expect(
    composer.getByRole("button", { name: "주요 화면 미리보기" }),
  ).toBeVisible();
  await composer.getByRole("button", { name: "주요 화면 미리보기" }).click();
  await expect(
    page.getByRole("dialog", { name: "주요 화면 미리보기" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    composer.getByRole("button", { name: "주요 화면 미리보기" }),
  ).toBeFocused();
  await composer
    .getByRole("link", { name: "주요 화면 원본 에디터 열기" })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "헤드라인 · 두 줄 자막",
  );
  await page.getByRole("link", { name: "프로그램의 테마 관리" }).click();
  await page.getByRole("button", { name: "새 테마", exact: true }).click();
  await page.getByLabel("새 테마 이름").fill("다음 시즌");
  await page
    .locator('[data-slot="dialog-overlay"]')
    .click({ position: { x: 4, y: 4 } });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "새 테마", exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "새 테마", exact: true }).click();
  await expect(page.getByLabel("새 테마 이름")).toHaveValue("다음 시즌");
  await page.keyboard.press("Escape");
  await page.getByLabel("주요 화면 게시본").selectOption("2");
  await page.getByRole("button", { name: "테마 게시", exact: true }).click();
  await expect(page.getByTestId("default-theme")).toHaveText("2026 기본 · v1");
  await page.getByRole("button", { name: "게시 이력", exact: true }).click();
  const history = page.getByRole("dialog", { name: "2026 기본 게시 이력" });
  await expect(history).toContainText("2026 기본 · v1");
  await expect(history).toContainText("2026 기본 · v2");
  await history.getByRole("button", { name: "기본 테마로 지정 v2" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("default-theme")).toHaveText("2026 기본 · v2");
  await page.getByRole("button", { name: "게시 이력", exact: true }).click();
  await history.getByRole("button", { name: "기본 테마로 지정 v1" }).click();
  await page.keyboard.press("Escape");
  for (const width of [1920, 1440, 1280, 960, 820, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
    const box = await composer.boundingBox();
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    if (width >= 820)
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(950);
    if ([1440, 390].includes(width))
      await page.screenshot({
        path: `../../.local/v2/navigation-preview/themes-simplified-${width}.png`,
        fullPage: true,
      });
  }
  await page.getByRole("button", { name: "용도 추가", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "그래픽 용도 추가" }),
  ).toBeVisible();
  await page.getByLabel("새 그래픽 용도").fill("경기 결과");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "용도 추가", exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "용도 추가", exact: true }).click();
  await expect(page.getByLabel("새 그래픽 용도")).toHaveValue("경기 결과");
  await page.keyboard.press("Escape");
  expect(errors).toEqual([]);
});

test("용도 입력 규격 설정·자동 슬롯 칩·게시 Soft Guard 경고가 연동된다", async ({
  page,
}, info) => {
  await page.goto("/dashboard/");
  await person(page, "이지안");
  await program(page);
  await page.getByRole("button", { name: "용도 추가", exact: true }).click();
  const addSlot = page.getByRole("dialog", { name: "그래픽 용도 추가" });
  await addSlot.getByLabel("새 그래픽 용도").fill("경기 결과");
  await addSlot.getByRole("button", { name: "추가", exact: true }).click();
  const slotRow = page
    .locator(".theme-binding")
    .filter({ hasText: "경기 결과" });
  await slotRow.getByRole("button", { name: "규격 설정" }).click();
  const schemaDialog = page.getByRole("dialog", {
    name: "경기 결과 · 입력 규격",
  });
  await schemaDialog
    .getByRole("button", { name: "입력 항목 추가", exact: true })
    .click();
  await schemaDialog
    .getByLabel("입력 항목 1 이름", { exact: true })
    .fill("출연자");
  await schemaDialog.getByLabel("필수", { exact: true }).check();
  await schemaDialog
    .getByRole("button", { name: "규격 저장", exact: true })
    .click();
  await expect(schemaDialog).toHaveCount(0);
  await expect(slotRow).toContainText("규격 1");
  await slotRow
    .getByRole("link", { name: "경기 결과 그래픽 만들기", exact: true })
    .click();
  const createDialog = page.getByRole("dialog");
  await createDialog
    .getByLabel("그래픽 이름", { exact: true })
    .fill("경기 결과 자막");
  await createDialog
    .getByRole("button", { name: "그래픽 만들기", exact: true })
    .click();
  const slotSection = page.getByRole("region", {
    name: "용도 입력 슬롯",
    exact: true,
  });
  await expect(slotSection).toContainText("출연자");
  await page.screenshot({ path: info.outputPath("slot-chips-editor.png") });
  await page.getByRole("button", { name: "게시", exact: true }).click();
  const publishDialog = page.getByRole("dialog");
  await expect(publishDialog).toContainText(
    "연결되지 않은 입력 슬롯이 있습니다: 출연자",
  );
  await expect(
    publishDialog.getByRole("button", { name: "게시본 만들기", exact: true }),
  ).toBeEnabled();
  await page.keyboard.press("Escape");
  await slotSection.getByRole("button", { name: /출연자/ }).click();
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await page.getByRole("button", { name: "게시", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toContainText(
    "연결되지 않은 입력 슬롯이 있습니다",
  );
  await page.keyboard.press("Escape");
});
