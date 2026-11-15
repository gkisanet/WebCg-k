import { expect, test } from "@playwright/test";

test("v9 목록의 전체 데이터 정렬·페이지 이동·검색/필터·선택 왕복·모바일", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/cuesheets/");
  for (let i = 1; i <= 17; i++) {
    await page.getByRole("button", { name: "새 큐시트", exact: true }).click();
    const form = page.getByRole("dialog");
    await form
      .getByLabel("이름", { exact: true })
      .fill(`검증 회차 ${String(i).padStart(2, "0")}`);
    await form
      .getByLabel("프로그램", { exact: true })
      .selectOption(i % 2 ? "뉴스투데이" : "이브닝 뉴스");
    await form.getByRole("button", { name: "목록에 추가" }).click();
  }
  const rows = page.locator("tbody tr");
  const current = page.getByLabel("현재 페이지", { exact: true });
  await expect(rows).toHaveCount(10);
  await expect(current).toHaveText("1 / 3");
  await page.getByRole("button", { name: "회차 정렬", exact: true }).click();
  await expect(
    page.getByRole("columnheader", { name: "회차", exact: true }),
  ).toHaveAttribute("aria-sort", "ascending");
  const names: string[] = [];
  for (let i = 0; i < 3; i++) {
    names.push(
      ...(await rows.locator('[data-column="name"] strong').allTextContents()),
    );
    if (i < 2)
      await page
        .getByRole("button", { name: "다음 페이지", exact: true })
        .click();
  }
  expect(names).toHaveLength(22);
  expect(new Set(names).size).toBe(22);
  expect(names).toEqual(
    [...names].sort(
      new Intl.Collator("ko", { numeric: true, sensitivity: "base" }).compare,
    ),
  );
  const search = page.getByRole("textbox", { name: "큐시트 검색" });
  await search.fill("검증 회차");
  await expect(current).toHaveText("1 / 2");
  await expect(rows).toHaveCount(10);
  await page
    .getByRole("button", { name: "마지막 페이지", exact: true })
    .click();
  await expect(rows).toHaveCount(7);
  await page.getByRole("button", { name: "검증 회차 17", exact: true }).click();
  await page
    .locator("#cue-detail")
    .getByRole("link", { name: /관련 소통/ })
    .click();
  await page
    .getByRole("link", { name: "큐시트로 돌아가기", exact: true })
    .click();
  await expect(current).toHaveText("2 / 2");
  await expect(page.locator("#cue-detail")).toContainText("검증 회차 17");
  await expect(search).toHaveValue("검증 회차");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "검증 회차 17", exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "회차 정렬", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(current).toHaveText("1 / 2");
  await expect(rows.first()).toContainText("검증 회차 17");
  await expect(
    page.getByRole("columnheader", { name: "회차", exact: true }),
  ).toHaveAttribute("aria-sort", "descending");
  await page.getByLabel("프로그램 필터").selectOption("이브닝 뉴스");
  await expect(rows).toHaveCount(8);
  await expect(current).toHaveText("1 / 1");
  await page.getByLabel("상태 필터", { exact: true }).selectOption("작성 중");
  await expect(rows).toHaveCount(8);
  await expect(rows.locator('[data-column="program"]')).toHaveText(
    Array(8).fill("이브닝 뉴스"),
  );
  await search.fill("존재하지 않는 회차");
  await expect(rows).toHaveCount(0);
  await expect(current).toHaveText("0 / 0");
  await expect(
    page.getByRole("button", { name: "다음 페이지", exact: true }),
  ).toBeDisabled();
  await page
    .locator(".results-caption")
    .getByRole("button", { name: "필터 초기화", exact: true })
    .click();
  await page.getByLabel("페이지당 항목 수").selectOption("20");
  await expect(rows).toHaveCount(20);
  await page.getByRole("button", { name: "다음 페이지", exact: true }).click();
  await expect(rows).toHaveCount(2);
  await page.getByLabel("페이지당 항목 수").selectOption("50");
  await expect(rows).toHaveCount(22);
  await expect(current).toHaveText("1 / 1");
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/table-v9-desktop.png",
    fullPage: true,
  });
  await page.getByLabel("페이지당 항목 수").selectOption("10");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page
    .getByRole("button", { name: "다음 페이지", exact: true })
    .scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: "다음 페이지", exact: true }).click();
  await expect(current).toHaveText("2 / 3");
  await expect(
    page.getByRole("button", { name: "다음 페이지", exact: true }),
  ).toBeFocused();
  await expect(
    page.getByRole("link", { name: "본문으로 건너뛰기" }),
  ).not.toBeInViewport();
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/table-v9-mobile.png",
    fullPage: false,
  });
  expect(errors).toEqual([]);
});

test("송출매체 검색·열 정렬 및 프로그램/자원 목록의 정렬", async ({ page }) => {
  await page.goto("/playout/");
  await page.getByRole("textbox", { name: "송출 프로젝트 검색" }).fill("2tv");
  await expect(page.locator("tbody tr")).toHaveCount(3);
  await expect(page.locator('[data-column="outlet"]')).toHaveText([
    "2TV",
    "2TV",
    "2TV",
  ]);
  await page
    .locator(".results-caption")
    .getByRole("button", { name: "필터 초기화", exact: true })
    .click();
  await page
    .getByRole("button", { name: "송출매체 정렬", exact: true })
    .click();
  await expect(page.locator('[data-column="outlet"]')).toHaveText([
    "1TV",
    "1TV",
    "1TV",
    "2TV",
    "2TV",
    "2TV",
  ]);
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name: "프로그램", exact: true })
    .click();
  await page.getByRole("button", { name: "담당자 정렬", exact: true }).click();
  await expect(
    page.getByRole("columnheader", { name: "담당자", exact: true }),
  ).toHaveAttribute("aria-sort", "ascending");
  await page.goto("/graphics/");
  await page.getByRole("button", { name: "목록 보기", exact: true }).click();
  await page
    .getByRole("button", { name: "최근 변경 정렬", exact: true })
    .click();
  await expect(page.locator('[data-column="changed"]').first()).toHaveText(
    "어제 18:20",
  );
  await page.getByRole("button", { name: "이름 정렬", exact: true }).click();
  const first = page.locator("button[data-resource-id]").first();
  const id = await first.getAttribute("data-resource-id");
  await first.click();
  await page.getByRole("button", { name: "썸네일 보기", exact: true }).click();
  await expect(
    page.locator(`button[data-resource-id="${id}"]`),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "목록 보기", exact: true }).click();
  await expect(
    page.getByRole("columnheader", { name: "이름", exact: true }),
  ).toHaveAttribute("aria-sort", "ascending");
});

test("자료 목록의 페이지/보기 유지와 정렬 중 생성한 항목 자동 선택", async ({
  page,
}) => {
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/grids/");
  await page.getByRole("button", { name: "목록 보기", exact: true }).click();
  for (let i = 1; i <= 10; i++) {
    await page.getByRole("button", { name: "새 그리드", exact: true }).click();
    const form = page.getByRole("dialog", { name: "새 그리드", exact: true });
    await form.getByLabel("그리드 이름").fill(`검증 그리드 ${i}`);
    await form.getByRole("button", { name: "그리드 만들기" }).click();
    await page.getByRole("link", { name: "그리드 목록으로 돌아가기" }).click();
    await expect(
      page
        .getByRole("complementary", { name: "상세 패널" })
        .getByRole("heading", { name: `검증 그리드 ${i}`, exact: true }),
    ).toBeVisible();
  }
  await page.keyboard.press("Escape");
  const current = page.getByLabel("현재 페이지", { exact: true });
  await page
    .getByRole("button", { name: "마지막 페이지", exact: true })
    .click();
  await expect(current).toHaveText("2 / 2");
  await page.getByRole("button", { name: "썸네일 보기", exact: true }).click();
  await expect(current).toHaveText("2 / 2");
  await expect(page.locator(".resource-card")).toHaveCount(3);
  await page.getByRole("button", { name: "목록 보기", exact: true }).click();
  await expect(current).toHaveText("2 / 2");
  await page.getByRole("button", { name: "이름 정렬", exact: true }).click();
  await expect(current).toHaveText("1 / 2");
  await page
    .getByRole("textbox", { name: "그리드 가이드 검색" })
    .fill("없는 검색어");
  await page.getByRole("button", { name: "새 그리드", exact: true }).click();
  const form = page.getByRole("dialog", { name: "새 그리드", exact: true });
  await form.getByLabel("그리드 이름").fill("힣 마지막 그리드");
  await form.getByRole("button", { name: "그리드 만들기" }).click();
  await page.getByRole("link", { name: "그리드 목록으로 돌아가기" }).click();
  await expect(current).toHaveText("2 / 2");
  await expect(
    page.getByRole("textbox", { name: "그리드 가이드 검색" }),
  ).toHaveValue("");
  await expect(
    page.getByRole("button", { name: "힣 마지막 그리드", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page
      .getByRole("complementary", { name: "상세 패널" })
      .getByRole("heading", { name: "힣 마지막 그리드", exact: true }),
  ).toBeVisible();
});
