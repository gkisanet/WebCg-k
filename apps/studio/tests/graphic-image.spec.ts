import { expect, type Locator, type Page, test } from "@playwright/test";
import { PNG } from "pngjs";
import {
  createGraphicDocument,
  type GraphicAdjustments,
  patchElements,
} from "../src/features/graphic-editor/graphic-document";
import {
  moveCrop,
  neutralImageAdjust,
  ratioCrop,
  resizeCrop,
  validImageAdjust,
  validImageCrop,
} from "../src/features/graphic-editor/graphic-image";
import {
  adjustUsage,
  propertyAllowed,
  resetUsage,
  resolveGraphic,
  validateUsage,
} from "../src/features/graphic-editor/graphic-usage";
import { people } from "../src/model";

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const layer = (page: Page, name: string) =>
  button(page, `레이어 선택: ${name}`);
const dialog = (page: Page, name: string) =>
  page.getByRole("dialog", { name, exact: true });
const imageNode = (page: Page) =>
  page.locator('.ga-board > svg [data-element-id="photo"]');
const cropView = (page: Page) =>
  imageNode(page).locator("[data-image-crop-view]");
const normalizedCrop = (view: Locator) =>
  view.evaluate((node) => {
    const crop = (node as SVGSVGElement).viewBox.baseVal;
    const image = node.querySelector("image");
    if (!image) throw Error("cropped image missing");
    const width = image.width.baseVal.value;
    const height = image.height.baseVal.value;
    return {
      x: crop.x / width,
      y: crop.y / height,
      width: crop.width / width,
      height: crop.height / height,
    };
  });
async function number(scope: Page | Locator, name: string, value: number) {
  const input = scope.getByRole("spinbutton", { name, exact: true });
  await input.fill(String(value));
  await input.press("Enter");
}
async function person(page: Page, name: string) {
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}
async function editor(page: Page) {
  await page.goto("/dashboard/");
  await person(page, "이지안");
  await page.goto("/graphics/graphics-0/edit/");
  await layer(page, "인물 사진").click();
}
function fixtureImage() {
  const png = new PNG({ width: 600, height: 400 });
  for (let y = 0; y < png.height; y++)
    for (let x = 0; x < png.width; x++) {
      const i = (y * png.width + x) * 4;
      png.data[i] = x < 300 ? 240 : 20;
      png.data[i + 1] = 60;
      png.data[i + 2] = x < 300 ? 20 : 240;
      png.data[i + 3] = 255;
    }
  return PNG.sync.write(png);
}
async function upload(page: Page) {
  await button(page, "이미지 바꾸기").click();
  const modal = dialog(page, "이미지 선택");
  await modal.locator('input[type="file"]').setInputFiles({
    name: "crop-fixture.png",
    mimeType: "image/png",
    buffer: fixtureImage(),
  });
  await expect(modal.locator("figcaption")).toHaveText("crop-fixture.png");
  await button(modal, "이미지 적용").click();
}
async function sample(page: Page) {
  const png = PNG.sync.read(await page.locator(".ga-board > svg").screenshot());
  const i =
    (Math.floor((png.height * 500) / 1080) * png.width +
      Math.floor((png.width * 1400) / 1920)) *
    4;
  return Array.from(png.data.subarray(i, i + 3));
}

test("원본 좌표 크롭은 경계·고정 비율·반대 모서리를 지키고 잘못된 보정을 거부한다", () => {
  expect(moveCrop({ x: 0.2, y: 0.1, width: 0.5, height: 0.6 }, 2, -2)).toEqual({
    x: 0.5,
    y: 0,
    width: 0.5,
    height: 0.6,
  });
  const base = { x: 0.2, y: 0.3, width: 0.5, height: 0.4 };
  const next = resizeCrop(base, "nw", 0.1, 0.1);
  expect(next.x + next.width).toBeCloseTo(0.7);
  expect(next.y + next.height).toBeCloseTo(0.7);
  for (const corner of ["nw", "ne", "sw", "se"] as const)
    for (const ratio of [0.3, 0.8, 1, 3]) {
      const crop = ratioCrop({ width: 1, height: 1 }, ratio);
      for (const delta of [-100, -0.1, 0, 0.1, 100]) {
        const value = resizeCrop(crop, corner, delta, -delta, ratio);
        expect(validImageCrop(value)).toBe(true);
        expect(value.width / value.height).toBeCloseTo(ratio);
      }
    }
  expect(validImageCrop(null)).toBe(true);
  expect(validImageAdjust(null)).toBe(true);
  for (const crop of [
    { ...base, width: 0 },
    { ...base, x: NaN },
    { ...base, x: -0.1 },
    { ...base, width: 0.9 },
    { ...base, height: Infinity },
    { ...base, url: "remote" },
  ])
    expect(validImageCrop(crop)).toBe(false);
  for (const value of [
    { brightness: 0 },
    { ...neutralImageAdjust(), saturation: -101 },
    { ...neutralImageAdjust(), contrast: NaN },
  ])
    expect(validImageAdjust(value)).toBe(false);
});

test("이번만 크롭·색 보정의 공개 권한, 원본/사진/다른 항목 보존과 초기화", () => {
  const base = createGraphicDocument();
  const designer = people.find((p) => p.id === "designer"),
    producer = people.find((p) => p.id === "producer");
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
  const imageCrop = { x: 0.25, y: 0.2, width: 0.5, height: 0.6 },
    imageAdjust = { brightness: 20, contrast: -10, saturation: -100 };
  const next = patchElements(resolveGraphic(base, inputs), ["photo"], {
    imageCrop,
    imageAdjust,
  });
  const publicDesign = patchElements(base, ["photo"], {
    exposed: ["imageCrop", "imageAdjust"],
  });
  const result = adjustUsage(
    publicDesign,
    entry,
    patchElements(resolveGraphic(publicDesign, inputs), ["photo"], {
      imageCrop,
      imageAdjust,
    }),
    designer,
  );
  expect(result.adjustments?.photo).toEqual({ imageCrop, imageAdjust });
  expect(
    base.elements.find((n) => n.id === "photo")?.imageCrop,
  ).toBeUndefined();
  expect(entry).not.toHaveProperty("adjustments");
  expect(() => adjustUsage(base, entry, next, producer)).toThrow("권한");
  const exposed = patchElements(base, ["photo"], { exposed: ["imageCrop"] });
  expect(propertyAllowed(producer, exposed, "photo", "imageAdjust")).toBe(
    false,
  );
  const permitted = adjustUsage(
    exposed,
    entry,
    patchElements(resolveGraphic(exposed, inputs), ["photo"], { imageCrop }),
    producer,
  );
  expect(resetUsage(exposed, permitted, producer).adjustments).toEqual({});
  expect(resetUsage(publicDesign, result, designer)).toMatchObject({
    headline: entry.headline,
    image: entry.image,
    adjustments: {},
  });
  const invalid: GraphicAdjustments[] = [
    { name: { imageCrop } },
    { photo: { imageCrop: { ...imageCrop, x: 2 } } },
    { photo: { imageAdjust: { ...imageAdjust, saturation: 200 } } },
  ];
  for (const adjustments of invalid)
    expect(() => validateUsage(base, { ...entry, adjustments })).toThrow();
  const replacement = resolveGraphic(
    base,
    {
      ...inputs,
      image: {
        name: "교체",
        source: base.elements.find((n) => n.id === "photo")?.source ?? "",
      },
    },
    result.adjustments,
  );
  expect(replacement.elements.find((n) => n.id === "photo")?.imageCrop).toEqual(
    imageCrop,
  );
});

test("크롭 숫자·방향키는 원본 픽셀 기준이고 미리보기/취소/적용/undo는 사진과 배치를 보존한다", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await editor(page);
  await upload(page);
  await button(page, "목업 저장").click();
  const source = await imageNode(page).locator("image").getAttribute("href");
  const transform = await imageNode(page).getAttribute("transform");
  await button(page, "크롭").click();
  const modal = dialog(page, "이미지 크롭");
  await number(modal, "크롭 너비", 300);
  await number(modal, "크롭 높이", 200);
  await number(modal, "크롭 X", 100);
  await number(modal, "크롭 Y", 50);
  await button(modal, "크롭 영역 이동").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(
    modal.getByRole("spinbutton", { name: "크롭 X", exact: true }),
  ).toHaveValue("101");
  await expect(
    modal.getByRole("spinbutton", { name: "크롭 Y", exact: true }),
  ).toHaveValue("60");
  await expect(cropView(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(button(page, "크롭")).toBeFocused();
  await expect(button(page, "목업 저장")).toBeDisabled();
  await button(page, "크롭").click();
  await number(modal, "크롭 너비", 300);
  await number(modal, "크롭 X", 300);
  await button(modal, "크롭 적용").click();
  await expect(cropView(page)).toHaveAttribute("viewBox", "300 0 300 400");
  const pixel = await sample(page);
  expect(pixel[2]).toBeGreaterThan(220);
  expect(pixel[0]).toBeLessThan(40);
  await expect(imageNode(page).locator("image")).toHaveAttribute(
    "href",
    source ?? "",
  );
  await expect(imageNode(page)).toHaveAttribute("transform", transform ?? "");
  await button(page, "되돌리기").click();
  await expect(cropView(page)).toHaveCount(0);
  await expect(button(page, "목업 저장")).toBeDisabled();
  await button(page, "다시 실행").click();
  await expect(cropView(page)).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("직접 드래그는 경계를 넘지 않고 회전된 요소에도 같은 크롭을 적용하며 숫자 오류를 막는다", async ({
  page,
}, info) => {
  await editor(page);
  await upload(page);
  await number(page, "회전", 30);
  await button(page, "크롭").click();
  const modal = dialog(page, "이미지 크롭");
  await modal
    .getByRole("combobox", { name: "크롭 비율" })
    .selectOption("square");
  const beforeWidth = await modal
    .getByRole("spinbutton", { name: "크롭 너비" })
    .inputValue();
  await button(modal, "크롭 오른쪽 아래 모서리").focus();
  await page.keyboard.press("Shift+ArrowLeft");
  expect(
    Number(
      await modal.getByRole("spinbutton", { name: "크롭 너비" }).inputValue(),
    ),
  ).toBe(Number(beforeWidth) - 10);
  expect(
    await modal.getByRole("spinbutton", { name: "크롭 높이" }).inputValue(),
  ).toBe(
    await modal.getByRole("spinbutton", { name: "크롭 너비" }).inputValue(),
  );
  const stage = await modal.locator(".gi-crop-stage").boundingBox();
  const move = await button(modal, "크롭 영역 이동").boundingBox();
  if (!stage || !move) throw Error("geometry");
  await page.mouse.move(move.x + move.width / 2, move.y + move.height / 2);
  await page.mouse.down();
  await page.mouse.move(stage.x + stage.width + 100, stage.y - 100, {
    steps: 5,
  });
  await page.mouse.up();
  await expect(
    modal.getByRole("spinbutton", { name: "크롭 Y", exact: true }),
  ).toHaveValue("0");
  await number(modal, "크롭 너비", 9999);
  await expect(modal.getByRole("alert")).toBeVisible();
  await page.screenshot({ path: info.outputPath("crop-1440.png") });
  await button(modal, "크롭 영역 이동").press("Enter");
  await expect(modal).toHaveCount(0);
  await expect(imageNode(page)).toHaveAttribute("transform", /rotate\(30 /);
  await button(page, "크롭").click();
  await button(modal, "크롭 초기화").click();
  await page.mouse.click(4, 4);
  await expect(modal).toHaveCount(0);
  await expect(cropView(page)).toHaveCount(1);
});

test("색 보정은 실제 픽셀을 바꾸고 비교/초기화는 크롭을 유지, 사진 교체와 게시본/목록에 반영된다", async ({
  page,
}, info) => {
  await editor(page);
  await upload(page);
  await button(page, "크롭").click();
  await number(dialog(page, "이미지 크롭"), "크롭 너비", 300);
  await button(page, "크롭 적용").click();
  await button(page, "색 보정").click();
  const modal = dialog(page, "이미지 색 보정");
  await number(modal, "이미지 채도", -100);
  await number(modal, "이미지 밝기", 20);
  await expect(imageNode(page).locator("feColorMatrix")).toHaveCount(0);
  await button(modal, "색 보정 전 보기").click();
  await expect(modal.locator("feColorMatrix")).toHaveCount(0);
  await expect(
    modal.getByRole("spinbutton", { name: "이미지 채도" }),
  ).toHaveValue("-100");
  await button(modal, "색 보정 전 보기").click();
  await page.screenshot({ path: info.outputPath("color-1440.png") });
  await button(modal, "색 보정 적용").click();
  const pixel = await sample(page);
  expect(Math.abs((pixel[0] ?? 0) - (pixel[1] ?? 0))).toBeLessThan(3);
  expect(Math.abs((pixel[1] ?? 0) - (pixel[2] ?? 0))).toBeLessThan(3);
  await button(page, "색 보정").click();
  await button(modal, "색 보정 초기화").click();
  await button(modal, "색 보정 적용").click();
  await expect(imageNode(page).locator("feColorMatrix")).toHaveCount(0);
  await expect(cropView(page)).toHaveCount(1);
  await button(page, "되돌리기").click();
  await expect(imageNode(page).locator("feColorMatrix")).toHaveCount(1);
  const beforeReplacement = {
    crop: await normalizedCrop(cropView(page)),
    matrix: await imageNode(page)
      .locator("feColorMatrix")
      .getAttribute("values"),
    source: await imageNode(page).locator("image").getAttribute("href"),
  };
  await button(page, "이미지 바꾸기").click();
  const picker = dialog(page, "이미지 선택");
  await expect(
    picker.getByRole("button", { name: /풍경 일러스트 예시/ }),
  ).toBeVisible();
  await picker.getByRole("button", { name: /풍경 일러스트 예시/ }).click();
  await button(picker, "이미지 적용").click();
  await expect(cropView(page)).toHaveCount(1);
  await expect(imageNode(page).locator("feColorMatrix")).toHaveCount(1);
  await expect(imageNode(page).locator("image")).not.toHaveAttribute(
    "href",
    beforeReplacement.source ?? "",
  );
  await expect(imageNode(page).locator("feColorMatrix")).toHaveAttribute(
    "values",
    beforeReplacement.matrix ?? "",
  );
  await expect
    .poll(() => normalizedCrop(cropView(page)))
    .toEqual(beforeReplacement.crop);
  const replacementSource = await imageNode(page)
    .locator("image")
    .getAttribute("href");
  if (!replacementSource) throw Error("replacement image source missing");
  const expectSavedPhoto = async (photo: Locator) => {
    await expect(photo.locator("image")).toHaveAttribute(
      "href",
      replacementSource,
    );
    await expect(photo.locator("feColorMatrix")).toHaveAttribute("values", "0");
    await expect(
      photo.locator("filter > feComponentTransfer:first-child > feFuncR"),
    ).toHaveAttribute("slope", "1.2");
    await expect
      .poll(() => normalizedCrop(photo.locator("[data-image-crop-view]")))
      .toEqual(beforeReplacement.crop);
  };
  await button(page, "목업 저장").click();
  await button(page, "게시").click();
  await button(page, "게시본 만들기").click();
  const preview = page.getByRole("combobox", { name: "미리볼 그래픽 게시본" });
  const revision = await preview.locator("option").last().getAttribute("value");
  if (!revision) throw Error("revision");
  await preview.selectOption(revision);
  await layer(page, "풍경 일러스트 예시").click();
  await expect(button(page, "크롭")).toBeDisabled();
  await expect(button(page, "색 보정")).toBeDisabled();
  await expectSavedPhoto(imageNode(page));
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
  // The card previews the default theme; explicitly inspect the saved original.
  await detail
    .getByRole("combobox", { name: "미리볼 디자인 테마", exact: true })
    .selectOption({ label: "원본 미리보기" });
  await expect(
    detail.locator(".graphic-artwork [data-image-crop-view]"),
  ).toHaveCount(1);
  await expect(detail.locator(".graphic-artwork feColorMatrix")).toHaveCount(1);
  await expectSavedPhoto(
    detail.locator('.graphic-artwork [data-element-id="photo"]'),
  );
  await card
    .getByRole("link", { name: "그래픽 에디터 열기", exact: true })
    .click();
  await expect(page).toHaveURL(/\/graphics\/graphics-0\/edit\/?$/);
  await expect(preview).toHaveValue("draft");
  await expectSavedPhoto(imageNode(page));
  await expect(button(page, "목업 저장")).toBeDisabled();
});

test("미공개 사진 크롭과 색 보정은 디자이너와 내용 담당자 모두 제한한다", async ({
  page,
}) => {
  await page.goto("/dashboard/");
  for (const name of ["이지안", "김하늘"]) {
    await person(page, name);
    await page.goto("/cuesheets/cuesheets-1/");
    await page.locator(".cue-work-entry [data-cue-select]").first().click();
    await button(page, "이번만 편집").click();
    await layer(page, "인물 사진").click();
    await expect(button(page, "크롭")).toBeDisabled();
    await expect(button(page, "색 보정")).toBeDisabled();
    await expect(
      page.getByRole("combobox", { name: "이미지 맞춤", exact: true }),
    ).toBeEnabled();
    await page.keyboard.press("Escape");
  }
});

test("좁은 폭·큰 글자에서도 이미지 도구는 선택별로 표시되고 적용·취소에 접근할 수 있다", async ({
  page,
}, info) => {
  await editor(page);
  await layer(page, "이름").click();
  await expect(button(page, "크롭")).toHaveCount(0);
  await expect(button(page, "색 보정")).toHaveCount(0);
  await layer(page, "인물 사진").click();
  for (const width of [1920, 1440, 1280, 960, 820, 390]) {
    await page.setViewportSize({ width, height: 844 });
    if (width <= 1000)
      await page
        .getByRole("navigation", { name: "편집 패널" })
        .getByRole("button", { name: "속성", exact: true })
        .click();
    for (const mode of ["크롭", "색 보정"]) {
      await button(page, mode).click();
      const modal = dialog(page, `이미지 ${mode}`);
      await expect(modal.locator(".gi-controls")).toBeVisible();
      const box = await modal.boundingBox();
      expect(box?.x).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
      await expect(button(modal, `${mode} 적용`)).toBeInViewport();
      await expect(button(modal, "취소")).toBeInViewport();
      if (width === 390)
        await page.screenshot({ path: info.outputPath(`${mode}-390.png`) });
      await button(modal, "취소").click();
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() =>
    document.documentElement.style.setProperty("--ui-font-scale", "1.45"),
  );
  await button(page, "크롭").click();
  await expect(button(page, "크롭 적용")).toBeInViewport();
  await page.screenshot({ path: info.outputPath("crop-large-text.png") });
});

test("이미지 로딩 실패와 재시도·준비 전 적용 차단, 빈 시험 사진을 처리한다", async ({
  page,
}) => {
  let recover = false;
  await page.route("**/image-examples/media-hd.png", async (route) => {
    if (!recover) return route.abort();
    await new Promise((resolve) => setTimeout(resolve, 600));
    await route.fulfill({ contentType: "image/png", body: fixtureImage() });
  });
  await editor(page);
  await button(page, "이미지 바꾸기").click();
  const picker = dialog(page, "이미지 선택");
  await picker.getByRole("button", { name: /^HD 방송 배경/ }).click();
  await button(picker, "이미지 적용").click();
  await button(page, "크롭").click();
  const modal = dialog(page, "이미지 크롭");
  await expect(modal.getByRole("alert")).toContainText(
    "이미지를 열 수 없습니다",
  );
  await expect(button(modal, "크롭 적용")).toBeDisabled();
  recover = true;
  await button(modal, "이미지 다시 불러오기").click();
  await expect(modal.getByRole("status")).toContainText("불러오는 중");
  await expect(button(modal, "크롭 적용")).toBeDisabled();
  await expect(modal.locator(".gi-controls")).toBeVisible();
  await expect(button(modal, "크롭 적용")).toBeEnabled();
  await button(modal, "취소").click();
  const originalSource = await imageNode(page)
    .locator("image")
    .getAttribute("href");
  expect(originalSource).toBeTruthy();
  await button(
    page.getByRole("navigation", { name: "오른쪽 패널" }),
    "시험 입력",
  ).click();
  await button(page, "사진 비우기").click();
  await expect(imageNode(page).locator("[data-image-status]")).toHaveAttribute(
    "data-image-status",
    "empty",
  );
  await expect(imageNode(page).locator("image")).not.toHaveAttribute("href");
  await button(
    page.getByRole("navigation", { name: "오른쪽 패널" }),
    "속성",
  ).click();
  // Trial inputs never replace the image being edited in the source document.
  await expect(imageNode(page).locator("image")).toHaveAttribute(
    "href",
    originalSource ?? "",
  );
  await expect(button(page, "크롭")).toBeEnabled();
  await expect(button(page, "색 보정")).toBeEnabled();
  await button(
    page.getByRole("navigation", { name: "오른쪽 패널" }),
    "시험 입력",
  ).click();
  await expect(imageNode(page).locator("[data-image-status]")).toHaveAttribute(
    "data-image-status",
    "empty",
  );
  await button(page, "시험 입력 초기화").click();
  await expect(imageNode(page).locator("image")).toHaveAttribute(
    "href",
    originalSource ?? "",
  );
});
