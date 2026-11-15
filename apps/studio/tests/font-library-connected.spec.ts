import { expect, type Page, test } from "@playwright/test";

async function openFonts(page: Page, query = "") {
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/font-library-fixture",
    (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/fixtures/font-library.tsx"></script></body></html>',
      }),
  );
  await page.goto(`/font-library-fixture/${query}`);
  await expect(
    page.getByRole("heading", { name: /폰트/, level: 1 }),
  ).toBeVisible();
}
async function expectActualFaces(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Array.from(document.fonts).filter(
            (face) =>
              face.family === "MockSpecimen-registered-nanumsquareround" &&
              face.status === "loaded",
          ).length,
      ),
    )
    .toBe(2);
  await expect(page.locator(".font-library-load")).toHaveCount(0);
}
const fixture = (page: Page) =>
  page.evaluate(() => {
    const state = Reflect.get(window, "fontLibraryFixture");
    return {
      writes: state.writes as string[],
      previews: state.previews as string[],
    };
  });

test("제품 폰트 견본은 추가 전부터 보이며 제외 후에도 유지되고 같은 자리에서 복원한다", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openFonts(page);
  await expectActualFaces(page);
  expect((await fixture(page)).writes).toEqual([]);
  await page.getByRole("link", { name: /나눔스퀘어라운드/ }).click();
  await expect(page).toHaveURL(/#font=nanumsquareround$/);
  await expect(
    page.getByRole("button", { name: "작업공간에 추가", exact: true }),
  ).toHaveCount(2);
  await page.getByLabel("미리보기 문구").fill("등록 전 서체 비교 123");
  await expect(
    page.getByRole("link", { name: "라이선스 원문" }).first(),
  ).toHaveAttribute("href", "/fonts/NanumSquareRound-LICENSE.txt");
  await expect(page.locator(".font-library-sample > span").first()).toHaveText(
    "등록 전 서체 비교 123",
  );
  await page.screenshot({
    path: info.outputPath("font-before-registration.png"),
  });
  await page
    .getByRole("button", { name: "작업공간에 추가", exact: true })
    .first()
    .click();
  const exclude = page.getByRole("button", {
    name: "나눔스퀘어라운드 400 작업공간에서 제외",
    exact: true,
  });
  await expect(exclude).toBeVisible();
  await exclude.click();
  await expect(page.getByRole("dialog")).toContainText(
    "자동 삭제되지 않으며 언제든 복원",
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "취소", exact: true })
    .click();
  expect((await fixture(page)).writes).toEqual(["POST /assets/fonts"]);
  await exclude.click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "작업공간에서 제외", exact: true })
    .click();
  await expect(
    page.getByText("작업공간에서 제외됨", { exact: true }),
  ).toBeVisible();
  await expectActualFaces(page);
  await expect(page.locator(".font-library-sample > span").first()).toHaveText(
    "등록 전 서체 비교 123",
  );
  await page.screenshot({
    path: info.outputPath("font-excluded-with-preview.png"),
  });
  await page
    .getByRole("button", {
      name: "나눔스퀘어라운드 400 작업공간에 복원",
      exact: true,
    })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "작업공간에 복원", exact: true })
    .click();
  await expect(exclude).toBeVisible();
  const final = await fixture(page);
  expect(final.writes).toHaveLength(3);
  expect(final.previews).toHaveLength(2);
  expect(errors).toEqual([]);
});

test("추가 권한이 없는 멤버도 실제 견본을 비교할 수 있다", async ({ page }) => {
  await openFonts(page, "?viewer=1");
  await expectActualFaces(page);
  await page.getByRole("link", { name: /나눔스퀘어라운드/ }).click();
  for (const button of await page
    .getByRole("button", { name: "작업공간에 추가", exact: true })
    .all())
    await expect(button).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "폰트 업로드", exact: true }),
  ).toBeDisabled();
  expect((await fixture(page)).writes).toEqual([]);
});

test("등록 전 견본 로드 실패를 표시하고 같은 파일을 재시도한다", async ({
  page,
}) => {
  await openFonts(page, "?fail=1");
  await expect(page.getByRole("alert")).toContainText(
    "일부 견본을 표시할 수 없습니다",
  );
  await expect(page.locator(".font-library-load")).toContainText(
    "폰트 파일을 불러오지 못했습니다",
  );
  await page.evaluate(() => {
    Reflect.get(window, "fontLibraryFixture").failPreview = false;
  });
  await page
    .getByRole("button", { name: "다시 불러오기", exact: true })
    .click();
  await expectActualFaces(page);
  expect((await fixture(page)).writes).toEqual([]);
});

test("제품 상세 해시는 작업공간을 유지하고 직접 진입·새로고침·뒤로 가기를 지원한다", async ({
  page,
}) => {
  await openFonts(
    page,
    "?workspace=font-preview-fixture#font=nanumsquareround",
  );
  const heading = page.getByRole("heading", {
    name: "나눔스퀘어라운드",
    exact: true,
  });
  await expect(heading).toBeVisible();
  await expectActualFaces(page);
  await page.reload();
  await expect(heading).toBeVisible();
  await page
    .getByRole("link", { name: "폰트 목록으로 돌아가기", exact: true })
    .click();
  await expect(page).toHaveURL(/\?workspace=font-preview-fixture$/);
  const card = page.locator('[data-font-family="registered-nanumsquareround"]');
  await card.click();
  await expect(page).toHaveURL(
    /\?workspace=font-preview-fixture#font=nanumsquareround$/,
  );
  await page.goBack();
  await expect(card).toBeFocused();
  await page.goForward();
  await expect(heading).toBeFocused();
  expect((await fixture(page)).writes).toEqual([]);
});
