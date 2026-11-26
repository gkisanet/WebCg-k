import { expect, type Page, test } from "@playwright/test";

async function availableWidth(page: Page, selector: string, inset = 0) {
  const column = await page.locator(".app-column").boundingBox();
  const content = await page.locator(selector).boundingBox();
  expect(column).not.toBeNull();
  expect(content).not.toBeNull();
  if (!column || !content) throw new Error("Missing layout");
  expect(Math.abs(content.x - column.x - inset)).toBeLessThanOrEqual(1);
  expect(
    Math.abs(content.width - (column.width - inset * 2)),
  ).toBeLessThanOrEqual(1);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
}

async function managementSpacing(page: Page) {
  const column = await page.locator(".app-column").boundingBox();
  const heading = await page.locator(".page-heading").boundingBox();
  const toolbar = await page.locator(".collection-toolbar").boundingBox();
  if (!column || !heading || !toolbar)
    throw new Error("Missing management layout");
  expect(toolbar.x - column.x).toBeGreaterThanOrEqual(16);
  expect(
    column.x + column.width - toolbar.x - toolbar.width,
  ).toBeGreaterThanOrEqual(16);
  expect(Math.abs(heading.x - toolbar.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(heading.width - toolbar.width)).toBeLessThanOrEqual(1);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
}

test("에디터는 얇은 여백으로 넓게 쓰고 송출 목록은 기존 바깥 여백을 유지한다", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /한유진/ }).click();
  for (const [path, panel, name] of [
    ["/cuesheets/cuesheets-1/", ".cue-work-panels", "cue"],
    ["/graphics/graphics-0/edit/", ".graphic-editor-layout", "graphic"],
    ["/grids/grids-0/edit/", ".grid-editor-layout", "grid"],
    ["/playout/", ".collection-toolbar", "playout"],
  ]) {
    if (!path || !panel) throw new Error("Missing route");
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(path);
    await expect(page.locator(panel)).toBeVisible();
    if (name === "playout")
      await page.getByRole("button", { name: "사이드바 접기" }).click();
    else {
      await expect(
        page.locator('.app-shell[data-layout="work"]'),
      ).toBeVisible();
      await expect(page.locator("#desktop-sidebar")).toHaveCount(0);
      await expect(page.locator(".app-footer")).toHaveCount(0);
    }
    const widths =
      name === "graphic"
        ? [2560, 1920, 1440, 1280, 1024, 820, 768]
        : [2560, 1920, 1440, 1280, 960, 820, 390];
    for (const width of widths) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      if (name === "playout") await managementSpacing(page);
      else {
        await availableWidth(page, ".main-content > .page");
        await availableWidth(
          page,
          panel,
          name === "graphic" ? 0 : width <= 680 ? 12 : 16,
        );
      }
      if ([2560, 1440, 820, 390].includes(width))
        await page.screenshot({
          path: `../../.local/v2/navigation-preview/work-inset-${name}-${width}.png`,
          fullPage: false,
        });
    }
  }
  expect(errors).toEqual([]);
});

test("겹침 메뉴는 편집 폭·입력을 유지하며 바깥 클릭/Escape와 모바일에서 포커스를 복원한다", async ({
  page,
}) => {
  await page.goto("/cuesheets/cuesheets-1/");
  const notes = page.getByLabel("전달사항", { exact: true });
  await notes.fill("메뉴를 열어도 유지되는 작성 중 내용");
  const area = page.locator(".cue-work-panels");
  const before = await area.boundingBox();
  const opener = page.getByRole("button", {
    name: "전체 메뉴 열기",
    exact: true,
  });
  await opener.click();
  const menu = page.getByRole("dialog", { name: "WebCG", exact: true });
  await expect(
    menu.getByRole("navigation", { name: "업무 메뉴" }),
  ).toBeVisible();
  expect(await area.boundingBox()).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await expect(notes).toHaveValue("메뉴를 열어도 유지되는 작성 중 내용");
  await opener.click();
  await page
    .locator('[data-slot="sheet-overlay"]')
    .click({ position: { x: 1000, y: 100 } });
  await expect(menu).toHaveCount(0);
  await expect(opener).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = page.getByRole("button", { name: "메뉴 열기", exact: true });
  await mobile.click();
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(mobile).toBeFocused();
  await page.getByRole("button", { name: "상세", exact: true }).click();
  await expect(notes).toHaveValue("메뉴를 열어도 유지되는 작성 중 내용");
});

test("관리·작업 레이아웃 왕복은 목록 필터·선택·사이드바 설정·큐시트 초안을 보존한다", async ({
  page,
}) => {
  await page.goto("/cuesheets/");
  await page.getByRole("textbox", { name: "큐시트 검색" }).fill("09.26 저녁");
  await page.locator('button[data-resource-id="cuesheets-1"]').click();
  await page.getByRole("link", { name: "큐시트 작업하기" }).click();
  await page
    .getByLabel("필요한 작업", { exact: true })
    .fill("레이아웃 이동 후에도 남는 초안");
  await page.getByRole("button", { name: "전체 메뉴 열기" }).click();
  await page
    .getByRole("dialog", { name: "WebCG", exact: true })
    .getByRole("link", { name: "큐시트", exact: true })
    .click();
  await expect(page.getByRole("textbox", { name: "큐시트 검색" })).toHaveValue(
    "09.26 저녁",
  );
  await expect(
    page.getByRole("complementary", { name: "사이드바", exact: true }),
  ).toBeVisible();
  await page.locator('button[data-resource-id="cuesheets-1"]').click();
  await page.getByRole("link", { name: "큐시트 작업하기" }).click();
  await expect(page.getByLabel("필요한 작업", { exact: true })).toHaveValue(
    "레이아웃 이동 후에도 남는 초안",
  );
  await page.getByRole("link", { name: "큐시트 목록으로 돌아가기" }).click();
  await expect(page.locator("#cue-detail")).toContainText(
    "09.26 저녁 종합뉴스",
  );
  await page.getByRole("button", { name: "사이드바 접기" }).click();
  await managementSpacing(page);
  await page.getByRole("link", { name: "큐시트 작업하기" }).click();
  await page.getByRole("link", { name: "큐시트 목록으로 돌아가기" }).click();
  await expect(
    page.getByRole("button", { name: "사이드바 펼치기" }),
  ).toBeVisible();
  await expect(page.getByRole("textbox", { name: "큐시트 검색" })).toHaveValue(
    "09.26 저녁",
  );
});

test("작업 화면의 공통 도구·권한·404와 관리 레이아웃 생성 모달을 유지한다", async ({
  page,
}) => {
  await page.goto("/grids/grids-0/edit/");
  await expect(page.getByRole("button", { name: "작업공간 선택" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "사용방법", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "그리드 편집 사용방법" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "페이지 검색" })).toHaveCount(
    0,
  );
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Meta+k");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("link", { name: "알림 열기" }).click();
  await expect(
    page.locator('.app-shell[data-layout="management"]'),
  ).toBeVisible();
  await page.goBack();
  await expect(page.locator('.app-shell[data-layout="work"]')).toBeVisible();
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /정민준/ }).click();
  await page.goto("/cuesheets/cuesheets-1/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "접근할 수 없는 페이지입니다",
  );
  await page.goto("/missing/route/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "페이지를 찾을 수 없습니다",
  );
  await expect(page.locator(".app-shell")).toHaveCount(1);
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  // The existing creation entry redirects into the management layout's modal.
  await page.goto("/graphics/new/edit/");
  await expect(
    page.getByRole("dialog", { name: "새 그래픽", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.locator('.app-shell[data-layout="management"]'),
  ).toBeVisible();
});

test("작업 헤더에 복귀 경로·문서·저장 도구를 모으고 패널을 화면 높이에 맞춘다", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /한유진/ }).click();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const [path, panels, back, name] of [
    [
      "/graphics/graphics-0/edit/",
      ".ga-layout",
      "그래픽 원본 목록으로 돌아가기",
      "graphic",
    ],
    [
      "/html-graphics/html-0/edit/",
      ".hg-panels",
      "HTML 그래픽 목록으로 돌아가기",
      "html",
    ],
    [
      "/grids/grids-0/edit/",
      ".grid-editor-layout",
      "그리드 목록으로 돌아가기",
      "grid",
    ],
    [
      "/cuesheets/cuesheets-1/",
      ".cue-work-panels",
      "큐시트 목록으로 돌아가기",
      "cue",
    ],
  ] as const) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(path);
    const header = page.locator(".app-header");
    await expect(header.getByRole("heading", { level: 1 })).toBeVisible();
    const returnLink = header.getByRole("link", { name: back, exact: true });
    await expect(returnLink).toBeVisible();
    await expect(returnLink).toHaveText(back.replace("으로 돌아가기", ""));
    await expect(returnLink.locator("svg.lucide-arrow-left")).toBeVisible();
    await expect(returnLink).toHaveCSS("text-decoration-line", "underline");
    await expect(
      page.getByRole("button", { name: "작업공간 선택" }),
    ).toHaveCount(0);
    await expect(
      page.locator("main h1, main > .page > .quiet-link"),
    ).toHaveCount(0);
    await expect(page.locator(panels)).toBeVisible();
    const viewports =
      name === "graphic"
        ? ([
            [1440, 900],
            [1366, 768],
            [1280, 720],
            [1024, 768],
            [820, 1000],
          ] as const)
        : ([
            [1440, 900],
            [1366, 768],
            [1280, 720],
            [1024, 768],
            [390, 844],
          ] as const);
    for (const [width, height] of viewports) {
      await page.setViewportSize({ width: width, height: height });
      const sizes = await page.evaluate(() => ({
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
        mainHeight: document.querySelector("main")?.clientHeight ?? 0,
        mainScroll: document.querySelector("main")?.scrollHeight ?? 0,
      }));
      expect(sizes.width, `${name} ${width} horizontal`).toBeLessThanOrEqual(
        sizes.viewportWidth + 1,
      );
      if (width >= 1280) {
        expect(sizes.height, `${name} ${width} document`).toBeLessThanOrEqual(
          sizes.viewportHeight + 1,
        );
        expect(sizes.mainScroll, `${name} ${width} main`).toBeLessThanOrEqual(
          sizes.mainHeight + 1,
        );
        const box = await page.locator(panels).boundingBox();
        if (!box) throw new Error("Missing work panel");
        expect(box.y + box.height).toBeLessThanOrEqual(height);
      }
      const backLink = header.getByRole("link", { name: back, exact: true });
      await expect(backLink).toBeInViewport();
      await expect(header.getByRole("heading", { level: 1 })).toBeInViewport();
      await backLink.focus();
      await expect(backLink).toBeFocused();
      if (name !== "cue")
        await expect(
          header.getByRole("button", { name: "목업 저장", exact: true }),
        ).toBeInViewport();
      if ([1440, 1366, 390].includes(width))
        await page.screenshot({
          path: `../../.local/v2/work-header-validation/${name}-${width}.png`,
        });
    }
    await header.getByRole("link", { name: back, exact: true }).press("Enter");
    await expect(
      page.locator('.app-shell[data-layout="management"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-resource-id][aria-pressed="true"]'),
    ).toHaveCount(1);
  }
  expect(errors).toEqual([]);
});

test("원본 헤더는 큐시트의 선택 항목으로 돌아가고 작업 초안을 보존한다", async ({
  page,
}) => {
  await page.goto("/cuesheets/cuesheets-1/");
  await page.locator(".cue-work-entry [data-cue-select]").first().click();
  const headline = page.getByLabel("방송 문구", { exact: true });
  await headline.fill("헤더로 왕복하는 미저장 문구");
  await page.getByRole("link", { name: "그래픽 원본 열기" }).click();
  const path = page.getByRole("navigation", { name: "작업 경로" });
  await expect(
    path.getByRole("link", { name: "그래픽 원본 목록으로 돌아가기" }),
  ).toBeVisible();
  await path.getByRole("link", { name: "큐시트로 돌아가기" }).click();
  await expect(headline).toHaveValue("헤더로 왕복하는 미저장 문구");
  await expect(
    page.locator(".cue-work-entry [data-cue-select][aria-pressed=true]"),
  ).toHaveCount(1);
});
