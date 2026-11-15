import { expect, type Page, test } from "@playwright/test";
import { htmlAiModels } from "../src/features/html-editor/html-ai";
import {
  type HtmlSession,
  htmlCodeDraft,
} from "../src/features/html-editor/html-graphic-document";
import { closeWorkSettings, openWorkSettings } from "./work-settings";

const moduleUrl =
  /\/(?:src\/features\/html-editor\/HtmlGraphicEditor\.tsx|assets\/HtmlGraphicEditor-[^/?]+\.js)(?:\?.*)?$/;
const storageKey = "webcg-html-session-v1:news:designer:html-0";
async function designer(page: Page) {
  // This check never needs inference, including when a real paid key is set.
  await page.route("**/api/html-ai/generate", (route) => route.abort());
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({
      json: {
        token: "recovery-fixture",
        defaultModelId: "glm-openrouter",
        models: htmlAiModels.map((model) => ({ ...model, configured: true })),
      },
    }),
  );
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
}

test("모듈 다운로드 실패 후 같은 주소에서 대화·초안·OpenRouter 선택을 복원한다", async ({
  page,
}, testInfo) => {
  await designer(page);
  await page.goto("/html-graphics/html-0/edit/?tab=chat");
  const prompt = "파란 색상과 기존 이름 필드를 유지해 주세요.";
  await page.getByLabel("AI 수정 요청").fill(prompt);
  await openWorkSettings(page);
  await expect(page.getByLabel("AI 모델", { exact: true })).toHaveValue(
    "glm-openrouter",
  );
  await closeWorkSettings(page);
  const saved = await page.evaluate(
    (key) => sessionStorage.getItem(key),
    storageKey,
  );
  expect(saved).toBeTruthy();
  const original: HtmlSession = JSON.parse(saved ?? "null");
  const doc = original.history[original.cursor]?.doc;
  if (!doc) throw new Error("Expected saved HTML document");
  original.turns.push({
    id: "saved-conversation",
    request: "기존 이름 필드를 유지해 주세요.",
    reply: "이름 필드를 유지하며 이어서 제작합니다.",
    status: "answered",
    baseRevision: doc.revision,
    model: "GLM 5.3 · OpenRouter",
    context: {
      layout: doc.layout,
      fieldIds: doc.fields.map((field) => field.id),
      stepIds: doc.steps.map((step) => step.id),
      target: "all",
    },
  });
  original.codeDraft = {
    ...htmlCodeDraft(doc),
    css: `${doc.css}\n/* 아직 적용하지 않은 수정 */`,
  };
  const session = JSON.stringify(original);
  await page.evaluate(({ key, value }) => sessionStorage.setItem(key, value), {
    key: storageKey,
    value: session,
  });
  let failedDownloads = 0;
  await page.route(moduleUrl, (route) => {
    failedDownloads++;
    return route.abort("failed");
  });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "HTML 에디터를 열지 못했습니다" }),
  ).toBeVisible();
  expect(failedDownloads).toBeGreaterThan(0);
  await expect(page.getByRole("alert")).toContainText("대화와 초안");
  await page.screenshot({ path: testInfo.outputPath("recovery-1440.png") });
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key), storageKey),
  ).toEqual(session);
  await page.unroute(moduleUrl);
  await page.getByRole("button", { name: "에디터 다시 열기" }).click();
  await expect(page).toHaveURL(/\/html-graphics\/html-0\/edit\/\?tab=chat$/);
  await expect(page.getByLabel("AI 수정 요청")).toHaveValue(prompt);
  await openWorkSettings(page);
  await expect(page.getByLabel("AI 모델", { exact: true })).toHaveValue(
    "glm-openrouter",
  );
  await closeWorkSettings(page);
  const restored = await page.evaluate(
    (key) => JSON.parse(sessionStorage.getItem(key) ?? "null"),
    storageKey,
  );
  expect(restored.history).toEqual(original.history);
  expect(restored.turns).toEqual(original.turns);
  expect(restored.codeDraft).toEqual(original.codeDraft);
  await expect(page.locator(".hg-turn")).toHaveCount(1);
  await expect(page.locator(".hg-turn")).toContainText(
    "이름 필드를 유지하며 이어서 제작합니다.",
  );
  await expect(
    page.locator('[aria-label="HTML 그래픽 미리보기"]').first(),
  ).toHaveAttribute("data-phase", "ready");
});

test("지속되는 다운로드 실패에서 자동 새로고침 없이 모바일 목록으로 복귀한다", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await designer(page);
  await page.route(moduleUrl, (route) => route.abort("failed"));
  let documents = 0;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      documents++;
  });
  await page.goto("/html-graphics/html-0/edit/");
  await expect(
    page.getByRole("heading", { name: "HTML 에디터를 열지 못했습니다" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "에디터 다시 열기" }).click();
  await expect(
    page.getByRole("heading", { name: "HTML 에디터를 열지 못했습니다" }),
  ).toBeVisible();
  expect(documents).toBe(2);
  await page.getByText("오류 내용", { exact: true }).click();
  await expect(page.locator(".hg-load-error pre")).toContainText(
    "Failed to fetch dynamically imported module",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("recovery-390.png") });
  await page
    .getByRole("link", { name: "HTML 그래픽 목록", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/html-graphics\/$/);
  await expect(
    page.getByRole("heading", { name: /^HTML 그래픽/ }),
  ).toBeVisible();
});
