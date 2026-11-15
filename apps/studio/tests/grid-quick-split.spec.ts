import { expect, type Page, test } from "@playwright/test";

async function openGrid(page: Page) {
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page
    .getByRole("link", { name: "그리드 가이드", exact: true })
    .first()
    .click();
  await page
    .locator(".resource-card-wrapper")
    .first()
    .getByRole("link", { name: "그리드 에디터 열기", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "빠른 분할", exact: true }),
  ).toBeEnabled();
}
async function hoverAt(page: Page, x: number, y: number) {
  const box = await page.locator(".grid-board").boundingBox();
  if (!box) throw new Error("Board missing");
  const point = { x: box.x + x * box.width, y: box.y + y * box.height };
  await page.mouse.move(point.x, point.y);
  return point;
}

test("평행선 스냅·정지 상태 Alt 해제/복귀·Shift+Alt 분할·확대 거리 유지", async ({
  page,
}) => {
  await openGrid(page);
  await page.getByRole("button", { name: "빠른 분할", exact: true }).click();
  const line = page.locator(".grid-quick-split-line");
  // Cut the left column, then align a cut in the right column with it.
  await hoverAt(page, 0.25, 0.4);
  await page.keyboard.down("Shift");
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.locator(".grid-area")).toHaveCount(3);
  const box = await page.locator(".grid-board").boundingBox();
  if (!box) throw new Error("Missing board");
  const nearY = 0.4 + 6 / box.height;
  const freePosition = Math.round(nearY * 1080);
  await hoverAt(page, 0.75, nearY);
  await expect(line).toHaveAttribute("data-snapped", "true");
  await expect(line).toHaveText("스냅 · 432px");
  await page.keyboard.down("Alt");
  await expect(line).toHaveAttribute("data-snapped", "false");
  await expect(line).toHaveAttribute("data-position", String(freePosition));
  await page.keyboard.press("Enter");
  await expect(page.locator(".grid-area-dimensions").nth(2)).toHaveText(
    `960 × ${freePosition}`,
  );
  await page.keyboard.up("Alt");
  await page.keyboard.up("Shift");
  await page.keyboard.press("Control+z");
  await page.keyboard.down("Shift");
  await expect(line).toHaveAttribute("data-position", "432");
  await expect(line).toHaveAttribute("data-snapped", "true");
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.locator(".grid-area-dimensions")).toHaveText([
    "960 × 432",
    "960 × 648",
    "960 × 432",
    "960 × 648",
  ]);
  await page.keyboard.up("Shift");
  await page.keyboard.press("Control+z");
  await hoverAt(page, 0.75, nearY);
  await page.keyboard.down("Shift");
  await page.keyboard.down("Alt");
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.locator(".grid-area-dimensions").nth(2)).toHaveText(
    `960 × ${freePosition}`,
  );
  await page.keyboard.up("Alt");
  await page.keyboard.up("Shift");
  await page.keyboard.press("Control+z");
  for (let i = 0; i < 2; i++)
    await page.getByRole("button", { name: "확대", exact: true }).click();
  const zoomed = await page.locator(".grid-board").boundingBox();
  if (!zoomed) throw new Error("Missing zoomed board");
  await page.keyboard.down("Shift");
  await hoverAt(page, 0.55, 0.4 + 6 / zoomed.height);
  await expect(line).toHaveAttribute("data-snapped", "true");
  await hoverAt(page, 0.55, 0.4 + 10 / zoomed.height);
  await expect(line).toHaveAttribute("data-snapped", "false");
  await hoverAt(page, 0.55, 0.4 + 6 / zoomed.height);
  await page.keyboard.down("Alt");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(line).toHaveCount(0);
  await page.keyboard.up("Alt");
  await hoverAt(page, 0.55, 0.4 + 6 / zoomed.height);
  await expect(line).toHaveAttribute("data-snapped", "true");
  await page.screenshot({
    path: "../../.local/v2/grid-quick-snap/reference.png",
  });
  await page.keyboard.up("Shift");
});

test("빠른 분할: 커서 추종·정지 상태 Shift·연속 분할·한 단계 undo/redo·저장", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openGrid(page);
  const mode = page.getByRole("button", { name: "빠른 분할", exact: true });
  await mode.click();
  await expect(mode).toHaveAttribute("aria-pressed", "true");
  const line = page.locator(".grid-quick-split-line");
  await hoverAt(page, 0.25, 0.4);
  await expect(line).toHaveClass(/vertical/);
  await expect(line).toHaveAttribute("data-position", "480");
  await page.keyboard.down("Shift");
  await expect(line).toHaveClass(/horizontal/);
  await expect(line).toHaveAttribute("data-position", "432");
  await page.keyboard.up("Shift");
  await expect(line).toHaveClass(/vertical/);
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.locator(".grid-area")).toHaveCount(3);
  await expect(page.locator(".grid-area-dimensions")).toHaveText([
    "480 × 1080",
    "480 × 1080",
    "960 × 1080",
  ]);
  await hoverAt(page, 0.75, 0.4);
  await page.keyboard.down("Shift");
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(page.locator(".grid-area")).toHaveCount(4);
  await expect(page.locator(".grid-area-dimensions")).toHaveText([
    "480 × 1080",
    "480 × 1080",
    "960 × 432",
    "960 × 648",
  ]);
  await page.keyboard.press("Control+z");
  await expect(page.locator(".grid-area")).toHaveCount(3);
  await page.keyboard.press("Control+Shift+z");
  await expect(page.locator(".grid-area")).toHaveCount(4);
  await hoverAt(page, 0.75, 0.7);
  await page.screenshot({
    path: "../../.local/v2/grid-quick-split/reference-preview.png",
  });
  await page.keyboard.press("Escape");
  await expect(mode).toBeFocused();
  await expect(page.locator(".grid-quick-split")).toHaveCount(0);
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await page.getByRole("link", { name: "그리드 목록으로 돌아가기" }).click();
  await expect(
    page.locator(".resource-detail-panel .grid-preview-area"),
  ).toHaveCount(4);
  await page.getByRole("link", { name: "그리드 에디터 열기" }).first().click();
  await expect(page.locator(".grid-area")).toHaveCount(4);
  expect(errors).toEqual([]);
});

test("가장자리 거부·정확한 클릭 좌표·줌/스크롤·영역 선택 복귀", async ({
  page,
}) => {
  await openGrid(page);
  const mode = page.getByRole("button", { name: "빠른 분할", exact: true });
  await mode.click();
  await hoverAt(page, 0.01, 0.5);
  await expect(page.locator(".grid-quick-split-line")).toHaveAttribute(
    "data-valid",
    "false",
  );
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.locator(".grid-area")).toHaveCount(2);
  const pointer = await hoverAt(page, 0.25, 0.5);
  await page.mouse.down();
  await page.mouse.move(pointer.x + 30, pointer.y + 10);
  await page.mouse.up();
  await expect(page.locator(".grid-area")).toHaveCount(2);
  await hoverAt(page, 0.25, 0.5);
  await page.keyboard.down("Control");
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Control");
  await expect(page.locator(".grid-area")).toHaveCount(2);
  await page.mouse.down();
  await page.locator(".grid-quick-split").dispatchEvent("pointercancel");
  await page.mouse.up();
  await expect(page.locator(".grid-area")).toHaveCount(2);
  await page.mouse.click(10, 10, { button: "right" });
  await expect(page.locator(".grid-quick-split-line")).toHaveCount(0);
  for (let i = 0; i < 4; i++)
    await page.getByRole("button", { name: "확대", exact: true }).click();
  await page.locator(".grid-viewport").evaluate((el) => {
    el.scrollLeft = 120;
  });
  await expect(page.locator(".grid-quick-split-line")).toHaveCount(0);
  await hoverAt(page, 0.25, 0.3);
  await expect(page.locator(".grid-quick-split-line")).toHaveAttribute(
    "data-position",
    "480",
  );
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.locator(".grid-area")).toHaveCount(3);
  await mode.click();
  await page.locator(".grid-area").first().click();
  await expect(page.locator(".grid-area").first()).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator(".grid-boundary").first()).toHaveAttribute(
    "aria-disabled",
    "false",
  );
});

test("키보드 분할·입력 보호·포커스 상실 시 Shift 해제·모드 전환", async ({
  page,
}) => {
  await openGrid(page);
  const mode = page.getByRole("button", { name: "빠른 분할", exact: true });
  await mode.focus();
  await page.keyboard.press("Enter");
  const canvas = page.getByRole("button", { name: "빠른 분할 캔버스" });
  await expect(canvas).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".grid-quick-split-line")).toHaveAttribute(
    "data-position",
    "481",
  );
  await page.keyboard.press("Enter");
  await expect(page.locator(".grid-area")).toHaveCount(3);
  await page.keyboard.down("Shift");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(page.locator(".grid-quick-split-line")).toHaveCount(0);
  await page.keyboard.up("Shift");
  await hoverAt(page, 0.75, 0.5);
  await expect(page.locator(".grid-quick-split-line")).toHaveClass(/vertical/);
  await canvas.focus();
  await page.keyboard.press("Shift+Enter");
  await expect(page.locator(".grid-area")).toHaveCount(4);
  await page.keyboard.press("Control+z");
  await expect(page.locator(".grid-area")).toHaveCount(3);
  const input = page.getByLabel("영역 이름", { exact: true });
  await input.fill("편집할 이름");
  await input.press("Backspace");
  await expect(page.locator(".grid-area")).toHaveCount(3);
  await page
    .getByRole("button", { name: "여러 영역 선택", exact: true })
    .click();
  await expect(mode).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".grid-quick-split")).toHaveCount(0);
});
