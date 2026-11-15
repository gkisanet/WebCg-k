import { expect, type Page, test } from "@playwright/test";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

test("원본 ID가 바뀌면 복사본의 캔버스·초안·실행 이력을 분리한다", async ({
  page,
}, info) => {
  await page.route(/\/graphic-copy-fixture\/$/, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/graphic-copy-fixture.tsx"></script></body></html>',
    }),
  );
  await page.goto("/graphic-copy-fixture/");
  const canvas = page.locator(".ga-board > svg");
  const text = page.getByRole("textbox", { name: "문구", exact: true });
  await button(page, "텍스트").click();
  await text.fill("복사 시점 문구");
  await button(page, "다른 이름으로 저장").click();
  const dialog = page.getByRole("dialog", {
    name: "다른 이름으로 저장",
    exact: true,
  });
  await dialog
    .getByRole("textbox", { name: "새 원본 이름" })
    .fill("복사본 그래픽");
  await dialog.getByRole("button", { name: "새 원본으로 저장" }).click();
  await expect(
    page.getByRole("heading", { name: "복사본 그래픽", exact: true }),
  ).toBeVisible();
  await expect(button(page, "저장")).toBeDisabled();
  await expect(button(page, "되돌리기")).toBeDisabled();
  await expect(canvas).toContainText("복사 시점 문구");
  await button(page, "레이어 선택: 텍스트 1").click();
  await text.fill("복사본만 저장");
  await button(page, "저장").click();
  await expect(button(page, "저장")).toBeDisabled();
  await button(page, "원본 그래픽 열기").click();
  await expect(canvas).toContainText("복사 시점 문구");
  await expect(canvas).not.toContainText("복사본만 저장");
  await expect(button(page, "저장")).toBeEnabled();
  await button(page, "레이어 선택: 텍스트 1").click();
  await text.fill("원본만 저장");
  await button(page, "저장").click();
  await expect(button(page, "저장")).toBeDisabled();
  await button(page, "복사본 그래픽 열기").click();
  await expect(canvas).toContainText("복사본만 저장");
  await expect(canvas).not.toContainText("원본만 저장");
  await expect(page.locator('[data-source-id="source"]')).toContainText(
    "원본만 저장",
  );
  await expect(
    page.locator('[data-source-id]:not([data-source-id="source"])'),
  ).toContainText("복사본만 저장");
  await button(page, "레이어 선택: 텍스트 1").click();
  await text.fill("복사본 미저장 문구");
  await button(page, "원본 그래픽 열기").click();
  await expect(canvas).toContainText("원본만 저장");
  await button(page, "복사본 그래픽 열기").click();
  await expect(canvas).toContainText("복사본 미저장 문구");
  await button(page, "되돌리기").click();
  await expect(canvas).toContainText("복사본만 저장");
  await button(page, "다시 실행").click();
  await expect(canvas).toContainText("복사본 미저장 문구");
  await page.screenshot({
    path: info.outputPath("independent-graphic-copy.png"),
  });
});
