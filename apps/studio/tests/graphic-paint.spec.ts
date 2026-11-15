import { expect, type Page, test } from "@playwright/test";
import { PNG } from "pngjs";
import {
  createGraphicDocument,
  patchElements,
} from "../src/features/graphic-editor/graphic-document";
import {
  addStop,
  angleGradient,
  createGradient,
  gradientAngle,
  localPaintPoint,
  moveGradientPoint,
  removeStop,
  reverseGradient,
  sortedStops,
  updateStop,
  validGradient,
} from "../src/features/graphic-editor/graphic-paint";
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
const paintDialog = (page: Page) =>
  page.getByRole("dialog", { name: "채우기 편집", exact: true });
const layer = (page: Page, name: string) =>
  button(page, `레이어 선택: ${name}`);
const gradient = (page: Page, id = "backdrop") =>
  page.locator(`.ga-board > svg [data-element-id="${id}"] linearGradient`);
async function switchPerson(page: Page, name: string) {
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}
async function editor(page: Page) {
  await page.goto("/dashboard/");
  await switchPerson(page, "이지안");
  await page.goto("/graphics/graphics-0/edit/");
  await layer(page, "화면 배경").click();
}
async function openPaint(page: Page, mode = "linear") {
  await button(page, "채우기 편집").click();
  await paintDialog(page)
    .getByRole("combobox", { name: "채우기 방식" })
    .selectOption(mode);
}
async function number(page: Page, name: string, value: number) {
  const field = paintDialog(page).getByRole("spinbutton", {
    name,
    exact: true,
  });
  await field.fill(String(value));
  await field.press("Enter");
}

test("반투명 스톱 추가·교차·반전에서 색과 ID를 유지하고 잘못된 그라데이션을 거부한다", () => {
  let g = createGradient("#ff0000", "linear");
  const first = g.stops[0];
  const last = g.stops[1];
  if (!first || !last) throw new Error("fixture");
  g = updateStop(updateStop(g, first.id, { opacity: 0 }), last.id, {
    color: "#0000ff",
  });
  const added = addStop(g, 50);
  expect(added.stops[2]).toMatchObject({
    offset: 50,
    color: "#0000ff",
    opacity: 50,
  });
  expect(g.stops).toHaveLength(2);
  const id = added.stops[2]?.id ?? "";
  const crossed = updateStop(added, id, { offset: 100 });
  expect(sortedStops(crossed).map((s) => s.id)).toEqual([
    first.id,
    last.id,
    id,
  ]);
  expect(reverseGradient(reverseGradient(crossed))).toEqual(crossed);
  expect(removeStop(g, first.id)).toEqual(g);
  expect(validGradient(added)).toBe(true);
  for (const invalid of [
    { ...g, stops: [first, first] },
    { ...g, stops: [first] },
    { ...g, start: { x: NaN, y: 0 } },
    { ...g, end: g.start },
    { ...g, stops: [{ ...first, color: "url(remote)" }, last] },
    { ...g, stops: [{ ...first, opacity: 101 }, last] },
    {
      ...g,
      stops: Array.from({ length: 33 }, (_, i) => ({
        ...first,
        id: String(i),
      })),
    },
  ])
    expect(validGradient(invalid)).toBe(false);
});

test("회전된 요소의 캔버스 좌표와 그라데이션 로컬 좌표를 구분한다", () => {
  const n = { x: 100, y: 200, width: 800, height: 120, rotation: 90 };
  expect(localPaintPoint(n, { x: 500, y: 660 })).toEqual({
    x: 1,
    y: 0.5 + (400 * Math.cos(-Math.PI / 2)) / 120,
  });
  const g = createGradient("#ff0000", "linear");
  for (const angle of [-180, -90, -45, 0, 30, 45, 90, 180]) {
    const angled = angleGradient(g, angle, 1680, 160);
    expect(validGradient(angled)).toBe(true);
    expect(gradientAngle(angled, 1680, 160)).toBe(angle);
  }
  expect(moveGradientPoint(g, "end", g.start)).toEqual(g);
  expect(moveGradientPoint(g, "end", { x: 2, y: -1 }).end).toEqual({
    x: 1,
    y: 0,
  });
});

test("이번만 채우기 보정의 공개 권한·초기화와 원본/다른 항목 보존", () => {
  const base = createGraphicDocument();
  const designer = people.find((p) => p.id === "designer");
  const producer = people.find((p) => p.id === "producer");
  if (!designer || !producer) throw new Error("fixture");
  const entry = {
    id: "entry",
    slotId: "primary",
    ref: { graphicId: "g", revision: 1 },
    headline: "방송 이름",
    image: "사진",
  };
  const fill = createGradient("#336699", "radial");
  const input = {
    headline: entry.headline,
    image: {
      name: entry.image,
      source: base.elements.find((n) => n.id === "photo")?.source ?? "",
    },
  };
  const next = patchElements(resolveGraphic(base, input), ["name"], { fill });
  const publicDesign = patchElements(base, ["name"], { exposed: ["fill"] });
  const changed = adjustUsage(
    publicDesign,
    entry,
    patchElements(resolveGraphic(publicDesign, input), ["name"], { fill }),
    designer,
  );
  expect(changed.adjustments?.name?.fill).toEqual(fill);
  expect(base.elements.find((n) => n.id === "name")?.fill).toBeUndefined();
  expect(entry).not.toHaveProperty("adjustments");
  expect(() => adjustUsage(base, entry, next, producer)).toThrow("권한");
  const exposed = patchElements(base, ["name"], { exposed: ["fill"] });
  expect(propertyAllowed(producer, exposed, "name", "color")).toBe(true);
  expect(
    adjustUsage(
      exposed,
      entry,
      patchElements(resolveGraphic(exposed, input), ["name"], { fill }),
      producer,
    ).adjustments?.name?.fill,
  ).toEqual(fill);
  expect(resetUsage(publicDesign, changed, designer).adjustments).toEqual({});
  expect(() =>
    validateUsage(base, { ...entry, adjustments: { photo: { fill } } }),
  ).toThrow();
  expect(() =>
    validateUsage(base, {
      ...entry,
      adjustments: { name: { fill: { ...fill, stops: [] } } },
    }),
  ).toThrow();
});

test("마커 편집은 캔버스에 미리 보이고 Escape·바깥 클릭은 이력 없이 취소, 적용은 한 번에 되돌린다", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await editor(page);
  await openPaint(page);
  await expect(gradient(page)).toHaveCount(1);
  await button(page, "색상 마커 추가").click();
  await number(page, "마커 위치", 70);
  await number(page, "마커 불투명도", 35);
  await expect(gradient(page).locator("stop").nth(1)).toHaveAttribute(
    "offset",
    "70%",
  );
  await paintDialog(page)
    .getByRole("textbox", { name: "마커 색상" })
    .press("Escape");
  await expect(paintDialog(page)).toHaveCount(0);
  await expect(gradient(page)).toHaveCount(0);
  await expect(button(page, "채우기 편집")).toBeFocused();
  await expect(button(page, "목업 저장")).toBeDisabled();
  await openPaint(page);
  await layer(page, "인물 사진").click();
  await expect(gradient(page)).toHaveCount(0);
  await expect(button(page, "채우기 편집")).toHaveCount(0);
  await expect(button(page, "이미지 바꾸기")).toBeVisible();
  await layer(page, "화면 배경").click();
  await openPaint(page);
  await button(page, "색상 마커 추가").click();
  const marker = button(page, "색상 마커 3");
  await marker.focus();
  await marker.press("Shift+ArrowRight");
  await expect(
    paintDialog(page).getByRole("spinbutton", { name: "마커 위치" }),
  ).toHaveValue("60");
  const ramp = await page
    .getByRole("group", { name: "그라데이션 색상 막대" })
    .boundingBox();
  const rect = await marker.boundingBox();
  if (!ramp || !rect) throw new Error("ramp");
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(ramp.x + ramp.width * 0.9, ramp.y + ramp.height / 2, {
    steps: 5,
  });
  await page.mouse.up();
  expect(
    Number(
      await paintDialog(page)
        .getByRole("spinbutton", { name: "마커 위치" })
        .inputValue(),
    ),
  ).toBeGreaterThan(85);
  await marker.press("Delete");
  await expect(button(page, "선택 마커 삭제")).toBeDisabled();
  await expect(page.locator(".ga-layer-row")).toHaveCount(8);
  await page.keyboard.press("Delete");
  await expect(page.locator(".ga-layer-row")).toHaveCount(8);
  await button(page, "채우기 적용").click();
  await expect(gradient(page)).toHaveCount(1);
  await button(page, "되돌리기").click();
  await expect(gradient(page)).toHaveCount(0);
  await expect(button(page, "목업 저장")).toBeDisabled();
  await button(page, "다시 실행").click();
  await expect(gradient(page)).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("캔버스 핸들·방사형 전환·마커 색과 불투명도가 실제 렌더에 반영된다", async ({
  page,
}) => {
  await editor(page);
  await openPaint(page);
  const color = paintDialog(page).getByRole("textbox", { name: "마커 색상" });
  await color.fill("#ff0000");
  await color.press("Enter");
  await button(page, "색상 마커 2").click();
  await color.fill("#0000ff");
  await color.press("Enter");
  const handle = button(page, "그라데이션 끝점");
  await handle.focus();
  await handle.press("ArrowUp");
  await expect(paintDialog(page)).toBeVisible();
  await expect(gradient(page)).toHaveAttribute("y2", "0.49");
  await handle.press("ArrowDown");
  await button(page, "채우기 적용").click();
  const png = PNG.sync.read(await page.locator(".ga-board > svg").screenshot());
  const pixel = (ratio: number) => {
    const i =
      (Math.floor(png.height * 0.04) * png.width +
        Math.floor(png.width * ratio)) *
      4;
    return Array.from(png.data.subarray(i, i + 3));
  };
  expect(pixel(0.1)[0]).toBeGreaterThan(200);
  expect(pixel(0.1)[2]).toBeLessThan(55);
  expect(pixel(0.5)[0]).toBeGreaterThan(100);
  expect(pixel(0.5)[2]).toBeGreaterThan(100);
  await openPaint(page, "radial");
  await number(page, "그라데이션 중심 X", 30);
  await number(page, "그라데이션 중심 Y", 40);
  await expect(
    page.locator('.ga-board [data-element-id="backdrop"] radialGradient'),
  ).toHaveAttribute("cx", "0.3");
  await button(page, "채우기 적용").click();
  await layer(page, "이름").click();
  await openPaint(page);
  await button(page, "채우기 적용").click();
  await expect(gradient(page, "name")).toHaveAttribute(
    "gradientUnits",
    "userSpaceOnUse",
  );
  await expect(
    page.locator('.ga-board text[data-text-id="name"]'),
  ).toHaveAttribute("fill", /^url\(#/);
});

test("혼합 채우기를 함께 적용하고 저장·목록·읽기 전용 게시본을 분리한다", async ({
  page,
}) => {
  await editor(page);
  await layer(page, "포인트 배경").click({ modifiers: ["Control"] });
  await expect(page.getByText("혼합 채우기", { exact: true })).toBeVisible();
  await openPaint(page);
  await button(page, "채우기 적용").click();
  await expect(gradient(page, "accent")).toHaveCount(1);
  await expect(gradient(page)).toHaveCount(1);
  await button(page, "목업 저장").click();
  await button(page, "게시").click();
  await button(page, "게시본 만들기").click();
  const preview = page.getByRole("combobox", { name: "미리볼 그래픽 게시본" });
  const revision = await preview.locator("option").last().getAttribute("value");
  if (!revision) throw new Error("revision");
  await layer(page, "화면 배경").click();
  await openPaint(page, "solid");
  await button(page, "채우기 적용").click();
  await preview.selectOption(revision);
  await expect(gradient(page)).toHaveCount(1);
  await layer(page, "화면 배경").click();
  await expect(button(page, "채우기 편집")).toBeDisabled();
  await preview.selectOption("draft");
  await expect(gradient(page)).toHaveCount(0);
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
    detail.locator('[data-element-id="backdrop"] linearGradient'),
  ).toHaveCount(1);
});

test("미공개 채우기는 디자이너와 내용 담당자 모두 보정할 수 없다", async ({
  page,
}) => {
  await page.goto("/dashboard/");
  for (const person of ["이지안", "김하늘"]) {
    await switchPerson(page, person);
    await page.goto("/cuesheets/cuesheets-1/");
    await page.locator(".cue-work-entry [data-cue-select]").first().click();
    await button(page, "이번만 편집").click();
    await layer(page, "이름").click();
    await expect(button(page, "채우기 편집")).toBeDisabled();
    await expect(
      page.getByRole("spinbutton", { name: "글자 크기", exact: true }),
    ).toBeEnabled();
    await page.keyboard.press("Escape");
  }
});

test("여섯 화면 폭과 큰 글자에서 채우기 팝오버의 입력·적용 버튼이 화면 안에 있다", async ({
  page,
}, info) => {
  await editor(page);
  for (const width of [1920, 1440, 1280, 960, 820, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    if (width <= 1000)
      await page
        .getByRole("navigation", { name: "편집 패널" })
        .getByRole("button", { name: "속성", exact: true })
        .click();
    await openPaint(page);
    await button(page, "색상 마커 추가").click();
    const box = await paintDialog(page).boundingBox();
    expect(box).not.toBeNull();
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    await expect(button(page, "채우기 적용")).toBeInViewport();
    await page.screenshot({ path: info.outputPath(`gradient-${width}.png`) });
    await button(page, "취소").click();
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() =>
    document.documentElement.style.setProperty("--ui-font-scale", "1.45"),
  );
  await openPaint(page);
  await expect(button(page, "채우기 적용")).toBeInViewport();
  await page.screenshot({ path: info.outputPath("gradient-large-text.png") });
});
