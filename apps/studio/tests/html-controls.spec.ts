import { expect, type Page, test } from "@playwright/test";

async function createScoreboard(page: Page) {
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({ json: { token: "fixture", models: [], enabled: false } }),
  );
  await page.route("**/api/html-ai/generate", (route) => route.abort());
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/html-graphics/?create=html");
  const dialog = page.getByRole("dialog", {
    name: "새 HTML 그래픽",
    exact: true,
  });
  await dialog
    .getByLabel("HTML 그래픽 이름", { exact: true })
    .fill("하단 스코어보드 검사");
  await dialog
    .getByRole("button", { name: "HTML 그래픽 만들기", exact: true })
    .click();
  await expect(
    page.locator(".hg-preview-panel > .hg-viewport"),
  ).toHaveAttribute("data-phase", "ready");
}
const output = (page: Page) =>
  page.locator('.hg-runtime-frame[data-active="true"]').contentFrame();

test("새 기본 스코어보드의 자동 조작이 점수·구간·경기 종료와 연결되고 별도 예제 영역은 없다", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await createScoreboard(page);
  await expect(
    page.getByText("타이머·스코어보드 예제", { exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".hg-control-examples")).toHaveCount(0);
  const frame = output(page);
  await expect(frame.locator('[data-field="home"]')).toHaveText("0");
  await expect(frame.locator('[data-field="away"]')).toHaveText("0");
  await page.getByRole("button", { name: "홈 −1", exact: true }).click();
  await expect(frame.locator('[data-field="home"]')).toHaveText("0");
  await page.getByRole("button", { name: "홈 +1", exact: true }).click();
  await expect(frame.locator('[data-field="home"]')).toHaveText("1");
  await page.getByRole("button", { name: "원정 +1", exact: true }).click();
  await expect(frame.locator('[data-field="away"]')).toHaveText("1");
  await page.getByRole("button", { name: "후반", exact: true }).click();
  await expect(frame.locator('[data-field="round"]')).toHaveText("후반");
  await page
    .getByRole("button", { name: "경기 종료 · 꺼짐", exact: true })
    .press("Space");
  await expect(frame.locator(".result")).toBeVisible();
  await page.getByRole("button", { name: "점수 초기화", exact: true }).click();
  await expect(frame.locator('[data-field="home"]')).toHaveText("0");
  await expect(frame.locator('[data-field="away"]')).toHaveText("0");
  await expect(frame.locator(".result")).toBeHidden();
  await page.getByLabel("홈팀", { exact: true }).fill("서울 FC");
  await page.getByLabel("홈팀", { exact: true }).press("Enter");
  await expect(frame.locator('[data-field="homeName"]')).toHaveText("서울 FC");
  await page
    .getByRole("button", { name: "제작 영역 선택", exact: true })
    .click();
  const layout = page.getByRole("dialog", { name: "제작 영역", exact: true });
  await expect(layout.getByLabel("그리드", { exact: true })).toBeVisible();
  await layout.getByRole("button", { name: "취소", exact: true }).click();
  await page.screenshot({ path: info.outputPath("default-scoreboard.png") });
  expect(errors).toEqual([]);
});

test("신규 HTML 그래픽은 투명 하단 스코어보드와 읽을 수 있는 HTML·CSS·JS·입력 구조로 시작한다", async ({
  page,
}) => {
  await createScoreboard(page);
  const frame = output(page);
  await expect(frame.locator('[data-field="homeName"]')).toHaveText("HOME");
  await expect(frame.locator('[data-field="awayName"]')).toHaveText("AWAY");
  const geometry = await frame.locator(".scoreboard").evaluate((node) => {
    const board = node.getBoundingClientRect();
    return {
      x: board.x,
      y: board.y,
      width: board.width,
      height: board.height,
      canvasWidth: innerWidth,
      canvasHeight: innerHeight,
      background: getComputedStyle(node.ownerDocument.body).backgroundColor,
    };
  });
  expect(geometry.y).toBeGreaterThan(geometry.canvasHeight * 0.75);
  expect(geometry.width).toBeLessThan(geometry.canvasWidth * 0.4);
  expect(geometry.x).toBeGreaterThan(0);
  expect(geometry.background).toBe("rgba(0, 0, 0, 0)");
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "HTML 코드 보기", exact: true }),
  ).toContainText('data-field="homeName"');
  await page.getByRole("tab", { name: "CSS", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "CSS 코드 보기", exact: true }),
  ).toContainText("background: transparent");
  await page.getByRole("tab", { name: "JS", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "JS 코드 보기", exact: true }),
  ).toContainText("export default");
  await page.getByRole("tab", { name: "입력 구조", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "SCHEMA 코드 보기", exact: true }),
  ).toContainText('"controls"');
  await page.reload();
  await expect(output(page).locator('[data-field="homeName"]')).toHaveText(
    "HOME",
  );
});

test("아래 패널 높이를 핸들·키보드로 조절해 보관하고 기본 점수 조작 카드를 자동 배치한다", async ({
  page,
}, info) => {
  await createScoreboard(page);
  const handle = page.getByRole("separator", { name: "캔버스 아래 패널 높이" });
  const dock = page.locator(".hg-tools-dock");
  await expect(handle).toBeVisible();
  await handle.focus();
  await handle.press("Home");
  await expect(handle).toHaveAttribute("aria-valuenow", "180");
  const before = await dock.boundingBox();
  const grip = await handle.boundingBox();
  if (!grip) throw new Error("높이 조절 핸들이 없습니다.");
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    grip.x + grip.width / 2,
    grip.y + grip.height / 2 - 100,
    { steps: 8 },
  );
  await page.mouse.up();
  expect((await dock.boundingBox())?.height).toBeGreaterThan(
    (before?.height ?? 0) + 80,
  );
  await handle.press("End");
  const height = await handle.getAttribute("aria-valuenow");
  for (const name of ["단계", "검사", "입력값"]) {
    await page.getByRole("button", { name, exact: true }).click();
    await expect(handle).toHaveAttribute("aria-valuenow", height ?? "");
  }
  await page.reload();
  await expect(handle).toHaveAttribute("aria-valuenow", height ?? "");
  const home = page
    .locator(".html-control-card")
    .filter({ has: page.getByRole("button", { name: "홈 +1", exact: true }) });
  await expect(
    home.getByRole("button", { name: "홈 −1", exact: true }),
  ).toBeVisible();
  await expect(home.getByRole("status")).toHaveText("0");
  await expect(page.locator("#hg-home")).toHaveCount(0);
  await page.getByRole("button", { name: "전체 입력값", exact: true }).click();
  await expect(page.locator("#hg-home")).toBeVisible();
  await page.getByRole("button", { name: "기본 입력만", exact: true }).click();
  await expect(page.locator("#hg-home")).toHaveCount(0);
  await page.locator(".html-controls").scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("html-structured-tools.png") });
});
