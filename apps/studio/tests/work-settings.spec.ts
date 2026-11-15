import { expect, type Page, test } from "@playwright/test";
import {
  type HtmlAiRequest,
  htmlAiModels,
} from "../src/features/html-editor/html-ai";
import { closeWorkSettings, openWorkSettings } from "./work-settings";

test.beforeEach(async ({ page }) => {
  // Never infer with local credentials during UI checks.
  await page.route("**/api/**", (route) =>
    route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  for (const endpoint of ["html-ai", "ai"])
    await page.route(`**/api/${endpoint}/config`, (route) =>
      route.fulfill({
        json: {
          token: "fixture",
          enabled: true,
          defaultModelId: "glm-openrouter",
          models: htmlAiModels.map((m) => ({ ...m, configured: true })),
        },
      }),
    );
});
async function person(page: Page, name: string) {
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
}

test("HTML 제작 영역은 캔버스에 한 번만 표시하고 설정 변경은 대화·문맥·되돌림을 유지한다", async ({
  page,
}, info) => {
  await person(page, "이지안");
  await page.goto("/html-graphics/html-0/edit/");
  await expect(page.locator(".hg-context-bar")).toHaveCount(0);
  await expect(page.getByLabel("AI 모델", { exact: true })).toHaveCount(0);
  const region = page.getByRole("button", {
    name: "제작 영역 선택",
    exact: true,
  });
  await expect(region).toHaveCount(1);
  await expect(
    page
      .getByRole("region", { name: "미리보기와 도구", exact: true })
      .getByRole("button", { name: "제작 영역 선택" }),
  ).toBeVisible();
  await expect(
    page
      .locator(".app-header")
      .getByRole("button", { name: "되돌리기", exact: true }),
  ).toBeVisible();
  await page.getByLabel("AI 수정 요청").fill("색상을 유지하며 이어서 제작");
  let sent: HtmlAiRequest | undefined;
  await page.route("**/api/html-ai/generate", (route) => {
    const input: HtmlAiRequest = route.request().postDataJSON();
    sent = input;
    return route.fulfill({
      json: {
        proposal: {
          requestId: input.requestId,
          baseRevision: input.document.revision,
          reply: "제작 조건을 확인했습니다.",
          patch: {
            html: null,
            css: null,
            js: null,
            fields: null,
            defaults: null,
            steps: null,
          },
        },
        model: input.modelId,
        provider: "fixture",
      },
    });
  });
  const settings = await openWorkSettings(page);
  await settings.getByLabel("AI 모델", { exact: true }).selectOption("dots");
  await settings
    .getByLabel("유지할 제작 조건", { exact: true })
    .fill("선택한 그리드와 이름 필드 유지");
  await settings
    .getByLabel("유지할 제작 조건", { exact: true })
    .evaluate((node) => {
      node.setAttribute("data-identity", "same-settings-input");
    });
  const categories = settings.getByRole("navigation", { name: "설정 분류" });
  await categories.getByRole("button", { name: "화면", exact: true }).click();
  await expect(
    settings.getByLabel("유지할 제작 조건", { exact: true }),
  ).toBeHidden();
  await categories.getByRole("button", { name: "작업", exact: true }).click();
  await expect(
    settings.getByLabel("유지할 제작 조건", { exact: true }),
  ).toHaveValue("선택한 그리드와 이름 필드 유지");
  await expect(
    settings.getByLabel("유지할 제작 조건", { exact: true }),
  ).toHaveAttribute("data-identity", "same-settings-input");
  await page.screenshot({ path: info.outputPath("html-settings-1440.png") });
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "작업 설정", exact: true }),
  ).toBeFocused();
  await expect(page.getByLabel("AI 수정 요청")).toHaveValue(
    "색상을 유지하며 이어서 제작",
  );
  await openWorkSettings(page);
  await page
    .getByRole("checkbox", { name: "데스크톱 대화 패널 표시", exact: true })
    .uncheck();
  await closeWorkSettings(page);
  await expect(page.locator(".hg-conversation")).toBeHidden();
  await openWorkSettings(page);
  await page
    .getByRole("button", { name: "패널 배치 초기화", exact: true })
    .click();
  await closeWorkSettings(page);
  await expect(page.getByLabel("AI 수정 요청")).toHaveValue(
    "색상을 유지하며 이어서 제작",
  );
  await page.getByRole("button", { name: "AI로 수정", exact: true }).click();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "answered",
  );
  expect(sent?.modelId).toBe("dots");
  expect(sent?.brief).toBe("선택한 그리드와 이름 필드 유지");
  const before = await region.textContent();
  await region.click();
  const grid = page.getByRole("dialog", { name: "제작 영역", exact: true });
  await grid.getByLabel("그리드", { exact: true }).selectOption("grids-1");
  await grid
    .getByRole("button", { name: "제작 영역 적용", exact: true })
    .click();
  await expect(region).toBeFocused();
  await page
    .locator(".app-header")
    .getByRole("button", { name: "되돌리기", exact: true })
    .click();
  await expect(region).toHaveText(before ?? "");
  await page
    .locator(".app-header")
    .getByRole("button", { name: "다시 실행", exact: true })
    .click();
  await expect(region).not.toHaveText(before ?? "");
  await page.reload();
  await openWorkSettings(page);
  await expect(page.getByLabel("AI 모델", { exact: true })).toHaveValue("dots");
  await expect(
    page.getByLabel("유지할 제작 조건", { exact: true }),
  ).toHaveValue("선택한 그리드와 이름 필드 유지");
  await closeWorkSettings(page);
  await page.screenshot({ path: info.outputPath("html-clean-1440.png") });
});

test("네 편집기의 같은 헤더 설정을 데스크톱·모바일·큰 글자로 열고 화면 테마를 공유한다", async ({
  page,
}, info) => {
  await person(page, "한유진");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const [kind, path] of [
    ["html", "/html-graphics/html-0/edit/"],
    ["graphic", "/graphics/graphics-0/edit/"],
    ["grid", "/grids/grids-0/edit/"],
    ["cue", "/cuesheets/cuesheets-1/"],
  ]) {
    await page.goto(path ?? "");
    for (const width of [1440, 960, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const opener = page
        .locator(".app-header")
        .getByRole("button", { name: "작업 설정", exact: true });
      await expect(opener).toBeInViewport();
      const dialog = await openWorkSettings(page);
      await dialog
        .getByRole("navigation", { name: "설정 분류" })
        .getByRole("button", { name: "화면", exact: true })
        .click();
      await expect(
        dialog.getByRole("link", { name: "AI 작업 설정", exact: true }),
      ).toBeVisible();
      await dialog
        .getByLabel("화면 테마", { exact: true })
        .selectOption("dark");
      await expect(page.locator("html")).toHaveClass(/dark/);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      ).toBe(true);
      const box = await dialog.boundingBox();
      expect(box?.y).toBeGreaterThanOrEqual(0);
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(900);
      await page.screenshot({
        path: info.outputPath(`${kind}-settings-${width}.png`),
      });
      await page.keyboard.press("Escape");
      await expect(opener).toBeFocused();
      if (width === 390)
        await page.screenshot({
          path: info.outputPath(`${kind}-clean-390.png`),
        });
    }
    await page.setViewportSize({ width: 960, height: 900 });
    await page.evaluate(() =>
      document.documentElement.style.setProperty("--ui-font-scale", "1.6"),
    );
    await openWorkSettings(page);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
    await closeWorkSettings(page);
    await page.evaluate(() =>
      document.documentElement.style.removeProperty("--ui-font-scale"),
    );
  }
  expect(errors).toEqual([]);
});

test("큐시트 패널과 교정 모델 설정을 모으고 작성 중인 전달사항을 보존한다", async ({
  page,
}) => {
  await page.goto("/cuesheets/cuesheets-1/");
  const notes = page.getByLabel("전달사항", { exact: true });
  await notes.fill("아직 저장하지 않은 전달사항");
  const settings = await openWorkSettings(page);
  await settings.getByRole("checkbox", { name: "라이브러리 표시" }).uncheck();
  await settings.getByLabel("교정 모델", { exact: true }).selectOption("dots");
  await expect(settings.getByRole("link", { name: "API 키 관리" })).toHaveCount(
    0,
  );
  await closeWorkSettings(page);
  await expect(
    page.getByRole("region", { name: "그래픽 라이브러리" }),
  ).toBeHidden();
  await expect(notes).toHaveValue("아직 저장하지 않은 전달사항");
  await page.getByRole("button", { name: "문구 교정", exact: true }).click();
  const review = page.getByRole("dialog", {
    name: "방송 문구 교정",
    exact: true,
  });
  await expect(review.getByLabel("교정 모델", { exact: true })).toHaveCount(0);
  await expect(review).toContainText("Dots3-Note");
  await page.keyboard.press("Escape");
  await openWorkSettings(page);
  await page
    .getByRole("button", { name: "패널 배치 초기화", exact: true })
    .click();
  await closeWorkSettings(page);
  await expect(
    page.getByRole("region", { name: "그래픽 라이브러리" }),
  ).toBeVisible();
  await expect(notes).toHaveValue("아직 저장하지 않은 전달사항");
});

test("읽기 전용 모델 잠금과 문서 전환의 설정 분리를 유지한다", async ({
  page,
}) => {
  await person(page, "정민준");
  await page.goto("/html-graphics/html-0/edit/");
  const settings = await openWorkSettings(page);
  await expect(settings.getByLabel("AI 모델", { exact: true })).toBeDisabled();
  await expect(
    settings.getByLabel("유지할 제작 조건", { exact: true }),
  ).toBeDisabled();
  await settings
    .getByRole("navigation", { name: "설정 분류" })
    .getByRole("button", { name: "화면", exact: true })
    .click();
  await expect(
    settings.getByRole("link", { name: "API 키 관리" }),
  ).toBeVisible();
  await closeWorkSettings(page);
  await person(page, "한유진");
  await page.goto("/html-graphics/html-0/edit/");
  await openWorkSettings(page);
  await page
    .getByLabel("유지할 제작 조건", { exact: true })
    .fill("HTML 전용 조건");
  await closeWorkSettings(page);
  await page
    .getByRole("link", { name: "HTML 그래픽 목록으로 돌아가기" })
    .click();
  await page.goto("/grids/grids-0/edit/");
  await openWorkSettings(page);
  await expect(page.getByLabel("AI 모델", { exact: true })).toHaveCount(0);
  await expect(page.getByText("HTML 전용 조건", { exact: true })).toHaveCount(
    0,
  );
});
