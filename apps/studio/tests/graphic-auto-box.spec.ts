import { expect, type Locator, type Page, test } from "@playwright/test";

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const ready = (page: Page) =>
  expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "true",
  );
async function editor(page: Page) {
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
  await ready(page);
  await button(page, "텍스트").click();
  await page.getByRole("textbox", { name: "문구", exact: true }).fill("방송");
  await button(page, "자동 상자로 만들기").click();
  await expect(
    page.getByRole("region", { name: "자동 상자 설정" }),
  ).toBeVisible();
}
async function number(scope: Page | Locator, label: string, value: number) {
  const input = scope.getByRole("spinbutton", { name: label, exact: true });
  await input.fill(String(value));
  await input.press("Enter");
}
async function geometry(page: Page) {
  return page.locator(".ga-board > svg").evaluate((svg) => {
    const text = Array.from(
      svg.querySelectorAll<SVGTextElement>("text[data-text-id]"),
    ).at(-1);
    const group = text?.closest("[data-element-id]")?.parentElement;
    const rect = group?.querySelector<SVGRectElement>(
      "[data-element-id] > [data-graphic-effects] > rect",
    );
    if (!text || !rect) throw Error("auto box artwork");
    return {
      width: Number(rect.getAttribute("width")),
      height: Number(rect.getAttribute("height")),
      fontSize: Number(text.getAttribute("font-size")),
      lines: text.querySelectorAll("tspan").length,
      screen: rect.getBoundingClientRect().toJSON(),
    };
  });
}
async function editText(page: Page, text: string) {
  await button(page, "레이어 선택: 텍스트 1").click();
  await page.getByRole("textbox", { name: "문구", exact: true }).fill(text);
  await ready(page);
}
async function selectBox(page: Page) {
  await button(page, "그룹 선택: 자동 상자 1").click();
}

test("자동 상자를 유지하며 레이어 클릭과 더블클릭으로 글자·배경 속성을 편집한다", async ({
  page,
}, info) => {
  await editor(page);
  const before = await geometry(page);
  await button(page, "레이어 선택: 텍스트 1").click();
  await expect(
    page.getByRole("textbox", { name: "요소 이름", exact: true }),
  ).toHaveValue("텍스트 1");
  await expect(
    page.getByRole("region", { name: "자동 상자 설정" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("spinbutton", { name: "너비", exact: true }),
  ).toBeDisabled();
  await page.getByLabel("글자 색", { exact: true }).fill("#ff0000");
  await number(page, "글자 크기", 80);
  expect((await geometry(page)).width).toBeGreaterThan(before.width);
  await selectBox(page);
  await button(page, "요소 선택: 텍스트 1").dblclick();
  await expect(
    page.getByRole("textbox", { name: "요소 이름", exact: true }),
  ).toHaveValue("텍스트 1");
  const inline = page.getByRole("textbox", {
    name: "캔버스 문구 편집",
    exact: true,
  });
  await expect(inline).toBeVisible();
  await inline.press("Escape");
  await button(page, "레이어 선택: 배경 1").press("Enter");
  await expect(
    page.getByRole("textbox", { name: "요소 이름", exact: true }),
  ).toHaveValue("배경 1");
  await button(page, "채우기 편집").click();
  const paint = page.getByRole("dialog", { name: "채우기 편집", exact: true });
  await number(paint, "색상 값 알파 (%)", 50);
  await button(paint, "채우기 적용").click();
  await selectBox(page);
  await expect(
    page.getByRole("region", { name: "자동 상자 설정" }),
  ).toBeVisible();
  await expect(page.getByLabel("배경색", { exact: true })).toHaveValue(
    "#1c6957",
  );
  await button(page, "채우기 편집").click();
  const boxPaint = page.getByRole("dialog", {
    name: "채우기 편집",
    exact: true,
  });
  await expect(
    boxPaint.getByRole("spinbutton", { name: "색상 값 알파 (%)", exact: true }),
  ).toHaveValue("50");
  await button(boxPaint, "취소").click();
  await editText(page, "문구가 길어져도 자동 상자를 유지합니다");
  expect((await geometry(page)).width).toBeGreaterThan(before.width);
  await selectBox(page);
  await expect(button(page, "일반 그룹으로 전환")).toHaveAttribute(
    "title",
    /문구가 바뀌어도 배경 크기는 자동으로 조절되지 않습니다/,
  );
  await page.screenshot({
    path: info.outputPath("auto-box-child-properties.png"),
  });
});

test("자동 상자 글자 크기는 증감·방향키·직접 입력 즉시 렌더링되고 실행 취소한다", async ({
  page,
}) => {
  await editor(page);
  const original = await geometry(page);
  await button(page, "글자 크기 늘리기").click();
  expect((await geometry(page)).fontSize).toBe(original.fontSize + 1);
  expect((await geometry(page)).width).toBeGreaterThan(original.width);
  await expect(button(page, "글자 크기 늘리기")).toBeFocused();
  const size = page.getByRole("spinbutton", { name: "글자 크기", exact: true });
  await size.focus();
  await size.press("ArrowUp");
  await size.press("ArrowUp");
  await expect(size).toBeFocused();
  expect((await geometry(page)).fontSize).toBe(original.fontSize + 3);
  await size.press("Escape");
  expect((await geometry(page)).fontSize).toBe(original.fontSize + 1);
  await size.fill("100");
  expect((await geometry(page)).fontSize).toBe(100);
  await size.press("Tab");
  await button(page, "되돌리기").click();
  expect((await geometry(page)).fontSize).toBe(original.fontSize + 1);
  await number(page, "그룹 너비", 600);
  await number(page, "그룹 높이", 300);
  await button(page, "글자 크기 늘리기").click();
  const fixed = await geometry(page);
  expect(fixed.width).toBe(600);
  expect(fixed.height).toBe(300);
  expect(fixed.fontSize).toBe(original.fontSize + 2);
  await size.fill("8");
  await expect(button(page, "글자 크기 줄이기")).toBeDisabled();
  await expect(
    page.getByRole("spinbutton", {
      name: "자동 상자 최소 글자 크기",
      exact: true,
    }),
  ).toHaveValue("8");
  expect((await geometry(page)).fontSize).toBe(8);
});

test("문구 길이에 따라 배경과 선택영역이 바뀌고 원본 글자 크기를 유지한다", async ({
  page,
}, info) => {
  await editor(page);
  const short = await geometry(page);
  await editText(page, "방송 그래픽 자동 상자");
  const long = await geometry(page);
  expect(long.width).toBeGreaterThan(short.width * 2);
  expect(long.fontSize).toBe(short.fontSize);
  await expect(
    page.getByRole("spinbutton", { name: "너비", exact: true }),
  ).toBeDisabled();
  await selectBox(page);
  const selection = await page.locator(".ga-selection-handles").boundingBox();
  expect(selection?.width).toBeCloseTo(long.screen.width, 0);
  expect(selection?.height).toBeCloseTo(long.screen.height, 0);
  await number(page, "왼쪽 여백", 40);
  expect((await geometry(page)).width).toBeCloseTo(long.width + 24, 2);
  await page.screenshot({
    path: info.outputPath("automatic-box.png"),
    fullPage: true,
  });
  await editText(page, "방송");
  expect((await geometry(page)).width).toBeCloseTo(short.width + 24, 2);
});

test("너비 제한·줄바꿈·고정점과 일반 그룹 전환·실행 취소를 유지한다", async ({
  page,
}) => {
  await editor(page);
  await number(page, "최대 너비", 300);
  await button(page, "가로 고정점: 오른쪽").click();
  const initial = await geometry(page);
  await editText(page, "방송 그래픽 자동 배경의 줄바꿈");
  const wrapped = await geometry(page);
  expect(wrapped.width).toBe(300);
  expect(wrapped.lines).toBeGreaterThan(1);
  expect(wrapped.screen.right).toBeCloseTo(initial.screen.right, 0);
  await selectBox(page);
  await expect(
    button(page, "그룹 선택: 자동 상자 1"),
  ).toHaveAccessibleDescription("자동 상자");
  await expect(
    button(page, "그룹 선택: 자동 상자 1").locator(
      ".lucide-rectangle-ellipsis",
    ),
  ).toHaveCount(1);
  await button(page, "일반 그룹으로 전환").click();
  await expect(
    page.getByRole("region", { name: "자동 상자 설정" }),
  ).toHaveCount(0);
  await expect(button(page, "그룹 선택: 자동 상자 1")).toHaveCount(0);
  await expect(button(page, "그룹 선택: 그룹 1")).toHaveAccessibleDescription(
    "일반 그룹",
  );
  await expect(
    button(page, "그룹 선택: 그룹 1").locator(".lucide-group"),
  ).toHaveCount(1);
  await expect(
    page.getByRole("textbox", { name: "그룹 이름", exact: true }),
  ).toHaveValue("그룹 1");
  expect((await geometry(page)).width).toBe(300);
  await button(page, "되돌리기").click();
  await expect(
    page.getByRole("region", { name: "자동 상자 설정" }),
  ).toBeVisible();
  await expect(
    button(page, "그룹 선택: 자동 상자 1"),
  ).toHaveAccessibleDescription("자동 상자");
  await button(page, "선택 요소 복제").click();
  await expect(
    page.getByRole("region", { name: "자동 상자 설정" }),
  ).toBeVisible();
  await button(page, "레이어 선택: 텍스트 1 복사 1").click({
    modifiers: ["Alt"],
  });
  const copied = page.locator(".ga-board svg text[data-text-id]").last();
  const copiedBounds = await copied.boundingBox();
  await button(page, "그룹 해제").click();
  const releasedBounds = await copied.boundingBox();
  expect(releasedBounds?.x).toBeCloseTo(copiedBounds?.x ?? 0, 0);
  expect(releasedBounds?.width).toBeCloseTo(copiedBounds?.width ?? 0, 0);
  await expect(
    page.getByRole("region", { name: "자동 상자 설정" }),
  ).toHaveCount(0);
});

test("크기 핸들은 짧은 문구의 배경을 즉시 늘리고 글자 크기와 고정점을 유지한다", async ({
  page,
}) => {
  await editor(page);
  const original = await geometry(page);
  const handle = page.getByRole("button", {
    name: "선택 그룹 크기 조절",
    exact: true,
  });
  const box = await handle.boundingBox();
  if (!box) throw Error("resize handle");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    box.x + box.width / 2 + 90,
    box.y + box.height / 2 + 80,
    { steps: 5 },
  );
  await page.mouse.up();
  const resized = await geometry(page);
  expect(resized.width).toBeGreaterThan(original.width);
  expect(resized.height).toBeGreaterThan(original.height);
  expect(resized.screen.left).toBeCloseTo(original.screen.left, 0);
  expect(resized.screen.top).toBeCloseTo(original.screen.top, 0);
  expect(resized.fontSize).toBe(original.fontSize);
  await expect(button(page, "너비 맞춤: 고정")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(button(page, "높이 맞춤: 고정")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await editText(
    page,
    "문구가 길어져도 글자 크기는 그대로 두고 배경을 늘려 표시합니다",
  );
  expect((await geometry(page)).width).toBeCloseTo(resized.width, 0);
  await selectBox(page);
  await button(page, "가로 고정점: 오른쪽").click();
  const anchored = await geometry(page);
  await button(page, "너비 맞춤: 고정").click();
  expect((await geometry(page)).screen.right).toBeCloseTo(
    anchored.screen.right,
    0,
  );
  await number(page, "고정 너비", 300);
  expect((await geometry(page)).screen.right).toBeCloseTo(
    anchored.screen.right,
    0,
  );
  await editText(page, "짧음");
  expect((await geometry(page)).width).toBe(300);
});

test("배경 레이어의 숫자와 핸들로 크기를 바꾸고 맞춤·취소·실행 취소를 지원한다", async ({
  page,
}) => {
  await editor(page);
  const original = await geometry(page);
  await button(page, "레이어 선택: 배경 1").click({
    modifiers: ["Alt"],
  });
  await expect(
    page.getByRole("spinbutton", { name: "너비", exact: true }),
  ).toBeEnabled();
  await number(page, "너비", 700);
  expect((await geometry(page)).width).toBe(700);
  await expect(
    page.getByRole("spinbutton", { name: "높이", exact: true }),
  ).toBeEnabled();
  await number(page, "높이", 300);
  expect((await geometry(page)).height).toBe(300);
  const handle = button(page, "선택 그룹 크기 조절");
  const bounds = await handle.boundingBox();
  if (!bounds) throw Error("background handle");
  const start = {
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height / 2,
  };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 40, start.y + 30, { steps: 4 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect((await geometry(page)).width).toBe(700);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x - 35, start.y - 25, { steps: 4 });
  await page.mouse.up();
  expect((await geometry(page)).width).toBeLessThan(700);
  await button(page, "되돌리기").click();
  expect((await geometry(page)).width).toBe(700);
  expect((await geometry(page)).height).toBe(300);
  await button(page, "너비 맞춤: 텍스트 맞춤").click();
  await button(page, "높이 맞춤: 텍스트 맞춤").click();
  expect((await geometry(page)).width).toBeCloseTo(original.width, 2);
  expect((await geometry(page)).height).toBeCloseTo(original.height, 2);
  await number(page, "그룹 너비", 800);
  expect((await geometry(page)).width).toBe(800);
  await expect(button(page, "너비 맞춤: 고정")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(button(page, "높이 맞춤: 텍스트 맞춤")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("자동 상자에서 문구·배경 채우기를 직접 편집하고 실행 취소한다", async ({
  page,
}) => {
  await editor(page);
  const short = await geometry(page);
  const text = page.getByRole("textbox", { name: "문구", exact: true });
  await text.fill("방송 그래픽 자동 상자");
  await text.press("Tab");
  expect((await geometry(page)).width).toBeGreaterThan(short.width * 2);
  const textColor = await page
    .locator(".ga-board text[data-text-id]")
    .last()
    .getAttribute("fill");
  await button(page, "채우기 편집").click();
  await page
    .getByRole("textbox", { name: "색상 값", exact: true })
    .fill("#3157a4");
  await page
    .getByRole("textbox", { name: "색상 값", exact: true })
    .press("Enter");
  await button(page, "채우기 적용").click();
  await expect(page.getByLabel("배경색", { exact: true })).toHaveValue(
    "#3157a4",
  );
  await expect(
    page.locator(".ga-board text[data-text-id]").last(),
  ).toHaveAttribute("fill", textColor ?? "");
  await button(page, "되돌리기").click();
  await expect(page.getByLabel("배경색", { exact: true })).toHaveValue(
    "#1c6957",
  );
  await expect(text).toHaveValue("방송 그래픽 자동 상자");
  await button(page, "되돌리기").click();
  await expect(text).toHaveValue("방송");
  expect((await geometry(page)).width).toBeCloseTo(short.width, 2);
});

test("2열 패널의 행·섹션·기준점 여백과 배치·키보드·숫자 한도·잠금을 유지한다", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 1200 });
  await editor(page);
  const panel = page.getByRole("region", { name: "자동 상자 설정" });
  await expect(panel.getByRole("combobox")).toHaveCount(0);
  const layout = await page.locator(".ga-group-properties").evaluate((el) => {
    const bounds = el.parentElement?.getBoundingClientRect();
    const placement = [...el.querySelectorAll("h3")]
      .find((h) => h.textContent === "배치")
      ?.getBoundingClientRect();
    const pairs = [...el.querySelectorAll(".ga-auto-pair")]
      .filter((row) => row.children.length === 2)
      .map((row) => {
        const [a, b] = [...row.children].map((n) => n.getBoundingClientRect());
        return !!a && !!b && Math.abs(a.top - b.top) < 1 && a.right <= b.left;
      });
    const base = el.querySelector(".ga-auto-base");
    const grid = base?.querySelector(".ga-group-anchors");
    const legend = el.querySelector(".ga-auto-control legend");
    if (!base || !grid || !legend || !el.parentElement)
      throw Error("panel geometry missing");
    const baseBox = base.getBoundingClientRect();
    const gridBox = grid.getBoundingClientRect();
    const ruleGaps = [...el.querySelectorAll(".ga-auto-rule-row")].map(
      (row) =>
        row.getBoundingClientRect().top -
        (row.previousElementSibling?.getBoundingClientRect().bottom ?? 0),
    );
    return {
      placementVisible:
        !!placement && !!bounds && placement.bottom <= bounds.bottom,
      pairs,
      overflow: el.scrollWidth > el.clientWidth,
      fullyVisible:
        el.parentElement.scrollHeight <= el.parentElement.clientHeight + 1,
      ruleGaps,
      originTop: gridBox.top - baseBox.top,
      originBottom: baseBox.bottom - gridBox.bottom,
      dividerPadding: [...el.querySelectorAll("h3")]
        .filter((h) => h.textContent !== "기준점")
        .map((h) => Number.parseFloat(getComputedStyle(h).paddingTop)),
      labelGap: Number.parseFloat(getComputedStyle(legend).paddingBottom),
    };
  });
  expect(layout.placementVisible).toBe(true);
  expect(layout.pairs.every(Boolean)).toBe(true);
  expect(layout.overflow).toBe(false);
  expect(layout.fullyVisible).toBe(true);
  expect(layout.ruleGaps.every((gap) => gap >= 10 && gap <= 12)).toBe(true);
  expect(layout.originTop).toBeGreaterThanOrEqual(10);
  expect(layout.originBottom).toBeGreaterThanOrEqual(10);
  expect(layout.dividerPadding.every((padding) => padding >= 12)).toBe(true);
  expect(layout.labelGap).toBe(4);
  await page.screenshot({
    path: info.outputPath("auto-box-spacing.png"),
    fullPage: true,
  });

  await number(page, "자동 상자 최대 줄 수", 1);
  await expect(button(page, "자동 상자 최대 줄 수 줄이기")).toBeDisabled();
  const increase = button(page, "자동 상자 최대 줄 수 늘리기");
  await increase.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("spinbutton", { name: "자동 상자 최대 줄 수", exact: true }),
  ).toHaveValue("2");
  await number(page, "자동 상자 최대 줄 수", 10);
  await expect(increase).toBeDisabled();
  await number(page, "자동 상자 최소 글자 크기", 8);
  await expect(button(page, "자동 상자 최소 글자 크기 줄이기")).toBeDisabled();
  await button(page, "자동 상자 최소 글자 크기 늘리기").click();
  await expect(
    page.getByRole("spinbutton", {
      name: "자동 상자 최소 글자 크기",
      exact: true,
    }),
  ).toHaveValue("9");

  await button(page, "길이 초과 처리: 한 줄로 축소").click();
  await expect(
    page.getByRole("spinbutton", { name: "자동 상자 최대 줄 수", exact: true }),
  ).toHaveCount(0);
  await button(page, "길이 초과 처리: 원래 크기 유지").click();
  await expect(
    page.getByRole("spinbutton", {
      name: "자동 상자 최소 글자 크기",
      exact: true,
    }),
  ).toHaveCount(0);
  await button(page, "길이 초과 처리: 줄바꿈 후 축소").click();
  await button(page, "높이 맞춤: 고정").click();
  await number(page, "고정 높이", 200);
  expect((await geometry(page)).height).toBe(200);
  await button(page, "세로 고정점: 아래").click();
  await button(page, "세로 정렬: 아래").click();
  await button(page, "가로 정렬: 가운데").click();
  await expect(button(page, "가로 정렬: 가운데")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await button(page, "기준점 가운데").click();
  await expect(button(page, "기준점 가운데")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await button(page, "자동 상자 1 잠그기").click();
  await expect(
    panel.locator("button:enabled, input:enabled, textarea:enabled"),
  ).toHaveCount(0);
  await expect(button(page, "기준점 가운데")).toBeDisabled();
  await button(page, "자동 상자 1 잠금 해제").click();
  await expect(button(page, "너비 맞춤: 고정")).toBeEnabled();
});
