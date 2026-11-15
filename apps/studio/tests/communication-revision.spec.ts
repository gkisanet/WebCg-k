import { expect, type Page, test } from "@playwright/test";

async function person(page: Page, name: string) {
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}
async function tasks(page: Page) {
  await page.getByRole("link", { name: "알림 열기", exact: true }).click();
  await page
    .getByRole("tablist", { name: "소통 메뉴" })
    .getByRole("tab", { name: /^내 할 일/ })
    .click();
  await page.locator("button[data-resource-id]").first().click();
  return page.getByRole("dialog", { name: "디자인 요청", exact: true });
}
async function submit(page: Page) {
  await page.goto("/cuesheets/cuesheets-1/");
  await page.locator(".cue-work-entry button").first().click();
  await page
    .getByRole("button", { name: "디자인 요청 보내기", exact: true })
    .click();
  let detail = page.getByRole("dialog", { name: "디자인 요청", exact: true });
  await detail.getByLabel("요청 내용").fill("이름 글자 크기를 줄여 주세요.");
  await detail.getByText("담당자·마감 지정").click();
  await detail.getByLabel("담당자", { exact: true }).selectOption("designer");
  await detail
    .getByRole("button", { name: "요청 보내기", exact: true })
    .click();
  await person(page, "이지안");
  detail = await tasks(page);
  await detail
    .getByRole("button", { name: "맡아서 시작", exact: true })
    .click();
  await detail
    .getByRole("button", { name: "결과 편집·제출", exact: true })
    .click();
  const editor = page.getByRole("dialog", {
    name: "디자인 결과 편집",
    exact: true,
  });
  await editor
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  await expect(editor.getByLabel("X", { exact: true })).toBeDisabled();
  const originalSize = await editor
    .getByLabel("글자 크기", { exact: true })
    .inputValue();
  await editor.getByLabel("글자 크기", { exact: true }).fill("104");
  await editor.getByLabel("글자 크기", { exact: true }).press("Tab");
  await editor.getByRole("button", { name: "확인 요청", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await page.keyboard.press("Escape");
  await person(page, "김하늘");
  return { detail: await tasks(page), originalSize };
}

test("수정 요청 후 제출안·최신 문구로 재개하고 취소 초안·재제출 보정을 보존한다", async ({
  page,
}, info) => {
  const { detail, originalSize } = await submit(page);
  await detail
    .getByLabel("댓글", { exact: true })
    .fill("글자 크기를 조금 더 줄여 주세요.");
  await detail.getByRole("button", { name: "수정 요청", exact: true }).click();
  await detail.getByRole("link", { name: "큐시트에서 보기" }).click();
  await page
    .getByLabel("방송 문구", { exact: true })
    .fill("수정 중 확정된 이름");
  await page.getByRole("button", { name: "입력 저장", exact: true }).click();
  await person(page, "이지안");
  const again = await tasks(page);
  await again
    .getByRole("button", { name: "결과 편집·제출", exact: true })
    .click();
  const editor = page.getByRole("dialog", {
    name: "디자인 결과 편집",
    exact: true,
  });
  await editor
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  const reopenedSize = await editor
    .getByLabel("글자 크기", { exact: true })
    .inputValue();
  await info.attach("revision-observation", {
    body: JSON.stringify({ originalSize, submittedSize: "104", reopenedSize }),
    contentType: "application/json",
  });
  expect(
    reopenedSize,
    "수정 요청 후 제출했던 글자 크기 보정이 편집기에 남아야 한다",
  ).toBe("104");
  await expect(editor).toContainText("수정 중 확정된 이름");
  await editor.getByLabel("글자 크기", { exact: true }).fill("96");
  await editor.getByLabel("글자 크기", { exact: true }).press("Tab");
  await page.keyboard.press("Escape");
  await again
    .getByRole("button", { name: "결과 편집·제출", exact: true })
    .click();
  await editor
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  await expect(editor.getByLabel("글자 크기", { exact: true })).toHaveValue(
    "96",
  );
  await editor.getByRole("button", { name: "확인 요청", exact: true }).click();
  await page.keyboard.press("Escape");
  await person(page, "김하늘");
  const review = await tasks(page);
  await expect(review).toContainText("수정 중 확정된 이름");
  await review
    .getByLabel("요청 이후 바뀐 문구·사진으로 결과를 확인했습니다.")
    .check();
  await review
    .getByRole("button", { name: "큐시트에 적용", exact: true })
    .click();
  await review.getByRole("link", { name: "큐시트에서 보기" }).click();
  await expect(page.getByLabel("방송 문구", { exact: true })).toHaveValue(
    "수정 중 확정된 이름",
  );
  await page.getByRole("button", { name: "이번만 편집", exact: true }).click();
  const applied = page.getByRole("dialog", {
    name: "이번만 편집",
    exact: true,
  });
  await applied
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  await expect(applied.getByLabel("글자 크기", { exact: true })).toHaveValue(
    "96",
  );
});

test("적용 후 재확인·문구 넘침을 작업 화면과 목록·대시보드에 일관되게 표시한다", async ({
  page,
}, info) => {
  const { detail } = await submit(page);
  await detail
    .getByRole("button", { name: "큐시트에 적용", exact: true })
    .click();
  await detail.getByRole("link", { name: "큐시트에서 보기" }).click();
  await page.getByLabel("방송 문구", { exact: true }).fill("최서연");
  await page.getByRole("button", { name: "입력 저장", exact: true }).click();
  const readiness = await page.locator(".cue-readiness").innerText();
  const related = await page
    .getByRole("region", { name: "관련 디자인 요청" })
    .innerText();
  await page
    .getByRole("link", { name: "큐시트 목록으로 돌아가기", exact: true })
    .click();
  const row = page
    .getByRole("row")
    .filter({ has: page.locator('[data-resource-id="cuesheets-1"]') });
  const state = row.locator('[data-column="preparation"]');
  const rowText = await row.innerText();
  await info.attach("readiness-observation", {
    body: JSON.stringify({ readiness, related, rowText }),
    contentType: "application/json",
  });
  expect(
    rowText,
    "목록에서 기존 디자인 완료와 현재 재확인 필요를 구별해야 한다",
  ).toContain("재확인");
  await expect(state).toContainText("1/2");
  await page
    .getByRole("button", { name: "그래픽 준비 정렬", exact: true })
    .click();
  await expect(
    page.getByRole("columnheader", { name: "그래픽 준비", exact: true }),
  ).toHaveAttribute("aria-sort", "ascending");
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name: "대시보드", exact: true })
    .click();
  await expect(page.locator('[data-home-key^="request:"]')).toContainText(
    "재확인 필요",
  );
  await page.locator('[data-home-key^="request:"]').click();
  const review = page.getByRole("dialog", { name: "디자인 요청", exact: true });
  await review
    .getByRole("button", { name: "변경된 항목 확인 완료", exact: true })
    .click();
  await review.getByRole("link", { name: "큐시트에서 보기" }).click();
  await expect(page.locator(".cue-readiness")).toContainText("2/2 · 준비 완료");
  await page
    .getByRole("link", { name: "큐시트 목록으로 돌아가기", exact: true })
    .click();
  await expect(state).toContainText("준비 완료");
  await expect(state).toContainText("2/2");
  await row.locator('[data-resource-id="cuesheets-1"]').click();
  await page
    .locator("#cue-detail")
    .getByRole("link", { name: "큐시트 작업하기", exact: true })
    .click();
  await page.locator(".cue-work-entry button").first().click();
  await page
    .getByLabel("방송 문구", { exact: true })
    .fill("아주 긴 방송 문구 ".repeat(60));
  await page.getByRole("button", { name: "입력 저장", exact: true }).click();
  await page
    .getByRole("region", { name: "관련 디자인 요청" })
    .getByRole("button", { name: /이름 글자 크기를 줄여/ })
    .click();
  await review
    .getByRole("button", { name: "변경된 항목 확인 완료", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".cue-readiness")).toContainText("문구 넘침");
  await page
    .getByRole("link", { name: "큐시트 목록으로 돌아가기", exact: true })
    .click();
  await expect(state).toContainText("문구 넘침");
  await expect(state).not.toContainText("준비 완료");
  await page.screenshot({
    path: "../../.local/v2/communication-finish-validation/readiness-1440.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press("Escape");
  await state.scrollIntoViewIfNeeded();
  // Keep the preparation column beside the sticky name column on small screens.
  await state.evaluate((cell) => {
    const container = cell.closest('[data-slot="table-container"]');
    const name = cell.parentElement?.firstElementChild;
    if (!container || !name) throw new Error("큐시트 표를 찾을 수 없습니다.");
    container.scrollLeft +=
      cell.getBoundingClientRect().left - name.getBoundingClientRect().right;
  });
  await expect(state.getByText("문구 넘침", { exact: true })).toBeInViewport();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "../../.local/v2/communication-finish-validation/readiness-390.png",
    fullPage: true,
  });
});

test("그래픽이 없는 큐시트는 목록에서 준비 완료로 표시하지 않는다", async ({
  page,
}) => {
  await page.goto("/cuesheets/");
  await page.getByRole("button", { name: "새 큐시트", exact: true }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("이름", { exact: true }).fill("준비 상태 검증 회차");
  await form
    .getByLabel("프로그램", { exact: true })
    .selectOption("이브닝 뉴스");
  await form.getByRole("button", { name: "목록에 추가", exact: true }).click();
  await page
    .getByRole("button", { name: "준비 상태 검증 회차", exact: true })
    .click();
  await page
    .locator("#cue-detail")
    .getByRole("link", { name: "큐시트 작업하기", exact: true })
    .click();
  await expect(page.locator(".cue-work-entry")).toHaveCount(0);
  await expect(page.locator(".cue-readiness")).toContainText(
    "0/0 · 그래픽 없음",
  );
  await page
    .getByRole("link", { name: "큐시트 목록으로 돌아가기", exact: true })
    .click();
  const row = page.getByRole("row").filter({
    has: page.getByRole("button", {
      name: "준비 상태 검증 회차",
      exact: true,
    }),
  });
  await expect(row.locator('[data-column="preparation"]')).toContainText(
    "그래픽 없음",
  );
  await expect(row.locator('[data-column="preparation"]')).toContainText("0/0");
});
