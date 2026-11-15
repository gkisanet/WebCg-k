import { expect, type Page } from "@playwright/test";

export async function openWorkSettings(page: Page) {
  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "작업 설정", exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function closeWorkSettings(page: Page) {
  await page
    .getByRole("dialog", { name: "작업 설정", exact: true })
    .getByRole("button", { name: "닫기", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "작업 설정", exact: true }),
  ).toHaveCount(0);
}
