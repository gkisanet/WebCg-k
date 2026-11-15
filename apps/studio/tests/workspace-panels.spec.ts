import { expect, type Page, test } from "@playwright/test";

const route = "/playout/workspace-preview/";
const body = (page: Page, id: string) =>
  page.locator(`[data-panel-body="${id}"]`);
async function preset(page: Page, name: string) {
  await page
    .getByRole("button", { name: "워크스페이스 보기", exact: true })
    .click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
async function openPanel(page: Page, name: string) {
  await page.getByRole("button", { name: "패널 열기", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
async function movePanel(page: Page, name: string, location: string) {
  await page
    .getByRole("button", { name: `${name} 패널 메뉴`, exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: `${location}로 이동`, exact: true })
    .click();
}
async function settings(page: Page, section: string) {
  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "작업 설정", exact: true });
  await dialog.getByRole("button", { name: section, exact: true }).click();
  return dialog;
}
async function checkGeometry(page: Page) {
  await expect(page.locator(".panel-workspace")).toBeVisible();
  const problems = await page.evaluate(() => {
    const errors: string[] = [];
    const area = document
      .querySelector(".panel-workspace")
      ?.getBoundingClientRect();
    if (!area || area.height < 100) return ["workspace height"];
    if (
      document.documentElement.scrollWidth > innerWidth + 1 ||
      document.documentElement.scrollHeight > innerHeight + 1
    )
      errors.push("page overflow");
    const nodes = [
      ...document.querySelectorAll<HTMLElement>(
        ".pw-group-heading,.pw-panel-body:not([hidden]),.pw-monitors,.wp-monitor,.wp-monitor > header",
      ),
    ];
    for (const node of nodes) {
      const r = node.getBoundingClientRect();
      if (
        r.width < 1 ||
        r.height < 1 ||
        r.x < area.x - 1 ||
        r.y < area.y - 1 ||
        r.right > area.right + 1 ||
        r.bottom > area.bottom + 1
      )
        errors.push(`${node.className}: outside ${JSON.stringify(r.toJSON())}`);
      if (node.matches(".wp-monitor > header")) {
        const hit = document.elementFromPoint(r.x + 10, r.y + 10);
        if (!hit || !node.contains(hit)) errors.push("monitor header obscured");
      }
    }
    return errors;
  });
  expect(problems).toEqual([]);
  await expect(
    page.locator('[data-monitor="PGM"] .wp-monitor-empty'),
  ).toBeVisible();
  await expect(page.locator('[data-monitor="PGM"] .wp-runtime')).toHaveCSS(
    "opacity",
    "0",
  );
  await expect(
    page.getByRole("button", { name: "예시 화면 끄기", exact: true }),
  ).toBeInViewport();
}

test("five workspaces fit desktop and zoomed containers with stable runtimes", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  const writes: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (request.method() !== "GET") writes.push(request.url());
  });
  await page.goto(route);
  await expect(
    page.locator('[data-monitor="PVW"] .hg-viewport'),
  ).toHaveAttribute("data-phase", "ready", { timeout: 20000 });
  const runtime = await page
    .locator('[data-monitor="PVW"] .hg-viewport')
    .getAttribute("data-instance");
  for (const [width, height] of [
    [1280, 720],
    [1366, 768],
    [1440, 900],
    [1920, 1080],
    [2560, 1440],
    [854, 480],
  ]) {
    await page.setViewportSize({ width: width ?? 1280, height: height ?? 720 });
    for (const name of [
      "송출",
      "판서",
      "HTML 제어",
      "작업 수정",
      "변경 검토",
    ]) {
      await preset(page, name);
      await checkGeometry(page);
      await expect(
        page.locator('[data-monitor="PVW"] .hg-viewport'),
      ).toHaveAttribute("data-instance", runtime ?? "");
    }
  }
  for (const name of ["송출", "판서", "HTML 제어", "작업 수정", "변경 검토"]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await preset(page, name);
    await page.screenshot({
      path: `../../.local/v2/workspace-panels/${name}-1440.png`,
    });
  }
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test("drawing, undo, visibility, saving, and automatic folding preserve panel identity", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(route);
  await preset(page, "판서");
  const canvas = page.getByLabel("판서 입력 캔버스", { exact: true });
  const box = await canvas.boundingBox();
  if (!box) throw Error("drawing surface missing");
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.6, {
    steps: 20,
  });
  await page.mouse.up();
  await expect(canvas).toHaveAttribute("data-strokes", "1");
  await page
    .getByRole("button", { name: "판서 실행 취소", exact: true })
    .click();
  await expect(canvas).toHaveAttribute("data-strokes", "0");
  await page
    .getByRole("button", { name: "판서 다시 실행", exact: true })
    .click();
  await expect(canvas).toHaveAttribute("data-strokes", "1");
  await canvas.evaluate((node) => {
    (window as unknown as { originalCanvas: Element }).originalCanvas = node;
  });
  await openPanel(page, "HTML 제어");
  await movePanel(page, "HTML 제어", "오른쪽 위");
  await expect(body(page, "whiteboard")).toBeVisible();
  await expect(body(page, "timeline")).toBeVisible();
  await expect(body(page, "html")).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "HTML 제어", exact: true }),
  ).toBeFocused();
  await page.screenshot({
    path: "../../.local/v2/workspace-panels/combined-1920.png",
  });
  await page.setViewportSize({ width: 850, height: 620 });
  await expect(page.locator(".panel-workspace")).toHaveAttribute(
    "data-compact",
    "true",
  );
  await checkGeometry(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(body(page, "whiteboard")).toBeVisible();
  await expect(body(page, "timeline")).toBeVisible();
  await expect(body(page, "html")).toBeVisible();
  await expect(canvas).toHaveAttribute("data-strokes", "1");
  expect(
    await canvas.evaluate(
      (node) =>
        node ===
        (window as unknown as { originalCanvas: Element }).originalCanvas,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "판서 확대", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(canvas).toHaveAttribute("data-strokes", "1");
  const dialog = await settings(page, "작업공간·배치");
  await dialog.getByLabel("내 배치 이름", { exact: true }).fill("판서와 점수");
  await dialog
    .getByRole("button", { name: "현재 배치 저장", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "배치 복원", exact: true }).click();
  await expect(body(page, "whiteboard")).toBeHidden();
  await preset(page, "판서와 점수");
  await expect(canvas).toHaveAttribute("data-strokes", "1");
  await page.reload();
  await expect(canvas).toHaveAttribute("data-strokes", "1");
  await expect(body(page, "html")).toBeVisible();
  await settings(page, "작업공간·배치");
  await dialog
    .getByRole("button", { name: "판서와 점수 배치 이름 변경", exact: true })
    .click();
  await dialog.getByLabel("배치 새 이름").fill("나의 경기 분석");
  await dialog
    .getByRole("button", { name: "이름 변경 적용", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await preset(page, "나의 경기 분석");
});

test("HTML controls and text drafts survive docking and hidden tabs without restarting the timer", async ({
  page,
}) => {
  await page.goto(route);
  await preset(page, "HTML 제어");
  await page.getByRole("button", { name: "홈 +1", exact: true }).click();
  await expect(page.getByLabel("홈 점수 현재 값", { exact: true })).toHaveText(
    "1",
  );
  await openPanel(page, "선택 그래픽");
  await page
    .getByLabel("예시 방송 문구", { exact: true })
    .fill("미적용 문구 보존");
  await movePanel(page, "선택 그래픽", "하단 오른쪽");
  await page.getByRole("tab", { name: "HTML 제어", exact: true }).click();
  await expect(page.getByLabel("홈 점수 현재 값", { exact: true })).toHaveText(
    "1",
  );
  await page.getByLabel("HTML 그래픽", { exact: true }).selectOption("timer");
  const runtime = page.locator('[data-monitor="PVW"] .hg-viewport');
  await expect(runtime).toHaveAttribute("data-phase", "ready");
  await page.getByRole("button", { name: /타이머 진행/ }).click();
  const clock = page
    .locator('[data-monitor="PVW"] iframe')
    .contentFrame()
    .locator(".clock");
  await expect(clock).not.toHaveText("01:00", { timeout: 6000 });
  const instance = await runtime.getAttribute("data-instance");
  await movePanel(page, "HTML 제어", "오른쪽 위");
  await expect(page.getByLabel("예시 방송 문구", { exact: true })).toHaveValue(
    "미적용 문구 보존",
  );
  await expect(runtime).toHaveAttribute("data-instance", instance ?? "");
  await page
    .getByRole("button", { name: "HTML 제어 패널 메뉴", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "패널 숨기기", exact: true })
    .click();
  await expect(runtime).toHaveAttribute("data-instance", instance ?? "");
  await openPanel(page, "HTML 제어");
  await expect(
    page.getByRole("button", { name: /타이머 진행/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(clock).not.toHaveText("01:00");
});

test("keyboard tabs, separators, empty and error states remain usable", async ({
  page,
}) => {
  await page.goto(route);
  await preset(page, "작업 수정");
  await openPanel(page, "큐시트 변경");
  const tab = page.getByRole("tab", { name: "큐시트 변경", exact: true });
  await tab.focus();
  await page.keyboard.press("Home");
  await expect(
    page.getByRole("tab", { name: "선택 그래픽", exact: true }),
  ).toBeFocused();
  const separator = page.getByRole("separator", {
    name: "모니터와 작업 영역 높이 조절",
    exact: true,
  });
  await separator.focus();
  await page.keyboard.press("ArrowUp");
  await expect(separator).toBeFocused();
  await checkGeometry(page);
  const dialog = await settings(page, "작업공간·배치");
  await dialog
    .getByLabel("목업 예시 상태", { exact: true })
    .selectOption("empty");
  await page.keyboard.press("Escape");
  await expect(body(page, "outline")).toContainText("아직 그래픽이 없습니다");
  await settings(page, "작업공간·배치");
  await dialog
    .getByLabel("목업 예시 상태", { exact: true })
    .selectOption("error");
  await page.keyboard.press("Escape");
  await openPanel(page, "HTML 제어");
  await expect(
    page.getByRole("button", { name: "홈 +1", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "예시 연결 복구", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "홈 +1", exact: true }),
  ).toBeEnabled();
});

test("dark mode, enlarged text, 48 controls and all tabs fit their own scroll regions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(route);
  await preset(page, "HTML 제어");
  await movePanel(page, "HTML 제어", "오른쪽 위");
  const dialog = await settings(page, "화면");
  await dialog.getByLabel("화면 테마", { exact: true }).selectOption("dark");
  await dialog
    .getByRole("button", { name: "작업공간·배치", exact: true })
    .click();
  await dialog
    .getByLabel("목업 예시 상태", { exact: true })
    .selectOption("dense");
  await page.keyboard.press("Escape");
  await page.evaluate(() =>
    document.documentElement.style.setProperty("--ui-font-scale", "1.5"),
  );
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(
    body(page, "html").getByRole("button", { name: /Live control example/ }),
  ).toHaveCount(48);
  const last = body(page, "html").getByRole("button", {
    name: "48. 홈팀 득점 반영 · Live control example",
    exact: true,
  });
  await last.scrollIntoViewIfNeeded();
  await last.click();
  expect(
    await body(page, "html").evaluate(
      (node) => node.scrollWidth <= node.clientWidth + 1,
    ),
  ).toBe(true);
  await checkGeometry(page);
  await page.screenshot({
    path: "../../.local/v2/workspace-panels/dark-large-text-1280.png",
  });
  const scrollTop = await body(page, "html").evaluate((node) => node.scrollTop);
  await movePanel(page, "HTML 제어", "오른쪽 아래");
  expect(await body(page, "html").evaluate((node) => node.scrollTop)).toBe(
    scrollTop,
  );
  await page.setViewportSize({ width: 854, height: 480 });
  for (const name of [
    "타임라인",
    "판서",
    "방송 순서",
    "선택 그래픽",
    "큐시트 변경",
    "조작 기록",
    "마커",
  ])
    await openPanel(page, name);
  const timelineTab = page.getByRole("tab", { name: "타임라인", exact: true });
  const lastTabInGroup = timelineTab.locator("..").getByRole("tab").last();
  await timelineTab.focus();
  await page.keyboard.press("End");
  await expect(lastTabInGroup).toBeFocused();
  await checkGeometry(page);
  await page.screenshot({
    path: "../../.local/v2/workspace-panels/compact-all-tabs.png",
  });
});

test("focused drafts remain active through automatic folding and cancelled panel drags", async ({
  page,
}) => {
  await page.goto(route);
  await preset(page, "작업 수정");
  const draft = page.getByLabel("예시 방송 문구", { exact: true });
  await draft.fill("축소 중에도 쓰던 문구");
  await page.setViewportSize({ width: 850, height: 620 });
  await expect(draft).toBeVisible();
  await expect(draft).toBeFocused();
  const tab = page.getByRole("tab", { name: "선택 그래픽", exact: true });
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await tab.dispatchEvent("dragstart", { dataTransfer: transfer });
  await expect(
    page.getByRole("group", { name: "패널 이동 위치" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("group", { name: "패널 이동 위치" })).toHaveCount(
    0,
  );
  await expect(draft).toHaveValue("축소 중에도 쓰던 문구");
  await page.setViewportSize({ width: 1440, height: 900 });
  await tab.dispatchEvent("dragstart", { dataTransfer: transfer });
  await page
    .getByRole("button", { name: "왼쪽 아래", exact: true })
    .dispatchEvent("drop", { dataTransfer: transfer });
  await expect(tab).toBeFocused();
  await expect(draft).toHaveValue("축소 중에도 쓰던 문구");
  expect(
    await body(page, "inspector").evaluate(
      (node) => node.getBoundingClientRect().x,
    ),
  ).toBeLessThan(300);
});

test("storage failures keep drawing available", async ({ page }) => {
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("webcg:reference:panel-workspace:"))
        throw new DOMException("quota", "QuotaExceededError");
      set.call(this, key, value);
    };
  });
  await page.goto(route);
  await preset(page, "판서");
  await expect(page.getByRole("status")).toContainText(
    "브라우저 보관을 사용할 수 없어",
  );
  const canvas = page.getByLabel("판서 입력 캔버스", { exact: true });
  await canvas.click({ position: { x: 50, y: 50 } });
  await expect(canvas).toHaveAttribute("data-strokes", "1");
  await page.getByRole("button", { name: "배치 복원", exact: true }).click();
  await preset(page, "판서");
  await expect(canvas).toHaveAttribute("data-strokes", "1");
});

test("partially damaged saved preferences preserve usable fields", async ({
  page,
}) => {
  await page.goto(route);
  await preset(page, "작업 수정");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Object.keys(localStorage).filter((key) =>
            key.startsWith("webcg:reference:panel-workspace:"),
          ).length,
      ),
    )
    .toBe(1);
  await page.addInitScript(() => {
    const key = Object.keys(localStorage).find((key) =>
      key.startsWith("webcg:reference:panel-workspace:"),
    );
    if (!key) throw Error("missing local layout");
    const stored = JSON.parse(localStorage.getItem(key) ?? "{}");
    stored.layout = {
      ...stored.layout,
      panels: {
        timeline: "main",
        inspector: "right",
        whiteboard: "left",
        gone: "left",
      },
      left: "invalid",
      right: 360,
    };
    stored.boards = [{ invalid: true }, ...stored.boards];
    stored.saved = [null, { name: "보존할 배치", layout: stored.layout }];
    localStorage.setItem(key, JSON.stringify(stored));
  });
  await page.reload();
  await expect(body(page, "timeline")).toBeVisible();
  await expect(body(page, "inspector")).toBeVisible();
  await expect(body(page, "whiteboard")).toBeHidden();
  await preset(page, "보존할 배치");
  await expect(body(page, "inspector")).toBeVisible();
  await checkGeometry(page);
});

test("100 view changes keep monitor DOM, frames and listeners stable", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto(route);
  const runtime = page.locator('[data-monitor="PVW"] .hg-viewport');
  await expect(runtime).toHaveAttribute("data-phase", "ready");
  const instance = await runtime.getAttribute("data-instance");
  await expect(
    page.locator('[data-monitor="PGM"] .hg-viewport'),
  ).toHaveAttribute("data-phase", "ready");
  const session = await page.context().newCDPSession(page);
  for (const name of ["판서", "HTML 제어", "작업 수정", "변경 검토", "송출"])
    await preset(page, name);
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await session.send("HeapProfiler.collectGarbage");
  const before = await session.send("Memory.getDOMCounters");
  for (let count = 0; count < 100; count++)
    await preset(
      page,
      ["송출", "판서", "HTML 제어", "작업 수정", "변경 검토"][count % 5] ??
        "송출",
    );
  await expect(runtime).toHaveAttribute("data-instance", instance ?? "");
  await expect(page.locator(".panel-workspace iframe")).toHaveCount(2);
  await preset(page, "송출");
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await session.send("HeapProfiler.collectGarbage");
  const after = await session.send("Memory.getDOMCounters");
  await test.info().attach("workspace-dom-counters", {
    body: JSON.stringify({ before, after }),
    contentType: "application/json",
  });
  expect(after.documents).toBeLessThanOrEqual(before.documents);
  expect(after.jsEventListeners).toBeLessThanOrEqual(
    before.jsEventListeners + 20,
  );
  await checkGeometry(page);
});

test("explicit local output and pinned HTML controls keep preparation separate", async ({
  page,
}) => {
  await page.goto(route);
  await preset(page, "HTML 제어");
  await page.getByRole("button", { name: "홈 +1", exact: true }).click();
  await page
    .getByRole("button", { name: "예시 화면 적용", exact: true })
    .click();
  await page
    .getByLabel("HTML 조작 대상", { exact: true })
    .selectOption("program");
  await page.getByRole("button", { name: "홈 +1", exact: true }).click();
  const home = (monitor: string) =>
    page
      .locator(`[data-monitor="${monitor}"] iframe`)
      .contentFrame()
      .locator('[data-field="home"]');
  await expect(home("PGM")).toHaveText("2");
  await expect(home("PVW")).toHaveText("1");
  await page
    .getByLabel("HTML 조작 대상", { exact: true })
    .selectOption("preview");
  await page.getByLabel("HTML 그래픽", { exact: true }).selectOption("timer");
  await expect(home("PGM")).toHaveText("2");
  await page
    .getByLabel("HTML 조작 대상", { exact: true })
    .selectOption("program");
  await expect(page.getByLabel("HTML 그래픽", { exact: true })).toHaveValue(
    "scoreboard",
  );
  await expect(page.getByLabel("HTML 그래픽", { exact: true })).toBeDisabled();
  await preset(page, "판서");
  const canvas = page.getByLabel("판서 입력 캔버스", { exact: true });
  await canvas.click({ position: { x: 50, y: 50 } });
  await page
    .getByRole("button", { name: "PGM 예시에 표시", exact: true })
    .click();
  const ink = page.locator('[data-monitor="PGM"] canvas.wp-monitor-ink');
  const painted = () =>
    ink.evaluate((node: HTMLCanvasElement) => {
      const pixels = node.getContext("2d")?.getImageData(0, 0, 1920, 1080).data;
      return pixels
        ? pixels.some((value, i) => i % 4 === 3 && value > 0)
        : false;
    });
  await expect.poll(painted).toBe(true);
  await page.getByRole("button", { name: "새 보드", exact: true }).click();
  await expect(canvas).toHaveAttribute("data-strokes", "0");
  await expect.poll(painted).toBe(true);
  await page
    .getByRole("button", { name: "예시 화면 끄기", exact: true })
    .click();
  await expect(page.locator('[data-monitor="PGM"] .wp-runtime')).toHaveCSS(
    "opacity",
    "0",
  );
  await expect(ink).toHaveCount(0);
});
