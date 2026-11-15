import { expect, type Page, test } from "@playwright/test";
import {
  createGrid,
  gridLayout,
  gridMergeIssue,
  gridPixels,
  mergeGridAreas,
  moveGridBoundary,
  splitGridArea,
} from "../src/features/grid/grid-model";
import { switchWorkWorkspace } from "./workspace-navigation";

async function designer(page: Page) {
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page
    .getByRole("link", { name: "그리드 가이드", exact: true })
    .first()
    .click();
}
async function openGrid(page: Page) {
  await designer(page);
  await page.locator(".resource-card").first().click();
  await page
    .locator(".resource-card-wrapper")
    .first()
    .getByRole("link", { name: "그리드 에디터 열기", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "그리드 편집 작업대" }),
  ).toBeVisible();
  await expect(page.getByLabel("영역 이름", { exact: true })).toBeEditable({
    timeout: 30000,
  });
}

test("분할선을 클릭해 삭제하고 Delete·Backspace·되돌리기·다시 실행과 입력 보호를 확인한다", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openGrid(page);
  const remove = page.getByRole("button", { name: "분할선 삭제", exact: true });
  const line = page.getByRole("slider", { name: "세로 분할선 1" });
  await expect(remove).toBeDisabled();
  await line.click();
  await expect(line).toHaveAttribute("data-selected", "true");
  await expect(remove).toBeEnabled();
  await page.screenshot({
    path: "../../.local/v2/grid-boundary-deletion/selected.png",
  });
  const name = page.getByLabel("영역 이름", { exact: true });
  await name.focus();
  await name.press("End");
  await name.press("Backspace");
  await name.press("Delete");
  await expect(page.locator(".grid-boundary")).toHaveCount(1);
  await line.click();
  await remove.click();
  await expect(page.locator(".grid-boundary")).toHaveCount(0);
  await expect(page.locator(".grid-area")).toHaveCount(1);
  await expect(page.locator(".grid-area")).toBeFocused();
  await expect(remove).toBeDisabled();
  await page.keyboard.press("Control+z");
  await expect(line).toBeVisible();
  await page.keyboard.press("Control+Shift+z");
  await expect(page.locator(".grid-boundary")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await line.click();
  await page.keyboard.press("Delete");
  await expect(page.locator(".grid-boundary")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await line.focus();
  await page.keyboard.press("Backspace");
  await expect(page.locator(".grid-boundary")).toHaveCount(0);
  await expect(page.locator(".grid-area-dimensions")).toHaveText("1920 × 1080");
  expect(errors).toEqual([]);
});

test("4분할의 선택한 선만 삭제하고 다른 선·영역을 유지하며 저장 미리보기에 반영한다", async ({
  page,
}) => {
  await openGrid(page);
  await page.getByRole("button", { name: "기본 분할", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "기본 분할 선택" });
  await dialog.getByRole("button", { name: /4분할/ }).click();
  await dialog.getByRole("button", { name: "분할 적용", exact: true }).click();
  const lines = page.locator(".grid-boundary.vertical");
  await lines.first().click();
  await page.getByRole("button", { name: "분할선 삭제", exact: true }).click();
  await expect(page.locator(".grid-area")).toHaveCount(3);
  await expect(lines).toHaveCount(1);
  await expect(lines).toHaveAttribute("aria-valuenow", "960");
  for (const number of [3, 4])
    await expect(
      page
        .getByRole("button", { name: `영역 선택: 영역 ${number}` })
        .locator(".grid-area-dimensions"),
    ).toHaveText("960 × 540");
  await expect(
    page
      .getByRole("button", { name: "영역 선택: 합친 영역" })
      .locator(".grid-area-dimensions"),
  ).toHaveText("1920 × 540");
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await page.getByRole("link", { name: "그리드 목록으로 돌아가기" }).click();
  await expect(
    page.locator(".resource-detail-panel .grid-preview-area"),
  ).toHaveCount(3);
  await page.locator('a[href="/grids/grids-0/edit/"]').click();
  await expect(page.locator(".grid-area")).toHaveCount(3);
  await expect(
    page.getByRole("button", { name: "분할선 삭제", exact: true }),
  ).toBeDisabled();
});

test("T자 분할선 삭제는 맞닿은 구획을 이어 주며 영역 선택 후에는 삭제 단축키를 적용하지 않는다", async ({
  page,
}) => {
  await openGrid(page);
  await page.getByRole("button", { name: "영역 선택: 오른쪽 화면" }).click();
  await page
    .getByRole("button", { name: "가로로 나누기", exact: true })
    .click();
  await expect(page.locator(".grid-area")).toHaveCount(3);
  const line = page.getByRole("slider", { name: "세로 분할선 1" });
  await line.click({ position: { x: 8, y: 12 } });
  await page.getByRole("button", { name: "영역 선택: 왼쪽 화면" }).click();
  await expect(
    page.getByRole("button", { name: "분할선 삭제", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Delete");
  await expect(page.locator(".grid-area")).toHaveCount(3);
  await line.click({ position: { x: 8, y: 12 } });
  await page.keyboard.press("Delete");
  await expect(page.locator(".grid-area")).toHaveCount(2);
  await expect(page.locator(".grid-boundary.vertical")).toHaveCount(0);
  await expect(page.locator(".grid-boundary.horizontal")).toHaveCount(1);
  await expect(page.locator(".grid-area-dimensions")).toHaveText([
    "1920 × 540",
    "1920 × 540",
  ]);
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.locator(".grid-area")).toHaveCount(3);
  await expect(line).toBeVisible();
});

test("분수 분할은 공유 경계를 유지하고 선택한 영역 안에서만 나뉜다", () => {
  const doc = createGrid("columns", 1919, 1079);
  const firstLine = gridLayout(doc.root).boundaries[0];
  if (!firstLine) throw new Error("Missing boundary");
  const moved = moveGridBoundary(doc, firstLine.node.id, 1 / 3);
  const split = splitGridArea(moved, "right", "y");
  const boxes = gridLayout(split.root).areas.map((area) =>
    gridPixels(area, split),
  );
  expect(boxes).toHaveLength(3);
  const [left, top, bottom] = boxes;
  if (!left || !top || !bottom) throw new Error("Expected three areas");
  expect(left.x + left.width).toBe(top.x);
  expect(top.x).toBe(bottom.x);
  expect(top.y + top.height).toBe(bottom.y);
  expect(boxes.reduce((sum, box) => sum + box.width * box.height, 0)).toBe(
    1919 * 1079,
  );
  expect(gridLayout(doc.root).boundaries[0]?.node.ratio).toBe(0.5);
});

test("상위 선을 움직여도 안쪽 선의 문서 좌표는 고정되고 다른 선을 넘지 않는다", () => {
  for (const axis of ["x", "y"] as const) {
    const two = splitGridArea(createGrid("empty"), "root", axis);
    const second = gridLayout(two.root).areas[1];
    if (!second) throw new Error("Missing second area");
    const three = splitGridArea(two, second.node.id, axis);
    const [primary, secondary] = gridLayout(three.root).boundaries;
    if (!primary || !secondary) throw new Error("Missing boundaries");
    const position = (doc: typeof three, id: string) => {
      const line = gridLayout(doc.root).boundaries.find(
        (entry) => entry.node.id === id,
      );
      if (!line) throw new Error("Missing boundary");
      return axis === "x"
        ? line.x + line.width * line.node.ratio
        : line.y + line.height * line.node.ratio;
    };
    const moved = moveGridBoundary(three, primary.node.id, 0.6);
    expect(position(moved, primary.node.id)).toBeCloseTo(0.6);
    expect(position(moved, secondary.node.id)).toBeCloseTo(0.75);
    const stopped = moveGridBoundary(moved, primary.node.id, 0.99);
    expect(position(stopped, secondary.node.id)).toBeCloseTo(0.75);
    expect(position(stopped, primary.node.id)).toBeLessThan(0.75);
    const boxes = gridLayout(stopped.root).areas.map((area) =>
      gridPixels(area, stopped),
    );
    expect(boxes.every((box) => box.width > 0 && box.height > 0)).toBe(true);
    expect(boxes.reduce((sum, box) => sum + box.width * box.height, 0)).toBe(
      1920 * 1080,
    );
  }
});

test("4분할의 같은 위치에 있는 선도 독립 이동하고 T자 경계는 빈틈없이 유지한다", () => {
  for (const axis of ["x", "y"] as const) {
    const doc = createGrid("four");
    const lines = gridLayout(doc.root).boundaries.filter(
      (line) => line.node.axis === axis,
    );
    const [first, second] = lines;
    if (!first || !second) throw new Error("Missing independent lines");
    const moved = moveGridBoundary(doc, first.node.id, 0.6);
    const unchangedIds = [...second.node.before, ...second.node.after];
    const original = gridLayout(doc.root)
      .areas.filter((area) => unchangedIds.includes(area.node.id))
      .map((area) => area.node);
    expect(
      gridLayout(moved.root)
        .areas.filter((area) => unchangedIds.includes(area.node.id))
        .map((area) => area.node),
    ).toEqual(original);
    expect(
      gridLayout(moved.root).boundaries.find(
        (line) => line.node.id === second.node.id,
      )?.node.ratio,
    ).toBe(0.5);
    const t = gridLayout(moved.root).boundaries.find(
      (line) => line.node.axis !== axis,
    );
    if (!t) throw new Error("Missing T junction");
    const adjusted = moveGridBoundary(moved, t.node.id, 0.7);
    const boxes = gridLayout(adjusted.root).areas.map((area) =>
      gridPixels(area, adjusted),
    );
    expect(boxes.reduce((sum, box) => sum + box.width * box.height, 0)).toBe(
      1920 * 1080,
    );
    for (let i = 0; i < boxes.length; i++)
      for (const other of boxes.slice(i + 1)) {
        const box = boxes[i];
        if (!box) throw new Error("Missing area");
        expect(
          Math.min(box.x + box.width, other.x + other.width) <=
            Math.max(box.x, other.x) ||
            Math.min(box.y + box.height, other.y + other.height) <=
              Math.max(box.y, other.y),
        ).toBe(true);
      }
  }
});

test("선택 합치기는 직사각형만 허용하고 떨어짐·모서리·ㄴ자·구멍·잘못된 선택을 차단한다", () => {
  const four = createGrid("four");
  for (const ids of [
    [],
    ["a"],
    ["a", "a"],
    ["a", "missing"],
    ["a", "d"],
    ["a", "b", "c"],
  ]) {
    expect(gridMergeIssue(four, ids)).not.toBeNull();
    expect(mergeGridAreas(four, ids)).toBe(four);
  }
  const originalBottom = gridLayout(four.root)
    .areas.slice(2)
    .map((area) => area.node);
  const merged = mergeGridAreas(four, ["a", "b"]);
  const layout = gridLayout(merged.root);
  expect(layout.areas).toHaveLength(3);
  const mergedArea = layout.areas[0];
  if (!mergedArea) throw new Error("Missing merged area");
  expect(gridPixels(mergedArea, merged)).toEqual({
    x: 0,
    y: 0,
    width: 1920,
    height: 540,
  });
  expect(layout.areas.slice(1).map((area) => area.node)).toEqual(
    originalBottom,
  );
  expect(
    gridLayout(mergeGridAreas(four, ["a", "b", "c", "d"]).root).areas,
  ).toHaveLength(1);
  const nine: typeof four = {
    ...four,
    root: {
      kind: "layout",
      cells: Array.from({ length: 9 }, (_, i) => ({
        id: `${i}`,
        name: `${i}`,
        kind: "area",
        x: (i % 3) / 3,
        y: Math.floor(i / 3) / 3,
        width: 1 / 3,
        height: 1 / 3,
      })),
    },
  };
  for (const ids of [
    ["0", "2"],
    ["0", "1", "2", "3", "5", "6", "7", "8"],
  ]) {
    expect(gridMergeIssue(nine, ids)).not.toBeNull();
    expect(mergeGridAreas(nine, ids)).toBe(nine);
  }
  expect(gridMergeIssue(nine, ["0", "1", "3", "4"])).toBeNull();
  const full = mergeGridAreas(
    nine,
    Array.from({ length: 9 }, (_, i) => `${i}`),
  );
  const fullArea = gridLayout(full.root).areas[0];
  if (!fullArea) throw new Error("Missing full area");
  expect(gridPixels(fullArea, full)).toEqual({
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
  });
});

test("Ctrl·Shift로 합칠 영역을 선택하고 잘못된 모양 안내·합치기·되돌리기·모바일 선택", async ({
  page,
}) => {
  await openGrid(page);
  await page.getByRole("button", { name: "기본 분할", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "기본 분할 선택" });
  await dialog.getByRole("button", { name: /4분할/ }).click();
  await dialog.getByRole("button", { name: "분할 적용", exact: true }).click();
  const area = (number: number) =>
    page.getByRole("button", {
      name: `영역 선택: 영역 ${number}`,
      exact: true,
    });
  const merge = page.getByRole("button", {
    name: "선택 영역 합치기",
    exact: true,
  });
  const layout = page.locator(".grid-editor-layout");
  const initialLayout = await layout.boundingBox();
  if (!initialLayout) throw new Error("Missing grid layout");
  const assertLayoutStayed = async (initialTop: number) => {
    const currentTop = await layout.evaluate(
      (element) => element.getBoundingClientRect().top + window.scrollY,
    );
    expect(currentTop).toBeCloseTo(initialTop, 1);
  };
  const initialTop =
    initialLayout.y + (await page.evaluate(() => window.scrollY));
  await expect(merge).toBeDisabled();
  await area(4).click({ modifiers: ["Control"] });
  await expect(page.locator('.grid-area[aria-pressed="true"]')).toHaveCount(2);
  await expect(merge).toBeDisabled();
  const warning = page.locator(".grid-merge-warning");
  const notice = page.locator(".grid-selection-notice");
  await expect(warning).toContainText("모서리만 닿은");
  await assertLayoutStayed(initialTop);
  await expect(page.locator(".grid-selection-note")).toHaveCount(0);
  const assertBottomWarning = async () => {
    const bounds = await notice.boundingBox();
    const viewport = page.viewportSize();
    if (!bounds || !viewport) throw new Error("Missing floating warning");
    expect(bounds.x).toBeGreaterThanOrEqual(12);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width - 12);
    expect(viewport.height - bounds.y - bounds.height).toBeCloseTo(20, 0);
  };
  await assertBottomWarning();
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/grid-warning-desktop.png",
  });
  await page.getByRole("button", { name: "합치기 경고 닫기" }).click();
  await expect(warning).toHaveCount(0);
  await expect(area(1)).toBeFocused();
  await expect(merge).toBeDisabled();
  await area(2).click({ modifiers: ["Shift"] });
  await assertLayoutStayed(initialTop);
  await expect(page.locator('.grid-area[aria-pressed="true"]')).toHaveCount(3);
  await expect(merge).toBeDisabled();
  await expect(warning).toContainText("직사각형");
  await area(4).click({ modifiers: ["Control"] });
  await expect(merge).toBeEnabled();
  await expect(warning).toHaveCount(0);
  await expect(notice).toContainText("하나의 직사각형으로 합칠 수 있습니다");
  await assertBottomWarning();
  await assertLayoutStayed(initialTop);
  await merge.click();
  await expect(page.locator(".grid-area")).toHaveCount(3);
  await expect(
    page
      .getByRole("button", { name: "영역 선택: 합친 영역" })
      .locator(".grid-area-dimensions"),
  ).toHaveText("1920 × 540");
  for (const n of [3, 4])
    await expect(area(n).locator(".grid-area-dimensions")).toHaveText(
      "960 × 540",
    );
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/grid-merged-desktop.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.locator(".grid-area")).toHaveCount(4);
  await page.setViewportSize({ width: 390, height: 844 });
  await area(1).click();
  await page
    .getByRole("button", { name: "여러 영역 선택", exact: true })
    .click();
  const mobileTop = await layout.evaluate(
    (element) => element.getBoundingClientRect().top + window.scrollY,
  );
  await area(4).click();
  await expect(warning).toContainText("모서리만 닿은");
  await assertLayoutStayed(mobileTop);
  await assertBottomWarning();
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/grid-warning-mobile.png",
  });
  await area(4).click();
  await expect(warning).toHaveCount(0);
  await area(3).click();
  await expect(merge).toBeEnabled();
  await expect(notice).toContainText("2개 영역 선택");
  await assertBottomWarning();
  await assertLayoutStayed(mobileTop);
  await notice.getByRole("button", { name: "선택 해제" }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.locator('.grid-area[aria-pressed="true"]')).toHaveCount(1);
  await assertLayoutStayed(mobileTop);
  await area(3).click();
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/grid-multiple-mobile.png",
    fullPage: true,
  });
  await merge.click();
  await expect(page.locator(".grid-area")).toHaveCount(3);
  await expect(
    page
      .getByRole("button", { name: "영역 선택: 합친 영역" })
      .locator(".grid-area-dimensions"),
  ).toHaveText("960 × 1080");
});

test("선택한 분할선만 이동하고 1px·Shift 10px 및 영역 크기를 즉시 표시한다", async ({
  page,
}) => {
  await openGrid(page);
  await page.getByRole("button", { name: "영역 선택: 오른쪽 화면" }).click();
  await page
    .getByRole("button", { name: "세로로 나누기", exact: true })
    .click();
  const first = page.getByRole("slider", { name: "세로 분할선 1" });
  const second = page.getByRole("slider", { name: "세로 분할선 2" });
  const board = await page.locator(".grid-board").boundingBox();
  if (!board) throw new Error("Missing board");
  await page.mouse.move(board.x + board.width / 2, board.y + board.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    board.x + board.width * 0.6,
    board.y + board.height / 2,
    { steps: 8 },
  );
  await page.mouse.up();
  await expect(first).toHaveAttribute("aria-valuenow", "1152");
  await expect(second).toHaveAttribute("aria-valuenow", "1440");
  const dimensions = page.locator(
    '.grid-area[aria-pressed="true"] .grid-area-dimensions',
  );
  await expect(dimensions).toHaveText("288 × 1080");
  await first.focus();
  await page.keyboard.press("ArrowRight");
  await expect(first).toHaveAttribute("aria-valuenow", "1153");
  await expect(second).toHaveAttribute("aria-valuenow", "1440");
  await expect(dimensions).toHaveText("287 × 1080");
  await page.getByRole("button", { name: "확대", exact: true }).click();
  await first.focus();
  await page.keyboard.press("Shift+ArrowRight");
  await expect(first).toHaveAttribute("aria-valuenow", "1163");
  await expect(second).toHaveAttribute("aria-valuenow", "1440");
  await expect(dimensions).toHaveText("277 × 1080");
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(first).toHaveAttribute("aria-valuenow", "1153");
});

test("카드·표·상세·확대 미리보기에서 가로·세로·정사각형 해상도 비율을 유지한다", async ({
  page,
}) => {
  await openGrid(page);
  await page.getByLabel("화면 너비", { exact: true }).fill("1080");
  await page.getByLabel("화면 너비", { exact: true }).press("Enter");
  await page.getByLabel("화면 높이", { exact: true }).fill("1920");
  await page.getByLabel("화면 높이", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await page.getByRole("link", { name: "그리드 목록으로 돌아가기" }).click();
  const ratioOf = async (selector: string, ratio: number) => {
    const rect = await page.locator(selector).boundingBox();
    if (!rect) throw new Error(`Missing preview ${selector}`);
    expect(rect.width / rect.height).toBeCloseTo(ratio, 2);
  };
  for (const width of [1920, 1440, 820, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    const sheet = page.getByRole("dialog", { name: /뉴스 기본/ });
    if (await sheet.isVisible())
      await page.getByRole("button", { name: "상세 패널 닫기" }).click();
    await ratioOf(
      '.resource-card[data-resource-id="grids-0"] .grid-preview-sheet',
      1080 / 1920,
    );
    await ratioOf(
      '.resource-card[data-resource-id="grids-1"] .grid-preview-sheet',
      16 / 9,
    );
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole("button", { name: "목록 보기", exact: true }).click();
  await page.locator('button[data-resource-id="grids-0"]').click();
  await ratioOf(
    'button[data-resource-id="grids-0"] .grid-preview-sheet',
    1080 / 1920,
  );
  await ratioOf(".resource-detail-panel .grid-preview-sheet", 1080 / 1920);
  await page.getByRole("button", { name: "크게 보기", exact: true }).click();
  await ratioOf(".resource-preview-dialog .grid-preview-sheet", 1080 / 1920);
  await page.screenshot({
    path: "../../.local/v2/navigation-preview/grid-portrait-preview.png",
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await page.locator('a[href="/grids/grids-0/edit/"]').click();
  await page.getByLabel("화면 높이", { exact: true }).fill("1080");
  await page.getByLabel("화면 높이", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await page.getByRole("link", { name: "그리드 목록으로 돌아가기" }).click();
  await ratioOf(".resource-detail-panel .grid-preview-sheet", 1);
});

test("영역 선택·나누기·키보드 경계 이동과 되돌리기, 목록 왕복 및 저장 미리보기", async ({
  page,
}) => {
  const errors: string[] = [];
  const api: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (request.url().includes("/api/")) api.push(request.url());
  });
  await openGrid(page);
  const originalTitle = await page
    .getByRole("heading", { level: 1 })
    .innerText();
  await expect(page.locator(".grid-area")).toHaveCount(2);
  await page.getByRole("button", { name: "영역 선택: 오른쪽 화면" }).click();
  await page
    .getByRole("button", { name: "가로로 나누기", exact: true })
    .click();
  await expect(page.locator(".grid-area")).toHaveCount(3);
  await page.getByLabel("영역 이름", { exact: true }).fill("인터뷰 오른쪽 위");
  await page
    .getByLabel("그리드 이름", { exact: true })
    .fill("검토용 인터뷰 가이드");
  const boundary = page.getByRole("slider", { name: "세로 분할선 1" });
  await boundary.focus();
  await page.keyboard.press("ArrowRight");
  await expect(boundary).toHaveAttribute("aria-valuenow", "961");
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(boundary).toHaveAttribute("aria-valuenow", "960");
  await page.getByRole("button", { name: "다시 실행", exact: true }).click();
  await expect(boundary).toHaveAttribute("aria-valuenow", "961");
  await expect(page.locator(".grid-editor-status")).toContainText(
    "미저장 · 초안 보관됨",
  );
  await page.getByRole("link", { name: "그리드 목록으로 돌아가기" }).click();
  await expect(
    page
      .getByRole("complementary", { name: "상세 패널" })
      .getByRole("heading", { name: originalTitle, exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".resource-detail-panel .grid-preview-area"),
  ).toHaveCount(2);
  await page
    .locator(".resource-card-wrapper")
    .first()
    .getByRole("link", { name: "그리드 에디터 열기", exact: true })
    .click();
  await expect(page.getByLabel("그리드 이름", { exact: true })).toHaveValue(
    "검토용 인터뷰 가이드",
  );
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "인터뷰 오른쪽 위",
  );
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "목업 저장", exact: true }),
  ).toBeDisabled();
  await page.getByRole("link", { name: "그리드 목록으로 돌아가기" }).click();
  await expect(
    page
      .getByRole("complementary", { name: "상세 패널" })
      .getByRole("heading", { name: "검토용 인터뷰 가이드", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".resource-detail-panel .grid-preview-area"),
  ).toHaveCount(3);
  expect(errors).toEqual([]);
  expect(api).toEqual([]);
});

test("분할선 드래그는 한 번에 되돌리며 숫자 입력과 가이드 설정을 반영한다", async ({
  page,
}) => {
  await openGrid(page);
  const boundary = page.getByRole("slider", { name: "세로 분할선 1" });
  const board = await page.locator(".grid-board").boundingBox();
  if (!board) throw new Error("Grid board is missing");
  await page.mouse.move(board.x + board.width / 2, board.y + board.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    board.x + board.width * 0.65,
    board.y + board.height / 2,
    { steps: 8 },
  );
  await page.mouse.up();
  await expect(boundary).toHaveAttribute("aria-valuenow", "1248");
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(boundary).toHaveAttribute("aria-valuenow", "960");
  await page.getByLabel("분할선 위치 (px)").fill("768");
  await page.getByLabel("분할선 위치 (px)").press("Enter");
  await expect(boundary).toHaveAttribute("aria-valuenow", "768");
  await page.getByLabel("화면 너비", { exact: true }).fill("0");
  await page.getByLabel("화면 너비", { exact: true }).press("Enter");
  await expect(page.getByRole("alert")).toContainText("240–7680");
  await expect(page.getByLabel("화면 너비", { exact: true })).toHaveValue(
    "1920",
  );
  await page.getByLabel("안전 여백 (%)").fill("10");
  await page.getByLabel("안전 여백 (%)").press("Enter");
  const safeTop = await page
    .locator(".grid-safe-overlay")
    .evaluate((el) => Number.parseFloat(getComputedStyle(el).top));
  expect(safeTop).toBeCloseTo(board.height * 0.1, 1);
  await page.getByLabel("안전 영역 표시").uncheck();
  await expect(page.locator(".grid-safe-overlay")).toHaveCount(0);
  await page.getByLabel("참고 격자", { exact: true }).selectOption("4");
  await expect(page.locator(".grid-guide-overlay")).toBeVisible();
  await page
    .getByRole("button", { name: "영역 선택: 오른쪽 화면" })
    .click({ modifiers: ["Control"] });
  await page
    .getByRole("button", { name: "선택 영역 합치기", exact: true })
    .click();
  await expect(page.locator(".grid-area")).toHaveCount(1);
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.locator(".grid-area")).toHaveCount(2);
});

test("상단 참고이미지 버튼으로 불러오기·교체·되돌리기와 잘못된 파일 안내", async ({
  page,
}) => {
  await openGrid(page);
  const chooser = page.waitForEvent("filechooser");
  const reference = page.getByRole("button", {
    name: "참고이미지",
    exact: true,
  });
  await reference.click();
  await (await chooser).setFiles({
    name: "reference.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPRsAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  await expect(
    page.getByRole("img", { name: "참고 이미지: reference.png" }),
  ).toBeVisible();
  await expect(page.locator(".grid-reference-image")).toHaveCSS(
    "opacity",
    "0.5",
  );
  const replacement = page.waitForEvent("filechooser");
  await reference.click();
  await (await replacement).setFiles({
    name: "replacement.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPRsAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  await expect(
    page.getByRole("img", { name: "참고 이미지: replacement.png" }),
  ).toBeVisible();
  await page.screenshot({
    path: "../../.local/v2/grid-reference-toolbar/reference.png",
  });
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(
    page.getByRole("img", { name: "참고 이미지: reference.png" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.locator(".grid-reference-image")).toHaveCount(0);
  await expect(reference).toBeVisible();
  await page.getByLabel("참고 이미지 파일").setInputFiles({
    name: "invalid.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from("<svg/>"),
  });
  await expect(page.locator(".grid-editor-status [role=status]")).toContainText(
    "8MB 이하",
  );
});

test("직접 분할의 숫자·미리보기·검증·취소·적용·되돌리기를 확인한다", async ({
  page,
}) => {
  await openGrid(page);
  const opener = page.getByRole("button", { name: "기본 분할", exact: true });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "기본 분할 선택" });
  const columns = dialog.getByLabel("가로 칸 수", { exact: true });
  const rows = dialog.getByLabel("세로 칸 수", { exact: true });
  const apply = dialog.getByRole("button", { name: "분할 적용", exact: true });
  await columns.fill("5");
  await rows.fill("4");
  await expect(
    dialog
      .getByRole("img", { name: "직접 분할 그리드 예시 미리보기" })
      .locator(".grid-preview-area"),
  ).toHaveCount(20);
  await expect(page.locator(".grid-board .grid-area")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(columns).toHaveValue("5");
  await expect(rows).toHaveValue("4");
  for (const invalid of ["", "0", "65", "1.5"]) {
    await columns.fill(invalid);
    await expect(apply).toBeDisabled();
    await expect(dialog.getByRole("alert")).toContainText("1–64");
  }
  await columns.fill("5");
  await page.screenshot({
    path: "../../.local/v2/grid-tools/custom-preset.png",
  });
  await apply.click();
  await expect(page.locator(".grid-area")).toHaveCount(20);
  await expect(page.locator(".grid-area-dimensions")).toHaveText(
    Array(20).fill("384 × 270"),
  );
  await page
    .getByRole("button", { name: "세로로 나누기", exact: true })
    .click();
  await expect(page.locator(".grid-area")).toHaveCount(21);
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.locator(".grid-area")).toHaveCount(20);
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.locator(".grid-area")).toHaveCount(2);
});

test("기본 분할 모달은 취소·바깥 클릭·Escape로 원본과 초점을 유지한다", async ({
  page,
}) => {
  await openGrid(page);
  const opener = page.getByRole("button", { name: "기본 분할", exact: true });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "기본 분할 선택" });
  await dialog.getByRole("button", { name: /4분할/ }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expect(page.locator(".grid-area")).toHaveCount(2);
  await opener.click();
  await page
    .locator('[data-slot="dialog-overlay"]')
    .click({ position: { x: 4, y: 4 } });
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await opener.click();
  await dialog.getByRole("button", { name: /4분할/ }).click();
  await dialog.getByRole("button", { name: "분할 적용", exact: true }).click();
  await expect(page.locator(".grid-area")).toHaveCount(4);
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.locator(".grid-area")).toHaveCount(2);
});

test("새 그리드의 세로 크기와 분할 입력은 취소 후 유지하고 빈 공간에서 만들 수 있다", async ({
  page,
}) => {
  await designer(page);
  await page.getByRole("button", { name: "작업공간 선택" }).click();
  await page.getByRole("menuitem", { name: "새 작업공간" }).click();
  await page
    .getByRole("link", { name: "그리드 가이드", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "새 그리드", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "새 그리드", exact: true });
  await dialog.getByLabel("그리드 이름", { exact: true }).fill("세로 인터뷰");
  await dialog.getByLabel("화면 크기").selectOption("1080x1920");
  await dialog.getByLabel("기본 분할", { exact: true }).selectOption("lower");
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await expect(page.locator(".resource-card")).toHaveCount(0);
  await page.getByRole("button", { name: "새 그리드", exact: true }).click();
  await expect(dialog.getByLabel("화면 크기")).toHaveValue("1080x1920");
  await expect(dialog.getByLabel("기본 분할", { exact: true })).toHaveValue(
    "lower",
  );
  await dialog
    .getByRole("button", { name: "그리드 만들기", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "세로 인터뷰", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".grid-area")).toHaveCount(2);
  await expect(page.getByLabel("화면 높이", { exact: true })).toHaveValue(
    "1920",
  );
  const bounds = await page.locator(".grid-board").boundingBox();
  if (!bounds) throw new Error("Grid board is missing");
  expect(bounds.width / bounds.height).toBeCloseTo(1080 / 1920, 2);
});

test("직접 URL 권한·다른 작업공간과 여섯 화면 폭을 확인한다", async ({
  page,
}) => {
  await page.goto("/grids/grids-0/edit/");
  await expect(page.locator(".grid-editor-page")).toHaveCount(0);
  await openGrid(page);
  const path = new URL(page.url()).pathname;
  for (const width of [1920, 1440, 1280, 960, 820, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await expect(
      page.getByRole("button", { name: "목업 저장", exact: true }),
    ).toBeVisible();
    const bounds = await page.locator(".grid-board").boundingBox();
    if (!bounds) throw new Error("Grid board is missing");
    expect(bounds.width / bounds.height).toBeCloseTo(16 / 9, 2);
    const sizes = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(sizes.scroll).toBeLessThanOrEqual(sizes.client + 1);
    if ([1440, 390].includes(width))
      await page.screenshot({
        path: `../../.local/v2/navigation-preview/grid-editor-${width}.png`,
        fullPage: true,
      });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByLabel("영역 이름", { exact: true }).fill("보도팀에서만 변경");
  await switchWorkWorkspace(page, /문화 제작팀/);
  expect(new URL(page.url()).pathname).toBe(path);
  await expect(page.getByLabel("영역 이름", { exact: true })).not.toHaveValue(
    "보도팀에서만 변경",
  );
  await switchWorkWorkspace(page, /보도 제작팀/);
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "보도팀에서만 변경",
  );
  await page.goto("/grids/missing-grid/edit/");
  await expect(page.locator(".grid-editor-page")).toHaveCount(0);
});

test("사용자별 임시 편집을 분리하고 다른 사용자의 저장본 덮어쓰기를 막는다", async ({
  page,
}) => {
  await openGrid(page);
  await page.getByLabel("영역 이름", { exact: true }).fill("지안의 임시 편집");
  await expect(page.locator(".grid-editor-status")).toContainText(
    "미저장 · 초안 보관됨",
  );
  const reopen = async (name: string) => {
    await page.getByRole("button", { name: "예시 사용자 전환" }).click();
    await page.getByRole("menuitem", { name: new RegExp(name) }).click();
    await page
      .getByRole("link", { name: "그리드 가이드", exact: true })
      .first()
      .click();
    await page.locator(".resource-card").first().click();
    await page
      .locator(".resource-card-wrapper")
      .first()
      .getByRole("link", { name: "그리드 에디터 열기", exact: true })
      .click();
    await expect(page.getByLabel("영역 이름", { exact: true })).toBeEditable({
      timeout: 30000,
    });
  };
  await reopen("오수빈");
  await expect(page.getByLabel("영역 이름", { exact: true })).not.toHaveValue(
    "지안의 임시 편집",
  );
  await page
    .getByLabel("영역 이름", { exact: true })
    .fill("수빈의 저장된 영역");
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await reopen("이지안");
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "지안의 임시 편집",
  );
  await expect(page.getByRole("alert")).toContainText(
    "다른 예시 사용자가 저장본을 변경했습니다",
  );
  await expect(
    page.getByRole("button", { name: "목업 저장", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "저장본 불러오기", exact: true })
    .click();
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "수빈의 저장된 영역",
  );
});
