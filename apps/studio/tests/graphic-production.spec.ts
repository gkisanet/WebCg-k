import { expect, type Locator, type Page, test } from "@playwright/test";
import { PNG } from "pngjs";

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const ready = (page: Page) =>
  expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "true",
  );
async function editor(page: Page, empty = false) {
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
  await ready(page);
  if (empty) {
    await button(page, "시작 구성").click();
    const d = page.getByRole("dialog", { name: "시작 구성 선택", exact: true });
    await d.getByRole("button", { name: /빈 화면/ }).click();
    await d.getByRole("button", { name: /구성 적용/ }).click();
  }
}
async function number(page: Page, name: string, value: number) {
  const input = page.getByRole("spinbutton", { name, exact: true });
  await input.fill(String(value));
  await input.press("Enter");
}
async function addText(page: Page, text: string, size: number) {
  await button(page, "텍스트").click();
  await page.getByRole("textbox", { name: "문구", exact: true }).fill(text);
  await number(page, "글자 크기", size);
  return page
    .getByRole("textbox", { name: "요소 이름", exact: true })
    .inputValue();
}
async function bind(page: Page, name: string) {
  await button(page, "큐시트 입력 관리").click();
  await page
    .getByRole("menuitem", { name: "새 입력 만들기", exact: true })
    .click();
  const d = page.getByRole("dialog", { name: "큐시트 입력 만들기" });
  await d.getByLabel("입력 이름", { exact: true }).fill(name);
  await button(d, "입력 연결").click();
}
async function tab(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "오른쪽 패널" })
    .getByRole("button", { name, exact: true })
    .click();
}
async function reopen(page: Page) {
  await button(page, "목업 저장").click();
  await page.getByRole("link", { name: /그래픽 원본.*돌아가기/ }).click();
  await page.goBack();
  await ready(page);
}

test("참고 화면과 그리드를 저장·복원하며 평균색 추출은 출력 요소를 늘리지 않는다", async ({
  page,
}, info) => {
  await editor(page, true);
  await button(page, "사각형").click();
  const count = await page.locator(".ga-board > svg [data-element-id]").count();
  await button(page, "그리드 선택").click();
  const g = page.getByRole("dialog", { name: "그리드 선택", exact: true });
  await g.locator(".ga-template-options > button").nth(1).click();
  await button(g, "그리드 적용").click();
  await button(page, "참고 이미지").click();
  const d = page.getByRole("dialog", { name: "이미지 선택", exact: true });
  const png = new PNG({ width: 8, height: 8 });
  for (let i = 0; i < png.data.length; i += 4)
    png.data.set([254, 252, 255, 255], i);
  await d.locator("input[type=file]").setInputFiles({
    name: "reference-white.png",
    mimeType: "image/png",
    buffer: PNG.sync.write(png),
  });
  await button(d, "이미지 적용").click();
  const image = page.getByAltText("제작 참고: reference-white.png");
  await expect(image).toBeVisible();
  await page.getByRole("slider", { name: "참고 이미지 투명도" }).focus();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await expect(
    page.getByRole("slider", { name: "참고 이미지 투명도" }),
  ).toHaveValue("99");
  await button(page, "참고 이미지 색상 추출").click();
  await image.click({ position: { x: 20, y: 20 } });
  await expect(page.getByLabel("채우기 색", { exact: true })).toHaveValue(
    "#fefcff",
  );
  expect(await page.locator(".ga-board > svg [data-element-id]").count()).toBe(
    count,
  );
  await page.screenshot({ path: info.outputPath("reference-comparison.png") });
  await reopen(page);
  await expect(button(page, "그리드 변경")).toBeVisible();
  await expect(
    page.getByRole("slider", { name: "참고 이미지 투명도" }),
  ).toHaveValue("99");
  await expect(image).toBeVisible();
  await button(page, "문서 선택").click();
  await page.keyboard.down("Backslash");
  await expect(button(page, "원본만 보기")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.keyboard.up("Backslash");
  await expect(button(page, "원본만 보기")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await page.getByRole("textbox", { name: "그래픽 이름", exact: true }).focus();
  await page.keyboard.press("Backslash");
  await expect(button(page, "원본만 보기")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await button(page, "이미지").click();
  const picture = page.getByRole("dialog", {
    name: "이미지 선택",
    exact: true,
  });
  await picture.locator("input[type=file]").setInputFiles({
    name: "output-photo.png",
    mimeType: "image/png",
    buffer: PNG.sync.write(png),
  });
  await button(picture, "이미지 적용").click();
  await expect(page.locator(".ga-board > svg [data-element-id]")).toHaveCount(
    count + 1,
  );
  await expect(image).toBeVisible();
});

test("스타일 복사는 문구·위치를 보존하고 고정 픽셀 페이드는 상자 크기 변경을 따른다", async ({
  page,
}, info) => {
  await editor(page, true);
  await addText(page, "첫 번째 문구", 88);
  await page.getByLabel("글자 색", { exact: true }).fill("#086fd8");
  await button(page, "스타일 복사").click();
  await addText(page, "두 번째 문구", 44);
  const x = await page
      .getByRole("spinbutton", { name: "X", exact: true })
      .inputValue(),
    y = await page
      .getByRole("spinbutton", { name: "Y", exact: true })
      .inputValue();
  await button(page, "스타일 붙여넣기").click();
  await expect(
    page.getByRole("spinbutton", { name: "글자 크기", exact: true }),
  ).toHaveValue("88");
  await expect(
    page.getByRole("textbox", { name: "문구", exact: true }),
  ).toHaveValue("두 번째 문구");
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toHaveValue(x);
  await expect(
    page.getByRole("spinbutton", { name: "Y", exact: true }),
  ).toHaveValue(y);
  await button(page, "되돌리기").click();
  await expect(
    page.getByRole("spinbutton", { name: "글자 크기", exact: true }),
  ).toHaveValue("44");
  await button(page, "사각형").click();
  await number(page, "너비", 500);
  await button(page, "오른쪽 투명 페이드 적용").click();
  await number(page, "오른쪽 페이드 길이", 240);
  const middle = page
    .locator(".ga-board > svg linearGradient")
    .last()
    .locator("stop")
    .nth(1);
  await expect(middle).toHaveAttribute("offset", "52%");
  await number(page, "너비", 1000);
  await expect(middle).toHaveAttribute("offset", "76%");
  await page.screenshot({ path: info.outputPath("fixed-fade.png") });
});

test("가로 배치가 긴 이름에 반응하며 문구 사례 모아보기와 저장 후 재적용이 가능하다", async ({
  page,
}, info) => {
  await editor(page, true);
  const first = await addText(page, "김좌현", 72);
  await bind(page, "성명");
  const second = await addText(page, "한국수자원공사", 38);
  await bind(page, "소속");
  await button(page, `레이어 선택: ${first}`).click();
  await button(page, `레이어 선택: ${second}`).click({
    modifiers: ["Control"],
  });
  await button(page, "가로 자동 배치 만들기").click();
  await expect(
    page.getByRole("spinbutton", { name: "자동 배치 간격", exact: true }),
  ).toHaveValue("16");
  const text = page.locator(".ga-board > svg text[data-text-id]").nth(1);
  const before = await text.boundingBox();
  await tab(page, "시험 입력");
  await page
    .getByRole("textbox", { name: "시험 성명", exact: true })
    .fill("김좌현");
  await page
    .getByRole("textbox", { name: "시험 사례 이름", exact: true })
    .fill("짧은 이름");
  await button(page, "현재 시험 입력 저장").click();
  await page
    .getByRole("textbox", { name: "시험 성명", exact: true })
    .fill("대청호 환경 담당 취재팀");
  await expect
    .poll(async () => (await text.boundingBox())?.x ?? 0)
    .toBeGreaterThan((before?.x ?? 0) + 80);
  await page
    .getByRole("textbox", { name: "시험 사례 이름", exact: true })
    .fill("긴 이름");
  await button(page, "현재 시험 입력 저장").click();
  await button(page, "사례 모아보기").click();
  const d = page.getByRole("dialog", { name: "시험 사례 비교", exact: true });
  await expect(d.locator("figure")).toHaveCount(2);
  await page.screenshot({ path: info.outputPath("trial-cases.png") });
  await page.keyboard.press("Escape");
  await button(page, "시험 사례 적용: 짧은 이름").click();
  await expect(
    page.getByRole("textbox", { name: "시험 성명", exact: true }),
  ).toHaveValue("김좌현");
  await reopen(page);
  await tab(page, "시험 입력");
  await button(page, "시험 사례 적용: 긴 이름").click();
  await expect(
    page.getByRole("textbox", { name: "시험 성명", exact: true }),
  ).toHaveValue("대청호 환경 담당 취재팀");
});

test("방송 프리셋은 두 줄을 보존하고 자폭 맞춤은 글자 높이를 유지한다", async ({
  page,
}, info) => {
  await editor(page, true);
  await addText(page, "첫 번째 발언입니다.\n두 번째 발언입니다.", 60);
  await page
    .getByRole("combobox", { name: "방송 자막 프리셋", exact: true })
    .selectOption("interview");
  await expect(
    page.getByRole("region", { name: "자동 상자 설정" }),
  ).toBeVisible();
  await ready(page);
  await expect(
    page.locator(".ga-board text[data-text-id] > tspan"),
  ).toHaveCount(2);
  await button(page, "텍스트").click();
  await page
    .getByRole("textbox", { name: "문구", exact: true })
    .fill("높이를 유지하며 가로 폭만 맞추는 뉴스 제목");
  await number(page, "너비", 350);
  await number(page, "높이", 130);
  await number(page, "글자 크기", 60);
  await page
    .getByRole("combobox", { name: "문구 맞춤 방식", exact: true })
    .selectOption("scale-x");
  await number(page, "최소 자폭 (%)", 20);
  await ready(page);
  const text = page.locator(".ga-board text[data-text-id]").last();
  await expect(text).toHaveAttribute("font-size", "60");
  await expect(text).toHaveAttribute("transform", /scale\(0\./);
  await expect(text).toHaveAttribute("data-text-overflow", "false");
  await page.screenshot({ path: info.outputPath("width-fit.png") });
});

test("글자 윗선 정렬은 서체 여백을 제외하고 입력 중 스타일 단축키는 문서를 바꾸지 않는다", async ({
  page,
}, info) => {
  await editor(page, true);
  const first = await addText(page, "대청호", 84);
  await number(page, "높이", 160);
  await number(page, "Y", 400);
  const second = await addText(page, "한국수자원공사", 44);
  await number(page, "Y", 520);
  await button(page, `레이어 선택: ${first}`).click();
  await button(page, "스타일 복사").click();
  await button(page, `레이어 선택: ${second}`).click({
    modifiers: ["Control"],
  });
  await page
    .getByRole("combobox", { name: "글자 경계 정렬", exact: true })
    .selectOption("top");
  await button(page, "글자 정렬 적용").click();
  const tops = await page
    .locator(".ga-board > svg text[data-text-id]")
    .evaluateAll((texts) =>
      texts.map((element) => {
        const text = element as SVGTextElement,
          line = text.querySelector("tspan"),
          matrix = text.getScreenCTM(),
          style = getComputedStyle(text),
          context = document.createElement("canvas").getContext("2d");
        if (!line || !matrix || !context) throw Error("glyph");
        context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const metrics = context.measureText(line.textContent ?? "");
        return new DOMPoint(
          0,
          Number(line.getAttribute("y")) - metrics.actualBoundingBoxAscent,
        ).matrixTransform(matrix).y;
      }),
    );
  expect(Math.abs((tops[0] ?? 0) - (tops[1] ?? 0))).toBeLessThan(1);
  await page
    .getByRole("checkbox", { name: "글자 기준선", exact: true })
    .check();
  await expect(page.locator(".ga-text-baselines line")).toHaveCount(2);
  await page.screenshot({ path: info.outputPath("ink-alignment.png") });
  await button(page, `레이어 선택: ${second}`).click();
  const input = page.getByRole("textbox", { name: "문구", exact: true });
  await input.focus();
  await page.keyboard.press("Control+Alt+c");
  await button(page, "스타일 붙여넣기").click();
  await expect(
    page.getByRole("spinbutton", { name: "글자 크기", exact: true }),
  ).toHaveValue("84");
  await expect(input).toHaveValue("한국수자원공사");
});
