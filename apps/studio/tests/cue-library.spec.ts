import { expect, test } from "@playwright/test";
import { openMenuPage } from "./workspace-navigation";

test("프로그램/전체 검색·키보드 탭·검색 상태 왕복", async ({ page }) => {
  await page.goto("/cuesheets/cuesheets-0/");
  const library = page.getByRole("region", {
    name: "그래픽 라이브러리",
    exact: true,
  });
  await expect(library.getByLabel("라이브러리 검색 범위")).toHaveValue(
    "program",
  );
  const count = await library.locator("article").count();
  await library.getByLabel("라이브러리 검색 범위").selectOption("all");
  await expect
    .poll(() => library.locator("article").count())
    .toBeGreaterThan(count);
  await library
    .getByRole("textbox", { name: "큐시트 그래픽 검색" })
    .fill("인터뷰");
  await expect(library.locator("article")).toHaveCount(1);
  await page.getByRole("link", { name: "큐시트 목록으로 돌아가기" }).click();
  await page.getByRole("link", { name: "큐시트 작업하기" }).click();
  await expect(
    library.getByRole("textbox", { name: "큐시트 그래픽 검색" }),
  ).toHaveValue("인터뷰");
  await library.getByRole("tab", { name: "단일 그래픽", exact: true }).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(
    library.getByRole("tab", { name: "묶음", exact: true }),
  ).toBeFocused();
  await expect(
    library.getByRole("tab", { name: "묶음", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
});

test("섹션에서 묶음 저장·두 번 담기·undo/redo·새 버전 독립성", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/cuesheets/cuesheets-0/");
  await expect(page.locator(".cue-work-entry").first()).toBeVisible();
  const initialCount = await page.locator(".cue-work-entry").count();
  const sectionCount = await page.locator(".cue-work-section-row").count();
  await page
    .getByRole("button", { name: "묶음으로 저장", exact: true })
    .click();
  const create = page.getByRole("dialog", {
    name: "섹션을 그래픽 묶음으로 저장",
  });
  await create
    .getByLabel("묶음 이름", { exact: true })
    .fill("현장 재사용 세트");
  await create.getByLabel("현재 문구·이미지도 포함").check();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "묶음으로 저장", exact: true })
    .click();
  await expect(create.getByLabel("묶음 이름", { exact: true })).toHaveValue(
    "현장 재사용 세트",
  );
  await expect(create.getByLabel("현재 문구·이미지도 포함")).toBeChecked();
  await create.getByRole("button", { name: "묶음 저장", exact: true }).click();
  const library = page.getByRole("region", {
    name: "그래픽 라이브러리",
    exact: true,
  });
  await library.getByRole("tab", { name: "묶음", exact: true }).click();
  await library
    .getByRole("textbox", { name: "큐시트 그래픽 검색" })
    .fill("현장 재사용");
  const card = library
    .locator("article")
    .filter({ hasText: "현장 재사용 세트" });
  await expect(card).toHaveCount(1);
  for (let n = 0; n < 2; n++) {
    await card.getByRole("button", { name: "묶음 담기", exact: true }).click();
    const insert = page.getByRole("dialog", {
      name: "큐시트에 묶음 담기",
      exact: true,
    });
    await insert.getByLabel("담을 섹션").selectOption("new");
    await insert
      .getByRole("button", { name: "한 번에 담기", exact: true })
      .click();
    await expect(page.locator("#cue-work-detail-title")).toBeFocused();
    await expect(
      page.getByRole("button", { name: "묶음으로 저장", exact: true }),
    ).toHaveCount(0);
  }
  await expect(page.locator(".cue-work-entry")).toHaveCount(initialCount * 3);
  await expect(page.locator(".cue-work-section-row")).toHaveCount(
    sectionCount + 2,
  );
  const ids = await page
    .locator(".cue-work-entry [data-cue-select]")
    .evaluateAll((nodes) =>
      nodes.map((n) => (n as HTMLElement).dataset.cueSelect),
    );
  expect(new Set(ids).size).toBe(ids.length);
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.locator(".cue-work-entry")).toHaveCount(initialCount * 2);
  await expect(page.locator(".cue-work-section-row")).toHaveCount(
    sectionCount + 1,
  );
  await page.getByRole("button", { name: "다시 실행", exact: true }).click();
  await expect(page.locator(".cue-work-entry")).toHaveCount(initialCount * 3);
  await card.getByRole("button", { name: "묶음 편집", exact: true }).click();
  const edit = page.getByRole("dialog", {
    name: "그래픽 묶음 편집",
    exact: true,
  });
  await edit.getByLabel("추가할 그래픽").selectOption({ index: 1 });
  await edit.getByRole("button", { name: "그래픽 추가", exact: true }).click();
  await page.keyboard.press("Escape");
  await card.getByRole("button", { name: "묶음 편집", exact: true }).click();
  await expect(edit.getByRole("listitem")).toHaveCount(initialCount + 1);
  await edit.getByRole("button", { name: "새 버전 저장", exact: true }).click();
  await expect(card.getByLabel("현장 재사용 세트 게시 버전")).toHaveValue("1");
  await expect(page.locator(".cue-work-entry")).toHaveCount(initialCount * 3);
  await card.getByLabel("현장 재사용 세트 게시 버전").selectOption("2");
  await expect(card).toContainText(`그래픽 ${initialCount + 1}개`);
  await page.screenshot({
    path: "../../.local/v2/cue-library-validation/desktop.png",
    fullPage: true,
  });
  await openMenuPage(page, "그래픽 묶음");
  await page
    .locator("button[data-resource-id]")
    .filter({ hasText: "현장 재사용 세트" })
    .click();
  await expect(page.getByRole("region", { name: "묶음 구성" })).toContainText(
    `r2 · 그래픽 ${initialCount + 1}개`,
  );
  await page.getByRole("button", { name: "묶음 편집", exact: true }).click();
  await expect(edit.getByRole("listitem")).toHaveCount(initialCount + 1);
  expect(errors).toEqual([]);
});

test("모바일 라이브러리·빈 검색·닫기 후 입력 보존", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/cuesheets/cuesheets-0/");
  await page
    .getByRole("navigation", { name: "큐시트 작업 패널" })
    .getByRole("button", { name: "라이브러리", exact: true })
    .click();
  const library = page.getByRole("region", {
    name: "그래픽 라이브러리",
    exact: true,
  });
  await library
    .getByRole("textbox", { name: "큐시트 그래픽 검색" })
    .fill("없는 그래픽 이름");
  await expect(library).toContainText("검색 결과가 없습니다.");
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: "../../.local/v2/cue-library-validation/mobile.png",
    fullPage: true,
  });
});
