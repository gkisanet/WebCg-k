import { expect, type Locator, type Page, test } from "@playwright/test";

const right = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "오른쪽 패널" })
    .getByRole("button", { name, exact: true });
const separator = (page: Page) =>
  page.getByRole("separator", { name: "캔버스와 애니메이션 높이 조절" });
const save = (page: Page) =>
  page.getByRole("button", { name: "목업 저장", exact: true });
async function box(target: Locator) {
  const value = await target.boundingBox();
  if (!value) throw Error("Missing visible panel");
  return value;
}
async function editor(page: Page) {
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
  await expect(separator(page)).toBeVisible();
  await expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "true",
  );
}
async function noOverflow(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    )
    .toBe(true);
}

test("오른쪽 시험 입력은 탭·사진 선택 취소 후 유지되고 원본/저장 이력을 바꾸지 않는다", async ({
  page,
}, info) => {
  await editor(page);
  await right(page, "시험 입력").click();
  const input = page.getByRole("textbox", { name: "시험 이름", exact: true });
  await expect(page.locator(".ga-canvas-column .ga-inputs")).toHaveCount(0);
  await expect(page.locator(".ga-properties .ga-inputs")).toBeVisible();
  await input.fill("방송 전 확인용 이름");
  await expect(page.locator('.ga-board [data-text-id="name"]')).toContainText(
    "방송 전 확인용 이름",
  );
  await expect(save(page)).toBeDisabled();
  for (const tab of ["속성", "프로그램·테마", "게시 이력"]) {
    await right(page, tab).click();
    await right(page, "시험 입력").click();
    await expect(input).toHaveValue("방송 전 확인용 이름");
  }
  await page.getByRole("button", { name: "사진 선택", exact: true }).click();
  await page
    .getByRole("dialog", { name: "이미지 선택", exact: true })
    .getByRole("button", { name: "취소", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "사진 선택", exact: true }),
  ).toBeFocused();
  await expect(input).toHaveValue("방송 전 확인용 이름");
  await page.screenshot({ path: info.outputPath("workspace-1440.png") });
  await page
    .getByRole("button", { name: "시험 입력 초기화", exact: true })
    .click();
  await expect(input).toHaveValue("김민서");
  await expect(page.locator('.ga-board [data-text-id="name"]')).toContainText(
    "김민서",
  );
  await expect(save(page)).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "되돌리기", exact: true }),
  ).toBeDisabled();
});

test("캔버스 경계 드래그·키보드·접기는 화면 비율과 문서를 유지하며 배치를 복원한다", async ({
  page,
}, info) => {
  await editor(page);
  await page
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  const geometry = () =>
    page
      .locator('.ga-board [data-text-id="name"]')
      .evaluate((el) => el.outerHTML);
  const original = await geometry();
  const pane = page.getByRole("region", { name: "애니메이션 타임라인" });
  const start = await box(pane);
  const boardBefore = await box(page.locator(".ga-board"));
  const handle = await box(separator(page));
  await page.mouse.move(
    handle.x + handle.width / 2,
    handle.y + handle.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, handle.y - 135, {
    steps: 10,
  });
  await page.mouse.up();
  const enlarged = await box(pane);
  expect(enlarged.height).toBeGreaterThan(start.height + 100);
  const boardAfter = await box(page.locator(".ga-board"));
  expect(boardAfter.width).toBeLessThan(boardBefore.width);
  expect(boardAfter.width / boardAfter.height).toBeCloseTo(16 / 9, 2);
  expect(await geometry()).toBe(original);
  await expect(save(page)).toBeDisabled();
  await separator(page).press("ArrowUp");
  expect((await box(pane)).height).toBeCloseTo(enlarged.height + 16, 0);
  await separator(page).press("Delete");
  await expect(
    page.getByRole("button", { name: "레이어 선택: 이름", exact: true }),
  ).toHaveCount(1);
  expect(await geometry()).toBe(original);
  await page.screenshot({
    path: info.outputPath("workspace-timeline-expanded.png"),
  });
  const expanded = (await box(pane)).height;
  await page
    .getByRole("button", { name: "애니메이션 접기", exact: true })
    .click();
  expect((await box(pane)).height).toBe(48);
  await page
    .getByRole("button", { name: "애니메이션 펼치기", exact: true })
    .click();
  expect((await box(pane)).height).toBeCloseTo(expanded, 0);
  await separator(page).press("Home");
  expect((await box(page.locator(".ga-canvas-pane"))).height).toBeCloseTo(
    Number(await separator(page).getAttribute("aria-valuemin")),
    0,
  );
  expect(
    (await box(page.locator(".ga-viewport"))).height,
  ).toBeGreaterThanOrEqual(159);
  await separator(page).press("End");
  expect((await box(pane)).height).toBeCloseTo(144, 0);
  await separator(page).dblclick();
  expect((await box(pane)).height).toBeCloseTo(start.height, 0);
  await expect(
    page.getByRole("button", { name: "되돌리기", exact: true }),
  ).toBeDisabled();
});

test("경계 조절 취소·새로고침과 화면 높이 변경은 개인 배치와 최소 작업 공간을 보존한다", async ({
  page,
}) => {
  await editor(page);
  const pane = page.getByRole("region", { name: "애니메이션 타임라인" });
  const start = await box(pane);
  const handle = await box(separator(page));
  await page.mouse.move(handle.x + 80, handle.y + 5);
  await page.mouse.down();
  await page.mouse.move(handle.x + 80, handle.y - 100);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect((await box(pane)).height).toBeCloseTo(start.height, 0);
  await separator(page).press("Shift+ArrowUp");
  const resized = (await box(pane)).height;
  await page.reload();
  await expect
    .poll(async () => (await box(pane)).height)
    .toBeCloseTo(resized, 0);
  await page.setViewportSize({ width: 1280, height: 620 });
  await expect
    .poll(async () => (await box(page.locator(".ga-viewport"))).height)
    .toBeGreaterThan(80);
  await noOverflow(page);
  const screen = await box(page.locator(".ga-board"));
  expect(screen.width / screen.height).toBeCloseTo(16 / 9, 2);
  await expect(save(page)).toBeDisabled();
});

test("모바일·큰 글자에서도 시험 입력과 캔버스/하단 패널을 전환하고 높이를 조절한다", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await editor(page);
  const navigation = page.getByRole("navigation", { name: "편집 패널" });
  await navigation.getByRole("button", { name: "속성", exact: true }).click();
  await right(page, "시험 입력").click();
  await page
    .getByRole("textbox", { name: "시험 이름", exact: true })
    .fill("모바일 입력 유지");
  await noOverflow(page);
  await page.screenshot({
    path: info.outputPath("workspace-inputs-390.png"),
    fullPage: true,
  });
  await navigation.getByRole("button", { name: "캔버스", exact: true }).click();
  await expect(page.locator('.ga-board [data-text-id="name"]')).toContainText(
    "모바일 입력 유지",
  );
  await separator(page).press("ArrowUp");
  const board = await box(page.locator(".ga-board"));
  expect(board.width / board.height).toBeCloseTo(16 / 9, 2);
  await noOverflow(page);
  await page.screenshot({
    path: info.outputPath("workspace-canvas-390.png"),
    fullPage: true,
  });
  await navigation.getByRole("button", { name: "속성", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "시험 이름", exact: true }),
  ).toHaveValue("모바일 입력 유지");
  await page.evaluate(() =>
    document.documentElement.style.setProperty("--ui-font-scale", "1.6"),
  );
  await noOverflow(page);
  await page.screenshot({
    path: info.outputPath("workspace-large-text.png"),
    fullPage: true,
  });
});

test("낮은 화면과 큰 글자에서도 캔버스와 동작 편집 도구에 스크롤로 접근한다", async ({
  page,
}, info) => {
  await editor(page);
  await page
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  await page.getByRole("button", { name: "단계 추가", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "단계 추가", exact: true });
  await dialog
    .getByRole("textbox", { name: "단계 이름", exact: true })
    .fill("짧은 화면");
  await dialog
    .getByRole("button", { name: "단계 만들기", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  for (const width of [1280, 1100]) {
    await page.setViewportSize({ width, height: 620 });
    await expect
      .poll(async () => (await box(page.locator(".ga-viewport"))).height)
      .toBeGreaterThanOrEqual(159);
    await expect
      .poll(async () => (await box(page.locator(".gm-tree"))).height)
      .toBeGreaterThan(40);
    const board = await box(page.locator(".ga-board"));
    expect(board.width / board.height).toBeCloseTo(16 / 9, 2);
    await noOverflow(page);
  }
  await page.evaluate(() =>
    document.documentElement.style.setProperty("--ui-font-scale", "1.6"),
  );
  await expect
    .poll(async () => (await box(page.locator(".ga-viewport"))).height)
    .toBeGreaterThanOrEqual(159);
  const trackMenu = page.getByRole("button", {
    name: "짧은 화면 이름 동작 메뉴",
    exact: true,
  });
  await trackMenu.click();
  await page.getByRole("menuitem", { name: "동작 설정", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "동작 설정", exact: true });
  await expect(settings).toBeVisible();
  await settings.getByRole("button", { name: "취소", exact: true }).click();
  await page
    .getByRole("button", { name: "애니메이션 접기", exact: true })
    .click();
  await expect(page.locator(".ga-animation-pane")).toHaveAttribute(
    "data-collapsed",
    "true",
  );
  await page
    .getByRole("button", { name: "애니메이션 펼치기", exact: true })
    .click();
  await expect(trackMenu).toBeVisible();
  await noOverflow(page);
  await page.screenshot({
    path: info.outputPath("short-workspace-large-text.png"),
  });
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.locator(".gm-step")).toHaveCount(0);
  await expect(save(page)).toBeDisabled();
});
