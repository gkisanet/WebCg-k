import { expect, type Page, test } from "@playwright/test";
import {
  alignGraphicElements,
  createGraphicDocument,
  duplicateGraphicElements,
  groupGraphicElements,
  patchElements,
  resizeGraphicElement,
  selectionIds,
  ungroupGraphicElements,
} from "../src/features/graphic-editor/graphic-document";
import { graphicNodeGeometry } from "../src/features/graphic-editor/graphic-groups";
import { switchWorkWorkspace } from "./workspace-navigation";

async function person(page: Page, name: string) {
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}
async function editor(page: Page) {
  await page.goto("/dashboard/");
  await person(page, "이지안");
  await page.goto("/graphics/graphics-0/edit/");
  await expect(
    page.getByRole("region", { name: "그래픽 제작 작업대" }),
  ).toBeVisible();
}
const layer = (page: Page, name: string) =>
  page.getByRole("button", { name: `레이어 선택: ${name}`, exact: true });
const node = (page: Page, name: string) =>
  page.getByRole("button", { name: `요소 선택: ${name}`, exact: true });
async function number(page: Page, name: string, value: number) {
  const input = page.getByRole("spinbutton", { name, exact: true });
  await input.fill(String(value));
  await input.press("Enter");
}

test("회전된 요소를 늘려도 반대 꼭짓점과 비율이 유지된다", () => {
  const source = createGraphicDocument().elements.find(
    (entry) => entry.id === "photo",
  );
  if (!source) throw new Error("Missing photo");
  for (const rotation of [0, 30, 90, -45, 170]) {
    const original = { ...source, rotation };
    const r = (rotation * Math.PI) / 180;
    const c = Math.cos(r),
      s = Math.sin(r);
    const corner = (n: typeof original) => ({
      x: n.x + n.width / 2 - (c * n.width) / 2 + (s * n.height) / 2,
      y: n.y + n.height / 2 - (s * n.width) / 2 - (c * n.height) / 2,
    });
    const anchor = corner(original);
    const point = {
      x: anchor.x + c * original.width * 1.5 - s * original.height * 1.5,
      y: anchor.y + s * original.width * 1.5 + c * original.height * 1.5,
    };
    const resized = {
      ...original,
      ...resizeGraphicElement(original, point, true),
    };
    expect(resized.width / resized.height).toBeCloseTo(
      original.width / original.height,
      2,
    );
    expect(Math.abs(corner(resized).x - anchor.x)).toBeLessThanOrEqual(0.51);
    expect(Math.abs(corner(resized).y - anchor.y)).toBeLessThanOrEqual(0.51);
  }
});

test("그룹·해제는 좌표를 보존하고 복제는 그룹과 요소 ID를 독립시킨다", () => {
  const original = createGraphicDocument();
  const grouped = groupGraphicElements(original, ["name", "job"]);
  expect(selectionIds(grouped, "name")).toEqual(["name", "job"]);
  expect(selectionIds(grouped, "name", true)).toEqual(["name"]);
  const aligned = alignGraphicElements(grouped, ["name", "job"], "left");
  const name = aligned.elements.find((entry) => entry.id === "name"),
    job = aligned.elements.find((entry) => entry.id === "job");
  if (!name || !job) throw Error("Missing group members");
  expect(graphicNodeGeometry(aligned, name).box.x).toBe(0);
  expect(graphicNodeGeometry(aligned, job).box.x).toBe(6);
  expect(name.x).toBe(164);
  expect(job.x).toBe(170);
  expect(ungroupGraphicElements(grouped, ["name"]).elements).toEqual(
    original.elements,
  );
  const copy = duplicateGraphicElements(grouped, ["name", "job"]);
  const fresh = copy.doc.elements.filter((entry) =>
    copy.ids.includes(entry.id),
  );
  expect(fresh).toHaveLength(2);
  expect(fresh[0]?.groupId).not.toBe(grouped.groups[0]?.id);
  expect(fresh[0]?.groupId).toBe(fresh[1]?.groupId);
  expect(copy.doc.elements.slice(0, original.elements.length)).toEqual(
    grouped.elements,
  );
  const locked = patchElements(original, ["name"], { locked: true });
  expect(patchElements(locked, ["name"], { x: 999 }).elements).toEqual(
    locked.elements,
  );
});

test("문구·숫자 편집과 한국어 입력은 캔버스에 반영되고 한 번에 되돌린다", async ({
  page,
}) => {
  await editor(page);
  await layer(page, "이름").click();
  await expect(node(page, "이름")).toHaveAttribute("aria-pressed", "true");
  const text = page.getByRole("textbox", { name: "문구", exact: true });
  await text.fill("박지은");
  await layer(page, "이름").click();
  await expect(page.locator(".ga-board > svg")).toContainText("박지은");
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(text).toHaveValue("김민서");
  await page.getByRole("button", { name: "다시 실행", exact: true }).click();
  await expect(text).toHaveValue("박지은");
  const x = page.getByRole("spinbutton", { name: "X", exact: true });
  await x.fill("900");
  await x.press("Escape");
  await x.blur();
  await expect(x).toHaveValue("164");
  await x.fill("90000");
  await x.press("Enter");
  await expect(page.getByRole("alert")).toContainText("범위");
  await expect(x).toHaveValue("164");
  await node(page, "이름").dblclick();
  const inline = page.getByRole("textbox", { name: "캔버스 문구 편집" });
  await inline.fill("취소할 문구");
  await inline.press("Escape");
  await expect(inline).toHaveCount(0);
  await expect(text).toHaveValue("박지은");
  await node(page, "이름").dblclick();
  await inline.fill("한글 조합");
  await inline.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  await expect(inline).toBeVisible();
  await inline.press("Control+Enter");
  await expect(text).toHaveValue("한글 조합");
});

test("입력 연결만으로 이번만 편집을 허용하고 연결 해제·실행 취소·재열기를 보존한다", async ({
  page,
}) => {
  await editor(page);
  await layer(page, "이름").click();
  const connection = page.getByRole("combobox", {
    name: "연결할 입력",
    exact: true,
  });
  const status = page.getByRole("status", { name: "이번만 편집 범위" });
  await expect(status).toContainText("내용과 디자인을 수정");
  await expect(page.locator(".ga-exposed-options")).toHaveCount(0);
  await connection.selectOption("");
  await expect(status).toContainText("고정 요소");
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(connection).toHaveValue("headline");
  await expect(status).toContainText("내용과 디자인을 수정");
  await page.getByRole("button", { name: "다시 실행", exact: true }).click();
  await expect(connection).toHaveValue("");
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await page
    .getByRole("link", { name: "그래픽 원본 목록으로 돌아가기" })
    .click();
  await page
    .locator(
      ".resource-card-wrapper:has(> .resource-card[aria-pressed=true]), tr[data-state=selected]",
    )
    .getByRole("link", { name: "그래픽 에디터 열기" })
    .click();
  await layer(page, "이름").click();
  await expect(connection).toHaveValue("");
  await expect(status).toContainText("고정 요소");
  await connection.selectOption("headline");
  await expect(status).toContainText("내용과 디자인을 수정");
  await layer(page, "인물 사진").click();
  await expect(status).toContainText("내용과 디자인을 수정");
  await layer(page, "화면 배경").click();
  await expect(status).toContainText("고정 요소");
  await expect(connection).toHaveCount(0);
});

test("입력 연결과 보정은 상위 잠금과 고정 게시본의 읽기 전용 상태를 따른다", async ({
  page,
}) => {
  await editor(page);
  await layer(page, "이름").click();
  await layer(page, "직함").click({ modifiers: ["Control"] });
  await page.getByRole("button", { name: "그룹 만들기", exact: true }).click();
  await page
    .getByRole("textbox", { name: "그룹 이름", exact: true })
    .fill("보정 잠금");
  await page
    .getByRole("button", { name: "보정 잠금 잠그기", exact: true })
    .click();
  await layer(page, "이름").click({ modifiers: ["Alt"] });
  const connection = page.getByRole("combobox", {
    name: "연결할 입력",
    exact: true,
  });
  const status = page.getByRole("status", { name: "이번만 편집 범위" });
  await expect(connection).toBeDisabled();
  await expect(status).toContainText("잠긴 요소");
  await page
    .getByRole("button", { name: "보정 잠금 잠금 해제", exact: true })
    .click();
  await layer(page, "이름").click({ modifiers: ["Alt"] });
  await expect(connection).toBeEnabled();
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await page.getByRole("button", { name: "게시", exact: true }).click();
  await page
    .getByRole("button", { name: "게시본 만들기", exact: true })
    .click();
  const preview = page.getByRole("combobox", { name: "미리볼 그래픽 게시본" });
  const revision = await preview.locator("option").last().getAttribute("value");
  if (!revision) throw Error("Missing publication");
  await preview.selectOption(revision);
  await layer(page, "이름").click({ modifiers: ["Alt"] });
  await expect(connection).toBeDisabled();
  await expect(status).toContainText("게시 당시 수정 범위");
});

test("결합 도형은 입력에 연결할 수 없는 고정 요소로 유지한다", async ({
  page,
}) => {
  await editor(page);
  await layer(page, "화면 배경").click();
  await layer(page, "포인트 배경").click({ modifiers: ["Control"] });
  await page.getByRole("button", { name: "도형 결합", exact: true }).click();
  await page
    .getByRole("dialog", { name: "도형 결합", exact: true })
    .getByRole("button", { name: "결합 적용", exact: true })
    .click();
  await layer(page, "결합 도형 1").click();
  await expect(
    page.getByRole("status", { name: "이번만 편집 범위" }),
  ).toContainText("고정 요소");
  await expect(
    page.getByRole("combobox", { name: "연결할 입력", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".ga-exposed-options")).toHaveCount(0);
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await page
    .getByRole("link", { name: "그래픽 원본 목록으로 돌아가기" })
    .click();
  await page
    .locator(
      ".resource-card-wrapper:has(> .resource-card[aria-pressed=true]), tr[data-state=selected]",
    )
    .getByRole("link", { name: "그래픽 에디터 열기" })
    .click();
  await layer(page, "결합 도형 1").click();
  await expect(
    page.getByRole("status", { name: "이번만 편집 범위" }),
  ).toContainText("고정 요소");
});

test("드래그는 선택 요소만 이동하고 한 번의 실행 취소로 복원하며 방향키는 문서 픽셀이다", async ({
  page,
}) => {
  await editor(page);
  await layer(page, "이름").click();
  const target = await node(page, "이름").boundingBox();
  const board = await page.locator(".ga-board").boundingBox();
  if (!target || !board) throw new Error("Missing canvas");
  const scale = board.width / 1920;
  await page.mouse.move(
    target.x + target.width / 2,
    target.y + target.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    target.x + target.width / 2 + scale * 80,
    target.y + target.height / 2 + scale * 30,
    { steps: 8 },
  );
  await page.mouse.up();
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toHaveValue("244");
  await expect(
    page.getByRole("spinbutton", { name: "Y", exact: true }),
  ).toHaveValue("391");
  await layer(page, "직함").click();
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toHaveValue("170");
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await layer(page, "이름").click();
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toHaveValue("164");
  await page.getByRole("button", { name: "확대", exact: true }).click();
  await layer(page, "이름").click();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toHaveValue("165");
  await expect(
    page.getByRole("spinbutton", { name: "Y", exact: true }),
  ).toHaveValue("377");
  await page.getByRole("button", { name: "이름 잠그기", exact: true }).click();
  await layer(page, "이름").click();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Delete");
  await expect(node(page, "이름")).toHaveCount(1);
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toHaveValue("165");
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toBeDisabled();
});

test("크기·회전 핸들은 문서 좌표를 수정하고 그룹 이동·복제·삭제를 되돌릴 수 있다", async ({
  page,
}) => {
  await editor(page);
  await layer(page, "인물 사진").click();
  const handle = await page
    .getByRole("button", { name: "선택 요소 크기 조절" })
    .boundingBox();
  if (!handle) throw new Error("Missing resize handle");
  await page.mouse.move(
    handle.x + handle.width / 2,
    handle.y + handle.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    handle.x + handle.width / 2 + 25,
    handle.y + handle.height / 2 + 15,
    { steps: 5 },
  );
  await page.mouse.up();
  expect(
    Number(
      await page
        .getByRole("spinbutton", { name: "너비", exact: true })
        .inputValue(),
    ),
  ).toBeGreaterThan(630);
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(
    page.getByRole("spinbutton", { name: "너비", exact: true }),
  ).toHaveValue("630");
  const rotate = await page
    .getByRole("button", { name: "선택 요소 회전" })
    .boundingBox();
  if (!rotate) throw new Error("Missing rotation handle");
  await page.mouse.move(
    rotate.x + rotate.width / 2,
    rotate.y + rotate.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(rotate.x + 60, rotate.y + 30, { steps: 5 });
  await page.mouse.up();
  expect(
    Number(
      await page
        .getByRole("spinbutton", { name: "회전", exact: true })
        .inputValue(),
    ),
  ).not.toBe(0);
  await layer(page, "이름").click();
  await layer(page, "직함").click({ modifiers: ["Control"] });
  await page.getByRole("button", { name: "그룹 만들기" }).click();
  await page
    .getByRole("button", { name: "그룹 선택: 그룹 1", exact: true })
    .click();
  await expect(layer(page, "직함")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Shift+ArrowRight");
  await page.getByRole("button", { name: "선택 요소 복제" }).click();
  await expect(page.locator(".ga-layer-row")).toHaveCount(10);
  await page.getByRole("button", { name: "선택 요소 삭제" }).click();
  await expect(page.locator(".ga-layer-row")).toHaveCount(8);
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.locator(".ga-layer-row")).toHaveCount(10);
  await page
    .getByRole("button", { name: "그룹 선택: 그룹 1", exact: true })
    .click();
  await page.getByRole("button", { name: "그룹 해제" }).click();
  await layer(page, "이름").click();
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toHaveValue("174");
  await layer(page, "직함").click();
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toHaveValue("180");
});

test("이미지·시작 구성 모달은 취소 시 원본을 보존하며 손상 파일을 차단한다", async ({
  page,
}) => {
  await editor(page);
  const opener = page.getByRole("button", { name: "이미지", exact: true });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "이미지 선택" });
  await dialog.getByRole("button", { name: "풍경 일러스트 예시" }).click();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await expect(page.locator(".ga-layer-row")).toHaveCount(8);
  await opener.click();
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "bad.png",
    mimeType: "image/png",
    buffer: Buffer.from("broken"),
  });
  await expect(dialog.getByRole("alert")).toHaveText(
    "PNG·JPEG·WebP·SVG 형식의 이미지 파일을 선택하세요.",
  );
  await expect(page.locator(".ga-layer-row")).toHaveCount(8);
  await dialog.getByRole("button", { name: "풍경 일러스트 예시" }).click();
  await dialog.getByRole("button", { name: "이미지 적용" }).click();
  await expect(layer(page, "풍경 일러스트 예시 1")).toBeVisible();
  await expect(page.locator(".ga-layer-row")).toHaveCount(9);
  const png = await page.screenshot({
    clip: { x: 0, y: 0, width: 10, height: 10 },
  });
  await page
    .getByRole("button", { name: "이미지 바꾸기", exact: true })
    .click();
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "local-photo.png",
    mimeType: "image/png",
    buffer: png,
  });
  await expect(dialog.locator("figcaption")).toHaveText("local-photo.png");
  await dialog.getByRole("button", { name: "이미지 적용" }).click();
  await expect(layer(page, "local-photo.png")).toBeVisible();
  await expect(
    page.locator('.ga-board image[href^="data:image/png;base64,"]'),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "시작 구성", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "빈 화면" })
    .click();
  await page
    .locator('[data-slot="dialog-overlay"]')
    .click({ position: { x: 4, y: 4 } });
  await expect(page.locator(".ga-layer-row")).toHaveCount(9);
  await page.getByRole("button", { name: "시작 구성", exact: true }).click();
  await page.getByRole("button", { name: "구성 적용" }).click();
  await expect(page.locator(".ga-layer-row")).toHaveCount(0);
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.locator(".ga-layer-row")).toHaveCount(9);
});

test("그리드 표시 설정은 출력 SVG·저장 상태를 바꾸지 않고 새로고침 후 유지된다", async ({
  page,
}) => {
  await editor(page);
  const artwork = await page.locator(".ga-board > svg").innerHTML();
  await page.getByRole("button", { name: "그리드 선택", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "그리드 선택" });
  await dialog.locator(".ga-template-options > button").nth(1).click();
  await dialog.getByRole("button", { name: "그리드 적용" }).click();
  await expect(page.locator(".ga-grid-guide")).toBeVisible();
  expect(await page.locator(".ga-board > svg").innerHTML()).toBe(artwork);
  // The selected reference grid is document content; its visibility is personal.
  await page.getByRole("button", { name: "목업 저장" }).click();
  await expect(page.getByRole("button", { name: "목업 저장" })).toBeDisabled();
  await page.getByRole("checkbox", { name: "표시", exact: true }).uncheck();
  await expect(page.locator(".ga-grid-guide")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "목업 저장" })).toBeDisabled();
  expect(await page.locator(".ga-board > svg").innerHTML()).toBe(artwork);
  await page
    .getByRole("checkbox", { name: "안전 영역", exact: true })
    .uncheck();
  await page.reload();
  await expect(
    page.getByRole("checkbox", { name: "안전 영역", exact: true }),
  ).not.toBeChecked();
  // The sample documents reset on reload, but personal visibility survives.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(
            localStorage.getItem('webcg:preferences:v1:graphic:"reference"') ??
              "null",
          )?.value,
      ),
    )
    .toMatchObject({ showGrid: false, safe: false });
});

test("저장한 디자인은 목록에 반영되고 게시본과 초안은 독립된다", async ({
  page,
}) => {
  await editor(page);
  await layer(page, "이름").click();
  await page
    .getByRole("textbox", { name: "문구", exact: true })
    .fill("게시 인물");
  await page.getByRole("button", { name: "목업 저장" }).click();
  await page.getByRole("button", { name: "게시", exact: true }).click();
  await page.getByRole("button", { name: "게시본 만들기" }).click();
  const preview = page.getByRole("combobox", { name: "미리볼 그래픽 게시본" });
  const revision = await preview.locator("option").last().getAttribute("value");
  if (!revision) throw new Error("Missing publication");
  await page
    .getByRole("textbox", { name: "문구", exact: true })
    .fill("다음 초안");
  await page.getByRole("button", { name: "목업 저장" }).click();
  await preview.selectOption(revision);
  await expect(page.locator(".ga-board > svg")).toContainText("게시 인물");
  await expect(page.locator(".ga-board > svg")).not.toContainText("다음 초안");
  await expect(
    page.getByRole("button", { name: "텍스트", exact: true }),
  ).toBeDisabled();
  await preview.selectOption("draft");
  await expect(page.locator(".ga-board > svg")).toContainText("다음 초안");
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
  // The default theme preview is independent of this saved original.
  await detail
    .getByRole("combobox", { name: "미리볼 디자인 테마", exact: true })
    .selectOption({ label: "원본 미리보기" });
  await expect(detail.locator(".graphic-artwork")).toContainText("다음 초안");
  await card
    .getByRole("link", { name: "그래픽 에디터 열기", exact: true })
    .click();
  await expect(page).toHaveURL(/\/graphics\/graphics-0\/edit\/$/);
  await expect(page.locator(".ga-board > svg")).toContainText("다음 초안");
  await expect(page.getByRole("button", { name: "목업 저장" })).toBeDisabled();
});

test("사용자별 미저장 초안을 보존하고 다른 저장본 덮어쓰기를 막는다", async ({
  page,
}) => {
  await editor(page);
  await layer(page, "이름").click();
  await page
    .getByRole("textbox", { name: "문구", exact: true })
    .fill("이지안 초안");
  await person(page, "한유진");
  await page.getByRole("link", { name: "전체 메뉴", exact: true }).click();
  await page.locator('a[href="/graphics/"]').first().click();
  await page.locator('[data-resource-id="graphics-0"]').click();
  await page
    .locator(
      ".resource-card-wrapper:has(> .resource-card[aria-pressed=true]), tr[data-state=selected]",
    )
    .getByRole("link", { name: /^(그래픽 에디터 열기|그래픽 연결 정보)$/ })
    .click();
  await expect(page.locator(".ga-board > svg")).toContainText("김민서");
  await layer(page, "이름").click();
  await page
    .getByRole("textbox", { name: "문구", exact: true })
    .fill("한유진 저장본");
  await page.getByRole("button", { name: "목업 저장" }).click();
  await person(page, "이지안");
  await page.getByRole("link", { name: "전체 메뉴", exact: true }).click();
  await page.locator('a[href="/graphics/"]').first().click();
  await page.locator('[data-resource-id="graphics-0"]').click();
  await page
    .locator(
      ".resource-card-wrapper:has(> .resource-card[aria-pressed=true]), tr[data-state=selected]",
    )
    .getByRole("link", { name: /^(그래픽 에디터 열기|그래픽 연결 정보)$/ })
    .click();
  await expect(page.locator(".ga-board > svg")).toContainText("이지안 초안");
  await expect(page.getByRole("alert")).toContainText("다른 예시 사용자");
  await expect(page.getByRole("button", { name: "목업 저장" })).toBeDisabled();
  await page.getByRole("button", { name: "저장본 불러오기" }).click();
  await expect(page.locator(".ga-board > svg")).toContainText("한유진 저장본");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await person(page, "박서윤");
  await page.getByRole("link", { name: "전체 메뉴", exact: true }).click();
  await page.locator('a[href="/graphics/"]').first().click();
  await page.locator('[data-resource-id="graphics-0"]').click();
  await page
    .locator(
      ".resource-card-wrapper:has(> .resource-card[aria-pressed=true]), tr[data-state=selected]",
    )
    .getByRole("link", { name: /^(그래픽 에디터 열기|그래픽 연결 정보)$/ })
    .click();
  await expect(
    page.getByRole("button", { name: "텍스트", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "시작 구성", exact: true }),
  ).toBeDisabled();
  await layer(page, "이름").click();
  await expect(
    page.getByRole("textbox", { name: "문구", exact: true }),
  ).toBeDisabled();
});

test("PC·태블릿 화면 폭에서 넘침 없이 캔버스 비율·도크 토글·선택·속성 패널을 유지한다", async ({
  page,
}) => {
  await editor(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await expect(page.locator(".ga-mobile-tabs")).toHaveCount(0);
  await expect(page.locator(".ga-document-footer")).toHaveCount(0);
  for (const width of [1920, 1440, 1280, 1024, 820, 768]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      )
      .toBe(true);
    const bounds = await page.locator(".ga-board").boundingBox();
    if (!bounds) throw new Error("Missing board");
    expect(bounds.width / bounds.height).toBeCloseTo(16 / 9, 2);
    if (width === 1024) {
      await expect(page.locator(".ga-toolbar")).toBeVisible();
    }
    if (width === 1440 || width === 820) {
      await page.screenshot({
        path: `../../.local/v2/graphic-editor-validation/editor-${width}.png`,
        fullPage: false,
      });
    }
  }
  await page.setViewportSize({ width: 1280, height: 1000 });
  await layer(page, "이름").click();
  await expect(page.locator(".ga-selection-align")).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "문구", exact: true }),
  ).toHaveValue("김민서");
  await number(page, "X", 200);
  await expect(node(page, "이름")).toHaveAttribute("aria-pressed", "true");
  const toggleLeft = page.getByRole("button", {
    name: "레이어 패널 표시",
    exact: true,
  });
  const toggleRight = page.getByRole("button", {
    name: "속성 패널 표시",
    exact: true,
  });
  await toggleLeft.click();
  await expect(page.locator(".ga-layers")).toBeHidden();
  await toggleRight.click();
  await expect(page.locator(".ga-properties")).toBeHidden();
  await toggleLeft.click();
  await toggleRight.click();
  await expect(page.locator(".ga-layers")).toBeVisible();
  await expect(page.locator(".ga-properties")).toBeVisible();
  expect(errors).toEqual([]);
});

test("작업공간 전환은 같은 ID의 그래픽 초안을 분리하고 빈 공간의 직접 접근을 처리한다", async ({
  page,
}) => {
  await editor(page);
  await layer(page, "이름").click();
  await page
    .getByRole("textbox", { name: "문구", exact: true })
    .fill("보도팀 초안");
  await switchWorkWorkspace(page, /문화 제작팀/);
  await expect(page.locator(".ga-board > svg")).not.toContainText(
    "보도팀 초안",
  );
  await switchWorkWorkspace(page, /보도 제작팀/);
  await expect(page.locator(".ga-board > svg")).toContainText("보도팀 초안");
  await switchWorkWorkspace(page, "새 작업공간");
  await expect(page.locator(".ga-workbench")).toHaveCount(0);
  await switchWorkWorkspace(page, /보도 제작팀/);
  await expect(page.locator(".ga-board > svg")).toContainText("보도팀 초안");
});
