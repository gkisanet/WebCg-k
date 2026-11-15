import { expect, type Page, test } from "@playwright/test";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
async function designer(page: Page) {
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
}
async function saveAs(page: Page, title: string) {
  await button(page, "다른 이름으로 저장").click();
  const dialog = page.getByRole("dialog", {
    name: "다른 이름으로 저장",
    exact: true,
  });
  const name = dialog.getByRole("textbox", { name: "새 원본 이름" });
  await expect(name).toBeFocused();
  await name.fill(title);
  await name.press("Enter");
  await expect(dialog).not.toBeVisible();
}

test("그래픽의 저장 전 자동 상자·문구를 새 이름으로 복사하고 원본 저장본을 유지한다", async ({
  page,
}, info) => {
  await designer(page);
  await page.goto("/graphics/graphics-0/edit/");
  await expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "true",
  );
  await button(page, "텍스트").click();
  await page
    .getByRole("textbox", { name: "문구", exact: true })
    .fill("복사할 자동 상자");
  await button(page, "자동 상자로 만들기").click();
  await saveAs(page, "자동 상자 사본");
  await expect(page).toHaveURL(/\/graphics\/(?!graphics-0)[^/]+\/edit\//);
  await expect(
    page.getByRole("heading", { name: "자동 상자 사본", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".ga-board > svg")).toContainText(
    "복사할 자동 상자",
  );
  await expect(button(page, "목업 저장")).toBeDisabled();
  await page.screenshot({ path: info.outputPath("graphic-copy.png") });
  await page
    .getByRole("link", { name: "그래픽 원본 목록으로 돌아가기", exact: true })
    .click();
  const copyLink = page.locator('a[aria-label="그래픽 에디터 열기"]').first();
  const copyPath = await copyLink.getAttribute("href");
  expect(copyPath).not.toBe("/graphics/graphics-0/edit/");
  await page
    .locator(
      'a[aria-label="그래픽 에디터 열기"][href="/graphics/graphics-0/edit/"]',
    )
    .click();
  // Keep SPA navigation: reloading reference mode would discard both resources.
  await button(page, "레이어 선택: 텍스트 1").click();
  await page
    .getByRole("textbox", { name: "문구", exact: true })
    .fill("원본만 변경");
  await button(page, "목업 저장").click();
  await page
    .getByRole("link", { name: "그래픽 원본 목록으로 돌아가기" })
    .click();
  await page
    .locator(`a[aria-label="그래픽 에디터 열기"][href="${copyPath}"]`)
    .click();
  await expect(page.locator(".ga-board > svg")).toContainText(
    "복사할 자동 상자",
  );
  await expect(page.locator(".ga-board > svg")).not.toContainText(
    "원본만 변경",
  );
  await expect(button(page, "되돌리기")).toBeDisabled();
  await button(page, "레이어 선택: 텍스트 1").click();
  await page
    .getByRole("textbox", { name: "문구", exact: true })
    .fill("복사본만 변경");
  await button(page, "목업 저장").click();
  await page
    .getByRole("link", { name: "그래픽 원본 목록으로 돌아가기" })
    .click();
  await page
    .locator(
      'a[aria-label="그래픽 에디터 열기"][href="/graphics/graphics-0/edit/"]',
    )
    .click();
  await expect(page.locator(".ga-board > svg")).toContainText("원본만 변경");
  await expect(page.locator(".ga-board > svg")).not.toContainText(
    "복사본만 변경",
  );
});

test("그리드의 저장 전 영역 이름을 독립 사본에 보존한다", async ({
  page,
}, info) => {
  await designer(page);
  await page.goto("/grids/grids-0/edit/");
  const area = page.getByLabel("영역 이름", { exact: true });
  await expect(area).toBeEditable({ timeout: 30000 });
  await area.fill("복제한 영역");
  await area.press("Tab");
  await button(page, "다른 이름으로 저장").click();
  await expect(area).toHaveValue("복제한 영역");
  await page
    .getByRole("dialog", { name: "다른 이름으로 저장", exact: true })
    .getByRole("button", { name: "취소", exact: true })
    .focus();
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Escape");
  await expect(area).toHaveValue("복제한 영역");
  const areaCount = await page.locator(".grid-area").count();
  await saveAs(page, "그리드 사본");
  await expect(page).toHaveURL(/\/grids\/(?!grids-0)[^/]+\/edit\//);
  await expect(
    page.getByRole("heading", { name: "그리드 사본", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "복제한 영역",
  );
  await expect(page.locator(".grid-area")).toHaveCount(areaCount);
  await expect(button(page, "목업 저장")).toBeDisabled();
  await page.screenshot({ path: info.outputPath("grid-copy.png") });
});

test("HTML 그래픽은 아직 적용하지 않은 코드 편집까지 새 원본으로 저장한다", async ({
  page,
}, info) => {
  await designer(page);
  await page.goto("/html-graphics/html-0/edit/");
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  await page.getByRole("tab", { name: "CSS", exact: true }).click();
  const css = page.getByRole("textbox", { name: "CSS 코드 보기", exact: true });
  await css.fill(".save-as-example { color: purple; }");
  await saveAs(page, "HTML 그래픽 사본");
  await expect(page).toHaveURL(/\/html-graphics\/(?!html-0)[^/]+\/edit\//);
  await expect(
    page.getByRole("heading", { name: "HTML 그래픽 사본", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  await page.getByRole("tab", { name: "CSS", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "CSS 코드 보기", exact: true }),
  ).toContainText("save-as-example");
  await expect(button(page, "목업 저장")).toBeDisabled();
  await page.screenshot({ path: info.outputPath("html-copy.png") });
});

test("빈 이름 저장을 막고 Escape로 취소하면 원본과 키보드 포커스를 유지한다", async ({
  page,
}, info) => {
  await designer(page);
  await page.goto("/graphics/graphics-0/edit/");
  const url = page.url();
  const trigger = button(page, "다른 이름으로 저장");
  await trigger.click();
  const dialog = page.getByRole("dialog", {
    name: "다른 이름으로 저장",
    exact: true,
  });
  await dialog.getByRole("textbox", { name: "새 원본 이름" }).fill("   ");
  await expect(button(page, "새 원본으로 저장")).toBeDisabled();
  await page.screenshot({ path: info.outputPath("save-as-dialog.png") });
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();
  expect(page.url()).toBe(url);
});

test("HTML 입력 구조가 잘못되면 생성하지 않고 오류와 편집을 유지한다", async ({
  page,
}) => {
  await designer(page);
  await page.goto("/html-graphics/html-0/edit/");
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  await page.getByRole("tab", { name: "입력 구조", exact: true }).click();
  const schema = page.getByRole("textbox", {
    name: "SCHEMA 코드 보기",
    exact: true,
  });
  await schema.fill("{ broken");
  const url = page.url();
  await button(page, "다른 이름으로 저장").click();
  const dialog = page.getByRole("dialog", {
    name: "다른 이름으로 저장",
    exact: true,
  });
  await button(page, "새 원본으로 저장").click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  expect(page.url()).toBe(url);
  await button(page, "취소").click();
  await expect(schema).toContainText("broken");
});

test("열람 사용자는 그래픽·그리드·HTML 새 원본을 만들 수 없다", async ({
  page,
}) => {
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /박서윤/ }).click();
  for (const path of [
    "/graphics/graphics-0/edit/",
    "/grids/grids-0/edit/",
    "/html-graphics/html-0/edit/",
  ]) {
    await page.goto(path);
    await expect(button(page, "다른 이름으로 저장")).toHaveCount(0);
  }
});
