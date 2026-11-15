import { expect, test } from "@playwright/test";

test("language switching preserves the screen, loads English on demand and survives reload", async ({
  page,
}) => {
  const errors: string[] = [];
  const downloads: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (request) => {
    if (/\/assets\/en-[^/]+\.(?:js|json)$/.test(request.url()))
      downloads.push(request.url());
  });
  await page.goto("/login/");
  await expect(
    page.getByRole("heading", { name: "로그인", exact: true }),
  ).toBeVisible();
  expect(downloads).toEqual([]);
  const loginRoot = page.locator(".connected-login");
  await loginRoot.evaluate((node) => {
    node.setAttribute("data-preservation", "same");
  });
  const selector = page.getByRole("combobox", {
    name: "표시 언어",
    exact: true,
  });
  await selector.selectOption("en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(
    page.getByRole("heading", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("alert")).toHaveText(
    "Server connection settings are required.",
  );
  await expect(loginRoot).toHaveAttribute("data-preservation", "same");
  await expect(
    page.getByRole("combobox", { name: "Display language" }),
  ).toHaveValue("en");
  expect(downloads).toHaveLength(1);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Display language" })
    .selectOption("ko");
  await expect(
    page.getByRole("heading", { name: "로그인", exact: true }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "ko");
  expect(errors).toEqual([]);
});

test("unavailable storage does not block entry", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Storage.prototype, "getItem", {
      value: () => {
        throw new DOMException("Denied", "SecurityError");
      },
    });
    Object.defineProperty(Storage.prototype, "setItem", {
      value: () => {
        throw new DOMException("Denied", "SecurityError");
      },
    });
  });
  await page.goto("/login/");
  await page.getByRole("combobox", { name: "표시 언어" }).selectOption("en");
  await expect(
    page.getByRole("heading", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toContainText(
    "Your language preference will only be kept in this window.",
  );
});

test("an unsupported saved locale falls back to Korean", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("webcg:locale:v1", "fr"));
  await page.goto("/login/");
  await expect(
    page.getByRole("heading", { name: "로그인", exact: true }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "ko");
});

test("a failed English download keeps the Korean screen usable", async ({
  page,
}) => {
  await page.route(/\/assets\/en-[^/]+\.(?:js|json)$/, (route) =>
    route.abort(),
  );
  await page.goto("/login/");
  await page.getByRole("combobox", { name: "표시 언어" }).selectOption("en");
  await expect(page.getByRole("status")).toContainText(
    "영어 번역을 불러오지 못했습니다.",
  );
  await expect(
    page.getByRole("heading", { name: "로그인", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("combobox", { name: "표시 언어" })).toBeEnabled();
  await page.unroute(/\/assets\/en-[^/]+\.(?:js|json)$/);
  await page.getByRole("combobox", { name: "표시 언어" }).selectOption("en");
  await expect(
    page.getByRole("heading", { name: "Sign in", exact: true }),
  ).toBeVisible();
});
