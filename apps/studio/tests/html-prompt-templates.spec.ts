import { expect, type Page, test } from "@playwright/test";
import { htmlAiModels } from "../src/features/html-editor/html-ai";
import { closeWorkSettings, openWorkSettings } from "./work-settings";

const key = "webcg-html-session-v1:news:designer:html-0";
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "AI 요청 작성 양식", exact: true });
async function enter(page: Page, configured = false) {
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({
      json: {
        token: "fixture",
        defaultModelId: "glm-openrouter",
        models: configured
          ? htmlAiModels.map((m) => ({ ...m, configured: true }))
          : [],
        enabled: configured,
      },
    }),
  );
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/html-graphics/html-0/edit/");
  await expect(
    page.locator(".hg-preview-panel > .hg-viewport"),
  ).toHaveAttribute("data-phase", "ready");
}

test("처음부터 양식과 지원 범위를 보고 입력창에 넣어 편집·재개한다", async ({
  page,
}, info) => {
  let calls = 0;
  await page.route("**/api/html-ai/generate", (route) => {
    calls++;
    return route.abort();
  });
  await enter(page);
  await expect(page.locator(".hg-welcome")).toContainText("만들고 싶은 그래픽");
  await button(page, "작성 양식").click();
  await expect(dialog(page).getByLabel("양식 종류")).toHaveValue("basic");
  await expect(dialog(page).getByLabel("양식 미리보기")).toContainText(
    "1920 × 1080px",
  );
  await expect(dialog(page)).toContainText(
    "CUT은 모션 없이 즉시 표시·숨기는 동작",
  );
  await expect(dialog(page)).toContainText("최대 12단계");
  await expect(dialog(page)).toContainText("자체 모션은 ‘단계’에서 설정");
  await expect(dialog(page)).toContainText("예시 모델 · 고정 응답");
  await page.screenshot({
    path: info.outputPath("request-template-basic.png"),
  });
  await dialog(page)
    .getByRole("button", { name: "입력창에 넣기", exact: true })
    .click();
  const input = page.getByLabel("AI 수정 요청", { exact: true });
  await expect(input).toBeFocused();
  await expect(input).toContainText("[IN · 등장 모션]");
  await expect(input).toContainText("[OUT · 퇴장 모션]");
  await expect(input).toContainText("[STEP · 단계]");
  const edited = (await input.inputValue()).replace("#102B39", "#223344");
  await input.fill(edited);
  await page.reload();
  await expect(input).toHaveValue(edited);
  expect(calls).toBe(0);
  expect(
    await page.evaluate(
      (key) => JSON.parse(sessionStorage.getItem(key) ?? "null").codeDraft,
      key,
    ),
  ).toBeNull();
});

test("타이머·스코어보드 양식을 복사하고 기존 요청을 덮어쓰지 않는다", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.route("**/api/html-ai/generate", (route) => route.abort());
  await enter(page);
  await button(page, "기본 양식 복사").click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    "[제작 목적]",
  );
  const input = page.getByLabel("AI 수정 요청", { exact: true });
  const original = "기존 요청: 이름과 강조색은 유지해 주세요.\n";
  await input.fill(original);
  await button(page, "작성 양식").click();
  await dialog(page).getByLabel("양식 종류").selectOption("timer");
  await expect(dialog(page).getByLabel("양식 미리보기")).toContainText(
    "진행 / 일시정지 토글",
  );
  await expect(dialog(page).getByLabel("양식 미리보기")).toContainText(
    "00:00 유지",
  );
  await dialog(page)
    .getByRole("button", { name: "양식 복사", exact: true })
    .click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    await dialog(page).getByLabel("양식 미리보기").inputValue(),
  );
  await dialog(page).getByLabel("양식 종류").selectOption("scoreboard");
  await expect(dialog(page).getByLabel("양식 미리보기")).toContainText(
    "두 점수를 동시에 0으로",
  );
  await page.keyboard.press("Escape");
  await expect(button(page, "작성 양식")).toBeFocused();
  await expect(input).toHaveValue(original);
  await button(page, "작성 양식").click();
  const text = await dialog(page).getByLabel("양식 미리보기").inputValue();
  await dialog(page)
    .getByRole("button", { name: "기존 요청 뒤에 추가", exact: true })
    .click();
  await expect(input).toHaveValue(`${original}\n\n${text}`);
  await expect(input).toBeFocused();
});

test("길이 초과·클립보드 실패에도 기존 요청을 보존한다", async ({ page }) => {
  await enter(page);
  const input = page.getByLabel("AI 수정 요청", { exact: true });
  const original = "보존할 문구".repeat(1200);
  await input.fill(original);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          throw new Error("denied");
        },
      },
    });
  });
  await button(page, "기본 양식 복사").click();
  await expect(page.locator(".hg-status")).toContainText("직접 복사");
  await button(page, "작성 양식").click();
  await expect(dialog(page).getByRole("alert")).toContainText("8,000자");
  await expect(
    dialog(page).getByRole("button", {
      name: "기존 요청 뒤에 추가",
      exact: true,
    }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(input).toHaveValue(original);
});

test("양식은 명시 요청 때만 기존 AI 요청으로 전달한다", async ({ page }) => {
  let sent: { request: string; document: { layout: unknown } } | undefined;
  await page.route("**/api/html-ai/generate", async (route) => {
    const input = route.request().postDataJSON();
    sent = input;
    await route.fulfill({
      json: {
        proposal: {
          requestId: input.requestId,
          baseRevision: input.document.revision,
          reply: "요청 양식을 확인했습니다.",
          patch: {
            html: null,
            css: null,
            js: null,
            fields: null,
            controls: null,
            defaults: null,
            steps: null,
          },
        },
        model: input.modelId,
        provider: "fixture",
      },
    });
  });
  await enter(page, true);
  const settings = await openWorkSettings(page);
  await settings
    .getByLabel("AI 모델", { exact: true })
    .selectOption("glm-openrouter");
  await closeWorkSettings(page);
  await button(page, "작성 양식").click();
  await dialog(page).getByLabel("양식 종류").selectOption("timer");
  await dialog(page)
    .getByRole("button", { name: "입력창에 넣기", exact: true })
    .click();
  expect(sent).toBeUndefined();
  const input = page.getByLabel("AI 수정 요청", { exact: true });
  const request = (await input.inputValue()).replace("60초", "90초");
  await input.fill(request);
  await button(page, "AI로 수정").click();
  await expect.poll(() => sent?.request).toBe(request);
  await expect(page.locator(".hg-turn").last()).not.toHaveAttribute(
    "data-status",
    "pending",
  );
  await expect(page.locator(".hg-turn").last()).toContainText(
    "요청 양식을 확인했습니다",
  );
});

test("낮은 데스크톱·작은 패널·다크에서 양식과 요청 버튼에 접근한다", async ({
  page,
}, info) => {
  await enter(page);
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [1024, 768],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(button(page, "작성 양식")).toBeInViewport();
    await expect(button(page, "예시 생성")).toBeInViewport();
    await button(page, "작성 양식").click();
    await dialog(page)
      .getByRole("button", { name: "입력창에 넣기", exact: true })
      .focus();
    await expect(
      dialog(page).getByRole("button", { name: "입력창에 넣기", exact: true }),
    ).toBeInViewport();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.keyboard.press("Escape");
  }
  await page.evaluate(() => {
    const key = "webcg-mockup-v1";
    const value = JSON.parse(localStorage.getItem(key) ?? "{}");
    value.themes = { ...value.themes, designer: "dark" };
    localStorage.setItem(key, JSON.stringify(value));
  });
  await page.reload();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await button(page, "작성 양식").click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(dialog(page).getByLabel("양식 미리보기")).toBeVisible();
  await page.screenshot({ path: info.outputPath("request-template-dark.png") });
});
