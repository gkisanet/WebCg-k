import { expect, type Page, test } from "@playwright/test";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const connection = (page: Page) =>
  page.getByRole("combobox", { name: "연결할 입력", exact: true });
const canvas = (page: Page) => page.locator(".ga-board > svg");

async function editor(page: Page) {
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
  await expect(canvas(page)).toHaveAttribute("data-fonts-ready", "true");
}
async function action(page: Page, name: string) {
  await button(page, "큐시트 입력 관리").click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
async function add(page: Page) {
  await button(page, "텍스트").click();
  await page
    .getByRole("textbox", { name: "문구", exact: true })
    .fill("원본 문구");
  await action(page, "새 입력 만들기");
  const dialog = page.getByRole("dialog", { name: "큐시트 입력 만들기" });
  await dialog.getByLabel("입력 이름", { exact: true }).fill("출연자");
  await expect(dialog.getByLabel("입력 ID", { exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "입력 연결", exact: true }).click();
  const fieldId = await connection(page).inputValue();
  expect(fieldId).toBeTruthy();
  await expect(connection(page).locator("option:checked")).toHaveText("출연자");
  return fieldId;
}
async function tab(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "오른쪽 패널" })
    .getByRole("button", { name, exact: true })
    .click();
}

test("ID를 숨기고 입력 추가·공유 이름 수정·시험값·undo/redo·저장 후 재열기를 유지한다", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await editor(page);
  const fieldId = await add(page);
  await button(page, "선택 요소 복제").click();
  await tab(page, "시험 입력");
  await page
    .getByRole("textbox", { name: "시험 출연자", exact: true })
    .fill("시험 출연자 문구");
  await tab(page, "속성");
  await action(page, "선택 입력 수정");
  const dialog = page.getByRole("dialog", { name: "큐시트 입력 수정" });
  await expect(dialog).toContainText("2개 요소");
  await expect(dialog.getByLabel("입력 ID", { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("textbox")).toHaveCount(1);
  await dialog.getByLabel("입력 이름", { exact: true }).fill("방송 출연자");
  await page.screenshot({ path: info.outputPath("field-edit.png") });
  await dialog.getByRole("button", { name: "변경 적용", exact: true }).click();
  await expect(button(page, "큐시트 입력 관리")).toBeFocused();
  await expect(connection(page)).toHaveValue(fieldId);
  await button(page, "레이어 선택: 텍스트 1").click();
  await expect(connection(page)).toHaveValue(fieldId);
  await tab(page, "시험 입력");
  await expect(
    page.getByRole("textbox", { name: "시험 방송 출연자", exact: true }),
  ).toHaveValue("시험 출연자 문구");
  await expect(
    canvas(page)
      .locator("text[data-text-id]")
      .filter({ hasText: "시험 출연자 문구" }),
  ).toHaveCount(2);
  await button(page, "되돌리기").click();
  await expect(
    page.getByRole("textbox", { name: "시험 출연자", exact: true }),
  ).toHaveValue("시험 출연자 문구");
  await button(page, "다시 실행").click();
  await expect(
    page.getByRole("textbox", { name: "시험 방송 출연자", exact: true }),
  ).toHaveValue("시험 출연자 문구");
  await button(page, "목업 저장").click();
  await page
    .getByRole("link", { name: "그래픽 원본 목록으로 돌아가기", exact: true })
    .click();
  await page
    .locator(
      ".resource-card-wrapper:has(> .resource-card[aria-pressed=true]), tr[data-state=selected]",
    )
    .getByRole("link", { name: "그래픽 에디터 열기" })
    .click();
  await button(page, "레이어 선택: 텍스트 1").click();
  await expect(connection(page)).toHaveValue(fieldId);
  await expect(
    page.getByRole("textbox", { name: "문구", exact: true }),
  ).toHaveValue("원본 문구");
  await button(page, "큐시트 입력 관리").click();
  await page.screenshot({ path: info.outputPath("field-management-menu.png") });
  expect(errors).toEqual([]);
});

test("입력 삭제의 공유 범위·취소·실행 취소와 현재 요소만 연결 해제를 구별한다", async ({
  page,
}, info) => {
  await editor(page);
  const fieldId = await add(page);
  await button(page, "선택 요소 복제").click();
  await action(page, "선택 입력 삭제");
  const dialog = page.getByRole("dialog", { name: "큐시트 입력 삭제" });
  await expect(dialog).toContainText("2개 요소");
  await expect(
    dialog.getByRole("button", { name: "취소", exact: true }),
  ).toBeFocused();
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await expect(connection(page)).toHaveValue(fieldId);
  await expect(button(page, "큐시트 입력 관리")).toBeFocused();
  await action(page, "선택 입력 삭제");
  await page.screenshot({
    path: info.outputPath("field-delete-confirmation.png"),
  });
  await dialog.getByRole("button", { name: "입력 삭제", exact: true }).click();
  await expect(connection(page)).toHaveValue("");
  await expect(
    connection(page)
      .locator("option")
      .filter({ hasText: /^출연자$/ }),
  ).toHaveCount(0);
  await button(page, "레이어 선택: 텍스트 1").click();
  await expect(connection(page)).toHaveValue("");
  await expect(
    page.getByRole("textbox", { name: "문구", exact: true }),
  ).toHaveValue("원본 문구");
  await tab(page, "시험 입력");
  await expect(
    page.getByRole("textbox", { name: "시험 출연자", exact: true }),
  ).toHaveCount(0);
  await button(page, "되돌리기").click();
  await expect(
    page.getByRole("textbox", { name: "시험 출연자", exact: true }),
  ).toBeVisible();
  await tab(page, "속성");
  await connection(page).selectOption("");
  await expect(
    connection(page)
      .locator("option")
      .filter({ hasText: /^출연자$/ }),
  ).toHaveCount(1);
  await button(page, "레이어 선택: 텍스트 1 복사 1").click();
  await expect(connection(page)).toHaveValue(fieldId);
  await button(page, "레이어 선택: 텍스트 1").click();
  await connection(page).selectOption(fieldId);
  await expect(connection(page)).toHaveValue(fieldId);
});

test("ID를 노출하지 않고 이름 수정·취소·키보드·공유 요소 잠금을 유지한다", async ({
  page,
}) => {
  await editor(page);
  const fieldId = await add(page);
  await button(page, "선택 요소 복제").click();
  await button(page, "텍스트 1 복사 1 잠그기").click();
  await button(page, "레이어 선택: 텍스트 1").click();
  const manage = button(page, "큐시트 입력 관리");
  await manage.focus();
  await manage.press("Enter");
  await expect(
    page.getByRole("menuitem", { name: "선택 입력 삭제", exact: true }),
  ).toHaveAttribute("data-disabled", "");
  await page.keyboard.press("Escape");
  await expect(manage).toBeFocused();
  await action(page, "선택 입력 수정");
  const dialog = page.getByRole("dialog", { name: "큐시트 입력 수정" });
  await expect(dialog.getByLabel("입력 ID", { exact: true })).toHaveCount(0);
  await dialog.getByLabel("입력 이름", { exact: true }).fill("취소할 이름");
  await page.keyboard.press("Escape");
  await expect(connection(page)).toHaveValue(fieldId);
  await expect(manage).toBeFocused();
  await action(page, "선택 입력 수정");
  await dialog.getByLabel("입력 이름", { exact: true }).fill("공유 출연자");
  await dialog.getByRole("button", { name: "변경 적용", exact: true }).click();
  await expect(connection(page)).toHaveValue(fieldId);
  await expect(connection(page).locator("option:checked")).toHaveText(
    "공유 출연자",
  );

  await button(page, "레이어 선택: 텍스트 1 복사 1").click();
  await expect(manage).toBeDisabled();
  await expect(connection(page)).toBeDisabled();
});

test("사진 입력도 관리하고 새 게시본의 입력 변경은 기존 게시본을 보존한다", async ({
  page,
}, info) => {
  await editor(page);
  await button(page, "레이어 선택: 인물 사진").click();
  const originalId = await connection(page).inputValue();
  await action(page, "선택 입력 수정");
  const dialog = page.getByRole("dialog", { name: "큐시트 입력 수정" });
  await expect(dialog.getByLabel("입력 ID", { exact: true })).toHaveCount(0);
  await dialog.getByLabel("입력 이름", { exact: true }).fill("방송 사진");
  await dialog.getByRole("button", { name: "변경 적용", exact: true }).click();
  await expect(connection(page)).toHaveValue(originalId);
  await expect(connection(page).locator("option:checked")).toHaveText(
    "방송 사진",
  );
  await expect(
    connection(page).locator('option[value="headline"]'),
  ).toHaveCount(0);
  await button(page, "목업 저장").click();
  await button(page, "게시").click();
  await button(page, "게시본 만들기").click();
  const preview = page.getByRole("combobox", { name: "미리볼 그래픽 게시본" });
  const options = await preview
    .locator("option")
    .evaluateAll((els) => els.map((el) => (el as HTMLOptionElement).value));
  const newest = options.at(-1);
  const oldest = options[1];
  if (!newest || !oldest) throw Error("missing publications");
  await preview.selectOption(newest);
  await button(page, "레이어 선택: 인물 사진").click();
  await expect(connection(page)).toHaveValue(originalId);
  await expect(button(page, "큐시트 입력 관리")).toBeDisabled();
  await expect(connection(page).locator("option:checked")).toHaveText(
    "방송 사진",
  );
  await preview.selectOption(oldest);
  await button(page, "레이어 선택: 인물 사진").click();
  await expect(connection(page)).toHaveValue(originalId);
  await expect(button(page, "큐시트 입력 관리")).toBeDisabled();
  await expect(connection(page).locator("option:checked")).not.toHaveText(
    "방송 사진",
  );
  await page.screenshot({
    path: info.outputPath("field-publication-readonly.png"),
  });
});

test("원클릭 큐시트 변경 토글과 인라인 표시명, 왼쪽 슬롯 칩이 연동된다", async ({
  page,
}) => {
  await editor(page);
  await button(page, "텍스트").click();
  const toggle = page.getByRole("switch", {
    name: "큐시트에서 내용 변경",
    exact: true,
  });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  const labelInput = page.getByRole("textbox", {
    name: "표시 이름",
    exact: true,
  });
  await expect(labelInput).toBeVisible();
  await labelInput.fill("앵커 직함");
  await expect(connection(page).locator("option:checked")).toHaveText(
    "앵커 직함",
  );
  const chips = page.getByRole("region", {
    name: "큐시트 입력 항목",
    exact: true,
  });
  await expect(chips).toContainText("앵커 직함");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
});
