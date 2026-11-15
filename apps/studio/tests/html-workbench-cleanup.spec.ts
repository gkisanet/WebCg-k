import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({ json: { token: "fixture", models: [], enabled: false } }),
  );
  await page.route("**/api/html-ai/generate", (route) => route.abort());
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/html-graphics/html-0/edit/");
  await expect(
    page.locator(".hg-preview-panel > .hg-viewport"),
  ).toHaveAttribute("data-phase", "ready");
});

test("기본값과 시험값은 선택 모드대로 표시되고 적용·되돌리기·새로고침으로 보존된다", async ({
  page,
}, info) => {
  const mode = page.getByRole("switch", { name: "미리보기 시험 모드" });
  const title = page.getByLabel("제목", { exact: true });
  const painted = page
    .frameLocator('.hg-runtime-frame[data-active="true"]')
    .getByRole("heading");
  await expect(
    page.getByRole("group", { name: "HTML 그래픽 제작 도구", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "AI로 만들기", exact: true }),
  ).toHaveCount(0);
  await expect(mode).not.toBeChecked();
  await title.fill("저장할 제목");
  await title.press("Enter");
  await expect(painted).toHaveText("저장할 제목");
  await mode.check();
  await title.fill("잠깐 시험 제목");
  await title.press("Enter");
  await expect(painted).toHaveText("잠깐 시험 제목");
  await mode.uncheck();
  await expect(painted).toHaveText("저장할 제목");
  await expect(page.getByRole("button", { name: "시험값 초기화" })).toHaveCount(
    0,
  );
  await page.reload();
  await expect(mode).not.toBeChecked();
  await expect(painted).toHaveText("저장할 제목");
  await mode.check();
  await expect(painted).toHaveText("잠깐 시험 제목");
  await page
    .getByRole("button", { name: "기본값으로 적용", exact: true })
    .click();
  await expect(mode).not.toBeChecked();
  await expect(painted).toHaveText("잠깐 시험 제목");
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(painted).toHaveText("저장할 제목");
  await expect(page.locator(".hg-transport")).toContainText("표시 중");
  await page.getByRole("button", { name: "즉시 숨김", exact: true }).click();
  await expect(page.locator(".hg-transport")).toContainText("숨김");
  await page.getByRole("button", { name: "미리보기 추가 메뉴" }).click();
  await page.getByRole("menuitem", { name: "미리보기 재시작" }).click();
  await expect(painted).toHaveText("저장할 제목");
  await expect(painted).toBeVisible();
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    const header = page.locator(".hg-conversation > .hg-panel-heading");
    const example = header.getByRole("button", {
      name: "예제 둘러보기",
      exact: true,
    });
    const importer = header.getByRole("button", {
      name: "코드 가져오기",
      exact: true,
    });
    await expect(example).toHaveText("예제");
    await expect(example).toHaveAttribute("title", "예제 둘러보기");
    await expect(example).toBeInViewport();
    await expect(importer).toBeInViewport();
    const positions = await Promise.all([
      example.boundingBox(),
      importer.boundingBox(),
      header.getByRole("tab", { name: "AI 대화", exact: true }).boundingBox(),
    ]);
    const [exampleBounds, importBounds, tabBounds] = positions;
    expect(exampleBounds).not.toBeNull();
    expect(importBounds).not.toBeNull();
    expect(tabBounds).not.toBeNull();
    expect(
      (exampleBounds?.x ?? 0) + (exampleBounds?.width ?? 0),
    ).toBeLessThanOrEqual(importBounds?.x ?? 0);
    expect(
      Math.abs((exampleBounds?.y ?? 0) - (importBounds?.y ?? 0)),
    ).toBeLessThan(2);
    expect(
      Math.abs((exampleBounds?.y ?? 0) - (tabBounds?.y ?? 0)),
    ).toBeLessThan(8);
    await page.screenshot({ path: info.outputPath(`workbench-${width}.png`) });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await mode.check();
  await page.screenshot({ path: info.outputPath("workbench-dark-test.png") });
});

test("패널 예제에서 새 원본을 만들어도 기존 미저장 작업은 보존한다", async ({
  page,
}, info) => {
  const title = page.getByLabel("제목", { exact: true });
  await title.fill("보존할 작업");
  await title.press("Enter");
  const original = page.url();
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  const example = page
    .locator(".hg-conversation > .hg-panel-heading")
    .getByRole("button", { name: "예제 둘러보기", exact: true });
  await example.click();
  await expect(
    page.getByRole("dialog", { name: "방송 그래픽 쇼케이스", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(example).toBeFocused();
  await page.getByRole("tab", { name: "AI 대화", exact: true }).click();
  await page
    .getByRole("button", { name: "예제 둘러보기", exact: true })
    .click();
  const gallery = page.getByRole("dialog", {
    name: "방송 그래픽 쇼케이스",
    exact: true,
  });
  await expect(gallery.locator(".hg-viewport")).toHaveAttribute(
    "data-phase",
    "ready",
  );
  await gallery
    .getByRole("button", { name: "예제로 새 원본 만들기", exact: true })
    .click();
  const create = page.getByRole("dialog", {
    name: "예제로 새 원본 만들기",
    exact: true,
  });
  await create.getByLabel("새 원본 이름").fill("선수 소개 새 원본");
  await create.getByRole("button", { name: "취소", exact: true }).click();
  await expect(gallery).toBeVisible();
  await gallery
    .getByRole("button", { name: "예제로 새 원본 만들기", exact: true })
    .click();
  await create.getByLabel("새 원본 이름").fill("선수 소개 새 원본");
  await create
    .getByRole("button", { name: "새 원본으로 저장", exact: true })
    .click();
  await expect(page).not.toHaveURL(original);
  await expect(
    page
      .frameLocator('.hg-runtime-frame[data-active="true"]')
      .locator(".player"),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("showcase-new-original.png") });
  await page.goto(original);
  await expect(title).toHaveValue("보존할 작업");
  await expect(
    page
      .frameLocator('.hg-runtime-frame[data-active="true"]')
      .getByRole("heading"),
  ).toHaveText("보존할 작업");
});

test("저장한 쇼케이스4종의 목록용 정적 미리보기는 캔버스 크기와 host 스타일을 유지한다", async ({
  page,
}, info) => {
  for (const [name, selector] of [
    ["축구 선수 소개", ".player"],
    ["축구 전술 분석", ".tactics"],
    ["테니스 매치 보드", ".tennis"],
    ["토론회 스피킹 클록", ".debate"],
  ] as const) {
    await page.goto("/html-graphics/html-0/edit/");
    await page
      .getByRole("button", { name: "예제 둘러보기", exact: true })
      .click();
    const gallery = page.getByRole("dialog", {
      name: "방송 그래픽 쇼케이스",
      exact: true,
    });
    await gallery.getByRole("button", { name: new RegExp(name) }).click();
    await gallery
      .getByRole("button", { name: "현재 작업에 적용", exact: true })
      .click();
    await page.getByRole("button", { name: "목업 저장", exact: true }).click();
    await expect(page.locator(".hg-save-state")).toHaveText("목업 저장본");
    const saved = await page.evaluate(() => {
      const catalog = JSON.parse(
        sessionStorage.getItem("webcg-html-catalog-v1:news") ?? "[]",
      );
      return catalog.find((item: { id: string }) => item.id === "html-0")
        .document;
    });
    await page.evaluate(async (doc) => {
      const fixturePath = "/tests/html-thumbnail-fixture.tsx";
      const { renderThumbnail } = await import(fixturePath);
      renderThumbnail(doc);
    }, saved);
    const frame = page.frameLocator(".hg-target-frame");
    await expect(frame.locator(selector)).toHaveCSS("height", "1080px");
    await expect(frame.locator(selector)).toHaveCSS("width", "1920px");
    await expect(frame.locator("body")).toHaveCSS("margin", "0px");
    await expect(frame.locator("html")).toHaveCSS(
      "color",
      "rgb(248, 248, 241)",
    );
    await expect(page.locator("iframe")).toHaveAttribute("sandbox", "");
    await expect(frame.locator("script")).toHaveCount(0);
    await page.locator(".hg-stage").screenshot({
      path: info.outputPath(`${selector.slice(1)}-saved-thumbnail.png`),
    });
  }
});
