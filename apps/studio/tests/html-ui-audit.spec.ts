import { expect, type Page, test } from "@playwright/test";
import { htmlAiModels } from "../src/features/html-editor/html-ai";
import type { HtmlSession } from "../src/features/html-editor/html-graphic-document";
import { closeWorkSettings, openWorkSettings } from "./work-settings";

const storageKey = "webcg-html-session-v1:news:designer:html-0";
const state = (page: Page): Promise<HtmlSession> =>
  page.evaluate(
    (key) => JSON.parse(sessionStorage.getItem(key) ?? "null"),
    storageKey,
  );
const preview = (page: Page) =>
  page.locator(".hg-preview-panel > .hg-viewport");
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

async function enter(page: Page, disabled = false) {
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({
      json: disabled
        ? {
            token: "fixture",
            enabled: false,
            defaultModelId: "glm-openrouter",
            models: htmlAiModels.map((m) => ({ ...m, configured: true })),
          }
        : { token: "fixture", enabled: false, models: [] },
    }),
  );
  await page.route("**/api/html-ai/generate", (route) => route.abort());
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/html-graphics/html-0/edit/");
  await expect(preview(page)).toHaveAttribute("data-phase", "ready");
}

test("코드를 보기만 하면 자동 정렬이 초안을 만들지 않고 탭·모션·기본 서체를 유지한다", async ({
  page,
}) => {
  await enter(page);
  const initial = await state(page);
  const revision = initial.history[initial.cursor]?.doc.revision;
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  for (const language of ["HTML", "CSS", "JS", "입력 구조", "HTML"]) {
    await page.getByRole("tab", { name: language, exact: true }).click();
    await expect(page.locator(".cm-editor")).toBeVisible();
    await expect(page.locator(".hg-code-editor")).toContainText("자동 정렬됨");
    expect((await state(page)).codeDraft).toBeNull();
  }
  await expect(button(page, "미리보기 갱신")).toBeDisabled();
  await expect(button(page, "목업 저장")).toBeDisabled();
  await button(page, "단계").click();
  const motion = page.getByRole("checkbox", {
    name: "CUT·FADE와 자체 모션 선택 지원",
  });
  await expect(motion).toBeEnabled();
  await motion.check();
  await expect(button(page, "목업 저장")).toBeEnabled();
  expect((await state(page)).codeDraft).toBeNull();
  await button(page, "되돌리기").click();
  expect(
    (await state(page)).history[(await state(page)).cursor]?.doc.revision,
  ).toBe(revision);
  const frame = page
    .locator('.hg-runtime-frame[data-active="true"]')
    .contentFrame();
  await expect(frame.locator("[data-target] body")).toHaveCSS(
    "font-family",
    /WebCG Preview/,
  );
  expect(
    await frame
      .locator("[data-target] body")
      .evaluate(() =>
        document.fonts.check('16px "WebCG Preview"', "방송 그래픽"),
      ),
  ).toBe(true);
});

test("가져오기·제작 영역·독립 실행·비교·다른 이름 저장을 닫으면 실행 버튼에 포커스를 돌린다", async ({
  page,
}) => {
  await enter(page);
  const importButton = button(page, "코드 가져오기");
  await importButton.click();
  const importDialog = page.getByRole("dialog", {
    name: "외부 AI 코드 가져오기",
    exact: true,
  });
  await importDialog
    .getByLabel("외부 AI 응답 또는 HTML 코드")
    .fill("<h1>보존할 코드</h1>");
  await page.keyboard.press("Escape");
  await expect(importDialog).toHaveCount(0);
  await expect(importButton).toBeFocused();
  await importButton.click();
  await expect(
    importDialog.getByLabel("외부 AI 응답 또는 HTML 코드"),
  ).toHaveValue("<h1>보존할 코드</h1>");
  await importDialog.getByRole("button", { name: "취소", exact: true }).click();
  await expect(importButton).toBeFocused();

  const grid = button(page, "제작 영역 선택");
  await grid.click();
  await expect(
    page.getByRole("dialog", { name: "제작 영역", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(grid).toBeFocused();
  const saveAs = button(page, "다른 이름으로 저장");
  await saveAs.click();
  await expect(
    page.getByRole("dialog", { name: "다른 이름으로 저장", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(saveAs).toBeFocused();

  await button(page, "검사").click();
  const trial = button(page, "기본값으로 별도 실행");
  await trial.click();
  await expect(
    page.getByRole("dialog", { name: "기본값으로 별도 실행", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trial).toBeFocused();
  await button(page, "입력값").click();
  await page.getByRole("switch", { name: "미리보기 시험 모드" }).uncheck();
  await page.getByLabel("제목", { exact: true }).fill("비교 점검");
  await page.getByLabel("제목", { exact: true }).press("Enter");
  const compare = button(page, "이전과 비교");
  await compare.click();
  await expect(
    page.getByRole("dialog", { name: "시안 비교", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(compare).toBeFocused();
});

test("낮은 데스크톱·확대 화면에서 패널과 모달을 조작하고 전체 배치를 초기화한다", async ({
  page,
}, info) => {
  await enter(page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  for (const [width, height] of [
    [1920, 1080],
    [1440, 900],
    [1280, 720],
    [1024, 768],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const name of [
      "영역 확대",
      "전체 화면",
      "내부 조작",
      "제작 영역 가이드",
      "단계",
      "검사",
      "입력값",
    ])
      await button(page, name).click();
    const handle = page.getByRole("separator", {
      name: "캔버스 아래 패널 높이",
      exact: true,
    });
    await handle.press("End");
    await expect(preview(page)).toBeInViewport();
    expect((await preview(page).boundingBox())?.height).toBeGreaterThanOrEqual(
      180,
    );
    await expect(button(page, "입력값")).toBeInViewport();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await button(page, "제작 영역 선택").click();
    const dialog = page.getByRole("dialog", { name: "제작 영역", exact: true });
    await dialog
      .getByRole("button", { name: "제작 영역 적용", exact: true })
      .focus();
    await expect(
      dialog.getByRole("button", { name: "제작 영역 적용", exact: true }),
    ).toBeInViewport();
    await page.keyboard.press("Escape");
    await page.screenshot({
      path: info.outputPath(`audit-${width}-${height}.png`),
    });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  const widthHandle = page.getByRole("separator", {
    name: "대화 패널 너비",
    exact: true,
  });
  await widthHandle.press("End");
  await expect(widthHandle).toHaveAttribute("aria-valuenow", "55");
  let settings = await openWorkSettings(page);
  await settings.getByLabel("데스크톱 대화 패널 표시").uncheck();
  await closeWorkSettings(page);
  await expect(
    page.getByRole("region", { name: "AI 대화와 코드", exact: true }),
  ).toBeHidden();
  settings = await openWorkSettings(page);
  await settings
    .getByRole("button", { name: "패널 배치 초기화", exact: true })
    .click();
  await closeWorkSettings(page);
  await expect(
    page.getByRole("region", { name: "AI 대화와 코드", exact: true }),
  ).toBeVisible();
  await expect(widthHandle).toHaveAttribute("aria-valuenow", "35");
  expect((await state(page)).toolsHeight).toBe(340);
  expect(errors).toEqual([]);
});

test("관리에서 AI를 끄면 등록된 모델이 있어도 요청을 보내지 않고 수동 코드를 허용한다", async ({
  page,
}) => {
  await enter(page, true);
  let calls = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/api/html-ai/generate")) calls++;
  });
  const settings = await openWorkSettings(page);
  await page
    .getByLabel("AI 모델", { exact: true })
    .selectOption("glm-openrouter");
  await expect(settings).toContainText("AI 사용이 꺼져 있습니다");
  await closeWorkSettings(page);
  await page.getByLabel("AI 수정 요청").fill("점수판을 만들어 주세요");
  await expect(button(page, "AI로 수정")).toBeDisabled();
  await expect(button(page, "코드 가져오기")).toBeEnabled();
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  await expect(button(page, "AI 코드 수정 제안")).toBeDisabled();
  expect(calls).toBe(0);
});

test("미적용 코드가 있으면 이전 문서를 저장하지 않고 취소 후 다시 저장할 수 있다", async ({
  page,
}) => {
  await enter(page);
  await page.getByRole("switch", { name: "미리보기 시험 모드" }).uncheck();
  await page.getByLabel("제목", { exact: true }).fill("저장할 새 제목");
  await page.getByLabel("제목", { exact: true }).press("Enter");
  await expect(button(page, "목업 저장")).toBeEnabled();
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  await page
    .getByRole("textbox", { name: "HTML 코드 보기", exact: true })
    .fill("<h1>아직 적용하지 않은 코드</h1>");
  await expect(button(page, "목업 저장")).toBeDisabled();
  await expect(button(page, "목업 저장")).toHaveAttribute(
    "title",
    /미리보기 갱신/,
  );
  await button(page, "코드 수정 취소").click();
  await expect(button(page, "목업 저장")).toBeEnabled();
  await button(page, "목업 저장").click();
  await expect(page.locator(".hg-status")).toContainText(
    "저장본을 갱신했습니다",
  );
});

test("가져오기 도구가 늦게 내려와도 즉시 취소하고 다른 창과 겹치지 않는다", async ({
  page,
}) => {
  await enter(page);
  const moduleUrl =
    /\/(?:src\/features\/html-editor\/HtmlImportDialog\.tsx|assets\/HtmlImportDialog-[^/?]+\.js)(?:\?.*)?$/;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(moduleUrl, async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  const opener = button(page, "코드 가져오기");
  await opener.click();
  const loading = page.getByRole("dialog", {
    name: "외부 AI 코드 가져오기",
    exact: true,
  });
  await expect(loading).toContainText("도구를 불러오는 중");
  await page.keyboard.press("Escape");
  await expect(loading).toHaveCount(0);
  await expect(opener).toBeFocused();
  const downloaded = page.waitForResponse(moduleUrl);
  release();
  await downloaded;
  await button(page, "다른 이름으로 저장").click();
  await expect(
    page.getByRole("dialog", { name: "다른 이름으로 저장", exact: true }),
  ).toBeVisible();
  await expect(loading).toHaveCount(0);
  await page.keyboard.press("Escape");
});
