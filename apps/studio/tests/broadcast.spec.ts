import { expect, test } from "@playwright/test";
import { people } from "../src/model";

test("동시 송출 프로젝트 4개·개별 상세·빈 상태·반응형", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/dashboard/");
  const section = page.getByRole("region", { name: "지금 방송 중" });
  const cards = section.getByRole("article");
  await expect(cards).toHaveCount(4);
  await expect(section.locator(".count")).toHaveText("4");
  const titles = await cards.locator("h3").allTextContents();
  expect(new Set(titles).size).toBe(4);
  for (const [index, title] of titles.entries()) {
    await cards
      .nth(index)
      .getByRole("link", { name: `${title} 보기` })
      .click();
    await expect(
      page
        .locator("#playout-detail")
        .getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "프로젝트 미리보기", exact: true })
        .getByRole("img")
        .first(),
    ).toBeVisible();
    await expect(page.locator("#playout-detail").getByRole("term")).toHaveCount(
      0,
    );
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/playout\/\?fromDashboard=/);
    await expect(page.locator("tbody tr")).toHaveCount(6);
    await expect(
      page.getByRole("columnheader", { name: "프로그램", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("columnheader", { name: "송출매체" }),
    ).toBeVisible();
    await expect(
      page.getByRole("columnheader", { name: "송출 시간" }),
    ).toBeVisible();
    if (index === 0)
      await page.screenshot({
        path: "../../.local/v2/navigation-preview/project-table-columns.png",
        fullPage: true,
      });
    await page.goBack();
    await expect(cards).toHaveCount(4);
  }
  for (const [width, height, columns] of [
    [1920, 1080, 4],
    [1440, 900, 4],
    [1280, 720, 4],
    [960, 900, 2],
    [820, 1000, 2],
    [390, 844, 1],
  ] as const) {
    await page.setViewportSize({ width, height });
    const layout = await section
      .locator(".broadcast-project-grid")
      .evaluate(
        (element) =>
          getComputedStyle(element).gridTemplateColumns.split(" ").length,
      );
    expect(layout).toBe(columns);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
    if (columns === 4) {
      const lastCard = await cards.last().boundingBox();
      expect(lastCard).not.toBeNull();
      expect((lastCard?.y ?? 0) + (lastCard?.height ?? 0)).toBeLessThanOrEqual(
        height,
      );
    }
    await page.screenshot({
      path: `../../.local/v2/navigation-preview/broadcast-${width}.png`,
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const person of people) {
    await page.getByRole("button", { name: "예시 사용자 전환" }).click();
    await page.getByRole("menuitem", { name: new RegExp(person.name) }).click();
    await expect(cards).toHaveCount(4);
    await expect(cards.first().getByRole("img").first()).toBeVisible();
    await expect(section.locator(".count")).toHaveText("4");
  }
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /최도현/ }).click();
  await expect(cards).toHaveCount(4);
  await expect(page.locator(".summary-strip")).toHaveCount(0);
  await expect(section.locator(".count")).toHaveText("4");
  await section.getByRole("button", { name: "송출 없음 예시" }).click();
  await expect(cards).toHaveCount(0);
  await expect(
    section.getByText("현재 송출 중인 방송이 없습니다"),
  ).toBeVisible();
  await expect(section.locator(".count")).toHaveText("0");
  await section.getByRole("button", { name: "송출 있음 예시" }).click();
  await expect(cards).toHaveCount(4);
  await page
    .getByRole("button", { name: "작업공간 선택", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "새 작업공간" }).click();
  await expect(cards).toHaveCount(0);
  await expect(section.locator(".count")).toHaveText("0");
  expect(errors).toEqual([]);
});
