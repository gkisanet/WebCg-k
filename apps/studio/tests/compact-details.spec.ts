import { expect, test } from "@playwright/test";

for (const [path, editor] of [
  ["/graphics/", "그래픽 에디터 열기"],
  ["/html-graphics/", "HTML 에디터 열기"],
  ["/grids/", "그리드 에디터 열기"],
] as const) {
  test(`컴팩트 상세: 선택·툴팁·설명 보존·편집 진입 ${path}`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/dashboard/");
    await page.getByRole("button", { name: "예시 사용자 전환" }).click();
    await page.getByRole("menuitem", { name: /이지안/ }).click();
    await page.goto(path);
    await page
      .getByRole("button", { name: /^(썸네일 보기|카드 보기)$/ })
      .click();
    const card = page.locator(".resource-card-wrapper").first();
    const link = card.getByRole("link", { name: editor, exact: true });
    await card.locator(".resource-card").click();
    await expect(link).toHaveCSS("opacity", "1");
    const panel = page.locator("aside#resource-detail");
    await expect(panel).toBeVisible();
    await expect(
      panel.getByRole("link", { name: editor, exact: true }),
    ).toHaveCount(0);
    await expect(
      panel.getByRole("textbox", { name: "설명", exact: true }),
    ).toBeHidden();
    await panel.getByRole("button", { name: "설명 편집", exact: true }).click();
    const description = panel.getByRole("textbox", {
      name: "설명",
      exact: true,
    });
    await description.fill("툴팁에서 확인할 작업 메모");
    await panel.getByRole("button", { name: "설명 접기", exact: true }).click();
    await panel.getByRole("button", { name: "자산 설명", exact: true }).focus();
    await expect(page.getByRole("tooltip")).toContainText(
      "툴팁에서 확인할 작업 메모",
    );
    await page.keyboard.press("Escape");
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: "설명 편집", exact: true }).click();
    await expect(description).toHaveValue("툴팁에서 확인할 작업 메모");
    await panel.getByRole("button", { name: "설명 접기", exact: true }).click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await panel.evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.screenshot({
      path: `../../.local/v2/compact-details/${path.split("/")[1]}.png`,
      fullPage: true,
    });
    const href = await link.getAttribute("href");
    if (!href) throw new Error("편집 링크가 없습니다.");
    await link.click();
    await expect(page).toHaveURL(
      new RegExp(href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
    expect(errors).toEqual([]);
  });
}

test("목록 편집 아이콘·좁은 상세 복귀·이미지 설명", async ({ page }) => {
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/");
  await page.getByRole("button", { name: "목록 보기", exact: true }).click();
  const row = page.locator("tbody tr").first();
  await expect(
    row.getByRole("link", { name: "그래픽 에디터 열기", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 1100, height: 800 });
  await row.locator(".table-title").click();
  const sheet = page.locator(".resource-detail-sheet");
  await expect(sheet).toBeVisible();
  await sheet
    .getByRole("button", { name: "상세 패널 닫기", exact: true })
    .click();
  await expect(row.locator(".table-title")).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/assets/");
  await page.locator(".resource-card, .table-title").first().click();
  await expect(
    page.getByRole("button", { name: "자산 설명", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: "../../.local/v2/compact-details/images.png",
    fullPage: true,
  });
});
