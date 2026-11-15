/** Read-only product check; browser preferences are isolated in a fresh context. */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/playout-pro-responsive";
await mkdir(out, { recursive: true });
const fixture = JSON.parse(
  await readFile(".local/v2/playout-execution/browser/fixture.json", "utf8"),
);
assert(/^execution-team-[a-f0-9]+$/.test(fixture.workspace));
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
});
await context.addInitScript("globalThis.__name = value => value");
await context.routeWebSocket("**", (socket) => socket.close());
const page = await context.newPage();
page.setDefaultTimeout(15000);
const errors: string[] = [],
  writes: string[] = [],
  measurements: unknown[] = [],
  checks: string[] = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.route("**/api/v2/workspaces/**", async (route) => {
  if (route.request().method() !== "GET") {
    writes.push(new URL(route.request().url()).pathname);
    await route.abort();
  } else await route.continue();
});
const outline = page.getByRole("tab", { name: "방송 순서", exact: true });
const splitter = page.getByRole("separator", {
  name: "모니터와 타임라인 영역 조절",
});
async function measure(label: string) {
  const result = await page.evaluate(() => {
    const box = (selector: string) => {
      const node = document.querySelector(selector);
      if (!node) throw new Error(selector);
      const r = node.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom };
    };
    const body = document.querySelector(".playout-work-body");
    if (!body) throw new Error("body");
    return {
      width: innerWidth,
      height: innerHeight,
      documentHeight: document.documentElement.scrollHeight,
      documentWidth: document.documentElement.scrollWidth,
      bodyScroll: body.scrollHeight - body.clientHeight,
      pvw: box(".pvw .playout-monitor-frame"),
      pgm: box(".pgm .playout-monitor-frame"),
      panel: box(".pvw"),
      timeline: box(".playout-timeline"),
      controls: box(".playout-output-tools"),
      upper: box(".playout-upper"),
    };
  });
  measurements.push({ label, ...result });
  assert(
    result.bodyScroll <= 1 &&
      result.documentHeight <= result.height &&
      result.documentWidth <= result.width,
    JSON.stringify(result),
  );
  assert(
    result.controls.bottom <= result.upper.bottom + 1,
    JSON.stringify(result),
  );
  assert(result.timeline.bottom <= result.height, JSON.stringify(result));
  assert(Math.abs(result.pvw.w / result.pvw.h - 16 / 9) < 0.01);
  assert(Math.abs(result.pvw.w - result.pgm.w) < 2);
  // The panel fills the dock; its canvas stays centered with a small bezel or letterboxing.
  assert(result.pvw.w <= result.panel.w && result.pvw.h <= result.panel.h - 28);
  assert(
    Math.abs(
      (result.pvw.x - result.panel.x) * 2 + result.pvw.w - result.panel.w,
    ) < 2,
  );
  assert(result.controls.bottom <= result.pgm.y + 1);
  await page.screenshot({ path: `${out}/${label}.png` });
  return result;
}
try {
  await page.goto("http://127.0.0.1:5278/login/");
  await page
    .getByLabel("이메일", { exact: true })
    .fill(fixture.accounts.A.email);
  await page
    .getByLabel("비밀번호", { exact: true })
    .fill(fixture.accounts.A.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible({ timeout: 30000 });
  await page.goto(
    `http://127.0.0.1:5278/playout/hd/?workspace=${fixture.workspace}`,
  );
  await expect(page.locator(".playout-timeline")).toBeVisible();
  for (const [width, height] of [
    [1280, 720],
    [1366, 768],
    [1440, 900],
    [1920, 1080],
    [2560, 1440],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(outline).toHaveCount(width >= 1800 ? 1 : 0);
    await expect(splitter).toHaveAttribute(
      "aria-valuenow",
      String(Math.round(height * 0.45 - 90)),
    );
    await measure(`${width}x${height}`);
  }
  checks.push(
    "five desktop sizes: automatic outline, aspect-fitted equal monitors, full-width timeline, no page/body overflow",
  );
  await page
    .getByRole("button", { name: "방송 순서 패널 숨기기", exact: true })
    .click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(outline).toHaveCount(0);
  const before = Number(await splitter.getAttribute("aria-valuenow"));
  await splitter.press("ArrowUp");
  await page.reload();
  await expect(splitter).toHaveAttribute("aria-valuenow", String(before + 10));
  await expect(outline).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(splitter).toHaveAttribute("aria-valuenow", String(before + 10));
  checks.push(
    "explicit outline closure and keyboard divider survive resizing and reload",
  );
  for (const [width, height] of [
    [1280, 720],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const preset of ["작업 수정", "변경 검토", "송출"]) {
      await page.getByLabel("작업공간 프리셋").selectOption(preset);
      await measure(`${width}-${preset}`);
    }
  }
  checks.push("manual presets retain docks, controls and full-width tracks");
  const settings = page.getByRole("button", { name: "작업 설정", exact: true });
  await settings.click();
  await page
    .getByLabel("방송 순서 패널 위치", { exact: true })
    .selectOption("left");
  await page.getByLabel("배치 이름", { exact: true }).fill("반응형 검사 배치");
  await page.getByRole("button", { name: "배치 저장", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(outline).toBeVisible();
  await page.reload();
  await expect(outline).toBeVisible();
  await settings.click();
  await page
    .getByRole("button", { name: "기본 배치 복원", exact: true })
    .click();
  await expect(
    page.getByLabel("방송 순서 패널 위치", { exact: true }),
  ).toHaveValue("auto");
  await page
    .getByRole("button", { name: "반응형 검사 배치 불러오기", exact: true })
    .click();
  await expect(
    page.getByLabel("방송 순서 패널 위치", { exact: true }),
  ).toHaveValue("left");
  await page
    .getByLabel("방송 순서 패널 위치", { exact: true })
    .selectOption("auto");
  await page.getByLabel("PGM 표시", { exact: true }).uncheck();
  await page.keyboard.press("Escape");
  await expect(outline).toHaveCount(0);
  await expect(page.locator(".pgm")).toHaveCount(0);
  const single = await page.locator(".pvw").evaluate((panel) => {
    const video = panel.querySelector(".playout-monitor-frame");
    if (!video) throw new Error("video");
    const p = panel.getBoundingClientRect(),
      v = video.getBoundingClientRect();
    return {
      dw: p.width - v.width,
      dh: p.height - v.height,
      ratio: v.width / v.height,
    };
  });
  assert(single.dw >= 2 && single.dh >= 28);
  assert(Math.abs(single.ratio - 16 / 9) < 0.01);
  await settings.click();
  await page.getByLabel("PVW 표시", { exact: true }).uncheck();
  await page.keyboard.press("Escape");
  await expect(page.locator(".playout-monitors")).toHaveCount(0);
  const trackArea = await page.locator(".playout-timeline").boundingBox();
  assert(trackArea && trackArea.height > 350);
  await page.getByLabel("작업공간 프리셋").selectOption("송출");
  await expect(page.locator(".playout-monitors > section")).toHaveCount(2);
  checks.push(
    "explicit open, saved layouts, reset/automatic return, single and hidden monitors",
  );

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(splitter).toHaveAttribute("aria-valuenow", "315");
  const start = Number(await splitter.getAttribute("aria-valuenow"));
  const rect = await splitter.boundingBox();
  assert(rect);
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    rect.x + rect.width / 2,
    rect.y + rect.height / 2 - 40,
    { steps: 5 },
  );
  await page.mouse.up();
  await expect(splitter).toHaveAttribute("aria-valuenow", String(start + 40));
  await page.reload();
  await expect(splitter).toHaveAttribute("aria-valuenow", String(start + 40));
  await settings.click();
  await page
    .getByLabel("화면 높이에 맞춰 타임라인 자동 조절", { exact: true })
    .check();
  await page.keyboard.press("Escape");
  await expect(splitter).toHaveAttribute("aria-valuenow", "315");
  await page.evaluate(() =>
    document.documentElement.style.setProperty("--ui-font-scale", "1.25"),
  );
  await measure("1440-font125");
  await page.setViewportSize({ width: 1280, height: 720 });
  await measure("1280-font125");
  const header = await page.evaluate(() => {
    const crumbNode = document.querySelector(".work-breadcrumb");
    const toolsNode = document.querySelector(".work-header-actions");
    const headerNode = document.querySelector(".app-header");
    if (!crumbNode || !toolsNode || !headerNode)
      throw new Error("header missing");
    const crumb = crumbNode.getBoundingClientRect(),
      tools = toolsNode.getBoundingClientRect();
    return {
      crumbRight: crumb.right,
      toolsLeft: tools.left,
      height: headerNode.getBoundingClientRect().height,
    };
  });
  assert(
    header.crumbRight <= header.toolsLeft && header.height <= 38,
    JSON.stringify(header),
  );
  assert.equal(await page.locator(".playout-session-bar").count(), 0);
  for (const name of ["PVW", "PGM"]) {
    const checker = page.getByRole("button", {
      name: `${name} 투명 격자`,
      exact: true,
    });
    const safe = page.getByRole("button", {
      name: `${name} 참고 안전영역`,
      exact: true,
    });
    await checker.click();
    await safe.click();
    await expect(checker).toHaveAttribute("aria-pressed", "true");
    await expect(safe).toHaveAttribute("aria-pressed", "true");
    const frame = page.locator(`.${name.toLowerCase()} .playout-monitor-frame`);
    assert(
      await frame.evaluate((node) =>
        getComputedStyle(node).backgroundImage.includes("conic-gradient"),
      ),
    );
    assert.equal(
      await frame.evaluate(
        (node) => getComputedStyle(node, "::after").pointerEvents,
      ),
      "none",
    );
  }
  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  await page
    .getByRole("navigation", { name: "설정 분류" })
    .getByRole("button", { name: "패널·모니터", exact: true })
    .click();
  await page
    .getByRole("button", { name: "선택 그래픽 열기", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("tab", { name: "큐시트 고정본", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  await page
    .getByLabel("선택 그래픽 패널 위치", { exact: true })
    .selectOption("hidden");
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "타임라인 편집 도움말", exact: true })
    .focus();
  await expect(page.getByRole("tooltip")).toContainText("단계 분할선");
  await page.keyboard.press("Escape");
  checks.push(
    "1280 at 125%: header does not overlap; local monitor overlays, dock reopening and keyboard help work without writes",
  );
  checks.push(
    "pointer divider persists, automatic height can resume, enlarged UI text retains visible controls",
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
} catch (error) {
  await page.screenshot({ path: `${out}/failure.png`, fullPage: true });
  throw error;
} finally {
  await writeFile(
    `${out}/result.json`,
    JSON.stringify({ checks, measurements, errors, writes }, null, 2),
  );
  await browser.close();
}
console.log(JSON.stringify({ checks, errors, writes }));
