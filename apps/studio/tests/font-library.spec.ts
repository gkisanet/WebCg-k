import { expect, type Page, test } from "@playwright/test";
import { additionalEditorFontFamilies } from "@webcg/contracts";

async function openFonts(page: Page) {
  await page.goto("/fonts/");
  await expect(
    page.getByRole("heading", { name: /폰트/, level: 1 }),
  ).toBeVisible({ timeout: 10000 });
}

test("서체 상세 해시는 뒤로·앞으로·새로고침에서 목록 위치와 견본 설정을 보존한다", async ({
  page,
}, info) => {
  await openFonts(page);
  await page.getByLabel("미리보기 문구").fill("목록으로 돌아갈 자리 123");
  await page.getByRole("slider", { name: /견본 크기/ }).fill("60");
  await page.getByRole("button", { name: "어둡게", exact: true }).click();
  const card = page.locator('[data-font-family="nanumsquareround"]');
  await card.scrollIntoViewIfNeeded();
  const listY = await page.evaluate(() => window.scrollY);
  expect(listY).toBeGreaterThan(200);
  await expect(card).toHaveAttribute("href", "/fonts/#font=nanumsquareround");
  await card.click();
  const heading = page.getByRole("heading", {
    name: "나눔스퀘어라운드",
    exact: true,
  });
  await expect(page).toHaveURL(/\/fonts\/#font=nanumsquareround$/);
  await expect(heading).toBeFocused();
  await page.goBack();
  await expect(card).toBeFocused();
  await expect
    .poll(async () =>
      Math.abs((await page.evaluate(() => window.scrollY)) - listY),
    )
    .toBeLessThan(3);
  await expect(page.getByLabel("미리보기 문구")).toHaveValue(
    "목록으로 돌아갈 자리 123",
  );
  await page.goForward();
  await expect(heading).toBeFocused();
  await page.reload();
  await expect(heading).toBeVisible({ timeout: 15000 });
  await page.goBack();
  await expect(card).toBeFocused();
  await expect
    .poll(async () =>
      Math.abs((await page.evaluate(() => window.scrollY)) - listY),
    )
    .toBeLessThan(3);
  await expect(page.getByLabel("미리보기 문구")).toHaveValue(
    "목록으로 돌아갈 자리 123",
  );
  await expect(page.getByRole("slider", { name: /견본 크기/ })).toHaveValue(
    "60",
  );
  await expect(
    page.getByRole("button", { name: "어둡게", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: info.outputPath("font-back-restored.png") });
});

test("서체 상세 주소를 직접 열거나 새 탭으로 열고 목록으로 복귀한다", async ({
  page,
  context,
}) => {
  await page.goto("/fonts/#font=nanumsquareround");
  await expect(
    page.getByRole("heading", { name: "나눔스퀘어라운드", exact: true }),
  ).toBeVisible({ timeout: 15000 });
  await page
    .getByRole("link", { name: "폰트 목록으로 돌아가기", exact: true })
    .click();
  await expect(page).toHaveURL(/\/fonts\/$/);
  const card = page.locator('[data-font-family="nanumsquareround"]');
  const opened = context.waitForEvent("page");
  await card.click({ modifiers: ["ControlOrMeta"] });
  const tab = await opened;
  await expect(tab).toHaveURL(/#font=nanumsquareround$/);
  await expect(
    tab.getByRole("heading", { name: "나눔스퀘어라운드", exact: true }),
  ).toBeVisible({ timeout: 15000 });
  await expect(page.locator(".font-library-card")).toHaveCount(25);
  await tab.close();
});

test("알 수 없는 서체 해시는 복귀 경로를 제공하며 검색·분류 뒤로 가기도 유지한다", async ({
  page,
}) => {
  await page.goto("/fonts/#font=missing%22%3E");
  await expect(
    page.getByRole("heading", { name: "폰트를 찾을 수 없습니다", exact: true }),
  ).toBeVisible({ timeout: 15000 });
  await page
    .getByRole("button", { name: "폰트 목록으로", exact: true })
    .click();
  await expect(page.locator(".font-library-card")).toHaveCount(25);
  await page.getByLabel("서체 분류").selectOption("명조");
  await page.getByLabel("폰트 검색").fill("함렛");
  await page.locator('[data-font-family="hahmlet"]').click();
  await expect(page).toHaveURL(/#font=hahmlet$/);
  await page.goBack();
  await expect(page.getByLabel("폰트 검색")).toHaveValue("함렛");
  await expect(page.getByLabel("서체 분류")).toHaveValue("명조");
  await expect(page.locator(".font-library-card")).toHaveCount(1);
});

test("추가 서체 20종의 실제 로컬 파일을 모두 로드하고 라이선스를 제공한다", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openFonts(page);
  await expect(page.locator(".font-library-card")).toHaveCount(25);
  const faces = additionalEditorFontFamilies.flatMap((family) =>
    family.faces.map((face) => ({ id: family.id, weight: face.weight })),
  );
  await expect
    .poll(
      () =>
        page.evaluate(
          (faces) =>
            faces.filter(
              ({ id, weight }) =>
                !Array.from(document.fonts).some(
                  (font) =>
                    font.family === `MockSpecimen-${id}` &&
                    font.weight === String(weight) &&
                    font.status === "loaded",
                ),
            ),
          faces,
        ),
      { timeout: 30000 },
    )
    .toEqual([]);
  await page.getByLabel("폰트 검색").fill("나눔스퀘어라운드");
  await page.locator('[data-font-family="nanumsquareround"]').click();
  await expect(
    page.getByRole("link", { name: "라이선스 원문" }),
  ).toHaveAttribute("href", "/fonts/NanumSquareRound-LICENSE.txt");
  await page.screenshot({ path: info.outputPath("noonnu-font-detail.png") });
  expect(errors).toEqual([]);
});

test("새 고딕·명조·제목 서체를 원본에 선택하고 실제 글꼴로 저장한다", async ({
  page,
}, info) => {
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
  await page
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  const text = page.locator('.ga-board > svg [data-text-id="name"]');
  for (const id of [
    "notosanskr",
    "hahmlet",
    "kiranghaerang",
    "nanumsquareround",
  ]) {
    await page
      .getByRole("combobox", { name: "서체", exact: true })
      .selectOption(id);
    await expect(page.locator(".ga-board > svg")).toHaveAttribute(
      "data-fonts-ready",
      "true",
    );
    await expect(text).toHaveAttribute(
      "font-family",
      `MockSpecimen-${id}, sans-serif`,
    );
    await expect
      .poll(() =>
        page.evaluate(
          (id) =>
            Array.from(document.fonts).some(
              (font) =>
                font.family === `MockSpecimen-${id}` &&
                font.status === "loaded",
            ),
          id,
        ),
      )
      .toBe(true);
  }
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "목업 저장", exact: true }),
  ).toBeDisabled();
  await page.screenshot({ path: info.outputPath("noonnu-graphic-font.png") });
});

test("폰트는 공통 패널 없이 실제 서체를 비교하고 견본 설정·포커스를 보존한다", async ({
  page,
}) => {
  await openFonts(page);
  await expect(page.locator(".font-library-card")).toHaveCount(25);
  await expect(
    page.locator(".resource-detail-placeholder, #resource-detail"),
  ).toHaveCount(0);
  await expect(page.locator(".font-library-load")).toHaveCount(0);
  await page.getByLabel("미리보기 문구").fill("방송 그래픽 123");
  await page.getByRole("slider", { name: /견본 크기/ }).fill("60");
  await page.getByRole("button", { name: "어둡게", exact: true }).click();
  const card = page.locator('[data-font-family="pretendard"]');
  await card.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Pretendard", exact: true }),
  ).toBeFocused();
  await expect(page.locator(".font-library-faces > li")).toHaveCount(3);
  await expect(page.locator(".font-library-sample > span").first()).toHaveText(
    "방송 그래픽 123",
  );
  await expect(page.locator(".font-library-sample > span").first()).toHaveCSS(
    "font-size",
    "60px",
  );
  await expect(page.locator(".font-library-sample").first()).toHaveAttribute(
    "data-surface",
    "dark",
  );
  expect(
    await page.evaluate(() =>
      [400, 500, 700].every((weight) =>
        document.fonts.check(`${weight} 60px MockSpecimen-pretendard`, "방송"),
      ),
    ),
  ).toBe(true);
  await expect(
    page.getByRole("link", { name: "라이선스 원문" }),
  ).toHaveAttribute("href", "/fonts/Pretendard-LICENSE.txt");
  const breadcrumb = page.getByRole("navigation", { name: "페이지 경로" });
  const back = breadcrumb.getByRole("link", {
    name: "폰트 목록으로 돌아가기",
    exact: true,
  });
  await expect(back).toHaveText("폰트 목록");
  await expect(back.locator("svg.lucide-arrow-left")).toBeVisible();
  await expect(back).toHaveCSS("text-decoration-line", "underline");
  await expect(breadcrumb.locator('[aria-current="page"]')).toHaveText(
    "Pretendard",
  );
  await expect(back).toHaveAttribute("href", "/fonts/");
  await expect(
    page.getByRole("button", { name: "폰트 목록으로", exact: true }),
  ).toHaveCount(0);
  await expect(back).toBeInViewport({ ratio: 1 });
  const backBox = await back.boundingBox();
  const headerBox = await page.locator(".app-header").boundingBox();
  expect(
    backBox &&
      headerBox &&
      backBox.y >= headerBox.y &&
      backBox.y + backBox.height <= headerBox.y + headerBox.height,
  ).toBe(true);
  await back.click();
  await expect(card).toBeFocused();
  await expect(breadcrumb.locator('[aria-current="page"]')).toHaveText("폰트");
  await expect(page.getByLabel("미리보기 문구")).toHaveValue("방송 그래픽 123");
  await expect(page.getByRole("slider", { name: /견본 크기/ })).toHaveValue(
    "60",
  );
  await expect(
    page.getByRole("button", { name: "어둡게", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Enter");
  await expect(back).toBeVisible();
  await back.focus();
  await page.keyboard.press("Enter");
  await expect(card).toBeFocused();
  await page.keyboard.press("Enter");
  await page.getByLabel("미리보기 문구").focus();
  await page.keyboard.press("Escape");
  await expect(card).toBeFocused();
  await page.getByLabel("서체 분류").selectOption("명조");
  await expect(page.locator(".font-library-card")).toHaveCount(5);
  await page.getByLabel("폰트 검색").fill("없는 서체");
  await expect(
    page.getByRole("heading", { name: "검색 결과가 없습니다" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "필터 초기화" }).click();
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name: "대시보드", exact: true })
    .click();
  await page.goBack();
  await expect(page.getByLabel("미리보기 문구")).toHaveValue("방송 그래픽 123");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".font-library-card").first()).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: new URL(
      "../../../.local/v2/navigation-preview/fonts-mobile.png",
      import.meta.url,
    ).pathname,
    fullPage: true,
  });
});

test("폰트 파일 로딩 실패를 표시하고 재시도로 실제 견본을 복원한다", async ({
  page,
}) => {
  await page.route("**/fonts/Pretendard-Regular.woff2", (route) =>
    route.abort(),
  );
  await openFonts(page);
  await expect(page.locator('[data-font-family="pretendard"]')).toContainText(
    "폰트 파일을 불러오지 못했습니다.",
  );
  await page.unroute("**/fonts/Pretendard-Regular.woff2");
  await page.getByRole("button", { name: "다시 불러오기" }).click();
  await expect(page.locator(".font-library-load")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.screenshot({
    path: new URL(
      "../../../.local/v2/navigation-preview/fonts-desktop.png",
      import.meta.url,
    ).pathname,
    fullPage: true,
  });
});

test("폰트 견본은 빈 작업공간과 접근 제한을 구분한다", async ({ page }) => {
  await openFonts(page);
  await page
    .getByRole("button", { name: "작업공간 선택", exact: true })
    .click();
  await page.getByRole("menuitem", { name: /새 작업공간/ }).click();
  await expect(
    page.getByRole("heading", { name: "등록된 폰트가 없습니다" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /최도현/ }).click();
  await page.goto("/fonts/");
  await expect(
    page.getByRole("heading", { name: "접근할 수 없는 페이지입니다" }),
  ).toBeVisible();
});
