import { expect, type Locator, type Page, test } from "@playwright/test";

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "부분 문자 서식" });
const sourceText = (page: Page) =>
  page.locator('.ga-board > svg [data-text-id="name"]');
const runs = (page: Page) => sourceText(page).locator("[data-text-run]");
async function editor(page: Page, text = "방송 그래픽") {
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
  await button(page, "레이어 선택: 이름").click();
  await page.getByRole("textbox", { name: "문구", exact: true }).fill(text);
  await expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "true",
  );
}
async function range(page: Page, start: number, end: number) {
  await dialog(page)
    .getByRole("textbox", { name: "서식 편집 문구" })
    .evaluate(
      (node, range) => {
        const input = node as HTMLTextAreaElement;
        input.focus();
        input.setSelectionRange(range.start, range.end);
        document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
      },
      { start, end },
    );
  await expect(dialog(page).getByText(/선택한 글자:/)).toBeVisible();
}
async function color(page: Page, value = "#ff0000") {
  await dialog(page).getByLabel("부분 글자 색", { exact: true }).fill(value);
}

test("부분 서식 취소·Escape·바깥 닫기는 제작 원문을 유지하고 포커스를 복원한다", async ({
  page,
}) => {
  await editor(page);
  const before = await sourceText(page).innerHTML();
  for (const close of ["취소", "Escape", "outside"]) {
    await button(page, "부분 서식").click();
    await range(page, 0, 2);
    await color(page);
    await expect(runs(page)).toHaveCount(0);
    if (close === "취소") await button(dialog(page), "취소").click();
    else if (close === "Escape") await page.keyboard.press("Escape");
    else await page.mouse.click(3, 3);
    await expect(dialog(page)).toHaveCount(0);
    expect(await sourceText(page).innerHTML()).toBe(before);
    await expect(button(page, "부분 서식")).toBeFocused();
  }
});

test("부분 서체·굵기·색·밑줄·강조는 한번 적용/되돌리며 저장·게시본을 보존한다", async ({
  page,
}) => {
  await editor(page);
  await button(page, "부분 서식").click();
  await range(page, 0, 2);
  await color(page);
  await dialog(page)
    .getByRole("combobox", { name: "부분 서체" })
    .selectOption("gowun");
  await dialog(page)
    .getByRole("combobox", { name: "부분 굵기" })
    .selectOption("700");
  await button(dialog(page), "밑줄").click();
  await dialog(page).getByRole("checkbox", { name: "배경 강조" }).check();
  await button(dialog(page), "적용").click();
  await expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "true",
  );
  await expect(runs(page).first()).toHaveText("방송");
  await expect(runs(page).first()).toHaveAttribute("fill", "#ff0000");
  await expect(runs(page).first()).toHaveAttribute("font-family", /gowun/);
  await button(page, "되돌리기").click();
  await expect(runs(page)).toHaveCount(0);
  await button(page, "다시 실행").click();
  await expect(runs(page).first()).toHaveAttribute("fill", "#ff0000");
  await button(page, "목업 저장").click();
  await button(page, "게시").click();
  await button(page, "게시본 만들기").click();
  const preview = page.getByRole("combobox", { name: "미리볼 그래픽 게시본" });
  const options = await preview.locator("option").evaluateAll((nodes) =>
    nodes.map((n) => ({
      value: (n as HTMLOptionElement).value,
      text: n.textContent,
    })),
  );
  const revision = options.filter((o) => o.value !== "draft").at(-1)?.value;
  if (!revision) throw Error("revision");
  await page
    .getByRole("textbox", { name: "문구", exact: true })
    .fill("방송 속보 그래픽");
  await expect(runs(page).first()).toHaveText("방송");
  await preview.selectOption(revision);
  await expect(sourceText(page)).toHaveText("방송 그래픽");
  await expect(runs(page).first()).toHaveAttribute("fill", "#ff0000");
  await preview.selectOption("draft");
  await expect(sourceText(page)).toHaveText("방송 속보 그래픽");
});

test("이모지 범위·부분 초기화·문구 수정과 IME 중 적용 보호를 제공한다", async ({
  page,
}) => {
  await editor(page, "방송 👩‍👧 안내");
  await button(page, "부분 서식").click();
  await range(page, 4, 5);
  await color(page);
  await button(dialog(page), "적용").click();
  await expect(runs(page).filter({ hasText: "👩‍👧" })).toHaveAttribute(
    "fill",
    "#ff0000",
  );
  await button(page, "부분 서식").click();
  const text = dialog(page).getByRole("textbox", { name: "서식 편집 문구" });
  await text.fill("방송 👩‍👧 새 안내");
  await text.dispatchEvent("compositionstart");
  await expect(button(dialog(page), "적용")).toBeDisabled();
  await text.dispatchEvent("compositionend");
  await button(dialog(page), "적용").click();
  await expect(runs(page).filter({ hasText: "👩‍👧" })).toHaveAttribute(
    "fill",
    "#ff0000",
  );
  await button(page, "부분 서식").click();
  await range(page, 3, 8);
  await button(dialog(page), "선택 범위 서식 초기화").click();
  await button(dialog(page), "적용").click();
  await expect(runs(page)).toHaveCount(0);
  await expect(sourceText(page)).toHaveText("방송 👩‍👧 새 안내");
});

test("부분 서식 대화창은 좁은 화면과 큰 글자에서도 편집·취소에 접근할 수 있다", async ({
  page,
}, info) => {
  await editor(page);
  await button(page, "부분 서식").click();
  for (const width of [1920, 1280, 1024, 820, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await range(page, 0, 2);
    await color(page);
    await expect(button(dialog(page), "적용")).toBeVisible();
    await expect(button(dialog(page), "취소")).toBeVisible();
    await expect
      .poll(async () => (await dialog(page).boundingBox())?.width ?? Infinity)
      .toBeLessThanOrEqual(width - 10);
    const bounds = await dialog(page).boundingBox();
    if (!bounds) throw Error("dialog");
    expect(bounds.width).toBeLessThanOrEqual(width - 10);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(
      await dialog(page).evaluate((n) => n.scrollWidth - n.clientWidth),
    ).toBeLessThanOrEqual(1);
    if (width === 1280 || width === 768)
      await page.screenshot({
        path: info.outputPath(`partial-text-${width}.png`),
      });
  }
  await page.addStyleTag({ content: ":root{--ui-font-scale:1.5}" });
  await expect(button(dialog(page), "적용")).toBeVisible();
  await button(dialog(page), "취소").click();
  await expect(dialog(page)).toHaveCount(0);
});
