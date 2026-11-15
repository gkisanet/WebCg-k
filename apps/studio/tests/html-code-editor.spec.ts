import { expect, type Page, test } from "@playwright/test";
import { createGrid } from "../src/features/grid/grid-model";
import {
  type HtmlAiRequest,
  htmlAiModels,
} from "../src/features/html-editor/html-ai";
import {
  createHtmlDocument,
  type HtmlGraphic,
  type HtmlSession,
  htmlLayout,
  newHtmlSession,
  personExample,
} from "../src/features/html-editor/html-graphic-document";

const storageKey = "webcg-html-session-v1:news:designer:html-0";
const responseCode = "export default () => ({ show() {} }); // AI 수정안";
async function read(page: Page): Promise<HtmlSession> {
  return page.evaluate(
    (key) => JSON.parse(sessionStorage.getItem(key) ?? "null"),
    storageKey,
  );
}
async function enter(page: Page) {
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({
      json: {
        token: "fixture",
        defaultModelId: "glm-openrouter",
        models: htmlAiModels.map((m) => ({ ...m, configured: true })),
      },
    }),
  );
  await page.route("**/api/html-ai/generate", (route) => route.abort());
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  const document = personExample(
    createHtmlDocument(htmlLayout(createGrid("lower"), ["caption"])),
  );
  document.js = "";
  const graphic: HtmlGraphic = {
    id: "html-0",
    title: "코드 검사",
    program: "뉴스",
    owner: "디자인",
    date: "오늘",
    detail: "",
    status: "작성 중",
    variant: 0,
    version: 1,
    document,
  };
  await page.evaluate(
    ({ key, session }) => sessionStorage.setItem(key, JSON.stringify(session)),
    {
      key: storageKey,
      session: { ...newHtmlSession(graphic), aiModel: "glm-openrouter" },
    },
  );
  await page.goto("/html-graphics/html-0/edit/");
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  await expect(page.locator(".cm-editor")).toBeVisible();
}
async function tab(page: Page, name: string) {
  await page.getByRole("tab", { name, exact: true }).click();
  return page.getByRole("textbox", {
    name: `${name === "입력 구조" ? "SCHEMA" : name} 코드 보기`,
    exact: true,
  });
}
function proposal(input: HtmlAiRequest) {
  return {
    proposal: {
      requestId: input.requestId,
      baseRevision: input.document.revision,
      reply: "괄호 오류를 수정했습니다.",
      patch: {
        html: null,
        css: null,
        js: responseCode,
        fields: null,
        defaults: null,
        steps: null,
      },
    },
    model: input.modelId,
    provider: "fixture",
  };
}

test("긴 HTML·CSS·JS·입력 구조를 코드 영역 안에서 스크롤하고 도구와 적용 버튼을 유지한다", async ({
  page,
}, info) => {
  await enter(page);
  const longText = "긴 코드 가로 스크롤 ".repeat(150);
  const schemaFields = Array.from({ length: 80 }, (_, index) => ({
    id: `field${index}`,
    key: `field${index}`,
    label: `입력 ${index}`,
    type: "text",
  }));
  const sources = [
    [
      "HTML",
      `<!--${longText}-->\n<section>\n${Array.from({ length: 200 }, (_, index) => `  <p>문구 ${index}</p>`).join("\n")}\n</section>`,
    ],
    [
      "CSS",
      `/*${longText}*/\n${Array.from({ length: 200 }, (_, index) => `.item${index} { color: #112233; }`).join("\n")}`,
    ],
    [
      "JS",
      `//${longText}\n${Array.from({ length: 200 }, (_, index) => `const value${index} = ${index};`).join("\n")}`,
    ],
    [
      "입력 구조",
      JSON.stringify(
        {
          defaults: Object.fromEntries(
            schemaFields.map((field, index) => [
              field.key,
              index === 0 ? longText : "기본값",
            ]),
          ),
          fields: schemaFields,
          steps: [{ id: "intro", label: "소개" }],
        },
        null,
        2,
      ),
    ],
  ];
  for (const [name, source] of sources) {
    const code = await tab(page, name ?? "");
    await code.fill(source ?? "");
    await code.focus();
    await code.press("Control+Home");
    const scroller = page.locator(".hg-codemirror .cm-scroller");
    const panel = page.locator(".hg-code-panel");
    await expect
      .poll(() =>
        scroller.evaluate(
          (node) =>
            node.scrollHeight > node.clientHeight && node.clientHeight > 100,
        ),
      )
      .toBe(true);
    await expect
      .poll(() =>
        scroller.evaluate((node) => node.scrollWidth > node.clientWidth),
      )
      .toBe(true);
    const before = await page.evaluate(() => ({
      pageY: scrollY,
      panelY: document.querySelector(".hg-code-panel")?.scrollTop,
    }));
    await scroller.hover();
    await page.mouse.wheel(400, 0);
    await expect
      .poll(() => scroller.evaluate((node) => node.scrollLeft))
      .toBeGreaterThan(0);
    await page.mouse.wheel(0, 300);
    await expect
      .poll(() => scroller.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(0);
    await code.press("Control+End");
    await expect
      .poll(() =>
        scroller.evaluate(
          (node) =>
            node.scrollTop + node.clientHeight >= node.scrollHeight - 40,
        ),
      )
      .toBe(true);
    expect(await panel.evaluate((node) => node.scrollTop)).toBe(before.panelY);
    expect(await page.evaluate(() => scrollY)).toBe(before.pageY);
    await expect(
      page.getByRole("button", { name: "미리보기 갱신", exact: true }),
    ).toBeInViewport();
    await expect(
      page.getByRole("button", { name: "코드 정렬", exact: true }),
    ).toBeInViewport();
    await expect(page.getByRole("tab", { name, exact: true })).toBeInViewport();
  }
  await page.screenshot({ path: info.outputPath("code-internal-scroll.png") });
});

test("언어별 힌트·자동 괄호/태그 닫기·문법/입력 구조 오류와 실행 분리를 제공한다", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await enter(page);
  const js = await tab(page, "JS");
  await js.fill("const value = ");
  await js.pressSequentially("(");
  await expect(js).toContainText("()");
  await js.fill("graphic.");
  await js.press("End");
  await js.press("Control+Space");
  await page.getByRole("option", { name: "targets", exact: true }).click();
  await expect(js).toContainText("graphic.targets");
  await js.fill(
    "globalThis.editorShouldNotRun = true; export default () => ({",
  );
  await expect(page.locator(".hg-code-status")).toContainText("문법 확인");
  await page.getByRole("button", { name: /^문법 검사/ }).click();
  await expect(page.locator(".cm-diagnostic").first()).toContainText("괄호");
  expect(
    await page.evaluate(() => Object.hasOwn(globalThis, "editorShouldNotRun")),
  ).toBe(false);
  const html = await tab(page, "HTML");
  await html.fill("<section");
  await html.pressSequentially(">");
  await expect(html).toContainText("</section>");
  await html.fill("<div></span>");
  await expect(page.locator(".hg-code-status")).toContainText("문법 확인");
  await html.fill("<div>");
  await page.getByRole("button", { name: /^문법 검사/ }).click();
  await expect(page.locator(".cm-diagnostic").first()).toContainText(
    "닫는 태그",
  );
  await html.fill("<br><p>첫째<p>둘째");
  await expect(page.locator(".hg-code-status")).toContainText("문법 오류 없음");
  const css = await tab(page, "CSS");
  await css.fill(".card { color: red;");
  await expect(page.locator(".hg-code-status")).toContainText("문법 확인");
  const schema = await tab(page, "입력 구조");
  await schema.fill('{"fields":[],"defaults":{},"steps":[]}');
  await page.getByRole("button", { name: /^문법 검사/ }).click();
  await expect(page.locator(".cm-diagnostic").first()).toContainText(
    "입력 구조",
  );
  await page.screenshot({ path: info.outputPath("code-diagnostics-1440.png") });
  expect(errors).toEqual([]);
});

test("탭별 undo·검색·한글·초안 재개와 좁은 화면/다크 모드를 유지한다", async ({
  page,
}, info) => {
  await enter(page);
  const js = await tab(page, "JS");
  await js.fill('const 이름 = "김민서";');
  await tab(page, "HTML");
  await tab(page, "JS");
  await expect(page.getByText("자동 정렬됨", { exact: true })).toBeVisible();
  // Formatting is isolated from the source edit so both can be undone.
  await js.press("Control+z");
  await expect(js).toContainText("김민서");
  await js.press("Control+z");
  await expect(js).toHaveText("");
  await js.press("Control+Shift+z");
  await expect(js).toContainText("김민서");
  await js.dispatchEvent("compositionstart");
  await js.dispatchEvent("compositionend", { data: "한글" });
  await page.getByRole("button", { name: "찾기", exact: true }).click();
  await expect(page.locator(".cm-search")).toBeVisible();
  await js.focus();
  await js.press("Escape");
  await js.press("Tab");
  await expect(js).not.toBeFocused();
  await page.reload();
  await expect(
    page.getByRole("textbox", { name: "JS 코드 보기" }),
  ).toContainText("김민서");
  await page.evaluate(() => {
    const key = "webcg-mockup-v1";
    const state = JSON.parse(localStorage.getItem(key) ?? "{}");
    state.themes = { ...state.themes, designer: "dark" };
    localStorage.setItem(key, JSON.stringify(state));
  });
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.locator(".cm-editor")).toHaveCSS(
    "background-color",
    "rgb(40, 44, 52)",
  );
  for (const width of [960, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator(".cm-editor")).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const editorBounds = await page.locator(".hg-code-editor").boundingBox();
    const actions = await page.locator(".hg-code-actions").boundingBox();
    expect(editorBounds).not.toBeNull();
    expect(actions?.y).toBeGreaterThanOrEqual(
      (editorBounds?.y ?? 0) + (editorBounds?.height ?? 0),
    );
    await page
      .getByRole("button", { name: "미리보기 갱신", exact: true })
      .scrollIntoViewIfNeeded();
    await page.screenshot({
      path: info.outputPath(`code-${width}.png`),
      fullPage: true,
    });
  }
});

test("미적용 코드와 오류를 AI에 전달하고 검토·재개·명시 적용 후 한 번에 되돌린다", async ({
  page,
}) => {
  await enter(page);
  let input: HtmlAiRequest | undefined;
  await page.route("**/api/html-ai/generate", async (route) => {
    const body: HtmlAiRequest = route.request().postDataJSON();
    input = body;
    await route.fulfill({ json: proposal(body) });
  });
  const before = await read(page);
  const js = await tab(page, "JS");
  const broken = "export default () => ({ show() {";
  await js.fill(broken);
  await expect(page.locator(".hg-code-status")).toContainText("문법 확인");
  await page.getByRole("button", { name: "AI 코드 수정 제안" }).click();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "review",
  );
  expect(input?.codeEdit?.draft?.js).toBe(broken);
  expect(input?.codeEdit?.diagnostics.length).toBeGreaterThan(0);
  expect(input?.document.js).toBe("");
  const reviewed = await read(page);
  expect(reviewed.history).toEqual(before.history);
  expect(reviewed.codeDraft?.js).toBe(broken);
  await page.reload();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "review",
  );
  await page.getByRole("button", { name: "변경 확인 후 적용" }).click();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "applied",
  );
  const applied = await read(page);
  expect(applied.codeDraft).toBeNull();
  expect(applied.history[applied.cursor]?.doc.js).toBe(responseCode);
  expect(applied.history[applied.cursor]?.doc.fields).toEqual(
    before.history[before.cursor]?.doc.fields,
  );
  expect(applied.history[applied.cursor]?.doc.layout).toEqual(
    before.history[before.cursor]?.doc.layout,
  );
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  expect((await read(page)).history[(await read(page)).cursor]?.doc.js).toBe(
    "",
  );
});

test("AI 검토 중 바뀐 코드와 실패/취소 후 초안을 보존한다", async ({
  page,
}) => {
  await enter(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/html-ai/generate", async (route) => {
    const input = route.request().postDataJSON();
    await held;
    await route.fulfill({ json: proposal(input) }).catch(() => {});
  });
  const js = await tab(page, "JS");
  await js.fill("export default () => ({");
  await page.getByRole("button", { name: "AI 코드 수정 제안" }).click();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "pending",
  );
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  const newer = "export default () => ({}); // 사용자 후속 수정";
  await (await tab(page, "JS")).fill(newer);
  release();
  await page.getByRole("tab", { name: "AI 대화", exact: true }).click();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "stale",
  );
  expect((await read(page)).codeDraft?.js).toBe(newer);
  await page.unroute("**/api/html-ai/generate");
  await page.route("**/api/html-ai/generate", (route) =>
    route.fulfill({ status: 429, json: { error: "호출 한도" } }),
  );
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  await page.getByRole("button", { name: "AI 코드 수정 제안" }).click();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "failed",
  );
  expect((await read(page)).codeDraft?.js).toBe(newer);
  await page.unroute("**/api/html-ai/generate");
  let releaseCancelled = () => {};
  const waitForCancel = new Promise<void>((resolve) => {
    releaseCancelled = resolve;
  });
  await page.route("**/api/html-ai/generate", async (route) => {
    const input: HtmlAiRequest = route.request().postDataJSON();
    await waitForCancel;
    await route.fulfill({ json: proposal(input) }).catch(() => {});
  });
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  await page.getByRole("button", { name: "AI 코드 수정 제안" }).click();
  await page.getByRole("button", { name: "생성 취소", exact: true }).click();
  releaseCancelled();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "cancelled",
  );
  expect((await read(page)).codeDraft?.js).toBe(newer);
  await page.reload();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "cancelled",
  );
  expect((await read(page)).codeDraft?.js).toBe(newer);
});

test("열람 역할은 코드 선택/검색만 가능하고 편집·AI 수정을 차단한다", async ({
  page,
}) => {
  await enter(page);
  await page.evaluate(() => {
    const key = "webcg-mockup-v1";
    const state = JSON.parse(localStorage.getItem(key) ?? "{}");
    state.person = "engineer";
    localStorage.setItem(key, JSON.stringify(state));
  });
  await page.reload();
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  await expect(
    page.getByLabel("HTML 코드 보기", { exact: true }),
  ).toHaveAttribute("contenteditable", "false");
  await expect(
    page.getByRole("button", { name: "AI 코드 수정 제안" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "미리보기 갱신" }),
  ).toBeDisabled();
});

test("코드 편집기 번들 로드 실패도 기존 복구 화면에서 미적용 코드를 되살린다", async ({
  page,
}) => {
  await enter(page);
  const draft = "export default () => ({}); // 복구할 코드";
  await (await tab(page, "JS")).fill(draft);
  await expect.poll(async () => (await read(page)).codeDraft?.js).toBe(draft);
  const moduleUrl =
    /\/(?:src\/features\/html-editor\/HtmlCodeEditor\.tsx|assets\/HtmlCodeEditor-[^/?]+\.js)(?:\?.*)?$/;
  let downloads = 0;
  await page.route(moduleUrl, (route) => {
    downloads++;
    return route.abort("failed");
  });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "HTML 에디터를 열지 못했습니다" }),
  ).toBeVisible();
  expect(downloads).toBeGreaterThan(0);
  expect((await read(page)).codeDraft?.js).toBe(draft);
  await page.unroute(moduleUrl);
  await page.getByRole("button", { name: "에디터 다시 열기" }).click();
  await expect(
    page.getByRole("textbox", { name: "JS 코드 보기" }),
  ).toContainText(draft);
});

test("HTML·CSS·JS 자동 포맷과 포맷 undo·잘못된 코드 보존을 제공한다", async ({
  page,
}) => {
  await enter(page);
  const js = await tab(page, "JS");
  await js.fill("const score={home:1,away:2};");
  await js.dispatchEvent("paste");
  await expect(js).toContainText("const score = { home: 1, away: 2 };");
  await js.focus();
  await js.press("Control+z");
  await expect(js).toHaveText("const score={home:1,away:2};");
  await js.press("Shift+Alt+f");
  await expect(js).toContainText("const score = { home: 1, away: 2 };");
  await js.fill("export default()=>({");
  await page.getByRole("button", { name: "코드 정렬", exact: true }).click();
  await expect(page.getByText(/문법을 확인한 뒤 다시 정렬/)).toBeVisible();
  await expect(js).toHaveText("export default()=>({");
  const css = await tab(page, "CSS");
  await css.fill(".graphic{display:grid;color:red}");
  await css.dispatchEvent("paste");
  await expect(css).toContainText("display: grid;");
  await expect(css).toContainText("color: red;");
  const html = await tab(page, "HTML");
  await html.fill("<article><h1>예제</h1><p>내용</p></article>");
  await html.dispatchEvent("paste");
  await expect(html).toContainText("\n");
  // A late formatting request must not write into a newer source or language.
  await html.fill("<p>이전 입력</p>");
  await html.dispatchEvent("paste");
  await html.fill("<p>새 입력</p>");
  await tab(page, "JS");
  await expect(js).toHaveText("export default()=>({");
  await tab(page, "HTML");
  await expect(html).toContainText("새 입력");
  await expect(html).not.toContainText("이전 입력");
});
