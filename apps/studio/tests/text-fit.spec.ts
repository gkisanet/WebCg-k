import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  createGraphicDocument,
  type GraphicElement,
  patchElements,
} from "../src/features/graphic-editor/graphic-document";
import {
  layoutGraphicText,
  type MeasureText,
  textFitProperties,
} from "../src/features/graphic-editor/graphic-text";
import {
  adjustUsage,
  propertyAllowed,
  resetUsage,
  resolveGraphic,
  type UsageEntry,
  validateUsage,
} from "../src/features/graphic-editor/graphic-usage";
import { people } from "../src/model";
import { openMenuPage } from "./workspace-navigation";

const rightTab = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "오른쪽 패널" })
    .getByRole("button", { name, exact: true });

function present<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Missing fixture");
  return value;
}
const segments = new Intl.Segmenter("ko", { granularity: "grapheme" });
const mono: MeasureText = (text, size) => ({
  width: [...segments.segment(text)].length * size,
  ascent: size * 0.8,
  descent: text ? size * 0.2 : 0,
});
const element = (patch: Partial<GraphicElement> = {}) => ({
  ...present(createGraphicDocument().elements.find((n) => n.id === "name")),
  ...patch,
});

test("한 줄 맞춤은 실제 폭/높이 안의 가장 큰 크기를 택하고 원문·기본 크기를 보존한다", () => {
  const node = element({
    text: "가나다라마바사아",
    fontSize: 60,
    minFontSize: 20,
    width: 240,
    height: 100,
  });
  const before = structuredClone(node);
  const result = layoutGraphicText(node, mono);
  expect(result.fontSize).toBe(30);
  expect(result.overflow).toBe(false);
  expect(result.lines).toHaveLength(1);
  expect(result.lines[0]?.width).toBe(240);
  expect(node).toEqual(before);
  expect(layoutGraphicText({ ...node, text: "가나" }, mono).fontSize).toBe(60);
  const lines = layoutGraphicText({ ...node, text: "가\r\n나" }, mono);
  expect(lines.lines.map((line) => line.text)).toEqual(["가 나"]);
  expect(
    layoutGraphicText({ ...node, text: "", width: 1, height: 1 }, mono)
      .overflow,
  ).toBe(false);
});

test("줄바꿈은 단어·명시 개행과 유니코드 글자 묶음을 보존한다", () => {
  const node = element({
    text: "AB CD EFG",
    textFit: "wrap",
    maxLines: 3,
    fontSize: 20,
    minFontSize: 20,
    width: 100,
    height: 100,
  });
  expect(layoutGraphicText(node, mono).lines.map((line) => line.text)).toEqual([
    "AB CD",
    "EFG",
  ]);
  expect(
    layoutGraphicText({ ...node, text: "가\n\n나" }, mono).lines.map(
      (line) => line.text,
    ),
  ).toEqual(["가", "", "나"]);
  const clusters = ["👩‍👩‍👧‍👦", "가", "e\u0301", "🇰🇷"];
  const unicode = layoutGraphicText(
    { ...node, text: clusters.join(""), width: 20, maxLines: 4, height: 150 },
    mono,
  );
  expect(unicode.lines.map((line) => line.text)).toEqual(clusters);
  expect(unicode.overflow).toBe(false);
});

test("최소 크기·최대 줄·높이 한도는 넘침을 남기며 직접 지정은 자동 축소하지 않는다", () => {
  const node = element({
    text: "가".repeat(100),
    textFit: "wrap",
    maxLines: 2,
    fontSize: 60,
    minFontSize: 20,
    width: 120,
    height: 90,
  });
  const result = layoutGraphicText(node, mono);
  expect(result.fontSize).toBe(20);
  expect(result.reason).toBe("lines");
  expect(result.lines).toHaveLength(2);
  expect(node.text).toHaveLength(100);
  expect(
    layoutGraphicText({ ...node, text: "가", height: 10 }, mono).reason,
  ).toBe("height");
  const fixed = layoutGraphicText({ ...node, textFit: "none" }, mono);
  expect(fixed.fontSize).toBe(60);
  expect(fixed.reason).toBe("width");
  const legacy = { ...node, textFit: undefined };
  expect(layoutGraphicText(legacy, mono).fontSize).toBe(60);
});

test("맞춤 보정의 역할·수치·요소 타입을 검사하고 초기화는 게시 규칙과 방송 입력을 보존한다", () => {
  const base = createGraphicDocument();
  const designer = present(
    people.find((p) => p.roles.length === 1 && p.roles.includes("design")),
  );
  const producer = people[0];
  const entry: UsageEntry = {
    id: "item",
    slotId: "primary",
    ref: { graphicId: "g", revision: 1 },
    headline: "긴 이름을 유지",
    image: "사진",
    inputs: { job: "현장 취재 기자" },
  };
  const doc = resolveGraphic(base, {
    headline: entry.headline,
    job: "현장 취재 기자",
    image: {
      name: "사진",
      source: present(base.elements.find((n) => n.id === "photo")).source,
    },
  });
  const next = patchElements(doc, ["name"], {
    textFit: "wrap",
    minFontSize: 32,
    maxLines: 2,
  });
  const publicDesign = patchElements(base, ["name"], {
    exposed: [...textFitProperties],
  });
  const publicNext = patchElements(next, ["name"], {
    exposed: [...textFitProperties],
  });
  const adjusted = adjustUsage(publicDesign, entry, publicNext, designer);
  expect(adjusted.adjustments?.name).toEqual({
    textFit: "wrap",
    minFontSize: 32,
    maxLines: 2,
  });
  expect(() => adjustUsage(base, entry, next, producer)).toThrow(/권한/);
  const exposed = patchElements(base, ["name"], {
    exposed: [...textFitProperties],
  });
  expect(
    textFitProperties.every((key) =>
      propertyAllowed(producer, exposed, "name", key),
    ),
  ).toBe(true);
  expect(
    adjustUsage(
      exposed,
      entry,
      patchElements(
        resolveGraphic(exposed, {
          headline: entry.headline,
          job: "현장 취재 기자",
          image: {
            name: "사진",
            source: present(base.elements.find((n) => n.id === "photo")).source,
          },
        }),
        ["name"],
        { textFit: "wrap", minFontSize: 32, maxLines: 2 },
      ),
      producer,
    ).adjustments,
  ).toEqual(adjusted.adjustments);
  const reset = resetUsage(publicDesign, adjusted, designer);
  expect(reset.adjustments).toEqual({});
  expect(reset.headline).toBe(entry.headline);
  expect(reset.inputs).toEqual(entry.inputs);
  for (const patch of [
    { maxLines: 0 },
    { maxLines: 1.5 },
    { maxLines: 11 },
    { minFontSize: 0 },
    { minFontSize: 501 },
    { minFontSize: 120 },
  ]) {
    expect(() =>
      validateUsage(base, { ...entry, adjustments: { name: patch } }),
    ).toThrow();
  }
  expect(() =>
    validateUsage(base, {
      ...entry,
      adjustments: { photo: { textFit: "wrap" } },
    }),
  ).toThrow();
});

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const svgText = (scope: Page | Locator, id: string) =>
  scope.locator(`.graphic-artwork [data-text-id="${id}"]`);
const longName = "국제문화교류위원회 김민서";
const longJob = "국제문화교류위원회 현장 취재 기자 · WORLD NEWS CENTER";
async function choosePerson(page: Page, name: string) {
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}
async function editor(page: Page) {
  await page.goto("/dashboard/");
  await choosePerson(page, "이지안");
  await page.goto("/graphics/graphics-0/edit/");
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
async function fits(text: Locator) {
  await expect(text).toHaveAttribute("data-text-overflow", "false");
  const measured = await text.evaluate((el) => {
    const box = (el as SVGGraphicsElement).getBBox();
    const clip = el
      .closest("[data-element-id]")
      ?.querySelector("clipPath rect");
    if (!clip) throw new Error("요소의 문구 영역을 찾을 수 없습니다.");
    return {
      x: box.x,
      y: box.y,
      right: box.x + box.width,
      bottom: box.y + box.height,
      width: Number(clip?.getAttribute("width")),
      height: Number(clip?.getAttribute("height")),
    };
  });
  expect(measured.x).toBeGreaterThanOrEqual(-0.5);
  expect(measured.y).toBeGreaterThanOrEqual(-0.5);
  expect(measured.right).toBeLessThanOrEqual(measured.width + 0.5);
  expect(measured.bottom).toBeLessThanOrEqual(measured.height + 0.5);
}

test("원본 시험 입력은 긴 이름을 축소하고 직함을 줄바꿈하며 화면 배율과 무관하다", async ({
  page,
}) => {
  await editor(page);
  await rightTab(page, "시험 입력").click();
  await page
    .getByRole("textbox", { name: "시험 이름", exact: true })
    .fill(longName);
  await page
    .getByRole("textbox", { name: "시험 직함", exact: true })
    .fill(longJob);
  const name = svgText(page, "name"),
    job = svgText(page, "job");
  await fits(name);
  await fits(job);
  expect(Number(await name.getAttribute("font-size"))).toBeLessThan(116);
  expect(Number(await name.getAttribute("font-size"))).toBeGreaterThanOrEqual(
    48,
  );
  await expect(name.locator("tspan")).toHaveCount(1);
  await expect(job.locator("tspan")).toHaveCount(2);
  await button(page, "레이어 선택: 이름").click();
  await expect(
    page.getByRole("spinbutton", { name: "글자 크기", exact: true }),
  ).toHaveValue("116");
  const shownSize = await name.getAttribute("font-size");
  await button(page, "확대").click();
  await expect(name).toHaveAttribute("font-size", present(shownSize));
  await fits(name);
  await fits(job);
  await button(page, "화면 맞춤").click();
  await fits(name);
  await fits(job);
  await rightTab(page, "시험 입력").click();
  await page
    .getByRole("textbox", { name: "시험 이름", exact: true })
    .fill("김민서");
  await expect(name).toHaveAttribute("font-size", "116");
  await expect(button(page, "목업 저장")).toBeDisabled();
});

test("직접 지정·한도 초과는 하단 경고로 표시하고 원문/레이아웃을 유지한다", async ({
  page,
}) => {
  await editor(page);
  await button(page, "레이어 선택: 이름").click();
  const geometry = () =>
    page.locator(".ga-stage").evaluate((el) => ({
      y: el.getBoundingClientRect().y + window.scrollY,
      height: el.getBoundingClientRect().height,
    }));
  const before = await geometry();
  const value = "긴 방송 문구".repeat(40);
  await rightTab(page, "시험 입력").click();
  await page
    .getByRole("textbox", { name: "시험 이름", exact: true })
    .fill(value);
  const warning = page.locator(".ga-stage-footer > .ga-text-warning");
  await expect(warning).toContainText("최소 48px");
  await expect(svgText(page, "name")).toHaveAttribute("font-size", "48");
  await expect(
    page.getByRole("textbox", { name: "시험 이름", exact: true }),
  ).toHaveValue(value);
  const after = await geometry();
  expect(after.y).toBe(before.y);
  expect(after.height).toBe(before.height);
  await rightTab(page, "속성").click();
  await page
    .getByRole("combobox", { name: "문구 맞춤 방식" })
    .selectOption("none");
  await expect(svgText(page, "name")).toHaveAttribute("font-size", "116");
  // Properties show the saved default; trial text is restored only in its tab.
  await expect(warning).toHaveCount(0);
  await rightTab(page, "시험 입력").click();
  await expect(
    page.getByRole("textbox", { name: "시험 이름", exact: true }),
  ).toHaveValue(value);
  await expect(warning).toContainText("너비가 부족");
  await button(page, "이름 숨기기").click();
  await expect(warning).toHaveCount(0);
  await button(page, "이름 표시").click();
  await expect(warning).toBeVisible();
  await button(page, "되돌리기").click();
  await expect(warning).toHaveCount(0);
});

test("맞춤 규칙 저장/게시·시험값 분리·공개 보정 설정과 수치 취소", async ({
  page,
}) => {
  await editor(page);
  await button(page, "레이어 선택: 이름").click();
  await page
    .getByRole("combobox", { name: "문구 맞춤 방식" })
    .selectOption("wrap");
  await number(page, "최대 줄 수", 2);
  await number(page, "최소 글자 크기", 32);
  await expect(
    page.getByRole("status", { name: "이번만 편집 범위" }),
  ).toContainText("내용과 디자인을 수정");
  await number(page, "최소 글자 크기", 300);
  await expect(
    page.getByRole("spinbutton", { name: "최소 글자 크기", exact: true }),
  ).toHaveValue("32");
  await expect(page.getByRole("alert")).toContainText("범위");
  await number(page, "최소 글자 크기", 32);
  await rightTab(page, "시험 입력").click();
  await page
    .getByRole("textbox", { name: "시험 이름", exact: true })
    .fill(longName);
  await button(page, "목업 저장").click();
  await button(page, "게시").click();
  await button(page, "게시본 만들기").click();
  const version = page.getByRole("combobox", { name: "미리볼 그래픽 게시본" });
  const revision = present(
    await version.locator("option").last().getAttribute("value"),
  );
  await rightTab(page, "속성").click();
  await page
    .getByRole("combobox", { name: "문구 맞춤 방식" })
    .selectOption("none");
  await button(page, "목업 저장").click();
  await version.selectOption(revision);
  await button(page, "레이어 선택: 이름").click();
  await expect(
    page.getByRole("combobox", { name: "문구 맞춤 방식" }),
  ).toHaveValue("wrap");
  await expect(
    page.getByRole("combobox", { name: "문구 맞춤 방식" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("spinbutton", { name: "최소 글자 크기", exact: true }),
  ).toHaveValue("32");
  await expect(svgText(page, "name")).toHaveText("김민서");
  await expect(
    page.getByRole("status", { name: "이번만 편집 범위" }),
  ).toContainText("게시 당시 수정 범위");
});

test("큐시트 입력·이번만 편집·확대의 맞춤 결과와 모든 직종의 미공개 규칙 제한", async ({
  page,
}) => {
  await page.goto("/cuesheets/cuesheets-1/");
  const entry = page.locator(".cue-work-entry [data-cue-select]").first();
  await entry.click();
  await page.getByLabel("방송 문구", { exact: true }).fill(longName);
  const preview = page.locator(".cue-work-preview");
  await expect(preview.locator(".graphic-artwork")).toHaveAttribute(
    "data-fonts-ready",
    "true",
  );
  await fits(svgText(preview, "name"));
  const initialSize = present(
    await svgText(preview, "name").getAttribute("font-size"),
  );
  await button(page, "이번만 편집").click();
  const modal = page.getByRole("dialog", { name: "이번만 편집", exact: true });
  await button(modal, "레이어 선택: 이름").click();
  await expect(
    modal.getByRole("combobox", { name: "문구 맞춤 방식" }),
  ).toBeDisabled();
  await expect(svgText(modal, "name")).toHaveAttribute(
    "font-size",
    initialSize,
  );
  await button(modal, "이번 항목에 적용").click();
  await button(page, "미리보기 확대").click();
  await expect(svgText(page.getByRole("dialog"), "name")).toHaveAttribute(
    "font-size",
    initialSize,
  );
  await page.keyboard.press("Escape");
  await choosePerson(page, "이지안");
  await openMenuPage(page, "큐시트");
  await page.locator('button[data-resource-id="cuesheets-1"]').click();
  await page.getByRole("link", { name: "큐시트 작업하기" }).click();
  await entry.click();
  await button(page, "이번만 편집").click();
  await button(modal, "레이어 선택: 이름").click();
  await expect(
    modal.getByRole("combobox", { name: "문구 맞춤 방식" }),
  ).toBeDisabled();
  await expect(
    modal.getByRole("spinbutton", { name: "최소 글자 크기", exact: true }),
  ).toBeDisabled();
  await expect(
    modal.getByRole("spinbutton", { name: "최대 줄 수", exact: true }),
  ).toHaveCount(0);
  await expect(
    modal.getByRole("spinbutton", { name: "글자 크기", exact: true }),
  ).toBeEnabled();
  await expect(
    modal.getByRole("combobox", { name: "문구 맞춤 방식" }),
  ).toHaveValue("shrink");
  await fits(svgText(modal, "name"));
  await expect(modal.getByRole("textbox", { name: "방송 이름" })).toHaveValue(
    longName,
  );
  await page.keyboard.press("Escape");
  await expect(svgText(preview, "name")).toHaveAttribute(
    "font-size",
    initialSize,
  );
});

test("늦게 로드된 서체로 다시 측정하며 로딩 실패를 맞춤 성공으로 표시하지 않는다", async ({
  page,
}) => {
  await page.goto("/dashboard/");
  await choosePerson(page, "이지안");
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/fonts/SUIT-*.woff2", async (route) => {
    await pending;
    await route.continue();
  });
  await page.goto("/graphics/graphics-0/edit/", {
    waitUntil: "domcontentloaded",
  });
  await rightTab(page, "시험 입력").click();
  await page
    .getByRole("textbox", { name: "시험 이름", exact: true })
    .fill(longName);
  await expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "false",
  );
  release();
  await expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "true",
  );
  await fits(svgText(page, "name"));
  await page.unroute("**/fonts/SUIT-*.woff2");
  await page.route("**/fonts/SUIT-*.woff2", (route) => route.abort());
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(
    page.locator(".ga-stage-footer > .ga-text-warning"),
  ).toContainText("서체를 불러오지 못해");
  await expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "false",
  );
});

test("모바일에서도 맞춤 속성·원문·넘침 경고와 캔버스 비율을 유지한다", async ({
  page,
}) => {
  await editor(page);
  await rightTab(page, "시험 입력").click();
  await page
    .getByRole("textbox", { name: "시험 이름", exact: true })
    .fill(longName);
  await page
    .getByRole("textbox", { name: "시험 직함", exact: true })
    .fill(longJob);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      )
      .toBe(true);
    await fits(svgText(page, "name"));
    await fits(svgText(page, "job"));
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: `../../.local/v2/text-fit-validation/fit-${width}.png`,
      fullPage: true,
    });
  }
  await page
    .getByRole("navigation", { name: "편집 패널" })
    .getByRole("button", { name: "레이어", exact: true })
    .click();
  await button(page, "레이어 선택: 이름").click();
  await page
    .getByRole("navigation", { name: "편집 패널" })
    .getByRole("button", { name: "속성", exact: true })
    .click();
  await expect(
    page.getByRole("combobox", { name: "문구 맞춤 방식" }),
  ).toHaveValue("shrink");
  await page
    .getByRole("combobox", { name: "문구 맞춤 방식" })
    .selectOption("none");
  await rightTab(page, "시험 입력").click();
  await page
    .getByRole("navigation", { name: "편집 패널" })
    .getByRole("button", { name: "캔버스", exact: true })
    .click();
  await expect(
    page.locator(".ga-stage-footer > .ga-text-warning"),
  ).toBeVisible();
  const warningBox = await page
    .locator(".ga-stage-footer > .ga-text-warning")
    .boundingBox();
  const footerBox = await page.locator(".ga-stage-footer").boundingBox();
  expect(present(warningBox).y + present(warningBox).height).toBeLessThan(
    present(footerBox).y,
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: "../../.local/v2/text-fit-validation/overflow-390.png",
    fullPage: true,
  });
  await page
    .getByRole("navigation", { name: "편집 패널" })
    .getByRole("button", { name: "속성", exact: true })
    .click();
  await rightTab(page, "시험 입력").click();
  await expect(
    page.getByRole("textbox", { name: "시험 이름", exact: true }),
  ).toHaveValue(longName);
});
