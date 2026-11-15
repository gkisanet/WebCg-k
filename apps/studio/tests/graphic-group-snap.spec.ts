import { expect, type Page, test } from "@playwright/test";

const layer = (page: Page, name: string) =>
  page.getByRole("button", { name: `레이어 선택: ${name}`, exact: true });
const node = (page: Page, name: string) =>
  page.getByRole("button", { name: `요소 선택: ${name}`, exact: true });
const group = (page: Page, name: string) =>
  page.getByRole("button", { name: `그룹 선택: ${name}`, exact: true });
async function editor(page: Page) {
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
  await expect(
    page.getByRole("region", { name: "그래픽 제작 작업대" }),
  ).toBeVisible();
}
async function number(page: Page, name: string, value: number) {
  const input = page.getByRole("spinbutton", { name, exact: true });
  await input.fill(String(value));
  await input.press("Enter");
}
async function makeGroup(page: Page, name: string) {
  await layer(page, "이름").click();
  await layer(page, "직함").click({ modifiers: ["Control"] });
  await page.getByRole("button", { name: "그룹 만들기", exact: true }).click();
  await page
    .getByRole("textbox", { name: "그룹 이름", exact: true })
    .fill(name);
  await group(page, name).click();
}

test("중첩 그룹의 레이어 클릭·키보드 선택·캔버스 더블클릭은 개별 속성을 연다", async ({
  page,
}, info) => {
  await editor(page);
  await makeGroup(page, "문구 묶음");
  await layer(page, "인물 사진").click({ modifiers: ["Control"] });
  await page.getByRole("button", { name: "그룹 만들기", exact: true }).click();
  await page
    .getByRole("textbox", { name: "그룹 이름", exact: true })
    .fill("상위 묶음");
  await layer(page, "이름").click();
  const name = page.getByRole("textbox", { name: "요소 이름", exact: true });
  await expect(name).toHaveValue("이름");
  await expect(
    page.getByRole("textbox", { name: "그룹 이름", exact: true }),
  ).toHaveCount(0);
  await expect(layer(page, "직함")).toHaveAttribute("aria-pressed", "false");
  await layer(page, "직함").press("Enter");
  await expect(name).toHaveValue("직함");
  await group(page, "상위 묶음").click();
  await node(page, "인물 사진").click();
  await expect(
    page.getByRole("textbox", { name: "그룹 이름", exact: true }),
  ).toHaveValue("상위 묶음");
  await node(page, "인물 사진").dblclick();
  await expect(name).toHaveValue("인물 사진");
  await expect(
    page.getByRole("combobox", { name: "이미지 맞춤", exact: true }),
  ).toBeEnabled();
  await group(page, "상위 묶음").click();
  await node(page, "이름").dblclick();
  await expect(name).toHaveValue("이름");
  await page
    .getByRole("textbox", { name: "캔버스 문구 편집", exact: true })
    .press("Escape");
  await expect(page.locator(".ga-layer-group")).toHaveCount(2);
  await expect(group(page, "상위 묶음")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await group(page, "상위 묶음").click();
  await page
    .getByRole("button", { name: "상위 묶음 잠그기", exact: true })
    .click();
  await layer(page, "이름").click();
  await expect(name).toHaveValue("이름");
  await expect(
    page.getByRole("spinbutton", { name: "글자 크기", exact: true }),
  ).toBeDisabled();
  await page.screenshot({
    path: info.outputPath("group-child-properties.png"),
  });
});

async function corners(page: Page, id: string) {
  return page
    .locator(`.ga-board > svg [data-element-id="${id}"]`)
    .evaluate((element) => {
      const svg = element as SVGGraphicsElement;
      const box = svg.getBBox(),
        matrix = svg.getCTM();
      if (!matrix) throw Error("No SVG matrix");
      return [
        [box.x, box.y],
        [box.x + box.width, box.y],
        [box.x, box.y + box.height],
        [box.x + box.width, box.y + box.height],
      ].map(([x, y]) => {
        const p = new DOMPoint(x, y).matrixTransform(matrix);
        return [p.x, p.y] as const;
      });
    });
}
async function gesture(
  page: Page,
  name: string,
  dx: number,
  dy: number,
  release = true,
) {
  await node(page, name).scrollIntoViewIfNeeded();
  const target = await node(page, name).boundingBox();
  const board = await page.locator(".ga-board").boundingBox();
  if (!target || !board) throw Error("Missing canvas");
  const x = target.x + target.width / 2,
    y = target.y + target.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(
    x + (dx * board.width) / 1920,
    y + (dy * board.width) / 1920,
    { steps: 6 },
  );
  if (release) await page.mouse.up();
}

test("기존 패널에서 그룹 기준점·배치·변형을 편집하고 목업 저장본을 다시 연다", async ({
  page,
}) => {
  await editor(page);
  await makeGroup(page, "인물 자막");
  const before = await corners(page, "name");
  const board = await page.locator(".ga-board").boundingBox();
  if (!board) throw Error("Missing canvas");
  await page
    .getByRole("button", { name: "기준점 왼쪽 위", exact: true })
    .click();
  expect(await corners(page, "name")).toEqual(before);
  await number(page, "그룹 X", 264);
  const moved = await corners(page, "name");
  expect(moved[0]?.[0]).toBeCloseTo(
    (before[0]?.[0] ?? 0) + (100 * board.width) / 1920,
    2,
  );
  await number(page, "그룹 너비", 1200);
  await number(page, "그룹 회전", 25);
  await number(page, "그룹 불투명도", 60);
  await expect(page.locator(".ga-board > svg [data-group-id]")).toHaveAttribute(
    "opacity",
    "0.6",
  );
  const transformed = await corners(page, "name");
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await expect(page.locator(".ga-notice")).toContainText("목업에 저장");
  // The reference provider is a session; navigate through the app rather than reloading it.
  await page
    .getByRole("link", { name: "그래픽 원본 목록으로 돌아가기" })
    .click();
  await page
    .locator(
      'a[aria-label="그래픽 에디터 열기"][href="/graphics/graphics-0/edit/"]',
    )
    .click();
  await group(page, "인물 자막").click();
  await expect(
    page.getByRole("spinbutton", { name: "그룹 회전", exact: true }),
  ).toHaveValue("25");
  expect(await corners(page, "name")).toEqual(transformed);
  await page.screenshot({
    path: ".local/v2/group-snap/reference/group-properties-1440.png",
  });
});

test("중첩 그룹 선택·부모 잠금·숨김·복제·해제와 실행 취소를 함께 보존한다", async ({
  page,
}) => {
  await editor(page);
  await makeGroup(page, "문구 묶음");
  await layer(page, "소개 문구").click({ modifiers: ["Control"] });
  await page.getByRole("button", { name: "그룹 만들기", exact: true }).click();
  await page
    .getByRole("textbox", { name: "그룹 이름", exact: true })
    .fill("상위 묶음");
  await group(page, "상위 묶음").click();
  await number(page, "그룹 회전", 15);
  await number(page, "그룹 너비", 1000);
  await page
    .getByRole("button", { name: "상위 묶음 잠그기", exact: true })
    .click();
  await group(page, "문구 묶음").click();
  await expect(
    page.getByRole("spinbutton", { name: "그룹 X", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "문구 묶음 잠그기", exact: true }),
  ).toBeDisabled();
  await layer(page, "이름").click({ modifiers: ["Alt"] });
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "상위 묶음 잠금 해제", exact: true })
    .click();
  await page
    .getByRole("button", { name: "상위 묶음 숨기기", exact: true })
    .click();
  await expect(node(page, "이름")).toHaveCount(0);
  await page
    .getByRole("button", { name: "상위 묶음 표시", exact: true })
    .click();
  await group(page, "문구 묶음").click();
  const before = await corners(page, "name");
  await page
    .getByRole("button", { name: "선택 요소 복제", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: /그룹 선택: 문구 묶음/ }),
  ).toHaveCount(2);
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await group(page, "문구 묶음").click();
  await page.getByRole("button", { name: "그룹 해제", exact: true }).click();
  expect(await corners(page, "name")).toEqual(before);
  await expect(group(page, "문구 묶음")).toHaveCount(0);
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(group(page, "문구 묶음")).toBeVisible();
  expect(await corners(page, "name")).toEqual(before);
});

test("변형된 그룹의 개별 요소 드래그는 화면 좌표에서 이동하고 한 번에 되돌린다", async ({
  page,
}) => {
  await editor(page);
  await makeGroup(page, "좌표 검사");
  await number(page, "그룹 회전", 20);
  await number(page, "그룹 너비", 1000);
  for (const name of [
    "화면 배경",
    "포인트 배경",
    "인물 사진",
    "소개 문구",
    "직함",
    "구분선",
    "하단 문구",
  ])
    await page
      .getByRole("button", { name: `${name} 숨기기`, exact: true })
      .click();
  await layer(page, "이름").click({ modifiers: ["Alt"] });
  const before = await corners(page, "name");
  const board = await page.locator(".ga-board").boundingBox();
  if (!board) throw Error("Missing canvas");
  await gesture(page, "이름", 43, 39);
  const after = await corners(page, "name");
  if (!after[0] || !before[0]) throw Error("Missing SVG corner");
  expect(after[0][0] - before[0][0]).toBeCloseTo((43 * board.width) / 1920, 1);
  expect(after[0][1] - before[0][1]).toBeCloseTo((39 * board.width) / 1920, 1);
  await layer(page, "직함").click({ modifiers: ["Alt"] });
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toHaveValue("170");
  await expect(
    page.getByRole("spinbutton", { name: "Y", exact: true }),
  ).toHaveValue("541");
  await group(page, "좌표 검사").click();
  await expect(
    page.getByRole("spinbutton", { name: "그룹 X", exact: true }),
  ).toHaveValue("164");
  await expect(
    page.getByRole("spinbutton", { name: "그룹 Y", exact: true }),
  ).toHaveValue("367");
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  expect(await corners(page, "name")).toEqual(before);
  await expect(page.locator(".ga-snap-guides span")).toHaveCount(0);
});

test("그룹 헤더와 하위 레이어의 추가 선택은 같은 구성원을 중복 선택하지 않는다", async ({
  page,
}) => {
  await editor(page);
  await makeGroup(page, "선택 검사");
  await group(page, "선택 검사").click({ modifiers: ["Control"] });
  await expect(group(page, "선택 검사")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await layer(page, "이름").click();
  await expect(layer(page, "직함")).toHaveAttribute("aria-pressed", "false");
  await group(page, "선택 검사").click({ modifiers: ["Control"] });
  await expect(layer(page, "이름")).toHaveAttribute("aria-pressed", "true");
  await expect(layer(page, "직함")).toHaveAttribute("aria-pressed", "true");
  await group(page, "선택 검사").click({ modifiers: ["Control"] });
  await expect(layer(page, "이름")).toHaveAttribute("aria-pressed", "false");
  await group(page, "선택 검사").click();
  await layer(page, "이름").click({ modifiers: ["Control", "Alt"] });
  await expect(layer(page, "이름")).toHaveAttribute("aria-pressed", "false");
  await expect(layer(page, "직함")).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toHaveValue("170");
});

test("이동 스냅은 중앙·다른 요소 경계를 안내하고 확대와 실행 취소에도 문서 기준을 유지한다", async ({
  page,
}) => {
  await editor(page);
  await layer(page, "구분선").click();
  await number(page, "X", 800);
  await number(page, "Y", 900);
  await gesture(page, "구분선", 158, 0, false);
  await expect(page.locator('[data-snap-x="960"]')).toBeVisible();
  await page.screenshot({
    path: ".local/v2/group-snap/reference/snap-center-1440.png",
  });
  await page.mouse.up();
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toHaveValue("960");
  await expect(page.locator(".ga-snap-guides span")).toHaveCount(0);
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toHaveValue("800");
  await page.getByRole("button", { name: "확대", exact: true }).click();
  await gesture(page, "구분선", 298, 0, false);
  await expect(page.locator('[data-snap-x="1100"]')).toBeVisible();
  await page.mouse.up();
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toHaveValue("1100");
});

test("그룹 패널은 작은 화면에서도 조작할 수 있고 숨긴 그룹은 스냅 대상에서 제외한다", async ({
  page,
}) => {
  await editor(page);
  await makeGroup(page, "숨긴 문구");
  await page
    .getByRole("button", { name: "숨긴 문구 숨기기", exact: true })
    .click();
  await layer(page, "구분선").click();
  await number(page, "X", 400);
  await number(page, "Y", 900);
  await gesture(page, "구분선", 560, 0, false);
  await expect(page.locator('[data-snap-x="960"]')).toBeVisible();
  // The hidden name's right edge is 964, and must not replace the canvas center.
  await expect(page.locator('[data-snap-x="964"]')).toHaveCount(0);
  await page.mouse.up();
  await group(page, "숨긴 문구").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("navigation", { name: "편집 패널" })
    .getByRole("button", { name: "속성", exact: true })
    .click();
  await expect(
    page.getByRole("spinbutton", { name: "그룹 너비", exact: true }),
  ).toBeVisible();
  await number(page, "그룹 너비", 900);
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
  await page.screenshot({
    path: ".local/v2/group-snap/reference/group-properties-390.png",
    fullPage: true,
  });
});
