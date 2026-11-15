import { expect, test } from "@playwright/test";

test("login introduction preserves reduced motion, chapter controls and screen assets", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/login/");
  const film = page.getByRole("region", { name: "WebCG 제품 소개" });
  await expect(film).toHaveAttribute("data-paused", "true");
  await expect(
    page.getByRole("heading", { name: "로그인", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "모든 그래픽을 제때, 제자리에." }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { level: 2 })).toHaveCount(1);

  await film.getByRole("button", { name: "2. 화면 둘러보기" }).click();
  await expect(
    film.getByRole("button", { name: "2. 화면 둘러보기" }),
  ).toHaveAttribute("aria-current", "step");
  await expect(film).toHaveAttribute("data-paused", "true");
  await expect
    .poll(() =>
      film
        .locator("[data-scene=reel] img")
        .evaluateAll((images) =>
          images.every(
            (image) =>
              (image as HTMLImageElement).complete &&
              (image as HTMLImageElement).naturalWidth > 0,
          ),
        ),
    )
    .toBe(true);
  await expect(film.locator("[data-scene=reel] img")).toHaveCount(6);

  await film.getByRole("button", { name: "소개 재생" }).click();
  await expect(film).not.toHaveAttribute("data-paused", "true");
  await film.getByRole("button", { name: "소개 일시정지" }).click();
  await expect(film).toHaveAttribute("data-paused", "true");
  await film.getByRole("button", { name: "7. 마무리" }).focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "방송 그래픽을 위한 하나의 작업공간." }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("login introduction advances during playback and stops on pause", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/login/");
  const film = page.getByRole("region", { name: "WebCG 제품 소개" });
  const intro = film.getByRole("button", { name: "1. 소개", exact: true });
  const reel = film.getByRole("button", {
    name: "2. 화면 둘러보기",
    exact: true,
  });
  await expect(reel).toHaveAttribute("aria-current", "step", {
    timeout: 10000,
  });
  await film.getByRole("button", { name: "소개 일시정지" }).click();
  await intro.click();
  await page.waitForTimeout(6500);
  await expect(intro).toHaveAttribute("aria-current", "step");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(film).toHaveAttribute("data-paused", "true");
});
