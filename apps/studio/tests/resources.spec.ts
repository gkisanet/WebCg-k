import { expect, type Page, test } from "@playwright/test";

async function designer(page: Page) {
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
}
async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
}

test("그래픽 목록 상세 패널·썸네일 동기화·관련 소통 왕복", async ({ page }) => {
  const errors: string[] = [];
  const api: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (/\/api\/|\/v1\//.test(request.url())) api.push(request.url());
  });
  await designer(page);
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "그래픽 원본", exact: true })
    .click();
  await page.getByRole("button", { name: "목록 보기" }).click();
  const panel = page.getByRole("complementary", { name: "상세 패널" });
  await expect(panel.getByRole("heading", { name: "상세 정보" })).toBeVisible();
  const first = page.locator('button[data-resource-id="graphics-0"]');
  await first.click();
  await expect(
    panel.getByRole("heading", { name: "헤드라인 · 두 줄 자막" }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("columnheader")).toHaveText([
    "이름",
    "프로그램",
    "담당자",
    "상태",
    "최근 변경",
    "공유·소통",
    "상세",
    "편집",
  ]);
  await expect(
    page.locator("tbody tr").first().locator('[data-column="program"]'),
  ).toHaveText("뉴스투데이");
  await expect(
    page.locator("tbody tr").first().locator('[data-column="owner"]'),
  ).toHaveText("김하늘");
  await expect(first).not.toContainText("김하늘");
  await expect(panel.getByRole("term")).toHaveCount(0);
  const themePreview = panel.getByLabel("미리볼 디자인 테마", { exact: true });
  await expect(themePreview.locator("option:checked")).toContainText(
    "기본 테마",
  );
  await expect(
    panel.getByRole("region", { name: "프로그램·테마 매핑" }),
  ).toHaveCount(0);
  const storedBeforePreview = await page.evaluate(() =>
    JSON.stringify(localStorage),
  );
  const themeChoice = await themePreview
    .locator("option")
    .nth(1)
    .getAttribute("value");
  expect(themeChoice).toBeTruthy();
  await themePreview.selectOption(themeChoice as string);
  await expect(
    panel.getByText("미리보기만 변경됩니다.", { exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe(
    storedBeforePreview,
  );
  await themePreview.selectOption("");
  await panel.getByRole("button", { name: "크게 보기" }).click();
  await expect(
    page.getByRole("dialog", { name: "헤드라인 · 두 줄 자막 미리보기" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("button", { name: "크게 보기" })).toBeFocused();
  await panel.getByLabel("공유 범위", { exact: true }).selectOption("all");
  const description =
    "저녁 뉴스용 두 줄 자막입니다. 첫 줄은 주제, 둘째 줄은 핵심 내용을 입력합니다.";
  await panel.getByRole("button", { name: "설명 편집", exact: true }).click();
  await panel.getByLabel("설명", { exact: true }).fill(description);
  await page.locator('button[data-resource-id="graphics-1"]').click();
  await expect(panel.getByLabel("설명", { exact: true })).not.toHaveValue(
    description,
  );
  await first.click();
  await expect(panel.getByLabel("설명", { exact: true })).toHaveValue(
    description,
  );
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/resource-list-detail.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "썸네일 보기" }).click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(first).toContainText("전체 공유");
  await expect(first.locator(".resource-unread")).toBeVisible();
  await expect(first.getByTitle(description)).toBeVisible();
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/resource-thumbnails-detail.png",
    fullPage: true,
  });
  await panel.getByRole("link", { name: "관련 소통 보기" }).click();
  await expect(page).toHaveURL(/resourcePage=graphics/);
  await expect(page.locator(".resource-conversation-context")).toContainText(
    "헤드라인 · 두 줄 자막",
  );
  await expect(page.getByRole("article")).toHaveCount(2);
  await page.getByRole("link", { name: "자료로 돌아가기" }).click();
  await expect(panel.getByLabel("설명", { exact: true })).toHaveValue(
    description,
  );
  await expect(panel.getByLabel("공유 범위", { exact: true })).toHaveValue(
    "all",
  );
  await expect(first.locator(".resource-unread")).toHaveCount(0);
  await page
    .getByRole("textbox", { name: "그래픽 원본 검색" })
    .fill("결과없음");
  await expect(
    page.getByRole("heading", { name: "검색 결과가 없습니다" }),
  ).toBeVisible();
  await expect(panel.getByRole("heading", { name: "상세 정보" })).toBeVisible();
  await expect(panel.getByLabel("설명", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "검색 지우기" }).click();
  await expect(panel.getByLabel("설명", { exact: true })).toHaveValue(
    description,
  );
  for (const width of [1920, 1440, 1280]) {
    await page.setViewportSize({ width, height: 1000 });
    await noOverflow(page);
    const bounds = await panel.boundingBox();
    expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(width);
  }
  expect(errors).toEqual([]);
  expect(api).toEqual([]);
});

test("이미지 상세 패널·모바일 전환·설명 유지·읽기 전용 역할", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await designer(page);
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "이미지·자산", exact: true })
    .click();
  await page.getByRole("button", { name: "목록 보기" }).click();
  const first = page.locator('button[data-resource-id="images-0"]');
  await first.click();
  const description = "방송 배경으로 사용할 이미지 예시";
  await page
    .getByRole("button", { name: "이미지 정보 수정", exact: true })
    .click();
  const edit = page.getByRole("dialog", {
    name: "이미지 정보 수정",
    exact: true,
  });
  await expect(edit.getByLabel("공유 범위", { exact: true })).toHaveValue(
    "workspace",
  );
  await expect(edit.getByLabel("공유 범위", { exact: true })).toBeDisabled();
  await edit.getByLabel("설명", { exact: true }).fill(description);
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "이미지 정보 수정", exact: true })
    .click();
  await expect(edit.getByLabel("설명", { exact: true })).toHaveValue(
    description,
  );
  await edit.getByRole("button", { name: "저장", exact: true }).click();
  await expect(edit).toHaveCount(0);
  for (const width of [960, 820, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const sheet = page.getByRole("dialog", {
      name: "UHD 방송 배경 · 예시",
      exact: true,
    });
    await expect(sheet).toBeVisible();
    await sheet
      .getByRole("button", { name: "상세 패널 닫기", exact: true })
      .focus();
    await sheet.getByRole("button", { name: "자산 설명", exact: true }).focus();
    await expect(page.getByRole("tooltip")).toContainText(description);
    await page.keyboard.press("Escape");
    await noOverflow(page);
  }
  const sheet = page.getByRole("dialog", {
    name: "UHD 방송 배경 · 예시",
    exact: true,
  });
  await sheet.getByRole("button", { name: "크게 보기" }).click();
  await expect(
    page.getByRole("dialog", {
      name: "UHD 방송 배경 · 예시 미리보기",
      exact: true,
    }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeVisible();
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/resource-mobile-detail.png",
    fullPage: true,
  });
  expect((await sheet.boundingBox())?.height).toBe(844);
  await sheet.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(
    sheet.getByRole("button", { name: "상세 패널 닫기" }),
  ).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(first).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await first.click();
  await page.getByRole("button", { name: "자산 설명", exact: true }).focus();
  await expect(page.getByRole("tooltip")).toContainText(description);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /박서윤/ }).click();
  await page.goto("/graphics/?item=graphics-0");
  await expect(page.getByLabel("설명", { exact: true })).toHaveAttribute(
    "readonly",
    "",
  );
  await expect(page.getByLabel("공유 범위", { exact: true })).toBeDisabled();
  await page.goto("/communication/?resourcePage=devices&resource=devices-0");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "접근할 수 없는 페이지입니다",
  );
  expect(errors).toEqual([]);
});
