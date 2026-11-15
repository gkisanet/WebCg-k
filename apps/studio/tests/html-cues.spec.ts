import { expect, type Page, test } from "@playwright/test";
import {
  createHtmlDocument,
  type HtmlGraphic,
} from "../src/features/html-editor/html-graphic-document";
import { prepareHtmlPublication } from "../src/features/html-editor/html-publication";

const catalogKey = "webcg-html-catalog-v1:news";
const runtime = (page: Page) =>
  page.locator('.html-usage-preview .hg-runtime-frame[data-active="true"]');
const fields = (page: Page) => page.locator(".html-cue-fields");

async function seed(page: Page, published = false, broken = false) {
  const graphic: HtmlGraphic = {
    id: "html-cue",
    title: "방송 HTML 테스트",
    program: "뉴스투데이",
    programId: "programs-0",
    owner: "이지안",
    status: "작성 중",
    date: "오늘",
    detail: "HTML",
    variant: 0,
    version: 1,
    document: {
      ...createHtmlDocument(),
      revision: "html-fixed-v1",
      html: '<article><h1 data-field="title"></h1><p data-step="intro">소개 화면</p><p data-step="detail">상세 화면</p><span data-field="count"></span><span data-field="enabled"></span><span data-field="choice"></span></article>',
      css: "body{margin:0;background:#153b46;color:white;font-family:sans-serif}article{padding:80px}h1{font-size:90px}p,span{font-size:42px;margin-right:30px}",
      js: broken
        ? 'export default () => ({prepare(){throw new Error("게시 검사 실패 예시")}})'
        : 'export default () => ({update({data}){if(data.title === "실패")throw new Error("이번 입력은 실행할 수 없습니다")}})',
      fields: [
        { id: "f-title", key: "title", label: "제목", type: "text" },
        { id: "f-detail", key: "detail", label: "설명", type: "multiline" },
        { id: "f-count", key: "count", label: "숫자", type: "number" },
        { id: "f-enabled", key: "enabled", label: "사용", type: "boolean" },
        {
          id: "f-choice",
          key: "choice",
          label: "선택",
          type: "select",
          options: ["A", "B"],
        },
        { id: "f-color", key: "color", label: "색상", type: "color" },
      ],
      values: {
        title: "기본 제목",
        detail: "기본 설명",
        count: 2,
        enabled: true,
        choice: "A",
        color: "#123456",
      },
      steps: [
        { id: "intro", label: "소개" },
        { id: "detail", label: "상세" },
      ],
    },
  };
  if (published) graphic.publications = [prepareHtmlPublication(graphic)];
  await page.addInitScript(
    ({ key, value }) => {
      if (window !== window.top) return;
      if (!sessionStorage.getItem(key))
        sessionStorage.setItem(key, JSON.stringify(value));
    },
    { key: catalogKey, value: [graphic] },
  );
  await page.route("**/api/html-ai/config", (r) =>
    r.fulfill({ json: { token: "local-test", models: [], enabled: false } }),
  );
  await page.route("**/api/html-ai/generate", (r) => r.abort());
}
async function person(page: Page, name: string) {
  const returnToCue = /\/cuesheets\/cuesheets-/.test(page.url());
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: new RegExp(name) }).click();
  if (returnToCue) {
    await expect(page).toHaveURL(/\/dashboard\//);
    await page.goBack();
    if ((page.viewportSize()?.width ?? 1440) < 800)
      await page
        .getByRole("navigation", { name: "큐시트 작업 패널" })
        .getByRole("button", { name: "상세", exact: true })
        .click();
  }
}
async function publish(page: Page) {
  await page
    .getByRole("button", { name: "라이브러리에 게시", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "HTML 그래픽 게시",
    exact: true,
  });
  await dialog
    .getByRole("button", { name: "검사 후 게시", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
}
async function add(page: Page) {
  const library = page.getByRole("region", {
    name: "그래픽 라이브러리",
    exact: true,
  });
  await library.getByLabel("그래픽 형식").selectOption("html");
  await library
    .getByRole("button", { name: "방송 HTML 테스트 담기", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "담기", exact: true })
    .click();
  await expect(fields(page)).toBeVisible();
  await expect(
    fields(page).getByRole("region", {
      name: "HTML 그래픽 미리보기",
      exact: true,
    }),
  ).toHaveAttribute("data-phase", "ready");
}

test("HTML 게시·시험값 격리·큐 입력/단계·고정 게시본 왕복·혼합 묶음", async ({
  page,
}) => {
  await seed(page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/dashboard/");
  await person(page, "이지안");
  await page.goto("/html-graphics/html-cue/edit/");
  await page.getByRole("switch", { name: "미리보기 시험 모드" }).check();
  await page.getByLabel("제목", { exact: true }).fill("개인 시험 제목");
  await page.getByLabel("제목", { exact: true }).press("Enter");
  await page
    .getByRole("button", { name: "라이브러리에 게시", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "취소", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        (key) =>
          JSON.parse(sessionStorage.getItem(key) ?? "[]")[0].publications
            ?.length ?? 0,
        catalogKey,
      ),
    )
    .toBe(0);
  await publish(page);
  await expect
    .poll(() =>
      page.evaluate(
        (key) =>
          JSON.parse(sessionStorage.getItem(key) ?? "[]")[0].publications?.[0]
            ?.document.values.title,
        catalogKey,
      ),
    )
    .toBe("기본 제목");
  await person(page, "김하늘");
  await page.goto("/cuesheets/cuesheets-0/");
  await add(page);
  const form = fields(page);
  const instance = await form
    .getByRole("region", { name: "HTML 그래픽 미리보기", exact: true })
    .getAttribute("data-instance");
  await form.getByLabel("제목", { exact: true }).fill("이번 방송 제목");
  await form.getByLabel("설명", { exact: true }).fill("방송 설명\n두 번째 줄");
  await form.getByLabel("숫자", { exact: true }).fill("42");
  await form.getByLabel("사용", { exact: true }).uncheck();
  await form.getByLabel("선택", { exact: true }).selectOption("B");
  await form.getByLabel("색상", { exact: true }).fill("#abcdef");
  await form
    .getByRole("combobox", { name: "시작 단계", exact: true })
    .selectOption("detail");
  await expect(
    runtime(page)
      .contentFrame()
      .getByRole("heading", { name: "이번 방송 제목" }),
  ).toBeVisible();
  await expect(
    runtime(page).contentFrame().getByText("상세 화면", { exact: true }),
  ).toBeVisible();
  await expect(
    form.getByRole("region", { name: "HTML 그래픽 미리보기", exact: true }),
  ).toHaveAttribute("data-instance", instance ?? "");
  await form.getByRole("button", { name: "재생", exact: true }).click();
  await expect(form.getByLabel("미리보기 단계")).toHaveValue("detail");
  await form.getByRole("button", { name: "입력 저장", exact: true }).click();
  await expect(
    form.getByRole("button", { name: "입력 저장", exact: true }),
  ).toBeDisabled();
  await expect(form).toContainText("저장됨");
  await page.getByRole("link", { name: /HTML 게시본 열기/ }).click();
  await expect(
    runtime(page).contentFrame().getByRole("heading", { name: "기본 제목" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "라이브러리에 게시", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("link", { name: "큐시트로 돌아가기", exact: true })
    .click();
  await expect(fields(page).getByLabel("제목", { exact: true })).toHaveValue(
    "이번 방송 제목",
  );
  await page
    .getByRole("button", { name: "섹션 주요 소식", exact: true })
    .click();
  await page
    .getByRole("button", { name: "묶음으로 저장", exact: true })
    .click();
  const bundle = page.getByRole("dialog", {
    name: "섹션을 그래픽 묶음으로 저장",
  });
  await bundle.getByLabel("묶음 이름").fill("원본과 HTML 묶음");
  await bundle.getByLabel("현재 문구·이미지도 포함").check();
  await bundle.getByRole("button", { name: "묶음 저장", exact: true }).click();
  await page.getByRole("button", { name: /그래픽 이번 방송 제목/ }).click();
  await person(page, "이지안");
  await expect(fields(page).getByLabel("제목", { exact: true })).toBeEditable();
  await page.getByRole("link", { name: /HTML 게시본 열기/ }).click();
  await page.getByRole("link", { name: "작업본 편집", exact: true }).click();
  await page.getByRole("switch", { name: "미리보기 시험 모드" }).uncheck();
  await page.getByLabel("제목", { exact: true }).fill("새 원본 기본값");
  await page.getByLabel("제목", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await publish(page);
  await page
    .getByRole("link", { name: "큐시트로 돌아가기", exact: true })
    .click();
  await expect(
    page.getByRole("link", { name: /HTML 게시본 열기 · r1/ }),
  ).toBeVisible();
  await expect(
    runtime(page)
      .contentFrame()
      .getByRole("heading", { name: "이번 방송 제목" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "묶음", exact: true }).click();
  const card = page
    .getByRole("region", { name: "그래픽 라이브러리", exact: true })
    .locator("article")
    .filter({ hasText: "원본과 HTML 묶음" });
  await card.getByRole("button", { name: "묶음 담기", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "한 번에 담기", exact: true })
    .click();
  await expect(page.locator(".cue-work-entry")).toHaveCount(6);
  await page
    .getByRole("button", { name: /그래픽 이번 방송 제목/ })
    .last()
    .click();
  await expect(fields(page).getByLabel("시작 단계")).toHaveValue("detail");
  await expect(fields(page).getByLabel("숫자", { exact: true })).toHaveValue(
    "42",
  );
  await page.screenshot({
    path: "../../.local/v2/html-cue-validation/desktop.png",
    fullPage: true,
  });
  expect(errors).toEqual([]);
});

test("모바일 입력 실패·초안/역할 격리·취소·실행 정리", async ({ page }) => {
  await seed(page, true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/cuesheets/cuesheets-0/");
  await page
    .getByRole("navigation", { name: "큐시트 작업 패널" })
    .getByRole("button", { name: "라이브러리", exact: true })
    .click();
  await add(page);
  await fields(page).getByLabel("제목", { exact: true }).fill("실패");
  await fields(page).getByLabel("제목", { exact: true }).press("Tab");
  await fields(page)
    .getByRole("button", { name: "입력 저장", exact: true })
    .click();
  await expect(fields(page).getByRole("alert").last()).toContainText(
    "이번 입력은 실행할 수 없습니다",
  );
  await person(page, "이지안");
  await expect(fields(page).getByLabel("제목", { exact: true })).toHaveValue(
    "기본 제목",
  );
  await expect(
    fields(page).getByRole("button", { name: "입력 저장", exact: true }),
  ).toBeDisabled();
  await person(page, "김하늘");
  await expect(fields(page).getByLabel("제목", { exact: true })).toHaveValue(
    "실패",
  );
  await fields(page)
    .getByRole("button", { name: "변경 취소", exact: true })
    .click();
  await expect(fields(page).getByLabel("제목", { exact: true })).toHaveValue(
    "기본 제목",
  );
  await expect(
    runtime(page).contentFrame().getByRole("heading", { name: "기본 제목" }),
  ).toBeVisible();
  await fields(page).getByRole("button", { name: "재생", exact: true }).click();
  await expect(runtime(page)).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: "../../.local/v2/html-cue-validation/mobile.png",
    fullPage: false,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page
    .getByRole("link", { name: "큐시트 목록으로 돌아가기", exact: true })
    .click();
  await expect(page.locator(".html-cue-fields .hg-runtime-frame")).toHaveCount(
    0,
  );
});

test("실행 검사에 실패한 저장본은 게시하지 않는다", async ({ page }) => {
  await seed(page, false, true);
  await page.goto("/dashboard/");
  await person(page, "이지안");
  await page.goto("/html-graphics/html-cue/edit/");
  await page
    .getByRole("button", { name: "라이브러리에 게시", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "HTML 그래픽 게시",
    exact: true,
  });
  await dialog
    .getByRole("button", { name: "검사 후 게시", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toContainText("게시 검사 실패 예시");
  expect(
    await page.evaluate(
      (key) =>
        JSON.parse(sessionStorage.getItem(key) ?? "[]")[0].publications
          ?.length ?? 0,
      catalogKey,
    ),
  ).toBe(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "라이브러리에 게시", exact: true }),
  ).toBeFocused();
});
