import { expect, type Page, test } from "@playwright/test";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
async function ready(page: Page) {
  await expect(page.locator(".ga-board > svg")).toHaveAttribute(
    "data-fonts-ready",
    "true",
  );
}
async function editor(page: Page) {
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
  await ready(page);
}
async function number(page: Page, name: string, value: number) {
  const input = page.getByRole("spinbutton", { name, exact: true });
  await input.fill(String(value));
  await input.press("Enter");
}

/** Compare screen geometry so zoom, text alignment and nested transforms are covered. */
async function fitted(page: Page, id: string) {
  await expect
    .poll(() =>
      page.locator(".ga-board").evaluate((board, id) => {
        const group = Array.from(
          board.querySelectorAll<SVGGElement>("svg [data-element-id]"),
        ).find((element) => element.getAttribute("data-element-id") === id);
        const content = group?.querySelector<SVGGElement>(
          "[data-graphic-effects]",
        );
        const hit = Array.from(
          board.querySelectorAll<HTMLElement>(".ga-node-hit"),
        ).find((element) => element.dataset.nodeId === id);
        const handles = board.querySelector(".ga-selection-handles");
        const matrix = group?.getScreenCTM();
        if (!content || !hit || !handles || !matrix) return Infinity;
        const box = content.getBBox();
        const clip = group?.querySelector("clipPath rect");
        const x = Math.max(0, box.x);
        const y = Math.max(0, box.y);
        const right = Math.min(
          Number(clip?.getAttribute("width")),
          box.x + box.width,
        );
        const bottom = Math.min(
          Number(clip?.getAttribute("height")),
          box.y + box.height,
        );
        const points = [
          [x, y],
          [right, y],
          [x, bottom],
          [right, bottom],
        ].map(([x, y]) => new DOMPoint(x, y).matrixTransform(matrix));
        const expected = {
          x: Math.min(...points.map((p) => p.x)),
          y: Math.min(...points.map((p) => p.y)),
          right: Math.max(...points.map((p) => p.x)),
          bottom: Math.max(...points.map((p) => p.y)),
        };
        return Math.max(
          ...[hit, handles].flatMap((element) => {
            const actual = element.getBoundingClientRect();
            return [
              Math.abs(actual.x - expected.x),
              Math.abs(actual.y - expected.y),
              Math.abs(actual.right - expected.right),
              Math.abs(actual.bottom - expected.bottom),
            ];
          }),
        );
      }, id),
    )
    .toBeLessThan(0.15);
}

test("불러온 문구와 새 텍스트의 선택영역은 정렬·크기·개행·배율에 맞춰 갱신된다", async ({
  page,
}, info) => {
  await editor(page);
  await button(page, "레이어 선택: 이름").click();
  await fitted(page, "name");
  await expect(button(page, "목업 저장")).toBeDisabled();
  const originalWidth = await page
    .getByRole("spinbutton", { name: "너비", exact: true })
    .inputValue();
  for (const align of ["center", "right", "left"]) {
    await page.getByRole("combobox", { name: "문자 정렬" }).selectOption(align);
    await fitted(page, "name");
  }
  await number(page, "글자 크기", 70);
  await fitted(page, "name");
  await number(page, "자간", 12);
  await fitted(page, "name");
  await button(page, "확대").click();
  await fitted(page, "name");
  await button(page, "화면 맞춤").click();
  await fitted(page, "name");
  await expect(
    page.getByRole("spinbutton", { name: "너비", exact: true }),
  ).toHaveValue(originalWidth);
  await button(page, "레이어 선택: 하단 문구").click();
  await fitted(page, "caption");
  await button(page, "텍스트").click();
  const hit = page.locator('.ga-node-hit[aria-pressed="true"]');
  const id = await hit.getAttribute("data-node-id");
  if (!id) throw Error("Missing new text");
  await ready(page);
  await fitted(page, id);
  await page
    .getByRole("textbox", { name: "문구", exact: true })
    .fill("짧은 글자");
  await fitted(page, id);
  await number(page, "높이", 200);
  await hit.dblclick();
  const inline = page.getByRole("textbox", { name: "캔버스 문구 편집" });
  await inline.fill("두 줄 문구\n방송 그래픽");
  await inline.press("Tab");
  await fitted(page, id);
  await page.screenshot({ path: info.outputPath("fitted-text.png") });
});

test("회전된 그룹 안의 텍스트도 글자 위치에 맞으며 그룹 프레임은 유지된다", async ({
  page,
}) => {
  await editor(page);
  await button(page, "레이어 선택: 이름").click();
  await number(page, "회전", 25);
  await fitted(page, "name");
  await button(page, "레이어 선택: 직함").click({ modifiers: ["Control"] });
  await button(page, "그룹 만들기").click();
  await page
    .getByRole("textbox", { name: "그룹 이름", exact: true })
    .fill("문구");
  await number(page, "그룹 회전", 30);
  await button(page, "레이어 선택: 이름").click({ modifiers: ["Alt"] });
  await fitted(page, "name");
  await button(page, "레이어 선택: 직함").click({ modifiers: ["Alt"] });
  await fitted(page, "job");
});

test("늦게 로드된 서체를 다시 측정하고 빈 문구는 입력 가능한 선택영역을 유지한다", async ({
  page,
}) => {
  await editor(page);
  await button(page, "레이어 선택: 이름").click();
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
  release();
  await ready(page);
  await fitted(page, "name");
  await button(page, "텍스트").click();
  const hit = page.locator('.ga-node-hit[aria-pressed="true"]');
  const id = await hit.getAttribute("data-node-id");
  if (!id) throw Error("Missing text");
  const text = page.getByRole("textbox", { name: "문구", exact: true });
  await text.fill("");
  const box = await hit.boundingBox();
  expect(box?.width).toBeGreaterThan(0);
  expect(box?.height).toBeGreaterThan(0);
  await hit.dblclick();
  const inline = page.getByRole("textbox", { name: "캔버스 문구 편집" });
  await inline.fill("다시 입력");
  await inline.press("Tab");
  await fitted(page, id);
});

test("맞춰진 크기 조절 핸들을 잡아도 텍스트 영역의 크기가 갑자기 줄지 않는다", async ({
  page,
}) => {
  await editor(page);
  await button(page, "레이어 선택: 이름").click();
  await fitted(page, "name");
  const width = page.getByRole("spinbutton", { name: "너비", exact: true });
  const height = page.getByRole("spinbutton", { name: "높이", exact: true });
  const before = {
    width: Number(await width.inputValue()),
    height: Number(await height.inputValue()),
  };
  const board = await page.locator(".ga-board").boundingBox();
  const handle = await button(page, "선택 요소 크기 조절").boundingBox();
  if (!board || !handle) throw Error("Missing resize handle");
  const x = handle.x + handle.width / 2;
  const y = handle.y + handle.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(
    x + board.width * (30 / 1920),
    y + board.width * (20 / 1920),
  );
  await page.mouse.up();
  await expect(width).toHaveValue(String(before.width + 30));
  await expect(height).toHaveValue(String(before.height + 20));
  await fitted(page, "name");
  await button(page, "되돌리기").click();
  await expect(width).toHaveValue(String(before.width));
  await expect(height).toHaveValue(String(before.height));
  await fitted(page, "name");
});
