import { expect, test } from "@playwright/test";

for (const path of ["/", "/login/", "/playout/example/?workspace=example"]) {
  test(`product entry uses current UI and cannot expose example/retired state: ${path}`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(path);
    await expect(
      page.getByRole("heading", { name: "로그인", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("alert")).toHaveText(
      "서버 연결 설정이 필요합니다.",
    );
    await expect(page.locator(".connected-login .brand-mark")).toBeVisible();
    await expect(
      page.locator(
        ".studio-shell, [data-ui-direction=precision], .mockup-badge",
      ),
    ).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue("--ui-font-scale")
          .trim(),
      ),
    ).toBe("1.15");
    expect(errors).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      page.getByRole("heading", { name: "로그인", exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });
}
