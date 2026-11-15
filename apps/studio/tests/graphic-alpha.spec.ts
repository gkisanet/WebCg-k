import { expect, type Locator, type Page, test } from "@playwright/test";

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const element = (page: Page, id: string) =>
  page.locator(`.ga-board > svg [data-element-id="${id}"]`);
async function number(scope: Page | Locator, name: string, value: number) {
  const field = scope.getByRole("spinbutton", { name, exact: true });
  await field.fill(String(value));
  await field.press("Enter");
}
async function editor(page: Page) {
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
}
async function reopen(page: Page) {
  await page
    .getByRole("link", { name: "그래픽 원본 목록으로 돌아가기" })
    .click();
  await page
    .locator(
      ".resource-card-wrapper:has(> .resource-card[aria-pressed=true]), tr[data-state=selected]",
    )
    .getByRole("link", { name: "그래픽 에디터 열기" })
    .click();
}

test("문서 배경과 도형 알파를 입력·취소·적용·되돌림·저장·게시할 수 있다", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await editor(page);
  await number(page, "화면 배경색 알파 (%)", 25);
  await expect(page.locator(".ga-board > svg > rect").first()).toHaveAttribute(
    "fill",
    "#00000040",
  );
  await button(page, "레이어 선택: 화면 배경").click();
  await button(page, "채우기 편집").click();
  const paint = page.getByRole("dialog", { name: "채우기 편집", exact: true });
  await number(paint, "색상 값 알파 (%)", 50);
  await button(paint, "채우기 적용").click();
  await expect(element(page, "backdrop").locator("rect[fill]")).toHaveAttribute(
    "fill",
    "#eae8df80",
  );
  await page.getByLabel("채우기 색", { exact: true }).fill("#123456");
  await expect(element(page, "backdrop").locator("rect[fill]")).toHaveAttribute(
    "fill",
    "#12345680",
  );
  await expect(element(page, "backdrop")).toHaveAttribute("opacity", "1");
  await button(page, "채우기 편집").click();
  await number(paint, "색상 값 알파 (%)", 0);
  await expect(element(page, "backdrop").locator("rect[fill]")).toHaveAttribute(
    "fill",
    "#12345600",
  );
  await button(paint, "취소").click();
  await expect(element(page, "backdrop").locator("rect[fill]")).toHaveAttribute(
    "fill",
    "#12345680",
  );
  await button(page, "채우기 편집").click();
  await number(paint, "색상 값 알파 (%)", 25);
  await button(paint, "채우기 적용").click();
  await expect(element(page, "backdrop").locator("rect[fill]")).toHaveAttribute(
    "fill",
    "#12345640",
  );
  await button(page, "되돌리기").click();
  await expect(element(page, "backdrop").locator("rect[fill]")).toHaveAttribute(
    "fill",
    "#12345680",
  );
  await button(page, "다시 실행").click();
  await button(page, "목업 저장").click();
  await reopen(page);
  await button(page, "레이어 선택: 화면 배경").click();
  await button(page, "채우기 편집").click();
  await expect(
    paint.getByRole("spinbutton", { name: "색상 값 알파 (%)", exact: true }),
  ).toHaveValue("25");
  await button(paint, "취소").click();
  await button(page, "게시").click();
  await button(page, "게시본 만들기").click();
  const preview = page.getByRole("combobox", { name: "미리볼 그래픽 게시본" });
  const revision = await preview.locator("option").last().getAttribute("value");
  if (!revision) throw Error("revision");
  await button(page, "채우기 편집").click();
  await number(paint, "색상 값 알파 (%)", 100);
  await button(paint, "채우기 적용").click();
  await preview.selectOption(revision);
  await button(page, "레이어 선택: 화면 배경").click();
  await expect(element(page, "backdrop").locator("rect[fill]")).toHaveAttribute(
    "fill",
    "#12345640",
  );
  await expect(button(page, "채우기 편집")).toBeDisabled();
  await page.screenshot({
    path: info.outputPath("graphic-alpha-published.png"),
  });
  expect(errors).toEqual([]);
});

test("글자·부분 글자색·부분 배경·이미지의 알파와 입력 범위를 유지한다", async ({
  page,
}, info) => {
  await editor(page);
  await button(page, "레이어 선택: 이름").click();
  await button(page, "채우기 편집").click();
  const textPaint = page.getByRole("dialog", {
    name: "채우기 편집",
    exact: true,
  });
  await number(textPaint, "색상 값 알파 (%)", 50);
  const alpha = textPaint.getByRole("spinbutton", {
    name: "색상 값 알파 (%)",
    exact: true,
  });
  await alpha.fill("101");
  await alpha.press("Enter");
  await expect(alpha).toHaveAttribute("aria-invalid", "true");
  await expect(alpha).toHaveValue("50");
  await button(textPaint, "채우기 적용").click();
  await expect(page.locator('.ga-board [data-text-id="name"]')).toHaveAttribute(
    "fill",
    "#243b3480",
  );
  await button(page, "부분 서식").click();
  const dialog = page.getByRole("dialog", { name: "부분 문자 서식" });
  await button(dialog, "전체 글자 선택").click();
  await number(dialog, "부분 글자 색 알파 (%)", 25);
  await dialog.getByLabel("부분 글자 색", { exact: true }).fill("#ff0000");
  await dialog.getByRole("checkbox", { name: "배경 강조" }).check();
  await number(dialog, "부분 배경 색 알파 (%)", 0);
  await button(dialog, "적용").click();
  await expect(
    page.locator('.ga-board [data-text-id="name"] [data-text-run]').first(),
  ).toHaveAttribute("fill", "#ff000040");
  await button(page, "레이어 선택: 인물 사진").click();
  await number(page, "불투명도 (%)", 35);
  await expect(element(page, "photo")).toHaveAttribute("opacity", "0.35");
  await page.screenshot({ path: info.outputPath("graphic-alpha-image.png") });
  await button(page, "목업 저장").click();
  await reopen(page);
  await expect(element(page, "photo")).toHaveAttribute("opacity", "0.35");
});
