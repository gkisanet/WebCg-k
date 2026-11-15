import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  createGraphicDocument,
  type GraphicAdjustments,
  patchElements,
} from "../src/features/graphic-editor/graphic-document";
import {
  layoutGraphicText,
  type MeasureText,
} from "../src/features/graphic-editor/graphic-text";
import {
  graphicFontWeight,
  validTypography,
} from "../src/features/graphic-editor/graphic-typography";
import {
  adjustUsage,
  propertyAllowed,
  resetUsage,
  resolveGraphic,
  validateUsage,
} from "../src/features/graphic-editor/graphic-usage";
import { people } from "../src/model";

const rightTab = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "오른쪽 패널" })
    .getByRole("button", { name, exact: true });

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const textNode = (page: Page, id = "name") =>
  page.locator(`.ga-board > svg [data-text-id="${id}"]`);
const layer = (page: Page, name: string) =>
  button(page, `레이어 선택: ${name}`);
async function person(page: Page, name: string) {
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}
async function editor(page: Page) {
  await page.goto("/dashboard/");
  await person(page, "이지안");
  await page.goto("/graphics/graphics-0/edit/");
  await layer(page, "이름").click();
  await ready(page);
}
async function ready(page: Page) {
  await expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "true",
  );
}
async function number(scope: Page | Locator, name: string, value: number) {
  const input = scope.getByRole("spinbutton", { name, exact: true });
  await input.fill(String(value));
  await input.press("Enter");
}
async function font(page: Page, value: string) {
  await page
    .getByRole("combobox", { name: "서체", exact: true })
    .selectOption(value);
  await ready(page);
}
async function fits(node: Locator) {
  await expect(node).toHaveAttribute("data-text-overflow", "false");
  const data = await node.evaluate((el) => {
    const box = (el as SVGGraphicsElement).getBBox();
    const clip = el
      .closest("[data-element-id]")
      ?.querySelector("clipPath rect");
    if (!clip) throw Error("clip");
    return {
      x: box.x,
      y: box.y,
      right: box.x + box.width,
      bottom: box.y + box.height,
      width: Number(clip.getAttribute("width")),
      height: Number(clip.getAttribute("height")),
    };
  });
  expect(data.x).toBeGreaterThanOrEqual(-0.5);
  expect(data.y).toBeGreaterThanOrEqual(-0.5);
  expect(data.right).toBeLessThanOrEqual(data.width + 0.5);
  expect(data.bottom).toBeLessThanOrEqual(data.height + 0.5);
}

test("일반 텍스트의 글자 크기 방향키와 숫자는 포커스를 유지한 채 즉시 렌더링한다", async ({
  page,
}) => {
  await editor(page);
  const input = page.getByRole("spinbutton", {
    name: "글자 크기",
    exact: true,
  });
  const before = Number(await input.inputValue());
  await input.focus();
  await input.press("ArrowUp");
  await expect(input).toBeFocused();
  await expect(textNode(page)).toHaveAttribute("font-size", String(before + 1));
  await input.press("ArrowDown");
  await expect(textNode(page)).toHaveAttribute("font-size", String(before));
  const bounds = await input.boundingBox();
  if (!bounds) throw Error("font size input missing");
  await input.hover();
  await input.click({
    position: { x: bounds.width - 12, y: bounds.height / 2 - 5 },
  });
  await expect(input).toBeFocused();
  await expect(textNode(page)).toHaveAttribute("font-size", String(before + 1));
  await input.fill("72");
  await expect(input).toBeFocused();
  await expect(textNode(page)).toHaveAttribute("font-size", "72");
  await input.press("Escape");
  await expect(textNode(page)).toHaveAttribute("font-size", String(before));
});

test("자간·행간은 축소 크기에 비례하며 레거시 굵기와 실제 제공 서체 굵기를 구별한다", () => {
  const base = createGraphicDocument().elements.find((n) => n.id === "name");
  if (!base) throw Error("fixture");
  const mono: MeasureText = (text, size, _bold, spacing = 0) => ({
    width:
      [...new Intl.Segmenter("ko", { granularity: "grapheme" }).segment(text)]
        .length *
      (size + spacing),
    ascent: size * 0.8,
    descent: size * 0.2,
  });
  const node = {
    ...base,
    text: "가나다라",
    fontSize: 20,
    width: 80,
    height: 100,
    minFontSize: 8,
    letterSpacing: 20,
  };
  expect(layoutGraphicText(node, mono).fontSize).toBe(16);
  expect(
    layoutGraphicText({ ...node, letterSpacing: -10 }, mono).fontSize,
  ).toBe(20);
  const lines = {
    ...node,
    text: "가나\n다라",
    textFit: "wrap" as const,
    width: 200,
    height: 90,
    fontSize: 40,
    maxLines: 2,
    lineHeight: 200,
  };
  const layout = layoutGraphicText(lines, mono);
  expect(layout.fontSize).toBe(28);
  expect((layout.lines[1]?.y ?? 0) - (layout.lines[0]?.y ?? 0)).toBe(56);
  expect(node.fontSize).toBe(20);
  expect(lines.fontSize).toBe(40);
  expect(graphicFontWeight({ bold: true })).toBe(700);
  expect(graphicFontWeight({ bold: true, fontFamily: "black" })).toBe(400);
  expect(
    graphicFontWeight({
      bold: false,
      fontFamily: "pretendard",
      fontWeight: 500,
    }),
  ).toBe(500);
  expect(validTypography("fontFamily", "remote font url()")).toBe(false);
  // Weight is a stored preference; drawing uses a face supplied by the family.
  expect(validTypography("fontWeight", 100)).toBe(true);
  expect(validTypography("fontWeight", 900)).toBe(true);
  expect(
    graphicFontWeight({ fontFamily: "suit", fontWeight: 900, bold: false }),
  ).toBe(700);
  expect(
    graphicFontWeight({ fontFamily: "black", fontWeight: 900, bold: false }),
  ).toBe(400);
  for (const weight of [99, 901, 700.5, NaN, Infinity, "700"])
    expect(validTypography("fontWeight", weight)).toBe(false);
  expect(validTypography("letterSpacing", NaN)).toBe(false);
  expect(validTypography("letterSpacing", -10.1)).toBe(false);
  expect(validTypography("lineHeight", 0)).toBe(false);
});

test("서체·굵기·자간·행간 공개 보정과 초기화는 원본과 방송 입력을 보존한다", () => {
  const base = createGraphicDocument();
  const designer = people.find((p) => p.id === "designer"),
    producer = people.find((p) => p.id === "producer");
  if (!designer || !producer) throw Error("fixture");
  const entry = {
    id: "item",
    slotId: "primary",
    ref: { graphicId: "g", revision: 1 },
    headline: "방송 이름",
    image: "사진",
  };
  const inputs = {
    headline: entry.headline,
    image: {
      name: entry.image,
      source: base.elements.find((n) => n.id === "photo")?.source ?? "",
    },
  };
  const patch = {
    fontFamily: "pretendard",
    fontWeight: 500,
    letterSpacing: 3.5,
    lineHeight: 150,
  };
  const next = patchElements(resolveGraphic(base, inputs), ["name"], patch);
  const publicDesign = patchElements(base, ["name"], {
    exposed: ["fontFamily", "fontWeight", "letterSpacing", "lineHeight"],
  });
  const result = adjustUsage(
    publicDesign,
    entry,
    patchElements(resolveGraphic(publicDesign, inputs), ["name"], patch),
    designer,
  );
  expect(result.adjustments?.name).toEqual(patch);
  expect(
    base.elements.find((n) => n.id === "name")?.fontFamily,
  ).toBeUndefined();
  expect(() => adjustUsage(base, entry, next, producer)).toThrow("권한");
  const exposed = patchElements(base, ["name"], {
    exposed: ["fontFamily", "bold", "letterSpacing", "lineHeight"],
  });
  expect(propertyAllowed(producer, exposed, "name", "fontWeight")).toBe(true);
  const permitted = adjustUsage(
    exposed,
    entry,
    patchElements(resolveGraphic(exposed, inputs), ["name"], patch),
    producer,
  );
  expect(resetUsage(exposed, permitted, producer)).toMatchObject({
    headline: entry.headline,
    image: entry.image,
    adjustments: {},
  });
  const invalid: GraphicAdjustments[] = [
    { photo: { letterSpacing: 5 } },
    { name: { lineHeight: 301 } },
    { name: { fontFamily: "missing" } },
    { name: { fontWeight: 901 } },
    { name: { fontWeight: 700.5 } },
  ];
  for (const adjustments of invalid)
    expect(() => validateUsage(base, { ...entry, adjustments })).toThrow();
  const preferredWeight = { name: { fontWeight: 800 } };
  expect(() =>
    validateUsage(base, { ...entry, adjustments: preferredWeight }),
  ).not.toThrow();
  const preferred = resolveGraphic(base, inputs, preferredWeight).elements.find(
    (node) => node.id === "name",
  );
  if (!preferred) throw Error("fixture");
  expect(preferred.fontWeight).toBe(800);
  expect(graphicFontWeight(preferred)).toBe(700);
});

test("5개 서체와 제공 굵기를 실제 렌더하고 간격을 undo·저장·게시·목록에 보존한다", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await editor(page);
  for (const [id, weight] of [
    ["pretendard", 700],
    ["gowun", 700],
    ["black", 400],
    ["dohyeon", 400],
    ["suit", 700],
  ] as const) {
    await font(page, id);
    await expect(textNode(page)).toHaveAttribute(
      "font-family",
      `MockSpecimen-${id}, sans-serif`,
    );
    await expect(textNode(page)).toHaveAttribute("font-weight", String(weight));
    await fits(textNode(page));
    expect(
      await page.evaluate(
        ({ id, weight }) =>
          document.fonts.check(`${weight} 30px MockSpecimen-${id}`, "방송"),
        { id, weight },
      ),
    ).toBe(true);
  }
  await font(page, "pretendard");
  await page
    .getByRole("combobox", { name: "굵기", exact: true })
    .selectOption("500");
  await ready(page);
  await expect(textNode(page)).toHaveAttribute("font-weight", "500");
  await number(page, "자간", 3.5);
  const size = Number(await textNode(page).getAttribute("font-size"));
  expect(
    Number(await textNode(page).getAttribute("letter-spacing")),
  ).toBeCloseTo(size * 0.035);
  await button(page, "되돌리기").click();
  await expect(
    page.getByRole("spinbutton", { name: "자간", exact: true }),
  ).toHaveValue("0");
  await button(page, "다시 실행").click();
  await expect(
    page.getByRole("spinbutton", { name: "자간", exact: true }),
  ).toHaveValue("3.5");
  await page.screenshot({ path: info.outputPath("typography-1440.png") });
  await button(page, "목업 저장").click();
  await button(page, "게시").click();
  await button(page, "게시본 만들기").click();
  const preview = page.getByRole("combobox", { name: "미리볼 그래픽 게시본" });
  const revision = await preview.locator("option").last().getAttribute("value");
  if (!revision) throw Error("revision");
  await font(page, "suit");
  await preview.selectOption(revision);
  await layer(page, "이름").click();
  await expect(textNode(page)).toHaveAttribute(
    "font-family",
    "MockSpecimen-pretendard, sans-serif",
  );
  await expect(
    page.getByRole("combobox", { name: "서체", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("spinbutton", { name: "자간", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("link", { name: "그래픽 원본 목록으로 돌아가기" })
    .click();
  const card = page.locator(".resource-card-wrapper").filter({
    has: page.locator('a[href="/graphics/graphics-0/edit/"]'),
  });
  await expect(card).toHaveCount(1);
  await card.locator(".resource-card").click();
  await expect(card.locator(".resource-card")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const detail = page.locator("#resource-detail");
  // The card uses the pinned theme; inspect the saved original in list detail.
  await detail
    .getByRole("combobox", { name: "미리볼 디자인 테마", exact: true })
    .selectOption({ label: "원본 미리보기" });
  await expect(detail.locator('[data-text-id="name"]')).toHaveAttribute(
    "font-family",
    "MockSpecimen-pretendard, sans-serif",
  );
  expect(errors).toEqual([]);
});

test("긴 한글·결합 문자의 양수/음수 자간과 행간은 폭·높이 및 실제 SVG 맞춤에 반영된다", async ({
  page,
}) => {
  await editor(page);
  await font(page, "gowun");
  const originalName = await textNode(page).textContent();
  const longName = "기후환경 국제협력 현장 특별취재단";
  await rightTab(page, "시험 입력").click();
  await page
    .getByRole("textbox", { name: "시험 이름", exact: true })
    .fill(longName);
  await rightTab(page, "속성").click();
  await number(page, "최소 글자 크기", 16);
  await number(page, "자간", 30);
  await expect(textNode(page)).toHaveText(originalName ?? "");
  await rightTab(page, "시험 입력").click();
  await expect(textNode(page)).toHaveText(longName);
  await fits(textNode(page));
  const wide = Number(await textNode(page).getAttribute("font-size"));
  await rightTab(page, "속성").click();
  await number(page, "자간", -8);
  await rightTab(page, "시험 입력").click();
  await expect(textNode(page)).toHaveText(longName);
  await fits(textNode(page));
  expect(
    Number(await textNode(page).getAttribute("font-size")),
  ).toBeGreaterThan(wide);
  for (const align of ["left", "center", "right"]) {
    await rightTab(page, "속성").click();
    await page.getByRole("combobox", { name: "문자 정렬" }).selectOption(align);
    await rightTab(page, "시험 입력").click();
    await fits(textNode(page));
  }
  await rightTab(page, "속성").click();
  await layer(page, "직함").click();
  await font(page, "pretendard");
  await rightTab(page, "시험 입력").click();
  await page
    .getByRole("textbox", { name: "시험 직함", exact: true })
    .fill("é 국제협력\n한글 취재팀");
  await rightTab(page, "속성").click();
  await number(page, "최소 글자 크기", 8);
  await number(page, "행간", 200);
  await number(page, "자간", 10);
  await rightTab(page, "시험 입력").click();
  await expect(
    page.getByRole("textbox", { name: "시험 직함", exact: true }),
  ).toHaveValue("é 국제협력\n한글 취재팀");
  await fits(textNode(page, "job"));
  const positions = await textNode(page, "job")
    .locator("tspan")
    .evaluateAll((nodes) => nodes.map((n) => Number(n.getAttribute("y"))));
  expect(positions).toHaveLength(2);
  expect((positions[1] ?? 0) - (positions[0] ?? 0)).toBeCloseTo(
    Number(await textNode(page, "job").getAttribute("font-size")) * 2,
  );
  const before = await textNode(page, "job").getAttribute("font-size");
  await button(page, "확대").click();
  await expect(textNode(page, "job")).toHaveAttribute(
    "font-size",
    before ?? "",
  );
});

test("미공개 서체와 간격은 모든 직종에 제한하고 공개 크기는 보정한다", async ({
  page,
}) => {
  await page.goto("/dashboard/");
  for (const name of ["이지안", "김하늘"]) {
    await person(page, name);
    await page.goto("/cuesheets/cuesheets-1/");
    await page.locator(".cue-work-entry [data-cue-select]").first().click();
    await button(page, "이번만 편집").click();
    await layer(page, "이름").click();
    for (const label of ["자간", "행간"])
      await expect(
        page.getByRole("spinbutton", { name: label, exact: true }),
      ).toBeDisabled();
    await expect(
      page.getByRole("combobox", { name: "서체", exact: true }),
    ).toBeDisabled();
    await expect(
      page.getByRole("spinbutton", { name: "글자 크기", exact: true }),
    ).toBeEnabled();
    await page.keyboard.press("Escape");
  }
});

test("서체 지연·실패·재시도와 늦은 이전 응답이 현재 서체/맞춤 상태를 바꾸지 않는다", async ({
  page,
}) => {
  await editor(page);
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/fonts/GowunBatang-*.woff2", async (route) => {
    await pending;
    await route.continue();
  });
  await page
    .getByRole("combobox", { name: "서체", exact: true })
    .selectOption("gowun");
  await expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "false",
  );
  await font(page, "pretendard");
  release();
  await expect(textNode(page)).toHaveAttribute(
    "font-family",
    "MockSpecimen-pretendard, sans-serif",
  );
  await page.route("**/fonts/DoHyeon-*.woff2", (route) => route.abort());
  await page
    .getByRole("combobox", { name: "서체", exact: true })
    .selectOption("dohyeon");
  await expect(
    page.locator(".ga-stage-footer > .ga-text-warning"),
  ).toContainText("서체를 불러오지 못해");
  await expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "false",
  );
  await page.unroute("**/fonts/DoHyeon-*.woff2");
  await button(page, "서체 다시 불러오기").click();
  await ready(page);
  await fits(textNode(page));
  await expect(textNode(page)).toHaveAttribute(
    "font-family",
    "MockSpecimen-dohyeon, sans-serif",
  );
});

test("자간 측정 미지원은 맞춤 성공으로 표시하지 않는다", async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(CanvasRenderingContext2D.prototype, "letterSpacing");
  });
  await editor(page);
  await number(page, "자간", 5);
  await expect(
    page.locator(".ga-stage-footer > .ga-text-warning"),
  ).toContainText("자간을 포함한 문구 맞춤");
  await expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "false",
  );
});

test("6개 폭·큰 글자에서 간결한 문자 폼과 수치 취소·입력 보호를 유지한다", async ({
  page,
}, info) => {
  await editor(page);
  const original = await page
    .getByRole("spinbutton", { name: "자간", exact: true })
    .inputValue();
  const spacing = page.getByRole("spinbutton", { name: "자간", exact: true });
  await spacing.fill("-11");
  await spacing.press("Enter");
  await expect(spacing).toHaveAttribute("aria-invalid", "true");
  await spacing.fill("20");
  await spacing.press("Escape");
  await expect(spacing).toHaveValue(original);
  for (const width of [1920, 1440, 1280, 960, 820, 390]) {
    await page.setViewportSize({ width, height: 900 });
    if (width <= 1000)
      await page
        .getByRole("navigation", { name: "편집 패널" })
        .getByRole("button", { name: "속성", exact: true })
        .click();
    await font(page, "pretendard");
    await number(page, "자간", 3.5);
    await number(page, "행간", 150);
    for (const name of ["자간", "행간"]) {
      const control = page.getByRole("spinbutton", { name, exact: true });
      await control.scrollIntoViewIfNeeded();
      const box = await control.boundingBox();
      expect(box?.x).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    }
    if (width === 390)
      await page.screenshot({ path: info.outputPath("typography-390.png") });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() =>
    document.documentElement.style.setProperty("--ui-font-scale", "1.45"),
  );
  await spacing.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("typography-large-text.png") });
});
