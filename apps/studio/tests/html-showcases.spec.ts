import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { HtmlSession } from "../src/features/html-editor/html-graphic-document";
import { pauseHiddenHtmlAnimations } from "./html-preview-visibility";

const storageKey = "webcg-html-session-v1:news:designer:html-0";
const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const gallery = (page: Page) =>
  page.getByRole("dialog", { name: "방송 그래픽 쇼케이스", exact: true });
const frame = (page: Page) =>
  gallery(page).locator('.hg-runtime-frame[data-active="true"]').contentFrame();
const state = (page: Page): Promise<HtmlSession> =>
  page.evaluate(
    (key) => JSON.parse(sessionStorage.getItem(key) ?? "null"),
    storageKey,
  );
const ready = async (page: Page) => {
  await expect(gallery(page).locator(".hg-viewport")).toHaveAttribute(
    "data-phase",
    "ready",
  );
  await expect(button(gallery(page), "등장")).toBeEnabled();
};
async function enter(page: Page) {
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({ json: { token: "fixture", models: [], enabled: false } }),
  );
  await page.route("**/api/html-ai/generate", (route) => route.abort());
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/html-graphics/html-0/edit/");
  await expect(
    page.locator(".hg-preview-panel > .hg-viewport"),
  ).toHaveAttribute("data-phase", "ready");
}
async function open(page: Page, title?: string) {
  await button(page, "예제 둘러보기").click();
  await ready(page);
  if (title) {
    await gallery(page)
      .getByRole("button", { name: new RegExp(title) })
      .click();
    await ready(page);
  }
}
async function input(page: Page, label: string, value: string) {
  const field = gallery(page).getByLabel(label, { exact: true });
  await field.fill(value);
  await field.press("Enter");
  await ready(page);
}

test("숨긴 모션이 멈추는 환경에서 전술 등 쇼케이스4종을 편집기·독립 실행으로 불러온다", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await enter(page);
  await pauseHiddenHtmlAnimations(page);
  const main = page.locator(".hg-preview-panel > .hg-viewport");
  for (const [title, selector] of [
    ["축구 전술 분석", ".tactics"],
    ["축구 선수 소개", ".player"],
    ["테니스 매치 보드", ".tennis"],
    ["토론회 스피킹 클록", ".debate"],
  ] as const) {
    await open(page, title);
    await button(gallery(page), "현재 작업에 적용").click();
    await expect(main).toHaveAttribute("data-phase", "ready", {
      timeout: 15000,
    });
    const frame = main.locator('.hg-runtime-frame[data-active="true"]');
    await expect(frame.contentFrame().locator(selector)).toBeVisible();
    await expect(page.locator(".hg-runtime-error")).toHaveCount(0);
    await button(page, "퇴장").click();
    await expect(frame).toHaveCSS("visibility", "hidden");
    await button(page, "등장").click();
    await expect(frame).toHaveCSS("visibility", "visible");
    await expect(button(page, "다음")).toBeEnabled();
    const instance = await main.getAttribute("data-instance");
    await button(page, "미리보기 추가 메뉴").click();
    await page.getByRole("menuitem", { name: "미리보기 재시작" }).click();
    await expect(main).toHaveAttribute("data-phase", "ready");
    await expect(main).not.toHaveAttribute("data-instance", instance ?? "");
    await expect(frame.contentFrame().locator(selector)).toBeVisible();
    await button(page, "검사").click();
    await button(page, "기본값으로 별도 실행").click();
    const independent = page.getByRole("dialog", {
      name: "기본값으로 별도 실행",
      exact: true,
    });
    await expect(independent.locator(".hg-viewport")).toHaveAttribute(
      "data-phase",
      "ready",
    );
    await page.keyboard.press("Escape");
    await main.screenshot({
      path: info.outputPath(`${selector.slice(1)}.png`),
    });
  }
  await page.reload();
  await expect(main).toHaveAttribute("data-phase", "ready");
  await expect(
    main
      .locator('.hg-runtime-frame[data-active="true"]')
      .contentFrame()
      .locator(".debate"),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("선수 예제를 전체 화면으로 가져오고 코드·입력·기존 제작 영역과 시험값을 되돌린다", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await enter(page);
  await page.getByRole("switch", { name: "미리보기 시험 모드" }).check();
  await page.getByLabel("제목", { exact: true }).fill("보존할 개인 시험 문구");
  await page.getByLabel("제목", { exact: true }).press("Enter");
  await button(page, "제작 영역 선택").click();
  const grid = page.getByRole("dialog", { name: "제작 영역", exact: true });
  await grid.getByLabel("그리드", { exact: true }).selectOption("full");
  await grid.getByLabel("출력 크기").selectOption("3840x2160");
  await button(grid, "제작 영역 적용").click();
  const before = await state(page),
    previous = before.history[before.cursor]?.doc;
  await open(page);
  await expect(frame(page).locator(".portrait")).toBeVisible();
  const selectedExample = gallery(page).getByRole("button", {
    name: /축구 선수 소개/,
  });
  await selectedExample.focus();
  await selectedExample.press("Control+z");
  expect((await state(page)).cursor).toBe(before.cursor);
  await expect(frame(page).locator(".portrait")).toHaveJSProperty(
    "naturalWidth",
    512,
  );
  await gallery(page).getByRole("tab", { name: "입력", exact: true }).click();
  await input(page, "선수 이름", "차민준");
  await input(page, "영문 성", "CHA");
  await expect(frame(page).locator('[data-field="name"]')).toHaveText("차민준");
  await gallery(page)
    .getByRole("button", { name: /선수 프로필/ })
    .click();
  await ready(page);
  await expect(frame(page).locator('[data-step="profile"]')).toBeVisible();
  await button(gallery(page), "현재 작업에 적용").click();
  const main = page
    .locator('.hg-preview-panel .hg-runtime-frame[data-active="true"]')
    .contentFrame();
  await expect(main.locator(".player")).toBeVisible();
  await expect(main.locator('[data-field="name"]')).toHaveText("차민준");
  await expect(page.locator(".hg-preview-panel .hg-stage")).toHaveAttribute(
    "data-output-width",
    "1920",
  );
  const applied = await state(page);
  expect(applied.history[applied.cursor]?.doc.layout.grid).toMatchObject({
    width: 1920,
    height: 1080,
  });
  expect(applied.testValues).toEqual(before.testValues);
  await button(page, "되돌리기").click();
  const undone = await state(page);
  expect(undone.history[undone.cursor]?.doc).toEqual(previous);
  await page.getByRole("switch", { name: "미리보기 시험 모드" }).check();
  await expect(main.locator('h1[data-field="headline"]')).toHaveText(
    "보존할 개인 시험 문구",
  );
  await button(page, "다시 실행").click();
  await expect(main.locator('[data-field="name"]')).toHaveText("차민준");
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "HTML 코드 보기", exact: true }),
  ).toContainText('class="broadcast player"');
  await expect(page.locator(".hg-code-editor")).toContainText("자동 정렬됨");
  await page.screenshot({
    path: info.outputPath("showcase-applied.png"),
    animations: "disabled",
  });
  expect(errors).toEqual([]);
});

test("전술 포메이션·선수 위치·분석 공간·패스 동선·키 플레이어를 실제로 바꾼다", async ({
  page,
}, info) => {
  await enter(page);
  await open(page, "축구 전술 분석");
  const preview = frame(page);
  await expect(preview.locator(".player-node")).toHaveCount(11);
  const defender = preview.locator('[data-player="1"]');
  const initial = await defender.getAttribute("style");
  await button(gallery(page), "3-4-3").click();
  await expect(defender).not.toHaveAttribute("style", initial ?? "");
  await gallery(page)
    .getByRole("button", { name: /전술과 동선/ })
    .click();
  await ready(page);
  await expect(preview.locator(".routes")).toBeVisible();
  await button(gallery(page), "전방 압박").click();
  await expect(preview.locator(".phase-title")).toHaveText("WIN IT HIGH.");
  await button(gallery(page), "패스 동선 · 켜짐").click();
  await expect(preview.locator(".routes")).toBeHidden();
  await button(gallery(page), "공간 분석 · 켜짐").click();
  await expect(preview.locator(".zones")).toBeHidden();
  await gallery(page).getByRole("tab", { name: "입력", exact: true }).click();
  await input(page, "주목 선수 등번호", "11");
  const lineup = gallery(page).getByLabel("선발 명단 (위치 순서로 11줄)", {
    exact: true,
  });
  await lineup.fill(
    "J. HAN\nS. KIM\nM. PARK\nJ. CHOI\nT. KANG\nH. JUNG\nS. YOON\nJ. LEE\nH. SEO\nD. LEE\nJ. HONG",
  );
  await lineup.press("Control+Enter");
  await expect(
    preview.locator(".player-node.is-focus .player-number"),
  ).toHaveText("11");
  await gallery(page)
    .getByRole("button", { name: /키 플레이어/ })
    .click();
  await ready(page);
  await expect(preview.locator(".focus-name")).toContainText("J. HONG");
  const pitch = await preview.locator(".pitch-meta").boundingBox(),
    insight = await preview.locator(".tactics-insight").boundingBox();
  expect(pitch && insight && pitch.y + pitch.height <= insight.y + 1).toBe(
    true,
  );
  await page.screenshot({
    path: info.outputPath("showcase-tactics.png"),
    animations: "disabled",
  });
  await button(gallery(page), "퇴장").click();
  await expect(
    gallery(page).locator('.hg-runtime-frame[data-active="true"]'),
  ).toHaveCSS("visibility", "hidden");
  await button(gallery(page), "등장").click();
  await ready(page);
  await expect(preview.locator(".broadcast")).toBeVisible();
});

test("테니스 일반 포인트·타이브레이크·서브권·통계·선택한 승자를 표현한다", async ({
  page,
}, info) => {
  await enter(page);
  await open(page, "테니스 매치 보드");
  const preview = frame(page),
    dialog = gallery(page);
  await dialog
    .getByRole("group", { name: "A 포인트 선택", exact: true })
    .getByRole("button", { name: "AD", exact: true })
    .click();
  await expect(preview.locator('.score-row[data-side="A"] .point')).toHaveText(
    "AD",
  );
  await button(dialog, "타이브레이크").click();
  await expect(preview.locator('.score-row[data-side="A"] .point')).toHaveText(
    "6",
  );
  await button(dialog, "A 타이브레이크 +1").click();
  await expect(preview.locator('.score-row[data-side="A"] .point')).toHaveText(
    "7",
  );
  await dialog
    .getByRole("group", { name: "서브권 선택", exact: true })
    .getByRole("button", { name: "B", exact: true })
    .click();
  await expect(preview.locator('.score-row[data-side="B"]')).toHaveClass(
    /serving/,
  );
  await button(dialog, "포인트 초기화").click();
  await expect(preview.locator('.score-row[data-side="A"] .point')).toHaveText(
    "0",
  );
  await expect(preview.locator('.score-row[data-side="A"] .games')).toHaveText(
    "5",
  );
  await dialog.getByRole("button", { name: /매치 인사이트/ }).click();
  await ready(page);
  await expect(preview.locator('[data-step="stats"]')).toBeVisible();
  await expect(preview.locator('[data-field="acesA"]')).toHaveText("12");
  await dialog
    .getByRole("group", { name: "승자 선택", exact: true })
    .getByRole("button", { name: "B", exact: true })
    .click();
  await dialog.getByRole("button", { name: /경기 결과/ }).click();
  await ready(page);
  await expect(preview.locator(".winner-name")).toHaveText("MATEO SOLER");
  await expect(preview.locator(".result-heading")).toHaveText(
    "GAME. SET. MATCH.",
  );
  await button(dialog, "해설 문구 표시 · 꺼짐").click();
  await expect(preview.locator(".tennis-caption")).toBeVisible();
  await button(dialog, "해설 문구 표시 · 켜짐").click();
  await expect(preview.locator(".tennis-caption")).toBeHidden();
  await page.screenshot({
    path: info.outputPath("showcase-tennis.png"),
    animations: "disabled",
  });
});

test("두 발언자의 시간을 보존하고 일시정지·퇴장·재개·경고·0초 정지·연장을 처리한다", async ({
  page,
}, info) => {
  await enter(page);
  await open(page, "토론회 스피킹 클록");
  const preview = frame(page),
    dialog = gallery(page);
  await dialog.getByRole("tab", { name: "입력", exact: true }).click();
  await input(page, "A 배정 시간 (초)", "8");
  await input(page, "B 배정 시간 (초)", "10");
  await input(page, "마감 경고 기준 (초)", "7");
  await dialog.getByRole("tab", { name: "조작", exact: true }).click();
  await button(dialog, "타이머 진행 · 꺼짐").click();
  await expect(preview.locator(".clock-a")).toHaveText("00:07", {
    timeout: 5000,
  });
  await button(dialog, "B").click();
  const heldA = await preview.locator(".clock-a").textContent();
  await expect(preview.locator(".clock-b")).toHaveText("00:09", {
    timeout: 5000,
  });
  await expect(preview.locator(".clock-a")).toHaveText(heldA ?? "");
  await button(dialog, "타이머 진행 · 켜짐").click();
  const heldB = await preview.locator(".clock-b").textContent();
  await dialog.getByRole("tab", { name: "입력", exact: true }).click();
  await input(page, "토론 주제", "시간을 보존하는 정책 토론");
  await page.waitForTimeout(1100);
  await expect(preview.locator(".clock-b")).toHaveText(heldB ?? "");
  await expect(preview.locator('[data-field="topic"]')).toHaveText(
    "시간을 보존하는 정책 토론",
  );
  await dialog.getByRole("tab", { name: "조작", exact: true }).click();
  await button(dialog, "A").click();
  await expect(preview.locator(".clock-a")).toHaveText(heldA ?? "");
  await button(dialog, "타이머 진행 · 꺼짐").click();
  await expect(preview.locator(".debate")).toHaveAttribute(
    "data-state",
    "warning",
  );
  await button(dialog, "퇴장").click();
  await ready(page);
  const stopped = await preview.locator(".clock-a").textContent();
  await page.waitForTimeout(1100);
  await expect(preview.locator(".clock-a")).toHaveText(stopped ?? "");
  await button(dialog, "등장").click();
  await ready(page);
  await expect(preview.locator(".clock-a")).not.toHaveText("00:08");
  await button(dialog, "두 사람 시간 초기화").click();
  await expect(preview.locator(".clock-a")).toHaveText("00:08");
  await expect(preview.locator(".clock-b")).toHaveText("00:10");
  await dialog.getByRole("tab", { name: "입력", exact: true }).click();
  await input(page, "A 배정 시간 (초)", "1");
  await dialog.getByRole("tab", { name: "조작", exact: true }).click();
  await button(dialog, "타이머 진행 · 꺼짐").click();
  await expect(preview.locator(".clock-a")).toHaveText("00:00", {
    timeout: 5000,
  });
  await expect(preview.locator(".debate")).toHaveAttribute(
    "data-state",
    "expired",
  );
  await page.waitForTimeout(1100);
  await expect(preview.locator(".clock-a")).toHaveText("00:00");
  await button(dialog, "A 30초 추가").click();
  await expect(preview.locator(".clock-a")).toHaveText("00:30");
  await page.screenshot({
    path: info.outputPath("showcase-debate.png"),
    animations: "disabled",
  });
  await button(dialog, "현재 작업에 적용").click();
  const saved = await state(page);
  expect(saved.history[saved.cursor]?.doc.values.running).toBe(false);
});

test("입력은 예제 전환 동안 유지하고 요청 예시·JSON을 내려받으며 원본은 보존한다", async ({
  page,
  context,
}, info) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await enter(page);
  const original = await state(page);
  await open(page);
  await gallery(page).getByRole("tab", { name: "입력", exact: true }).click();
  await input(page, "선수 이름", "보존되는 예제 이름");
  await gallery(page)
    .getByRole("button", { name: /축구 전술 분석/ })
    .click();
  await ready(page);
  await gallery(page)
    .getByRole("button", { name: /축구 선수 소개/ })
    .click();
  await ready(page);
  await expect(
    gallery(page).getByLabel("선수 이름", { exact: true }),
  ).toHaveValue("보존되는 예제 이름");
  await button(gallery(page), "요청 예시 복사").click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    "축구 선수 소개",
  );
  const downloading = page.waitForEvent("download");
  await button(gallery(page), "예제 JSON").click();
  const download = await downloading,
    path = info.outputPath(download.suggestedFilename());
  await download.saveAs(path);
  const exported = JSON.parse(await readFile(path, "utf8"));
  expect(exported.values.name).toBe("보존되는 예제 이름");
  expect(exported.values.portrait).toMatch(/^data:image\/webp;base64,/);
  expect(exported.controls.length).toBeGreaterThan(0);
  expect(exported.playoutMotion).toEqual({ in: true, out: true });
  await page.keyboard.press("Escape");
  await expect(button(page, "예제 둘러보기")).toBeFocused();
  const after = await state(page);
  expect(after.history).toEqual(original.history);
  expect(after.testValues).toEqual(original.testValues);
});

test("코드 초안이 있으면 가져오기를 막고 초안·포커스를 유지한다", async ({
  page,
}) => {
  await enter(page);
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  const code = page.getByRole("textbox", {
    name: "HTML 코드 보기",
    exact: true,
  });
  await code.fill("<h1>보존할 코드 초안</h1>");
  await page.getByRole("tab", { name: "AI 대화", exact: true }).click();
  await open(page);
  await expect(button(gallery(page), "현재 작업에 적용")).toBeDisabled();
  await expect(gallery(page)).toContainText(
    "코드 초안을 반영하거나 취소한 뒤 예제를 가져오세요.",
  );
  await gallery(page)
    .getByRole("button", { name: "갤러리 닫기", exact: true })
    .first()
    .click();
  expect((await state(page)).codeDraft?.html).toContain("보존할 코드 초안");
  await expect(button(page, "예제 둘러보기")).toBeFocused();
});

test("데스크톱 높이·다크·모션 줄이기에서도 모든 예제와 조작에 접근한다", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await enter(page);
  await open(page);
  for (const [width, height] of [
    [1280, 720],
    [1440, 900],
    [1920, 1080],
  ] as const) {
    await page.setViewportSize({ width, height });
    const dialog = gallery(page);
    await expect(button(dialog, "현재 작업에 적용")).toBeInViewport();
    await expect(button(dialog, "예제 JSON")).toBeInViewport();
    const bounds = await dialog.boundingBox();
    expect(
      bounds &&
        bounds.x >= 0 &&
        bounds.y >= 0 &&
        bounds.x + bounds.width <= width + 1 &&
        bounds.y + bounds.height <= height + 1,
    ).toBe(true);
    expect(
      await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
    ).toBe(true);
    await page.screenshot({
      path: info.outputPath(`showcase-${width}-${height}.png`),
      animations: "disabled",
    });
  }
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    const key = "webcg-mockup-v1",
      current = JSON.parse(localStorage.getItem(key) ?? "{}");
    current.themes = { ...current.themes, designer: "dark" };
    localStorage.setItem(key, JSON.stringify(current));
  });
  await page.reload();
  await open(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.screenshot({
    path: info.outputPath("showcase-dark.png"),
    animations: "disabled",
  });
  for (const title of [
    "축구 선수 소개",
    "축구 전술 분석",
    "테니스 매치 보드",
    "토론회 스피킹 클록",
  ]) {
    await gallery(page)
      .getByRole("button", { name: new RegExp(title) })
      .click();
    await ready(page);
    expect(
      await frame(page)
        .locator(".broadcast")
        .evaluate(
          (node) =>
            node
              .getAnimations({ subtree: true })
              .filter((animation) => animation.playState === "running").length,
        ),
    ).toBe(0);
    await button(gallery(page), "즉시 숨김").click();
    await expect(
      gallery(page).locator('.hg-runtime-frame[data-active="true"]'),
    ).toHaveCSS("visibility", "hidden");
    await button(gallery(page), "등장").click();
    await ready(page);
    await expect(frame(page).locator(".broadcast")).toBeVisible();
  }
});

test("클립보드 실패 시 요청 예시 원문을 직접 복사할 수 있다", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: async () => {
        throw new Error("clipboard unavailable");
      },
    });
  });
  await enter(page);
  await open(page);
  await button(gallery(page), "요청 예시 복사").click();
  await expect(
    gallery(page).getByRole("tab", { name: "사용법", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    gallery(page).getByLabel("AI 요청 예시", { exact: true }),
  ).toHaveValue(/축구 선수 소개/);
  await expect(gallery(page).getByRole("status")).toContainText("직접 복사");
});

test("쇼케이스 로딩 중에도 원본의 문서·입력 되돌리기를 차단하고 닫기 포커스를 복구한다", async ({
  page,
}) => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/src/features/html-editor/HtmlShowcaseDialog.tsx*",
    async (route) => {
      await gate;
      await route.continue().catch(() => {});
    },
  );
  try {
    await enter(page);
    await page
      .getByLabel("제목", { exact: true })
      .fill("로딩 중 보존할 시험값");
    await page.getByLabel("제목", { exact: true }).press("Enter");
    await button(page, "제작 영역 선택").click();
    const grid = page.getByRole("dialog", { name: "제작 영역", exact: true });
    await grid.getByLabel("그리드", { exact: true }).selectOption("full");
    await grid.getByLabel("출력 크기").selectOption("3840x2160");
    await button(grid, "제작 영역 적용").click();
    const before = await state(page);
    await button(page, "예제 둘러보기").click();
    await expect(gallery(page)).toContainText(
      "예제와 선수 이미지를 준비하고 있습니다.",
    );
    await button(gallery(page), "갤러리 닫기").focus();
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+Shift+z");
    const after = await state(page);
    expect(after.cursor).toBe(before.cursor);
    expect(after.testValues).toEqual(before.testValues);
    await page.keyboard.press("Escape");
    await expect(button(page, "예제 둘러보기")).toBeFocused();
  } finally {
    release();
  }
});
