import type { Page } from "@playwright/test";

// Workspace changes start from the dashboard; history restores the work route without reloading drafts.
export async function switchWorkWorkspace(page: Page, name: string | RegExp) {
  await openMenuPage(page, "대시보드");
  await page
    .getByRole("button", { name: "작업공간 선택", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name, exact: typeof name === "string" })
    .click();
  await page.goBack();
  await page.goBack();
}

// Use the shared menu so client-side drafts survive navigation.
export async function openMenuPage(page: Page, name: string) {
  const menu = page
    .getByRole("button", { name: /^(메뉴 열기|전체 메뉴 열기)$/ })
    .filter({ visible: true })
    .first();
  const expand = page.getByRole("button", {
    name: "사이드바 펼치기",
    exact: true,
  });
  const collapsed = await expand.isVisible();
  if (await menu.isVisible()) await menu.click();
  else if (collapsed) await expand.click();
  await page
    .getByRole("link", { name: "전체 메뉴", exact: true })
    .filter({ visible: true })
    .click();
  if (collapsed)
    await page
      .getByRole("button", { name: "사이드바 접기", exact: true })
      .click();
  await page
    .locator(".directory-card")
    .filter({ has: page.getByText(name, { exact: true }) })
    .getByRole("link")
    .click();
}
