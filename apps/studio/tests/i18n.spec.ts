import { expect, type Page, test } from "@playwright/test";

async function changeWorkLanguage(page: Page, locale: "ko" | "en") {
  await page
    .getByRole("button", {
      name: locale === "en" ? "작업 설정" : "Workspace settings",
      exact: true,
    })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", {
      name: locale === "en" ? "화면" : "Display",
      exact: true,
    })
    .click();
  await dialog
    .getByRole("combobox", {
      name: locale === "en" ? "표시 언어" : "Display language",
    })
    .selectOption(locale);
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
  await page.keyboard.press("Escape");
}

test("English preferences and navigation keep their language after reload", async ({
  page,
}) => {
  await page.goto("/preferences/");
  await page.getByRole("combobox", { name: "표시 언어" }).selectOption("en");
  await expect(
    page.getByRole("heading", { name: "Preferences", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Playout projects", exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Preferences", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: "/tmp/webcg-i18n-preferences-en.png",
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.goto("/graphics/");
  const status = page
    .locator("select")
    .filter({ has: page.locator('option[value="팀 게시"]') });
  await status.selectOption("팀 게시");
  await expect(status).toHaveValue("팀 게시");
  const statusText = await status.locator("option:checked").innerText();
  expect(statusText).not.toMatch(/[가-힣]/);
  await expect(page.locator(".status").first()).toHaveText(statusText);
});

test("switching language preserves unsaved graphic text, selected layer and mounted canvas", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
  await page
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  const input = page.getByRole("textbox", { name: "문구", exact: true });
  // This is also a UI dictionary key: graphic content must never be translated.
  await input.fill("로그인");
  await input.evaluate((node) => {
    node.setAttribute("data-language-preservation", "input");
  });
  await page.locator(".ga-board > svg").evaluate((node) => {
    node.setAttribute("data-language-preservation", "canvas");
  });
  await changeWorkLanguage(page, "en");
  await expect(
    page.locator('[data-language-preservation="input"]'),
  ).toHaveValue("로그인");
  await expect(
    page.locator('[data-language-preservation="canvas"]'),
  ).toHaveCount(1);
  await expect(
    page.locator('.ga-board > svg [data-text-id="name"]'),
  ).toContainText("로그인");
  await expect(
    page.getByRole("button", { name: "Save as", exact: true }),
  ).toBeVisible();
  await expect
    .poll(async () =>
      (await page.locator(".ga-field-label:visible").allTextContents()).filter(
        (text) => /[가-힣]/.test(text),
      ),
    )
    .toEqual([]);
  await page.screenshot({ path: "/tmp/webcg-i18n-editor-en.png" });
  await changeWorkLanguage(page, "ko");
  await expect(
    page.getByRole("textbox", { name: "문구", exact: true }),
  ).toHaveValue("로그인");
  expect(errors).toEqual([]);
});

test("playout preview retains its runtime and issues no commands on a language switch", async ({
  page,
}) => {
  const writes: string[] = [];
  const errors: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") writes.push(request.url());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/playout/workspace-preview/");
  const viewport = page.locator('[data-monitor="PVW"] .hg-viewport');
  await expect(viewport).toHaveAttribute("data-phase", "ready", {
    timeout: 20000,
  });
  const instance = await viewport.getAttribute("data-instance");
  await changeWorkLanguage(page, "en");
  await expect(viewport).toHaveAttribute("data-instance", instance ?? "");
  await expect(viewport).toHaveAttribute("data-phase", "ready");
  await expect(
    page.locator('[data-monitor="PGM"] .wp-monitor-empty'),
  ).toBeVisible();
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
  }
  await page.screenshot({ path: "/tmp/webcg-i18n-playout-en.png" });
  await changeWorkLanguage(page, "ko");
  await expect(viewport).toHaveAttribute("data-instance", instance ?? "");
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});
