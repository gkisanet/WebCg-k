/** Actual Studio/Auth UI checks against an existing disposable project; no output commands. */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const alertBandCheck =
  process.argv.includes("--alert-band") ||
  process.argv.includes("--alert-inside");
const clipCheck = process.argv.includes("--clip-ui");
const rippleCheck = process.argv.includes("--ripple-ui");
const out = rippleCheck
  ? ".local/v2/playout-ripple/actual"
  : clipCheck
    ? ".local/v2/playout-clip-ui/actual"
    : process.argv.includes("--alert-inside")
      ? ".local/v2/playout-alert-inside"
      : alertBandCheck
        ? ".local/v2/playout-alert-band"
        : process.argv.includes("--monitor-align")
          ? ".local/v2/playout-monitor-alignment"
          : process.argv.includes("--pgm-actions")
            ? ".local/v2/playout-pgm-actions"
            : ".local/v2/playout-ui-polish";
await mkdir(out, { recursive: true });
const fixture = JSON.parse(
  await readFile(".local/v2/playout-execution/browser/fixture.json", "utf8"),
) as {
  workspace: string;
  accounts: { A: { email: string; password: string } };
};
const previous = JSON.parse(
  await readFile(".local/v2/playout-workflow/live/validation.json", "utf8"),
) as { projectId: string; workspace: string };
assert.equal(previous.workspace, fixture.workspace);
assert(/^execution-team-[a-f0-9]+$/.test(fixture.workspace));
assert(/^workflow-[a-f0-9]+$/.test(previous.projectId));
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
});
await context.routeWebSocket("**", (socket) => socket.close());
const page = await context.newPage();
page.setDefaultTimeout(20000);
const errors: string[] = [];
const writes: string[] = [];
const alertChecks: string[] = [];
const clipChecks: string[] = [];
const rippleChecks: string[] = [];
const alertMeasurements: unknown[] = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => {
  if (
    request.url().includes("/api/v2/") &&
    !["GET", "HEAD", "OPTIONS"].includes(request.method())
  ) {
    const body = request.postDataJSON();
    writes.push(
      `${request.method()} ${new URL(request.url()).pathname} ${body?.kind ?? ""}`,
    );
  }
});
try {
  await page.goto("http://127.0.0.1:5278/login/");
  await page
    .getByLabel("이메일", { exact: true })
    .fill(fixture.accounts.A.email);
  await page
    .getByLabel("비밀번호", { exact: true })
    .fill(fixture.accounts.A.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await page.getByRole("heading", { name: "워크스페이스 확인" }).waitFor();
  await page.goto(
    `http://127.0.0.1:5278/playout/${previous.projectId}/?workspace=${fixture.workspace}`,
  );
  const main = page.locator(".playout-workspace");
  await expect(main).toBeVisible();
  const header = page.locator(".app-header");
  await expect(
    header.getByRole("button", { name: "조작하기", exact: true }),
  ).toBeVisible();
  await expect(header.getByLabel("작업공간 프리셋")).toHaveCount(0);
  await expect(
    header.getByRole("button", { name: "작업 패널 열기", exact: true }),
  ).toHaveCount(0);
  await expect(header.getByText("출력 확인됨", { exact: false })).toHaveCount(
    0,
  );
  const settingsButton = header.getByRole("button", {
    name: "작업 설정",
    exact: true,
  });
  await settingsButton.click();
  const settings = page.getByRole("dialog", { name: "작업 설정", exact: true });
  const categories = settings.getByRole("navigation", { name: "설정 분류" });
  await expect(categories.getByRole("button")).toHaveText([
    "작업공간·배치",
    "패널·모니터",
    "출력·조작권",
    "화면",
  ]);
  await settings.getByLabel("배치 이름").fill("검증 배치");
  await categories
    .getByRole("button", { name: "패널·모니터", exact: true })
    .click();
  await settings.getByLabel("방송 순서 패널 위치").selectOption("right");
  await settings
    .getByRole("button", { name: "방송 순서 열기", exact: true })
    .click();
  await categories
    .getByRole("button", { name: "작업공간·배치", exact: true })
    .click();
  await expect(settings.getByLabel("배치 이름")).toHaveValue("검증 배치");
  await page.screenshot({ path: `${out}/settings-workspace.png` });
  await categories
    .getByRole("button", { name: "패널·모니터", exact: true })
    .click();
  await page.screenshot({ path: `${out}/settings-panels.png` });
  await categories
    .getByRole("button", { name: "출력·조작권", exact: true })
    .click();
  await expect(settings.getByLabel("출력 크기", { exact: true })).toBeVisible();
  await page.screenshot({ path: `${out}/settings-output.png` });
  await page.keyboard.press("Escape");
  await expect(settingsButton).toBeFocused();
  await expect(
    page
      .locator(".playout-panel-tabs")
      .getByRole("button", { name: /패널 숨기기/ }),
  ).toHaveCount(0);
  const first = page.locator(".playout-outline > button").first();
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(first.locator(".playout-outline-position")).toHaveText(
    /^\d{2,}$/,
  );
  await expect(first.locator("small")).not.toContainText(/·\s*\d+\s*(GU)?$/);
  if (rippleCheck) {
    await expect(
      page.getByRole("button", { name: "타임라인 스냅", exact: true }),
    ).toHaveCount(0);
    const ripple = page.getByRole("button", { name: "리플 삭제", exact: true });
    const gap = page.getByRole("button", {
      name: "현재 위치 한 칸 띄우기",
      exact: true,
    });
    await expect(ripple).toBeVisible();
    await expect(gap).toBeVisible();
    await expect(ripple).toBeDisabled();
    await expect(ripple).toHaveAttribute("title", /빈 공간을 먼저 선택/);
    rippleChecks.push(
      "snap toggle removed; ripple and one-cell gap controls exposed",
      "ripple is unavailable for graphic selection and explains empty-space selection",
    );
  }
  await expect(
    page
      .locator(".playout-sequence-tab[data-active=true]")
      .getByRole("button", { name: "시퀀스 이름 변경", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".playout-pgm-target")).not.toContainText(
    "확인 중단",
  );
  if (clipCheck) {
    const clips = await page
      .locator(".playout-block-shell")
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const block = node.querySelector<HTMLElement>(
            ":scope > .playout-block",
          );
          const title = block?.querySelector("strong")?.getBoundingClientRect();
          const steps = block
            ?.querySelector(".playout-step-cells")
            ?.getBoundingClientRect();
          const status = block
            ?.querySelector(".playout-block-pgm")
            ?.getBoundingClientRect();
          if (!block || !title) throw Error("Missing clip body");
          const rect = block.getBoundingClientRect();
          return {
            noMetadata: !/\d+ · 폭 \d+/.test(block.textContent ?? ""),
            titleWidth: title.width,
            width: rect.width,
            noStatusOverlap: !steps || !status || steps.bottom <= status.top,
            badges: [...node.querySelectorAll(".playout-edge svg")].map(
              (icon) => icon.getBoundingClientRect().width,
            ),
          };
        }),
      );
    assert(
      clips.length > 0 &&
        clips.every(
          (clip) =>
            clip.noMetadata &&
            clip.titleWidth >= clip.width - 18 &&
            clip.badges.length === 2 &&
            clip.badges.every((width) => width === 15),
        ),
      JSON.stringify(clips),
    );
    assert(
      clips.every((clip) => clip.noStatusOverlap),
      JSON.stringify(clips),
    );
    clipChecks.push(
      "full title row and visible 15px motion icons without position/width metadata",
      "HTML step labels remain separate from PGM/airing status",
    );
  }
  const selectedStyle = await first.evaluate((row) => ({
    background: getComputedStyle(row).backgroundColor,
    accent: getComputedStyle(row).borderLeftColor,
  }));
  const other = page
    .locator('.playout-outline > button[aria-pressed="false"]')
    .first();
  assert.notEqual(
    selectedStyle.background,
    await other.evaluate((row) => getComputedStyle(row).backgroundColor),
  );
  assert.notEqual(selectedStyle.accent, "rgba(0, 0, 0, 0)");
  const actions = page.locator(".playout-pgm-heading > .playout-output-tools");
  await expect(actions).toBeVisible();
  await expect(page.locator(".playout-controls")).toHaveCount(0);
  await expect(actions.getByText("PGM", { exact: true })).toHaveCount(0);
  await expect(actions.getByRole("button")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "화면 적용", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "프로젝트 즉시 끄기", exact: true }),
  ).toHaveCount(0);
  await expect(
    header.getByRole("button", { name: "송출 중단", exact: true }),
  ).toBeDisabled();
  await actions
    .getByRole("button", { name: "출력 세부 조작", exact: true })
    .click();
  await page.getByRole("menuitem", { name: /출력 그래픽 목록/ }).click();
  await expect(
    page.getByRole("dialog", { name: "출력 그래픽", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    actions.getByRole("button", { name: "출력 세부 조작", exact: true }),
  ).toBeFocused();
  await page.locator(".playout-playhead-handle").focus();
  await page.keyboard.press("Space");
  for (const [width, height] of [
    [1280, 1000],
    [1440, 1000],
    [1920, 1000],
    [1440, 720],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.screenshot({
      path: `${out}/workspace-${width}${height === 1000 ? "" : `-${height}`}.png`,
    });
    const overlap = await header.evaluate((node) => {
      const a = node.querySelector(".work-breadcrumb")?.getBoundingClientRect();
      const b = node
        .querySelector(".work-header-actions")
        ?.getBoundingClientRect();
      return !!a && !!b && a.right > b.left + 1;
    });
    assert.equal(overlap, false, `header overlap at ${width}`);
    if (rippleCheck) {
      const tools = await page
        .locator(".playout-timeline-tools")
        .evaluate((node) => {
          const bounds = node.getBoundingClientRect();
          const buttons = [...node.querySelectorAll("button")].map((button) =>
            button.getBoundingClientRect(),
          );
          return {
            width: bounds.width,
            scrollWidth: node.scrollWidth,
            inside: buttons.every(
              (b) => b.left >= bounds.left - 1 && b.right <= bounds.right + 1,
            ),
          };
        });
      assert(
        tools.inside && tools.scrollWidth <= tools.width + 1,
        `timeline toolbar overflow at ${width}: ${JSON.stringify(tools)}`,
      );
    }
    const bounds = await page.evaluate(() => {
      const pvw = document
        .querySelector(".pvw .playout-monitor-frame")
        ?.getBoundingClientRect();
      const pgm = document
        .querySelector(".pgm .playout-monitor-frame")
        ?.getBoundingClientRect();
      if (!pvw || !pgm) throw Error("Missing monitor bounds");
      return {
        frameHeightDifference: Math.abs(pvw.height - pgm.height),
        frameTopDifference: Math.abs(pvw.top - pgm.top),
        frameWidthDifference: Math.abs(pvw.width - pgm.width),
        pvwAspect: pvw.width / pvw.height,
        pgmAspect: pgm.width / pgm.height,
      };
    });
    assert(
      bounds.frameHeightDifference <= 1 &&
        bounds.frameTopDifference <= 1 &&
        bounds.frameWidthDifference <= 1,
      `monitor alignment at ${width}: ${JSON.stringify(bounds)}`,
    );
    assert(
      Math.abs(bounds.pvwAspect - 16 / 9) < 0.01 &&
        Math.abs(bounds.pgmAspect - 16 / 9) < 0.01,
    );
    const menuBounds = await page.locator(".sidebar-edge-toggle").boundingBox();
    const backBounds = await header.locator(".work-breadcrumb").boundingBox();
    assert(
      menuBounds &&
        backBounds &&
        menuBounds.x >= 8 &&
        menuBounds.width >= 28 &&
        menuBounds.x + menuBounds.width <= backBounds.x,
    );
  }
  const menu = page.getByRole("button", {
    name: "전체 메뉴 열기",
    exact: true,
  });
  await menu.click();
  await expect(
    page.getByRole("dialog", { name: "WebCG", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await settingsButton.click();
  await categories
    .getByRole("button", { name: "패널·모니터", exact: true })
    .click();
  for (const name of ["조작 기록", "마커"]) {
    await settings
      .getByLabel(`${name} 패널 위치`, { exact: true })
      .selectOption("right");
  }
  await page.keyboard.press("Escape");
  const tabs = page.locator(".playout-panel-tablist");
  await expect(tabs.getByRole("tab")).toHaveCount(5);
  const tabGeometry = await tabs.evaluate((node) => ({
    width: node.clientWidth,
    scrollWidth: node.scrollWidth,
    scrollbar: getComputedStyle(node).scrollbarWidth,
    tabBounds: [...node.querySelectorAll('[role="tab"]')].map((tab) => {
      const rect = tab.getBoundingClientRect();
      const parent = node.getBoundingClientRect();
      return { left: rect.left - parent.left, right: rect.right - parent.left };
    }),
  }));
  assert.equal(tabGeometry.scrollbar, "none");
  assert(
    tabGeometry.tabBounds.every(
      (tab) => tab.left >= -1 && tab.right <= tabGeometry.width + 1,
    ),
    JSON.stringify(tabGeometry),
  );
  await page.screenshot({ path: `${out}/workspace-all-tabs.png` });
  await page.getByRole("tab", { name: /마커/ }).click();
  await page.getByRole("tab", { name: /방송 순서/ }).click();

  await settingsButton.click();
  await categories
    .getByRole("button", { name: "패널·모니터", exact: true })
    .click();
  await settings
    .getByRole("checkbox", { name: "PGM 표시", exact: true })
    .uncheck();
  await page.keyboard.press("Escape");
  await expect(page.locator(".playout-monitor.pgm")).toHaveCount(0);
  await expect(
    page.locator(".playout-center > .playout-output-tools"),
  ).toBeVisible();
  await settingsButton.click();
  await settings
    .getByRole("checkbox", { name: "PGM 표시", exact: true })
    .check();
  await page.keyboard.press("Escape");
  if (
    process.argv.includes("--pgm-actions") ||
    process.argv.includes("--monitor-align")
  ) {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await settingsButton.click();
    await settings
      .getByRole("button", { name: "선택 그래픽 열기", exact: true })
      .click();
    await page.keyboard.press("Escape");
    await expect(page.locator(".playout-inspector")).toBeVisible();
    await page.screenshot({ path: `${out}/workspace-inspector.png` });
    await page.getByRole("tab", { name: /큐시트/ }).click();
    await page.screenshot({ path: `${out}/workspace-source.png` });
  }
  if (alertBandCheck) {
    const band = page.locator(".playout-alert-band");
    const slot = page.locator(".playout-alert-slot");
    const frameBounds = () =>
      page
        .locator(".pvw .playout-monitor-frame, .pgm .playout-monitor-frame")
        .evaluateAll((nodes) =>
          nodes.map((node) => {
            const r = node.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height };
          }),
        );
    await expect(band).toHaveCount(0);
    const before = await frameBounds();
    const position = page.getByRole("spinbutton", {
      name: "미리보기 위치",
      exact: true,
    });
    const savedPosition = await position.inputValue();
    let offline = true;
    await page.route(
      `**/playout-projects/${previous.projectId}/sessions**`,
      (route) =>
        route.request().method() === "GET" && offline
          ? route.abort("connectionfailed")
          : route.continue(),
    );
    const message =
      "서버에 연결하지 못했습니다. 현재 작업을 유지하고 다시 시도하세요.";
    await expect(band).toContainText(message);
    await expect(header).not.toContainText(message);
    await expect(page.locator(".playout-footer")).not.toContainText(message);
    await expect(page.getByRole("alert")).toHaveCount(1);
    const noticeBounds = await band.boundingBox();
    const pgmBounds = await page.locator(".pgm").boundingBox();
    assert(
      noticeBounds &&
        pgmBounds &&
        noticeBounds.x >= pgmBounds.x + 1 &&
        noticeBounds.x + noticeBounds.width <=
          pgmBounds.x + pgmBounds.width - 1 &&
        noticeBounds.y >= pgmBounds.y + pgmBounds.height - 36 &&
        noticeBounds.y + noticeBounds.height <=
          pgmBounds.y + pgmBounds.height - 1 &&
        noticeBounds.height <= 28,
      JSON.stringify({ noticeBounds, pgmBounds }),
    );
    await expect(page.locator(".pgm > .playout-alert-slot")).toHaveCount(1);
    await expect(
      page.locator(".playout-center > .playout-alert-slot"),
    ).toHaveCount(0);
    assert.deepEqual(await frameBounds(), before);
    await expect(slot).toHaveCSS("height", "28px");
    alertMeasurements.push({ before, notice: noticeBounds, pgm: pgmBounds });
    alertChecks.push(
      "server connection error is announced once inside PGM, absent from header and footer",
      "thin caption overlay stays within PGM bounds and keeps both monitor frame bounds unchanged",
    );
    await band.evaluate((node) => {
      node.dataset.retainedNotice = "same";
    });
    await page.waitForTimeout(1700);
    await expect(band).toHaveAttribute("data-retained-notice", "same");
    await expect(band).toContainText(message);
    alertChecks.push(
      "repeated failed polls retain the same notice without remounting",
    );
    await page.screenshot({ path: `${out}/connection-error.png` });
    const details = band.getByRole("button", { name: /^알림 전체 보기/ });
    await details.click();
    await expect(
      page.getByRole("dialog", { name: "송출 중요 알림", exact: true }),
    ).toContainText(message);
    await page.keyboard.press("Escape");
    await expect(details).toBeFocused();
    alertChecks.push(
      "full notice text opens in an accessible dialog and Escape restores focus",
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(band).toHaveCSS("animation-name", "none");
    alertChecks.push("reduced motion disables the caption entrance animation");
    offline = false;
    await band.getByRole("button", { name: "다시 확인", exact: true }).click();
    await expect(band).toHaveCount(0);
    await expect(position).toHaveValue(savedPosition);
    assert.deepEqual(await frameBounds(), before);
    alertChecks.push(
      "successful read clears the connection notice and preserves the playhead and monitor bounds",
    );
    await page.screenshot({ path: `${out}/recovered.png` });
    await settingsButton.click();
    await categories
      .getByRole("button", { name: "패널·모니터", exact: true })
      .click();
    await settings
      .getByRole("checkbox", { name: "PGM 표시", exact: true })
      .uncheck();
    await page.keyboard.press("Escape");
    offline = true;
    await expect(band).toContainText(message);
    await expect(slot).toHaveAttribute("data-overlay", "false");
    const fallbackBounds = await band.boundingBox();
    const centerBounds = await page.locator(".playout-center").boundingBox();
    assert(
      fallbackBounds &&
        centerBounds &&
        Math.abs(fallbackBounds.width - centerBounds.width) <= 1,
    );
    await page.screenshot({ path: `${out}/pgm-hidden-error.png` });
    alertChecks.push(
      "notices remain accessible across the center width with PGM hidden",
    );
    offline = false;
    await expect(band).toHaveCount(0);
    alertChecks.push(
      "automatic polling clears recovered read errors without an output command",
    );
  }
  // Settings, panel visibility, selection and mode inspection must not send a
  // graphics command or acquire another operator's control.
  assert(
    writes.every((write) => /\/lease register$/.test(write)),
    JSON.stringify(writes),
  );
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/actual-ui.json`,
    JSON.stringify(
      {
        projectId: previous.projectId,
        workspace: fixture.workspace,
        checks: [
          "compact header",
          "four settings categories",
          "settings input retained across categories",
          "panel controls only in settings",
          "selection and position badge",
          "rename inside active sequence tab",
          "single PGM status",
          "header spacing at 1280/1440/1920",
          "no output commands",
          "apply button removed; emergency stop in header; output tools in PGM heading",
          "supplemental output dialog opens without output and returns focus",
          "equal 16:9 monitor bounds at four viewport sizes and tools with PGM hidden",
          "menu trigger fits viewport and restores focus",
          "five compact tabs without visible scrollbar",
          "selected outline row background and accent",
          ...alertChecks,
          ...clipChecks,
          ...rippleChecks,
        ],
        alertMeasurements,
        writes,
        errors,
      },
      null,
      2,
    ),
  );
  console.log(
    `Actual Studio UI: ${15 + alertChecks.length + clipChecks.length + rippleChecks.length} checks passed; no output commands`,
  );
} finally {
  await browser.close();
}
