import { expect, type Page, test } from "@playwright/test";

async function designer(page: Page) {
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
}

test("그래픽·그리드 생성 모달은 바깥 클릭·취소·Escape로 원래 목록에 복귀한다", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await designer(page);
  for (const [path, kind] of [
    ["/graphics/", "그래픽"],
    ["/grids/", "그리드"],
  ]) {
    await page.goto(path ?? "/graphics/");
    await page.getByRole("button", { name: "목록 보기" }).click();
    const search = page.getByRole("textbox", { name: /검색$/ });
    await search.fill("없는 자료");
    const opener = page.getByRole("button", {
      name: `새 ${kind}`,
      exact: true,
    });
    await opener.click();
    const dialog = page.getByRole("dialog", {
      name: `새 ${kind}`,
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel(`${kind} 이름`).fill(`${kind} 미완성 초안`);
    await page
      .locator('[data-slot="dialog-overlay"]')
      .click({ position: { x: 4, y: 4 } });
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(search).toHaveValue("없는 자료");
    await expect(opener).toBeFocused();
    await opener.click();
    await expect(dialog.getByLabel(`${kind} 이름`)).toHaveValue(
      `${kind} 미완성 초안`,
    );
    await dialog.getByRole("button", { name: "취소", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await opener.click();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    await opener.click();
    await page.setViewportSize({ width: 390, height: 844 });
    const bounds = await dialog.boundingBox();
    expect(bounds?.x).toBeGreaterThanOrEqual(0);
    expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(390);
    await page.screenshot({
      path: `../../.local/v2/navigation-preview/create-${kind === "그래픽" ? "graphic" : "grid"}-mobile.png`,
      fullPage: true,
    });
    await page
      .locator('[data-slot="dialog-overlay"]')
      .click({ position: { x: 4, y: 4 } });
    await expect(dialog).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
  expect(errors).toEqual([]);
});

test("그리드 생성은 명시적 제출 때만 추가하고 에디터와 새 항목 상세로 연결한다", async ({
  page,
}) => {
  await designer(page);
  await page.goto("/grids/");
  await expect(page.locator(".resource-card").first()).toBeVisible();
  const initialCount = await page.locator(".resource-card").count();
  await page.getByRole("button", { name: "새 그리드" }).click();
  const dialog = page.getByRole("dialog", { name: "새 그리드" });
  await expect(
    dialog.getByRole("button", { name: "그리드 만들기" }),
  ).toBeDisabled();
  await dialog.getByLabel("그리드 이름").fill("인터뷰 그리드");
  await dialog
    .getByRole("combobox", { name: "프로그램", exact: true })
    .selectOption("programs-0");
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await expect(page.locator(".resource-card")).toHaveCount(initialCount);
  await page
    .getByRole("textbox", { name: "그리드 가이드 검색" })
    .fill("검색 결과 없음");
  await page.getByRole("button", { name: "새 그리드" }).click();
  await expect(dialog.getByLabel("그리드 이름")).toHaveValue("인터뷰 그리드");
  await dialog.getByRole("button", { name: "그리드 만들기" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/grids\/.+\/edit\/$/);
  await expect(
    page.getByRole("heading", { name: "인터뷰 그리드", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "그리드 목록으로 돌아가기" }).click();
  await expect(page.locator(".resource-card")).toHaveCount(initialCount + 1);
  const panel = page.getByRole("complementary", { name: "상세 패널" });
  await expect(
    panel.getByRole("heading", { name: "인터뷰 그리드" }),
  ).toBeVisible();
  await expect(
    page.locator('.resource-card[aria-pressed="true"]'),
  ).toContainText("뉴스투데이");
  await panel.getByRole("link", { name: "관련 소통 보기" }).click();
  await page.getByRole("link", { name: "자료로 돌아가기" }).click();
  await expect(
    panel.getByRole("heading", { name: "인터뷰 그리드" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "새 그리드" }).click();
  await expect(dialog.getByLabel("그리드 이름")).toHaveValue("");
});
