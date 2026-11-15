import { expect, type Page, test } from "@playwright/test";
import { createHtmlDocument } from "../src/features/html-editor/html-graphic-document";

async function execute(page: Page, js: string, showTimeout?: number) {
  const doc = createHtmlDocument();
  doc.js = js;
  await page.route("**/__runtime-diagnostics__", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><div id="mount"></div>',
    }),
  );
  await page.goto("/__runtime-diagnostics__");
  return page.evaluate(
    async ({ doc, showTimeout }) => {
      const path = "/src/features/html-editor/html-runtime.ts";
      const { HtmlRuntimeClient, buildHtmlRuntime } = await import(path);
      const faults: string[] = [];
      const client = new HtmlRuntimeClient(
        await buildHtmlRuntime(doc),
        (message: string) => faults.push(message),
      );
      const started = performance.now();
      let error = "";
      try {
        await client.mount(document.getElementById("mount"), doc.values, {
          step: "intro",
          visible: showTimeout === undefined,
        });
        if (showTimeout !== undefined)
          await client.command("show", { step: "intro" }, showTimeout);
      } catch (reason) {
        error = reason instanceof Error ? reason.message : String(reason);
      }
      const stage = client.frame.dataset.runtimeStage;
      client.destroy();
      return { error, stage, faults, elapsedMs: performance.now() - started };
    },
    { doc, showTimeout },
  );
}

for (const [label, js, phase] of [
  [
    "모듈의 최상위 대기",
    "await new Promise(() => {}); export default () => ({});",
    "JavaScript 모듈 로딩",
  ],
  [
    "초기화 함수 대기",
    "export default async () => { await new Promise(() => {}); return {}; };",
    "JavaScript 초기화(default)",
  ],
  [
    "prepare 함수 대기",
    "export default () => ({ prepare: () => new Promise(() => {}) });",
    "prepare() 실행",
  ],
] as const) {
  test(`${label} 타임아웃에 실제 중단 위치를 표시한다`, async ({ page }) => {
    const result = await execute(page, js);
    expect(result.error).toContain("prepare: 8초");
    expect(result.error).toContain(`마지막 진행: ${phase}`);
    expect(result.stage).toBe(phase);
  });
}

test("show 타임아웃을 prepare 훅 오류로 표시하지 않는다", async ({ page }) => {
  const result = await execute(
    page,
    "export default () => ({ show: () => new Promise(() => {}) });",
    200,
  );
  expect(result.error).toContain("show: 0.2초");
  expect(result.error).toContain("마지막 진행: show() 실행");
});

test("prepare 중 호출한 show가 멈추면 두 단계를 구분한다", async ({ page }) => {
  const result = await execute(
    page,
    "export default () => ({ show: () => new Promise(() => {}) });",
  );
  expect(result.error).toContain("prepare: 8초");
  expect(result.error).toContain("마지막 진행: show() 실행");
});

test("동작 예외의 이름·메시지·그래픽 JS 원본 행과 열을 보존한다", async ({
  page,
}) => {
  const result = await execute(
    page,
    `export default () => ({
  prepare() {
    throw new TypeError('진단용 입력 오류');
  }
});`,
  );
  expect(result.error).toContain("prepare → prepare() 실행");
  expect(result.error).toContain("TypeError: 진단용 입력 오류");
  expect(result.error).toMatch(/그래픽 JS 3행 \d+열/);
});

for (const failure of ["throw", "reject"] as const) {
  test(`비동기 ${failure} 오류를 타임아웃으로 덮어쓰지 않는다`, async ({
    page,
  }) => {
    const result = await execute(
      page,
      `export default () => ({ prepare() {
  setTimeout(() => { ${failure === "throw" ? "throw new Error('비동기 실행 오류');" : "Promise.reject(new Error('비동기 실행 오류'));"} }, 20);
  return new Promise(() => {});
} });`,
    );
    expect(result.error).toContain("prepare → prepare() 실행");
    expect(result.error).toContain("비동기 실행 오류");
    expect(result.error).toMatch(/그래픽 JS 2행 \d+열/);
    expect(result.error).not.toContain("완료 응답이 없습니다");
    expect(result.faults).toHaveLength(1);
    expect(result.elapsedMs).toBeLessThan(4000);
  });
}
