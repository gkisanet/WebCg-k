import { expect, type Page, test } from "@playwright/test";
import { PNG } from "pngjs";
import type { GraphicAdjustments } from "../src/features/graphic-editor/graphic-document";
import {
  createGraphicDocument,
  patchElements,
} from "../src/features/graphic-editor/graphic-document";
import {
  defaultShadow,
  defaultStroke,
  shadowBounds,
  validEffect,
} from "../src/features/graphic-editor/graphic-effects";
import {
  adjustUsage,
  propertyAllowed,
  resetUsage,
  resolveGraphic,
  validateUsage,
} from "../src/features/graphic-editor/graphic-usage";
import { people } from "../src/model";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const layer = (page: Page, name: string) =>
  button(page, `레이어 선택: ${name}`);
const popup = (page: Page, name: string) =>
  page.getByRole("dialog", { name: `${name} 편집`, exact: true });
const shape = (page: Page, id = "name") =>
  page
    .locator(".ga-board > svg")
    .locator(
      `[data-element-id="${id}"] [data-graphic-effects] > :is(rect,path), [data-text-id="${id}"]`,
    );
const shadow = (page: Page, id = "name") =>
  page.locator(`.ga-board > svg [data-element-id="${id}"] feDropShadow`);
async function editor(page: Page) {
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
  await layer(page, "이름").click();
}
async function number(page: Page, name: string, value: number) {
  const control = page.getByRole("spinbutton", { name, exact: true });
  await control.fill(String(value));
  await control.press("Enter");
}
async function color(page: Page, name: string, value: string) {
  const control = page.getByRole("textbox", { name, exact: true });
  await control.fill(value);
  await control.press("Enter");
}

test("선·그림자는 유효한 수치만 허용하고 얇은 도형·큰 흐림·음수 이동도 필터에 포함한다", () => {
  expect(validEffect("stroke", defaultStroke())).toBe(true);
  expect(validEffect("shadow", defaultShadow())).toBe(true);
  expect(validEffect("stroke", null)).toBe(true);
  for (const value of [
    [],
    { ...defaultStroke(), width: 0 },
    { ...defaultStroke(), color: "url(remote)" },
    { ...defaultStroke(), width: NaN },
    { ...defaultStroke(), enabled: "false" },
    { ...defaultStroke(), opacity: 101 },
    { ...defaultStroke(), extra: true },
  ])
    expect(validEffect("stroke", value)).toBe(false);
  for (const patch of [
    { blur: 101 },
    { blur: -1 },
    { x: Infinity },
    { y: -501 },
  ])
    expect(validEffect("shadow", { ...defaultShadow(), ...patch })).toBe(false);
  const effect = { ...defaultShadow(), x: -500, y: 500, blur: 100 };
  const bounds = shadowBounds(90, 5, 100, effect);
  expect(bounds).toEqual({ x: -701, y: -201, width: 992, height: 907 });
  expect(bounds.x + bounds.width).toBeGreaterThan(90 + 50);
  expect(bounds.y + bounds.height).toBeGreaterThan(5 + 500 + 150);
});

test("공개된 효과만 이번만 보정하고 원본·입력 보존, 잠금·이미지 선·잘못된 설정을 거부한다", () => {
  const base = createGraphicDocument();
  const designer = people.find((p) => p.id === "designer");
  const producer = people.find((p) => p.id === "producer");
  if (!designer || !producer) throw Error("fixture");
  const entry = {
    id: "entry",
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
  const next = patchElements(resolveGraphic(base, inputs), ["name"], {
    stroke: defaultStroke(),
    shadow: defaultShadow(),
  });
  const publicDesign = patchElements(base, ["name"], {
    exposed: ["stroke", "shadow"],
  });
  const result = adjustUsage(
    publicDesign,
    entry,
    patchElements(resolveGraphic(publicDesign, inputs), ["name"], {
      stroke: defaultStroke(),
      shadow: defaultShadow(),
    }),
    designer,
  );
  expect(result.adjustments?.name?.stroke).toEqual(defaultStroke());
  expect(base.elements.find((n) => n.id === "name")?.stroke).toBeUndefined();
  expect(entry).not.toHaveProperty("adjustments");
  expect(() => adjustUsage(base, entry, next, producer)).toThrow("권한");
  const exposed = patchElements(base, ["name"], { exposed: ["shadow"] });
  expect(propertyAllowed(producer, exposed, "name", "stroke")).toBe(false);
  const permitted = adjustUsage(
    exposed,
    entry,
    patchElements(resolveGraphic(exposed, inputs), ["name"], {
      shadow: defaultShadow(),
    }),
    producer,
  );
  expect(resetUsage(exposed, permitted, producer).adjustments).toEqual({});
  expect(resetUsage(publicDesign, result, designer)).toMatchObject({
    headline: entry.headline,
    image: entry.image,
    adjustments: {},
  });
  const invalidAdjustments: GraphicAdjustments[] = [
    { photo: { stroke: defaultStroke() } },
    { name: { shadow: { ...defaultShadow(), blur: -1 } } },
  ];
  for (const adjustments of invalidAdjustments)
    expect(() => validateUsage(base, { ...entry, adjustments })).toThrow();
  const locked = {
    ...base,
    elements: base.elements.map((n) =>
      n.id === "name" ? { ...n, locked: true } : n,
    ),
  };
  expect(propertyAllowed(designer, locked, "name", "shadow")).toBe(false);
  expect(() => validateUsage(locked, result)).toThrow();
});

test("효과 미리보기·바깥 클릭·Escape·채우기 전환은 저장하지 않고 적용·삭제는 한 번에 되돌린다", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await editor(page);
  await button(page, "선 추가").click();
  await number(page, "선 두께", 12);
  await expect(shape(page)).toHaveAttribute("stroke-width", "12");
  await popup(page, "선")
    .getByRole("textbox", { name: "선 색상" })
    .press("Escape");
  await expect(popup(page, "선")).toHaveCount(0);
  await expect(shape(page)).toHaveAttribute("stroke-width", "0");
  await expect(button(page, "목업 저장")).toBeDisabled();
  await button(page, "그림자 추가").click();
  await layer(page, "직함").click();
  await expect(shadow(page)).toHaveCount(0);
  await layer(page, "이름").click();
  await button(page, "선 추가").click();
  // A vertical popover can cover other inspector rows; keyboard focus also dismisses it.
  await button(page, "채우기 편집").focus();
  await button(page, "채우기 편집").press("Enter");
  await expect(popup(page, "선")).toHaveCount(0);
  await expect(shape(page)).toHaveAttribute("stroke-width", "0");
  await button(page, "취소").click();
  await button(page, "선 추가").click();
  await number(page, "선 두께", 12);
  await number(page, "선 불투명도", 60);
  await color(page, "선 색상", "#7c1830");
  await button(page, "선 적용").click();
  await expect(shape(page)).toHaveAttribute("stroke-opacity", "0.6");
  await button(page, "되돌리기").click();
  await expect(shape(page)).toHaveAttribute("stroke-width", "0");
  await expect(button(page, "목업 저장")).toBeDisabled();
  await button(page, "다시 실행").click();
  await expect(shape(page)).toHaveAttribute("stroke-width", "12");
  await button(page, "선 삭제").click();
  await expect(shape(page)).toHaveAttribute("stroke-width", "0");
  await button(page, "되돌리기").click();
  await expect(shape(page)).toHaveAttribute("stroke-width", "12");
  expect(errors).toEqual([]);
});

test("얇은 도형 그림자와 선이 실제 픽셀로 렌더되고 끄기·켜기가 수치를 보존한다", async ({
  page,
}, info) => {
  // Keep the complete 1920×1080 artwork visible at native scale. Fit-to-window
  // can reduce the 5px rule to a partly covered pixel and blend its shadow.
  await page.setViewportSize({ width: 2560, height: 2160 });
  await editor(page);
  const zoom = page.getByLabel("확대 비율", { exact: true });
  // Zoom advances by 10 from the rounded fit value. Reach the 200% limit first
  // so stepping down lands on exactly 100%, regardless of the initial fit.
  for (let step = 0; step < 20 && (await zoom.textContent()) !== "200%"; step++)
    await button(page, "확대").click();
  await expect(zoom).toHaveText("200%");
  for (let step = 0; step < 10; step++) await button(page, "축소").click();
  await expect(zoom).toHaveText("100%");
  await layer(page, "구분선").click();
  await button(page, "그림자 추가").click();
  await number(page, "그림자 X", 0);
  await number(page, "그림자 Y", 20);
  await number(page, "그림자 흐림", 0);
  await number(page, "그림자 불투명도", 100);
  await color(page, "그림자 색상", "#ff0000");
  await button(page, "그림자 적용").click();
  const artwork = page.locator(".ga-board > svg");
  await expect(artwork).toHaveCSS("width", "1920px");
  await expect(artwork).toHaveCSS("height", "1080px");
  await expect(artwork).toBeInViewport({ ratio: 1 });
  const screenshot = await artwork.screenshot();
  await info.attach("thin-shadow-pixels", {
    body: screenshot,
    contentType: "image/png",
  });
  const png = PNG.sync.read(screenshot);
  const i =
    (Math.floor((png.height * 723) / 1080) * png.width +
      Math.floor((png.width * 210) / 1920)) *
    4;
  await info.attach("thin-shadow-measurement", {
    body: JSON.stringify({
      zoom: await page.getByLabel("확대 비율", { exact: true }).textContent(),
      width: png.width,
      height: png.height,
      sample: [210, 723],
      rgba: Array.from(png.data.subarray(i, i + 4)),
    }),
    contentType: "application/json",
  });
  expect(png.data[i]).toBeGreaterThan(220);
  expect(png.data[i + 1]).toBeLessThan(70);
  await button(page, "선 추가").click();
  await number(page, "선 두께", 16);
  await color(page, "선 색상", "#0066ff");
  await button(page, "선 적용").click();
  await expect(shape(page, "rule")).toHaveAttribute("stroke", "#0066ff");
  await button(page, "그림자 편집").click();
  await popup(page, "그림자")
    .getByRole("checkbox", { name: "그림자 사용" })
    .uncheck();
  await button(page, "그림자 적용").click();
  await expect(shadow(page, "rule")).toHaveCount(0);
  await button(page, "그림자 편집").click();
  await expect(
    page.getByRole("spinbutton", { name: "그림자 Y", exact: true }),
  ).toHaveValue("20");
  await popup(page, "그림자")
    .getByRole("checkbox", { name: "그림자 사용" })
    .check();
  await number(page, "그림자 흐림", 100);
  await number(page, "그림자 X", -100);
  await button(page, "그림자 적용").click();
  await page.screenshot({ path: info.outputPath("thin-shape-shadow.png") });
  await layer(page, "인물 사진").click();
  await expect(button(page, "선 추가")).toHaveCount(0);
  await button(page, "그림자 추가").click();
  await button(page, "그림자 적용").click();
  await expect(shadow(page, "photo")).toHaveCount(1);
});

test("혼합 효과 다중 적용은 위치·문구를 유지하고 게시본과 목록에도 같은 효과를 표시한다", async ({
  page,
}) => {
  await editor(page);
  await button(page, "선 추가").click();
  await number(page, "선 두께", 3);
  await button(page, "선 적용").click();
  await layer(page, "직함").click({ modifiers: ["Control"] });
  await expect(button(page, "선 편집")).toContainText("혼합");
  const before = await shape(page).textContent();
  const transform = await page
    .locator('.ga-board [data-element-id="name"]')
    .getAttribute("transform");
  await button(page, "선 편집").click();
  await number(page, "선 두께", 4);
  await button(page, "선 적용").click();
  await expect(shape(page, "job")).toHaveAttribute("stroke-width", "4");
  await expect(shape(page)).toHaveText(before ?? "");
  await expect(
    page.locator('.ga-board [data-element-id="name"]'),
  ).toHaveAttribute("transform", transform ?? "");
  await button(page, "그림자 추가").click();
  await button(page, "그림자 적용").click();
  await button(page, "목업 저장").click();
  await button(page, "게시").click();
  await button(page, "게시본 만들기").click();
  const preview = page.getByRole("combobox", { name: "미리볼 그래픽 게시본" });
  const revision = await preview.locator("option").last().getAttribute("value");
  if (!revision) throw Error("revision");
  await layer(page, "이름").click();
  await button(page, "선 삭제").click();
  await preview.selectOption(revision);
  await layer(page, "이름").click();
  await expect(shape(page)).toHaveAttribute("stroke-width", "4");
  await expect(button(page, "선 편집")).toBeDisabled();
  await expect(button(page, "그림자 삭제")).toBeDisabled();
  await preview.selectOption("draft");
  await button(page, "목업 저장").click();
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
  await expect(
    detail.locator('[data-element-id="name"] feDropShadow'),
  ).toHaveCount(1);
});

test("미공개 선과 그림자는 디자이너와 내용 담당자 모두 보정할 수 없다", async ({
  page,
}) => {
  await page.goto("/dashboard/");
  for (const person of ["이지안", "김하늘"]) {
    await button(page, "예시 사용자 전환").click();
    await page.getByRole("menuitem", { name: new RegExp(person) }).click();
    await page.goto("/cuesheets/cuesheets-1/");
    await page.locator(".cue-work-entry [data-cue-select]").first().click();
    await button(page, "이번만 편집").click();
    await layer(page, "이름").click();
    await expect(button(page, "선 추가")).toBeDisabled();
    await expect(button(page, "그림자 추가")).toBeDisabled();
    await expect(
      page.getByRole("spinbutton", { name: "글자 크기", exact: true }),
    ).toBeEnabled();
    await page.keyboard.press("Escape");
  }
});

test("6개 화면 폭과 큰 글자에서 효과 값과 적용·취소가 화면 안에 있다", async ({
  page,
}, info) => {
  await editor(page);
  for (const width of [1920, 1440, 1280, 960, 820, 390]) {
    await page.setViewportSize({ width, height: 844 });
    if (width <= 1000)
      await page
        .getByRole("navigation", { name: "편집 패널" })
        .getByRole("button", { name: "속성", exact: true })
        .click();
    await button(page, "그림자 추가").click();
    const box = await popup(page, "그림자").boundingBox();
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    await expect(button(page, "그림자 적용")).toBeInViewport();
    await expect(button(page, "취소")).toBeInViewport();
    await number(page, "그림자 Y", -40);
    await page.screenshot({ path: info.outputPath(`effects-${width}.png`) });
    await button(page, "취소").click();
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() =>
    document.documentElement.style.setProperty("--ui-font-scale", "1.45"),
  );
  await button(page, "그림자 추가").click();
  await expect(button(page, "그림자 적용")).toBeInViewport();
  await page.screenshot({ path: info.outputPath("effects-large-text.png") });
});
