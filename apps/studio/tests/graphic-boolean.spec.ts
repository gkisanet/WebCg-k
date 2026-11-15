import { expect, type Locator, type Page, test } from "@playwright/test";
import { PNG } from "pngjs";
import {
  type BooleanOperation,
  booleanSelectionError,
  combineGraphicElements,
  compoundGeometry,
  editCompoundSource,
  graphicElementCount,
  releaseGraphicCompound,
  shapePolygon,
} from "../src/features/graphic-editor/graphic-boolean";
import {
  createGraphicDocument,
  duplicateGraphicElements,
  type GraphicDocument,
  groupGraphicElements,
  newGraphicElement,
  patchElements,
  resizeGraphicElement,
  ungroupGraphicElements,
} from "../src/features/graphic-editor/graphic-document";
import {
  adjustUsage,
  propertyAllowed,
  resetUsage,
  resolveGraphic,
  validateUsage,
} from "../src/features/graphic-editor/graphic-usage";
import { people } from "../src/model";

function required<T>(value: T | undefined | null): T {
  if (value == null) throw new Error("필수 검사 fixture가 없습니다.");
  return value;
}
const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const layer = (page: Page, name: string) =>
  button(page, `레이어 선택: ${name}`);
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "도형 결합", exact: true });
const path = (page: Page) =>
  page.locator(".ga-board > svg [data-compound-operation]");
async function number(scope: Page | Locator, name: string, value: number) {
  const input = scope.getByRole("spinbutton", { name, exact: true });
  await input.fill(String(value));
  await input.press("Enter");
}
async function editor(page: Page) {
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
}
async function shapes(page: Page, secondX = 300) {
  for (const [name, x] of [
    ["판 A", 100],
    ["판 B", secondX],
  ] as const) {
    await button(page, "사각형").click();
    await page
      .getByRole("textbox", { name: "요소 이름", exact: true })
      .fill(name);
    for (const [label, value] of [
      ["X", x],
      ["Y", 100],
      ["너비", 400],
      ["높이", 300],
    ] as const)
      await number(page, label, value);
  }
  await layer(page, "판 A").click();
  await layer(page, "판 B").click({ modifiers: ["Control"] });
}
function fixture(): GraphicDocument {
  return {
    ...createGraphicDocument("empty"),
    elements: [
      {
        ...newGraphicElement("rect"),
        id: "a",
        name: "판 A",
        x: 100,
        y: 100,
        width: 100,
        height: 100,
        color: "#ff0000",
      },
      {
        ...newGraphicElement("rect"),
        id: "b",
        name: "판 B",
        x: 150,
        y: 100,
        width: 100,
        height: 100,
        color: "#0000ff",
      },
    ],
  };
}
function area(polygons: ReturnType<typeof compoundGeometry>) {
  return polygons.reduce(
    (total, polygon) =>
      total +
      polygon.reduce((sum, ring, ringIndex) => {
        const area =
          Math.abs(
            ring.reduce((acc, [x, y], index) => {
              const next = ring[(index + 1) % ring.length];
              return acc + (next ? x * next[1] - next[0] * y : 0);
            }, 0),
          ) / 2;
        return sum + (ringIndex ? -area : area);
      }, 0),
    0,
  );
}

test("네 결합 연산은 면적·구멍·분리 영역을 계산하고 빈 결과와 잘못된 선택을 차단한다", () => {
  const doc = fixture();
  for (const [op, expected] of [
    ["union", 15000],
    ["subtract", 5000],
    ["intersect", 5000],
    ["exclude", 10000],
  ] as const) {
    const { doc: result } = combineGraphicElements(doc, ["b", "a"], op);
    const compound = result.elements[0]?.compound;
    if (!compound) throw Error("compound");
    expect(area(compoundGeometry(compound))).toBeCloseTo(expected);
  }
  const distant = patchElements(doc, ["b"], { x: 400 });
  const gap = combineGraphicElements(distant, ["a", "b"], "union").doc
    .elements[0]?.compound;
  if (!gap) throw Error("gap");
  expect(compoundGeometry(gap)).toHaveLength(2);
  expect(() =>
    combineGraphicElements(distant, ["a", "b"], "intersect"),
  ).toThrow("비어");
  const identical = patchElements(doc, ["b"], { x: 100 });
  for (const op of ["exclude", "subtract"] as const)
    expect(() => combineGraphicElements(identical, ["a", "b"], op)).toThrow(
      "비어",
    );
  const inner = patchElements(doc, ["b"], {
    x: 125,
    y: 125,
    width: 50,
    height: 50,
  });
  const hole = combineGraphicElements(inner, ["a", "b"], "subtract", "a").doc
    .elements[0]?.compound;
  if (!hole) throw Error("hole");
  expect(compoundGeometry(hole)[0]).toHaveLength(2);
  expect(area(compoundGeometry(hole))).toBe(7500);
  expect(() =>
    combineGraphicElements(inner, ["a", "b"], "subtract", "b"),
  ).toThrow("비어");
  for (const patch of [
    { locked: true },
    { hidden: true },
    { fieldId: "linked" },
  ])
    expect(
      booleanSelectionError(patchElements(doc, ["a"], patch), ["a", "b"]),
    ).not.toBe("");
  expect(
    booleanSelectionError(
      {
        ...doc,
        elements: [
          { ...required(doc.elements[0]), type: "text" },
          required(doc.elements[1]),
        ],
      },
      ["a", "b"],
    ),
  ).toContain("문자");
  expect(booleanSelectionError(doc, ["a", "missing"])).not.toBe("");
  expect(doc.elements).toHaveLength(2);
});

test("결합 해제는 ID·스타일·레이어 순서를 복원하며 이동·회전·비율 확대와 복제도 원본을 보존한다", () => {
  const doc = fixture();
  doc.elements.splice(1, 0, { ...newGraphicElement("text"), id: "between" });
  required(doc.elements[0]).radius = 20;
  required(doc.elements[0]).rotation = 30;
  const snapshot = structuredClone(doc);
  const result = combineGraphicElements(doc, ["a", "b"], "union");
  const released = releaseGraphicCompound(result.doc, result.id).doc;
  expect(released.elements.map((n) => n.id)).toEqual(["a", "between", "b"]);
  for (const original of doc.elements) {
    const restored = required(
      released.elements.find((n) => n.id === original.id),
    );
    for (const key of [
      "x",
      "y",
      "width",
      "height",
      "rotation",
      "radius",
    ] as const)
      expect(restored[key]).toBeCloseTo(original[key]);
    expect(restored.color).toBe(original.color);
  }
  const compound = required(
    result.doc.elements.find((n) => n.id === result.id),
  );
  const scaled = patchElements(result.doc, [result.id], {
    x: 400,
    y: 300,
    rotation: 90,
    width: compound.width * 2,
  });
  const releasedScaled = releaseGraphicCompound(scaled, result.id).doc;
  const a = required(releasedScaled.elements.find((n) => n.id === "a"));
  expect(a.width).toBe(200);
  expect(a.radius).toBe(40);
  expect(a.rotation).toBe(120);
  expect(
    shapePolygon(a)
      .flat(2)
      .every((p) => p.every(Number.isFinite)),
  ).toBe(true);
  const copy = duplicateGraphicElements(scaled, [result.id]);
  const duplicate = required(
    copy.doc.elements.find((n) => n.id === copy.ids[0]),
  );
  expect(duplicate.compound?.sources[0]?.node.id).not.toBe(
    compound.compound?.sources[0]?.node.id,
  );
  expect(
    releaseGraphicCompound(copy.doc, duplicate.id).doc.elements.some(
      (n) => n.id === result.id,
    ),
  ).toBe(true);
  expect(graphicElementCount(result.doc)).toBe(3);
  const hidden = patchElements(result.doc, [result.id], { hidden: true });
  expect(
    releaseGraphicCompound(hidden, result.id)
      .doc.elements.filter((n) => n.id !== "between")
      .every((n) => n.hidden),
  ).toBe(true);
  expect(doc).toEqual(snapshot);
});

test("원본 내부 편집은 다른 도형의 월드 위치를 유지하고 이번만 편집에서 결합 구조 위조를 거부한다", () => {
  const initial = combineGraphicElements(fixture(), ["a", "b"], "union");
  const original = required(initial.doc.elements[0]);
  const moved = editCompoundSource(original, "a", { x: -50, radius: 15 });
  const next = { ...initial.doc, elements: [moved] };
  const released = releaseGraphicCompound(next, moved.id).doc;
  expect(released.elements.find((n) => n.id === "b")?.x).toBeCloseTo(150);
  expect(released.elements.find((n) => n.id === "a")?.x).toBeCloseTo(50);
  const designer = required(people.find((p) => p.id === "designer")),
    producer = required(people.find((p) => p.id === "producer"));
  const entry = {
    id: "item",
    slotId: "primary",
    ref: { graphicId: "g", revision: 1 },
    headline: "방송 문구",
    image: "",
  };
  expect(() => adjustUsage(initial.doc, entry, next, designer)).toThrow("구조");
  const publicDesign = patchElements(initial.doc, [original.id], {
    exposed: ["width", "height"],
  });
  const adjusted = adjustUsage(
    publicDesign,
    entry,
    patchElements(resolveGraphic(publicDesign, {}), [original.id], {
      width: original.width * 2,
    }),
    designer,
  );
  expect(adjusted.adjustments?.[original.id]?.height).toBe(original.height * 2);
  expect(resetUsage(publicDesign, adjusted, designer)).toMatchObject({
    headline: entry.headline,
    adjustments: {},
  });
  expect(() =>
    validateUsage(initial.doc, {
      ...entry,
      adjustments: { [original.id]: { width: 999 } },
    }),
  ).toThrow("비율");
  const exposed = patchElements(initial.doc, [original.id], {
    exposed: ["width"],
  });
  expect(propertyAllowed(producer, exposed, original.id, "width")).toBe(false);
  const resized = resizeGraphicElement(original, { x: 600, y: 700 }, false);
  expect(resized.width / resized.height).toBeCloseTo(
    original.width / original.height,
  );
});

test("그룹 일부 재묶기와 잠긴 멤버의 해제를 방어하고 그룹 안 결합/해제는 멤버십을 지킨다", () => {
  const doc = fixture();
  doc.elements.push({ ...newGraphicElement("rect"), id: "c" });
  const grouped = groupGraphicElements(doc, ["a", "b"]);
  expect(groupGraphicElements(grouped, ["a", "c"])).toBe(grouped);
  expect(booleanSelectionError(grouped, ["a", "c"])).toContain("같은 그룹");
  const locked = patchElements(grouped, ["b"], { locked: true });
  expect(ungroupGraphicElements(locked, ["a"])).toBe(locked);
  const combined = combineGraphicElements(grouped, ["a", "b"], "union");
  const released = releaseGraphicCompound(combined.doc, combined.id);
  expect(
    released.doc.elements.filter((n) => n.groupId === grouped.groups[0]?.id),
  ).toHaveLength(2);
  const ungrouped = ungroupGraphicElements(combined.doc, [combined.id]);
  expect(
    releaseGraphicCompound(ungrouped, combined.id).doc.elements.every(
      (n) => !n.groupId,
    ),
  ).toBe(true);
});

test("결합 모달은 취소·바깥 클릭·Escape 시 원본을 유지하고 적용·해제는 한 번에 되돌린다", async ({
  page,
}, info) => {
  await editor(page);
  await shapes(page);
  const before = await page.locator(".ga-board > svg").innerHTML();
  for (const close of ["취소", "Escape", "outside"]) {
    await button(page, "도형 결합").click();
    await dialog(page)
      .getByRole("combobox", { name: "결합 방식" })
      .selectOption("intersect");
    await expect(path(page)).toHaveCount(0);
    if (close === "취소") await button(dialog(page), "취소").click();
    else if (close === "Escape") await page.keyboard.press("Escape");
    else await page.mouse.click(4, 4);
    await expect(dialog(page)).toHaveCount(0);
    expect(await page.locator(".ga-board > svg").innerHTML()).toBe(before);
  }
  await button(page, "도형 결합").click();
  await page.screenshot({ path: info.outputPath("boolean-1440.png") });
  await button(dialog(page), "결합 적용").click();
  await expect(path(page)).toHaveAttribute("data-compound-operation", "union");
  await expect(layer(page, "판 A")).toHaveCount(0);
  await button(page, "되돌리기").click();
  await expect(layer(page, "판 A")).toBeVisible();
  await button(page, "다시 실행").click();
  await expect(path(page)).toHaveCount(1);
  await layer(page, "결합 도형 1").click();
  await number(page, "너비", 1200);
  await expect(
    page.getByRole("spinbutton", { name: "높이", exact: true }),
  ).toHaveValue("600");
  await button(page, "도형 결합 해제").click();
  await expect(layer(page, "판 A")).toBeVisible();
  await expect(path(page)).toHaveCount(0);
  await button(page, "되돌리기").click();
  await expect(path(page)).toHaveCount(1);
});

test("합치기·빼기·교차·겹침 제외의 실제 픽셀, 원본 편집/비교와 저장·게시본·목록을 확인한다", async ({
  page,
}) => {
  await editor(page);
  await shapes(page);
  await button(page, "도형 결합").click();
  await button(dialog(page), "결합 적용").click();
  for (const [operation, occupied] of [
    ["union", [true, true, true]],
    ["subtract", [true, false, false]],
    ["intersect", [false, true, false]],
    ["exclude", [true, false, true]],
  ] as [BooleanOperation, boolean[]][]) {
    await layer(page, "결합 도형 1").click();
    await button(page, "도형 결합 편집").click();
    await dialog(page)
      .getByRole("combobox", { name: "결합 방식" })
      .selectOption(operation);
    await button(dialog(page), "결합 적용").click();
    const png = PNG.sync.read(
      await page.locator(".ga-board > svg").screenshot(),
    );
    for (const [i, x] of [150, 450, 650].entries()) {
      const offset =
        (Math.floor((png.height * 150) / 1080) * png.width +
          Math.floor((png.width * x) / 1920)) *
        4;
      const isGreen =
        (png.data[offset] ?? 255) < 60 &&
        (png.data[offset + 1] ?? 0) > 70 &&
        (png.data[offset + 1] ?? 255) < 140;
      expect(isGreen, `${operation}:${x}`).toBe(occupied[i]);
    }
  }
  await button(page, "도형 결합 편집").click();
  await dialog(page)
    .getByRole("combobox", { name: "결합 방식" })
    .selectOption("union");
  await dialog(page).getByText("원본 도형 편집 · 2개", { exact: true }).click();
  await number(dialog(page), "원본 모서리", 50);
  await button(dialog(page), "원본 비교").click();
  await expect(dialog(page).locator("[data-compound-operation]")).toHaveCount(
    0,
  );
  await button(dialog(page), "결합 적용").click();
  await button(page, "목업 저장").click();
  await button(page, "게시").click();
  await button(page, "게시본 만들기").click();
  const preview = page.getByRole("combobox", { name: "미리볼 그래픽 게시본" });
  const revision = await preview.locator("option").last().getAttribute("value");
  await preview.selectOption(required(revision));
  await layer(page, "결합 도형 1").click();
  await expect(button(page, "도형 결합 편집")).toBeDisabled();
  await expect(path(page)).toHaveAttribute("data-compound-operation", "union");
  await page
    .getByRole("link", { name: "그래픽 원본 목록으로 돌아가기" })
    .click();
  const card = page.locator(".resource-card-wrapper").filter({
    has: page.locator('a[href="/graphics/graphics-0/edit/"]'),
  });
  await expect(card).toHaveCount(1);
  await card.locator(".resource-card").click();
  await expect
    .poll(() => new URL(page.url()).searchParams.get("item"))
    .toBe("graphics-0");
  const detail = page.getByRole("complementary", { name: "상세 패널" });
  // The library initially previews the program's default theme. Inspect the
  // saved original explicitly, rather than expecting it in the theme thumbnail.
  await detail
    .getByRole("combobox", { name: "미리볼 디자인 테마", exact: true })
    .selectOption({ label: "원본 미리보기" });
  await expect(
    detail.locator(".graphic-artwork [data-compound-operation]"),
  ).toHaveAttribute("data-compound-operation", "union");
});

test("빈 교차와 혼합 선택 경고는 아래에 떠서 작업대를 밀지 않고 키보드 그룹과 내부 선택을 보존한다", async ({
  page,
}) => {
  await editor(page);
  await shapes(page, 900);
  const bounds = await page.locator(".ga-layout").boundingBox();
  await layer(page, "이름").click({ modifiers: ["Control"] });
  await button(page, "도형 결합").click();
  await expect(page.locator(".ga-notice")).toContainText("문자·이미지");
  expect((await page.locator(".ga-layout").boundingBox())?.y).toBe(bounds?.y);
  await layer(page, "이름").click({ modifiers: ["Control"] });
  await button(page, "도형 결합").click();
  const apply = button(dialog(page), "결합 적용");
  const applyY = (await apply.boundingBox())?.y;
  await dialog(page)
    .getByRole("combobox", { name: "결합 방식" })
    .selectOption("intersect");
  await expect(apply).toBeDisabled();
  await expect(dialog(page).getByRole("status")).toContainText("비어");
  expect((await apply.boundingBox())?.y).toBe(applyY);
  await page.keyboard.press("Escape");
  await layer(page, "판 A").click();
  await layer(page, "판 B").click({ modifiers: ["Control"] });
  await page.keyboard.press("Control+g");
  await page
    .getByRole("textbox", { name: "그룹 이름", exact: true })
    .fill("자막판");
  await button(page, "자막판 접기").click();
  await expect(layer(page, "판 A")).toHaveCount(0);
  await button(page, "그룹 선택: 자막판").click();
  await button(page, "자막판 펼치기").click();
  await layer(page, "판 A").click({ modifiers: ["Alt"] });
  await expect(layer(page, "판 B")).toHaveAttribute("aria-pressed", "false");
  await button(page, "그룹 선택: 자막판").click();
  await page.keyboard.press("Control+Shift+g");
  await expect(button(page, "그룹 선택: 자막판")).toHaveCount(0);
  await button(page, "되돌리기").click();
  await expect(button(page, "그룹 선택: 자막판")).toBeVisible();
  await button(page, "판 B 잠그기").click();
  await layer(page, "판 A").click({ modifiers: ["Alt"] });
  await button(page, "그룹 해제").click();
  await expect(page.locator(".ga-notice")).toContainText("잠긴 구성원");
  await expect(button(page, "그룹 선택: 자막판")).toBeVisible();
});

test("여섯 화면 폭·큰 글자에서 결합 모달과 원본 편집·적용·취소에 접근할 수 있다", async ({
  page,
}, info) => {
  await editor(page);
  await shapes(page);
  for (const width of [1920, 1440, 1280, 960, 820, 390]) {
    await page.setViewportSize({ width, height: 950 });
    await button(page, "도형 결합").click();
    await dialog(page)
      .getByText("원본 도형 편집 · 2개", { exact: true })
      .click();
    await number(dialog(page), "원본 모서리", 20);
    const apply = button(dialog(page), "결합 적용");
    await apply.scrollIntoViewIfNeeded();
    const box = await apply.boundingBox();
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    if (width === 390) {
      const compareBox = required(
        await button(dialog(page), "원본 비교").boundingBox(),
      );
      const controlsBox = required(
        await dialog(page).locator(".ga-boolean-controls").boundingBox(),
      );
      expect(compareBox.y + compareBox.height).toBeLessThanOrEqual(
        controlsBox.y,
      );
      await page.screenshot({ path: info.outputPath("boolean-390.png") });
    }
    await button(dialog(page), "취소").click();
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() =>
    document.documentElement.style.setProperty("--ui-font-scale", "1.45"),
  );
  await button(page, "도형 결합").click();
  await button(dialog(page), "결합 적용").scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("boolean-large-text.png") });
  await page.keyboard.press("Escape");
});

test("회전 도형 결합의 계산된 소수 좌표는 폼 포커스만으로 바뀌지 않는다", async ({
  page,
}) => {
  await editor(page);
  await shapes(page);
  await layer(page, "판 A").click();
  await number(page, "회전", 27);
  await layer(page, "판 B").click({ modifiers: ["Control"] });
  await button(page, "도형 결합").click();
  await button(dialog(page), "결합 적용").click();
  const before = await page.locator(".ga-board > svg").innerHTML();
  for (const name of ["X", "Y", "너비", "높이"]) {
    const input = page.getByRole("spinbutton", { name, exact: true });
    expect(
      (await input.inputValue()).split(".")[1]?.length ?? 0,
    ).toBeLessThanOrEqual(4);
    await input.focus();
    await input.blur();
  }
  expect(await page.locator(".ga-board > svg").innerHTML()).toBe(before);
  await button(page, "되돌리기").click();
  await expect(path(page)).toHaveCount(0);
});
