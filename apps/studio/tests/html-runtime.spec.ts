import { expect, type Page, test } from "@playwright/test";
import { PNG } from "pngjs";
import { createGrid } from "../src/features/grid/grid-model";
import {
  applyHtmlCodeDraft,
  createHtmlDocument,
  htmlCodeDraft,
  htmlLayout,
  htmlTestData,
  personExample,
  validHtmlDocument,
} from "../src/features/html-editor/html-graphic-document";

const activeFrame = '.hg-runtime-frame[data-active="true"]';
const preview = (page: Page) =>
  page
    .getByRole("region", { name: "HTML 그래픽 미리보기", exact: true })
    .first();
// Runtime tests use demo output and must never call a configured provider.
test.beforeEach(async ({ page }) => {
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({
      json: { token: "demo-fixture", models: [], enabled: false },
    }),
  );
  await page.route("**/api/html-ai/generate", (route) => route.abort());
});

async function enter(page: Page) {
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/html-graphics/html-0/edit/");
  await expect(preview(page)).toHaveAttribute("data-phase", "ready");
}
async function code(
  page: Page,
  view: "HTML" | "CSS" | "JS" | "입력 구조",
  value: string,
) {
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  await page.getByRole("tab", { name: view, exact: true }).click();
  await page
    .getByRole("textbox", {
      name: `${view === "입력 구조" ? "SCHEMA" : view} 코드 보기`,
      exact: true,
    })
    .fill(value);
}
async function apply(page: Page) {
  const instance = await preview(page).getAttribute("data-instance");
  await page
    .getByRole("button", { name: "미리보기 갱신", exact: true })
    .click();
  await expect(preview(page)).toHaveAttribute("data-phase", "ready");
  await expect(preview(page)).not.toHaveAttribute(
    "data-instance",
    instance ?? "",
  );
}
const probe = `export default (graphic) => {
  let count = 0;
  const record = name => { count++; for (const target of graphic.targets) {
    const body = target.root.querySelector('body'); body.dataset.hook = name;
    body.dataset.count = String(count); body.dataset.instance = graphic.instance;
  }};
  return { prepare: () => record('prepare'), show: () => record('show'),
    update: () => record('update'), goto: () => record('goto'), out: () => record('out'), dispose: () => record('dispose') };
};`;

test("자체 모션 선언 없는 가져온 그래픽도 숨김 프레임 모션 정지 없이 재시작한다", async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    if (window.parent !== window) {
      let renderable = true;
      const original = Element.prototype.animate;
      window.addEventListener("message", (event) => {
        if (
          event.source === parent &&
          event.data?.event === "test-runtime-renderable"
        )
          renderable = event.data.visible;
      });
      Element.prototype.animate = function (this: Element, frames, options) {
        const animation = original.call(this, frames, options);
        if (!renderable) animation.pause();
        return animation;
      };
    } else {
      window.addEventListener("message", (event) => {
        if (event.data?.event !== "webcg-html-ready") return;
        for (const frame of document.querySelectorAll(".hg-runtime-frame"))
          if (
            frame instanceof HTMLIFrameElement &&
            frame.contentWindow === event.source
          )
            frame.contentWindow?.postMessage(
              {
                event: "test-runtime-renderable",
                visible: frame.style.visibility !== "hidden",
              },
              "*",
            );
      });
    }
  });
  await enter(page);
  await code(
    page,
    "JS",
    `export default graphic => ({
  async show({signal}) {
    for (const {root} of graphic.targets) {
      const body = root.querySelector('body');
      const animation = body.animate([{opacity:0},{opacity:1}], {duration:120});
      const cancel = () => animation.cancel();
      signal.addEventListener('abort', cancel, {once:true});
      try { await animation.finished; body.dataset.animationDone = 'yes'; }
      finally { signal.removeEventListener('abort', cancel); }
    }
  }
});`,
  );
  await apply(page);
  const first = await preview(page).getAttribute("data-instance");
  await expect(
    page.frameLocator(activeFrame).locator("[data-target] body"),
  ).toHaveAttribute("data-animation-done", "yes");
  await page.getByRole("button", { name: "미리보기 추가 메뉴" }).click();
  await page
    .getByRole("menuitem", { name: "미리보기 재시작", exact: true })
    .click();
  await expect(preview(page)).toHaveAttribute("data-phase", "ready");
  await expect(preview(page)).not.toHaveAttribute("data-instance", first ?? "");
  await expect(page.locator(activeFrame)).toHaveCSS("opacity", "1");
  await expect(
    page.frameLocator(activeFrame).locator("[data-target] body"),
  ).toHaveAttribute("data-animation-done", "yes");
  await page.screenshot({
    path: info.outputPath("imported-motion-restart.png"),
  });
});

test("미리보기 재시작 실패 화면에 실제 훅 오류와 JS 위치를 표시한다", async ({
  page,
}, info) => {
  await enter(page);
  await code(
    page,
    "JS",
    `export default () => ({
    prepare() { throw new TypeError('가져온 그래픽 입력 누락'); }
  });`,
  );
  await page
    .getByRole("button", { name: "미리보기 갱신", exact: true })
    .click();
  await expect(preview(page)).toHaveAttribute("data-phase", "error");
  await page.getByRole("button", { name: "미리보기 추가 메뉴" }).click();
  await page
    .getByRole("menuitem", { name: "미리보기 재시작", exact: true })
    .click();
  const failure = preview(page).getByRole("alert");
  await expect(failure).toContainText("그래픽을 표시하지 못했습니다.");
  await expect(failure).toContainText("prepare → prepare() 실행");
  await expect(failure).toContainText("TypeError: 가져온 그래픽 입력 누락");
  await expect(failure).toContainText(/그래픽 JS \d+행 \d+열/);
  await expect(failure).not.toContainText("완료 응답이 없습니다");
  await page.screenshot({
    path: info.outputPath("runtime-error-location.png"),
  });
});

test("입력 구조는 중복/타입/오래된 코드 적용을 거절하고 stable ID로 시험값을 연결한다", () => {
  const doc = personExample(createHtmlDocument());
  const fields = doc.fields.map((f) =>
    f.id === "field-name" ? { ...f, key: "speaker" } : f,
  );
  const changed = {
    ...doc,
    fields,
    values: { ...doc.values, speaker: "기본 이름" },
  };
  expect(htmlTestData(changed, { "field-name": "개인 이름" }).speaker).toBe(
    "개인 이름",
  );
  expect(
    validHtmlDocument({ ...doc, fields: [...doc.fields, doc.fields[0]] }),
  ).toBe(false);
  expect(
    validHtmlDocument({
      ...doc,
      steps: [
        { id: "x", label: "1" },
        { id: "x", label: "2" },
      ],
    }),
  ).toBe(false);
  const draft = htmlCodeDraft(doc);
  expect(() => applyHtmlCodeDraft({ ...doc, revision: "new" }, draft)).toThrow(
    /문서가 바뀌/,
  );
  draft.definition = JSON.stringify({
    fields: [{ id: "n", key: "number", label: "숫자", type: "number" }],
    defaults: { number: "42" },
    steps: doc.steps,
  });
  expect(() => applyHtmlCodeDraft(doc, draft)).toThrow(/타입/);
});

test("코드 적용·3단계 이동·갱신·OUT/CUT·정리는 실제 같은 인스턴스에서 동작한다", async ({
  page,
}) => {
  await enter(page);
  await code(page, "JS", probe);
  await code(
    page,
    "입력 구조",
    JSON.stringify({
      fields: [
        { id: "field-headline", key: "headline", label: "제목", type: "text" },
      ],
      defaults: { headline: "원본 제목" },
      steps: [
        { id: "intro", label: "소개" },
        { id: "career", label: "경력" },
        { id: "summary", label: "요약" },
      ],
    }),
  );
  await code(
    page,
    "HTML",
    '<article class="graphic"><div><h1 data-field="headline"></h1><section data-step="intro">첫 화면</section><section data-step="career">경력 화면</section><section data-step="summary">요약 화면</section></div></article>',
  );
  await apply(page);
  const frame = page.frameLocator(activeFrame),
    body = frame.locator("[data-target] body");
  const id = await preview(page).getAttribute("data-instance");
  await expect(body).toHaveAttribute("data-count", "2");
  await page.getByLabel("제목", { exact: true }).fill("개인 제목");
  await page.getByLabel("제목", { exact: true }).press("Enter");
  await expect(body).toHaveAttribute("data-hook", "update");
  await expect(frame.getByRole("heading", { name: "개인 제목" })).toBeVisible();
  await page.getByRole("button", { name: "다음", exact: true }).click();
  await expect(frame.getByText("경력 화면", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "다음", exact: true }).click();
  await expect(frame.getByText("요약 화면", { exact: true })).toBeVisible();
  await expect(body).toHaveAttribute("data-hook", "goto");
  await expect(
    page.getByRole("button", { name: "다음", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "퇴장", exact: true }).click();
  await expect(body).toHaveAttribute("data-hook", "out");
  await expect(frame.getByRole("heading", { name: "개인 제목" })).toBeHidden();
  await page.getByRole("button", { name: "등장", exact: true }).click();
  await expect(frame.getByText("첫 화면", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "즉시 숨김", exact: true }).click();
  await expect(page.locator(activeFrame)).toHaveCSS("visibility", "hidden");
  await expect(preview(page)).toHaveAttribute("data-instance", id ?? "");
  await page.getByRole("button", { name: "검사", exact: true }).click();
  await page.getByRole("button", { name: "실행 종료", exact: true }).click();
  await expect(page.locator(".hg-checks")).toContainText("dispose 완료");
  await expect(page.locator(".hg-runtime-frame")).toHaveCount(0);
  await page.getByRole("button", { name: "미리보기 추가 메뉴" }).click();
  await page.getByRole("menuitem", { name: "미리보기 재시작" }).click();
  await expect(preview(page)).toHaveAttribute("data-phase", "ready");
  await expect(preview(page)).not.toHaveAttribute("data-instance", id ?? "");
});

test("화면 밖 미리보기에서도 입력·단계·실행 정리의 완료 응답을 받는다", async ({
  page,
}) => {
  await enter(page);
  await code(
    page,
    "입력 구조",
    JSON.stringify({
      fields: [
        { id: "field-headline", key: "headline", label: "제목", type: "text" },
      ],
      defaults: { headline: "원본 제목" },
      steps: [
        { id: "intro", label: "소개" },
        { id: "detail", label: "상세" },
      ],
    }),
  );
  await code(
    page,
    "HTML",
    '<h1 data-field="headline"></h1><p data-step="intro">첫 화면</p><p data-step="detail">상세 화면</p>',
  );
  await apply(page);
  const iframe = page.locator(activeFrame);
  const instance = await preview(page).getAttribute("data-instance");
  await iframe.evaluate((element) => {
    element.style.transform = "translateX(-10000px)";
  });
  expect(
    await iframe.evaluate((element) => element.getBoundingClientRect().right),
  ).toBeLessThan(0);
  await page.getByLabel("제목", { exact: true }).fill("화면 밖 입력");
  await page.getByLabel("제목", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "다음", exact: true }).click();
  await expect(
    iframe.contentFrame().locator('[data-step="detail"]'),
  ).not.toHaveAttribute("hidden");
  await expect(
    iframe.contentFrame().getByRole("heading", { name: "화면 밖 입력" }),
  ).toHaveText("화면 밖 입력");
  await expect(preview(page)).toHaveAttribute("data-instance", instance ?? "");
  await expect(preview(page)).toHaveAttribute("data-phase", "ready");
  await page.getByRole("button", { name: "검사", exact: true }).click();
  await page.getByRole("button", { name: "실행 종료", exact: true }).click();
  await expect(page.locator(".hg-checks")).toContainText("dispose 완료");
  await expect(page.locator(".hg-runtime-frame")).toHaveCount(0);
});

test("개인 시험값과 기본값을 분리해 두 인스턴스를 동시에 실행하고 재개한다", async ({
  page,
}) => {
  await enter(page);
  const initial = await preview(page).getAttribute("data-instance");
  await page.getByRole("switch", { name: "미리보기 시험 모드" }).check();
  await page.getByLabel("제목", { exact: true }).fill("개인 시험 제목");
  await page.getByLabel("제목", { exact: true }).press("Enter");
  await expect(
    page
      .frameLocator(activeFrame)
      .getByRole("heading", { name: "개인 시험 제목" }),
  ).toBeVisible();
  await expect(preview(page)).toHaveAttribute("data-instance", initial ?? "");
  await expect(
    page.getByRole("button", { name: "목업 저장", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "검사", exact: true }).click();
  await page
    .getByRole("button", { name: "기본값으로 별도 실행", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "기본값으로 별도 실행" });
  await expect(
    dialog
      .frameLocator(activeFrame)
      .getByRole("heading", { name: "실시간 경제 지표" }),
  ).toBeVisible();
  await expect(page.locator(activeFrame)).toHaveCount(2);
  await dialog.getByRole("button", { name: "즉시 숨김", exact: true }).click();
  await expect(dialog.locator(activeFrame)).toHaveCSS("visibility", "hidden");
  await dialog.getByRole("button", { name: "시험 닫기", exact: true }).click();
  await expect(page.locator(activeFrame)).toHaveCount(1);
  await expect(
    page
      .frameLocator(activeFrame)
      .getByRole("heading", { name: "개인 시험 제목" }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "입력값", exact: true }).click();
  await expect(page.getByLabel("제목", { exact: true })).toHaveValue(
    "개인 시험 제목",
  );
  await page.getByRole("switch", { name: "미리보기 시험 모드" }).uncheck();
  await expect(page.getByLabel("제목", { exact: true })).toHaveValue(
    "실시간 경제 지표",
  );
  await page.getByRole("switch", { name: "미리보기 시험 모드" }).check();
  await page
    .getByRole("button", { name: "시험값 초기화", exact: true })
    .click();
  await expect(
    page
      .frameLocator(activeFrame)
      .getByRole("heading", { name: "실시간 경제 지표" }),
  ).toBeVisible();
});

test("미적용 코드 보존·구문 오류·누락 자산은 직전 정상 빌드를 교체하지 않는다", async ({
  page,
}) => {
  await enter(page);
  const first = await preview(page).getAttribute("data-instance");
  await code(page, "JS", "export default () => ({ broken: ");
  await expect(preview(page)).toHaveAttribute("data-instance", first ?? "");
  await page.reload();
  await expect(
    page.getByRole("textbox", { name: "JS 코드 보기", exact: true }),
  ).toContainText("export default () => ({ broken:");
  await expect(preview(page)).toHaveAttribute("data-phase", "ready");
  const restored = await preview(page).getAttribute("data-instance");
  await page
    .getByRole("button", { name: "미리보기 갱신", exact: true })
    .click();
  // The formatter now rejects incomplete source before creating a runtime candidate.
  await expect(page.locator(".hg-status")).toContainText(
    "문법을 확인한 뒤 다시 정렬",
  );
  await expect(preview(page)).toHaveAttribute("data-phase", "ready");
  await expect(preview(page)).toHaveAttribute("data-instance", restored ?? "");
  await expect(
    page.getByRole("textbox", { name: "JS 코드 보기", exact: true }),
  ).toContainText("export default () => ({ broken:");
  await expect(
    page
      .frameLocator(activeFrame)
      .getByRole("heading", { name: "실시간 경제 지표" }),
  ).toBeVisible();
  await code(page, "JS", probe);
  await code(
    page,
    "HTML",
    '<img src="data:image/png;base64,invalid" alt="누락 사진">',
  );
  await page
    .getByRole("button", { name: "미리보기 갱신", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "이미지를 불러오지 못했습니다",
  );
  await expect(preview(page)).toHaveAttribute("data-instance", restored ?? "");
  await code(page, "HTML", '<h1 data-field="headline"></h1>');
  await apply(page);
});

test("응답하지 않는 동작을 CUT으로 취소하고 늦은 완료와 위조 메시지를 무시한다", async ({
  page,
}) => {
  await enter(page);
  await code(
    page,
    "JS",
    `export default ({ targets }) => ({ out: async ({ signal }) => { await new Promise(resolve => setTimeout(resolve, 900)); targets[0].root.querySelector('body').dataset.late = signal.aborted ? 'cancelled' : 'completed'; } });`,
  );
  await apply(page);
  const instance = await preview(page).getAttribute("data-instance");
  await page.getByRole("button", { name: "퇴장", exact: true }).click();
  await page.getByRole("button", { name: "즉시 숨김", exact: true }).click();
  await expect(
    page.frameLocator(activeFrame).locator("[data-target] body"),
  ).toHaveAttribute("data-late", "cancelled");
  await page.evaluate(() => {
    const frame = document.querySelector<HTMLIFrameElement>(
      '.hg-runtime-frame[data-active="true"]',
    );
    window.postMessage(
      {
        instance: frame?.dataset.instance,
        build: frame?.dataset.build,
        request: 999,
        ok: true,
        state: { step: "spoofed", visible: true },
      },
      "*",
    );
  });
  await expect(page.locator(activeFrame)).toHaveCSS("visibility", "hidden");
  await expect(preview(page)).toHaveAttribute("data-instance", instance ?? "");
  await page.getByRole("button", { name: "등장", exact: true }).click();
  await expect(page.locator(activeFrame)).toHaveCSS("visibility", "visible");
});

test("실행 코드의 부모·저장소 접근을 차단하고 외부 요청 오류를 표시한다", async ({
  page,
}) => {
  await enter(page);
  await code(
    page,
    "JS",
    `export default ({ targets }) => ({ prepare() { const body = targets[0].root.querySelector('body'); try { parent.document.body.dataset.escaped = 'true'; body.dataset.parentAccess='allowed'; } catch { body.dataset.parentAccess='blocked'; } try { sessionStorage.setItem('escape','1'); body.dataset.storage='allowed'; } catch { body.dataset.storage='blocked'; } } });`,
  );
  await apply(page);
  const body = page.frameLocator(activeFrame).locator("[data-target] body");
  await expect(body).toHaveAttribute("data-parent-access", "blocked");
  await expect(body).toHaveAttribute("data-storage", "blocked");
  expect(
    await page.evaluate(() => document.body.dataset.escaped),
  ).toBeUndefined();
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("invalid.example")) requests.push(request.url());
  });
  await code(
    page,
    "JS",
    `export default () => ({ prepare: () => fetch('https://invalid.example/blocked') });`,
  );
  await page
    .getByRole("button", { name: "미리보기 갱신", exact: true })
    .click();
  await expect(preview(page)).toHaveAttribute("data-phase", "error");
  expect(requests).toEqual([]);
  await expect(body).toHaveAttribute("data-parent-access", "blocked");
});

test("HD/UHD/세로 출력의 비연속 영역 밖은 코드가 배경을 덮어도 출력되지 않는다", async ({
  page,
}, testInfo) => {
  await enter(page);
  for (const [width, height] of [
    [1920, 1080],
    [3840, 2160],
    [1080, 1920],
  ] as const) {
    const doc = personExample(
      createHtmlDocument(
        htmlLayout(
          createGrid("four", width, height),
          ["a", "d"],
          null,
          "separate",
        ),
      ),
    );
    doc.html = "<div>영역</div>";
    doc.css = "body { background: red; }";
    doc.js =
      "export default () => ({ prepare() { document.body.style.background = 'red'; } });";
    await page.evaluate((doc) => {
      const key = "webcg-html-catalog-v1:news";
      const catalog = JSON.parse(sessionStorage.getItem(key) ?? "[]");
      catalog[0].document = doc;
      sessionStorage.setItem(key, JSON.stringify(catalog));
      sessionStorage.removeItem("webcg-html-session-v1:news:designer:html-0");
      localStorage.removeItem("webcg-html-session-v1:news:designer:html-0");
    }, doc);
    await page.reload();
    await expect(preview(page)).toHaveAttribute("data-phase", "ready");
    await expect(page.locator(activeFrame)).toHaveCSS("width", `${width}px`);
    await expect(page.locator(activeFrame)).toHaveCSS("height", `${height}px`);
    await expect(
      page.frameLocator(activeFrame).locator("[data-target]"),
    ).toHaveCount(2);
    const screenshot = await page
      .locator(".hg-stage")
      .screenshot({ path: testInfo.outputPath(`clip-${width}-${height}.png`) });
    const png = PNG.sync.read(screenshot);
    const pixel = (x: number, y: number) => [
      ...png.data.subarray(
        (Math.floor(png.height * y) * png.width + Math.floor(png.width * x)) *
          4,
        (Math.floor(png.height * y) * png.width + Math.floor(png.width * x)) *
          4 +
          3,
      ),
    ];
    expect(pixel(0.25, 0.25)).toEqual([255, 0, 0]);
    expect(pixel(0.75, 0.75)).toEqual([255, 0, 0]);
    // The stage is transparent so unselected areas reveal the preview grid.
    await page.locator(activeFrame).evaluate((node) => {
      node.style.visibility = "hidden";
    });
    const background = PNG.sync.read(
      await page.locator(".hg-stage").screenshot(),
    );
    await page.locator(activeFrame).evaluate((node) => {
      node.style.visibility = "visible";
    });
    for (const [x, y] of [
      [0.75, 0.25],
      [0.25, 0.75],
    ] as const) {
      const offset =
        (Math.floor(background.height * y) * background.width +
          Math.floor(background.width * x)) *
        4;
      expect(pixel(x, y)).toEqual([
        ...background.data.subarray(offset, offset + 3),
      ]);
    }
  }
});

test("타입별 입력과 schema 변경에서 시험값을 보관하고 기본값 승계는 명시적으로 수행한다", async ({
  page,
}) => {
  await enter(page);
  const definition = {
    fields: [
      { id: "title", key: "title", label: "표시 제목", type: "text" },
      { id: "count", key: "count", label: "숫자", type: "number" },
      { id: "enabled", key: "enabled", label: "표시 여부", type: "boolean" },
      {
        id: "style",
        key: "style",
        label: "형태",
        type: "select",
        options: ["A", "B"],
      },
      { id: "color", key: "color", label: "색", type: "color" },
    ],
    defaults: {
      title: "원본",
      count: 1,
      enabled: false,
      style: "A",
      color: "#112233",
    },
    steps: [{ id: "intro", label: "소개" }],
  };
  await code(page, "입력 구조", JSON.stringify(definition));
  await code(
    page,
    "HTML",
    '<div class="graphic"><h1 data-field="title"></h1><p data-field="count"></p><p data-field="enabled"></p><p data-field="style"></p></div>',
  );
  await apply(page);
  await page.getByRole("switch", { name: "미리보기 시험 모드" }).check();
  await page.getByLabel("표시 제목", { exact: true }).fill("개인");
  await page.getByLabel("표시 제목", { exact: true }).press("Enter");
  await page.getByLabel("숫자", { exact: true }).fill("42");
  await page.getByLabel("숫자", { exact: true }).press("Enter");
  await page.getByLabel("표시 여부", { exact: true }).check();
  await page.getByLabel("형태", { exact: true }).selectOption("B");
  const frame = page.frameLocator(activeFrame);
  await expect(frame.locator('[data-field="count"]')).toHaveText("42");
  await expect(frame.locator('[data-field="enabled"]')).toHaveText("true");
  await expect(frame.locator('[data-field="style"]')).toHaveText("B");
  const changed = structuredClone(definition);
  changed.fields = changed.fields.filter((f) => f.id !== "title");
  await code(page, "입력 구조", JSON.stringify(changed));
  await apply(page);
  await expect(page.getByText(/시험값 1개를 보관/)).toBeVisible();
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.getByLabel("표시 제목", { exact: true })).toHaveValue(
    "개인",
  );
  await page
    .getByRole("button", { name: "기본값으로 적용", exact: true })
    .click();
  await page.getByRole("button", { name: "목업 저장", exact: true }).click();
  await expect(
    page.getByRole("switch", { name: "미리보기 시험 모드" }),
  ).not.toBeChecked();
  await page.getByRole("switch", { name: "미리보기 시험 모드" }).check();
  await expect(
    page.getByRole("button", { name: "시험값 초기화", exact: true }),
  ).toBeDisabled();
  await expect(page.getByLabel("표시 제목", { exact: true })).toHaveValue(
    "개인",
  );
});

test("늦게 준비된 후보를 폐기하며 저장 충돌 시 초안과 최신 저장본을 함께 보존한다", async ({
  page,
}) => {
  await enter(page);
  const original = await preview(page).getAttribute("data-instance");
  await code(
    page,
    "JS",
    `export default () => ({ prepare: () => new Promise(resolve => setTimeout(resolve, 1500)) });`,
  );
  await page
    .getByRole("button", { name: "미리보기 갱신", exact: true })
    .click();
  await expect(preview(page)).toHaveAttribute("data-phase", "loading");
  const preparing = page.locator(".hg-runtime-frame:not([data-active])");
  await expect(preparing).toHaveAttribute("aria-hidden", "true");
  await expect(preparing).toHaveAttribute("inert", "");
  await expect(preparing).toHaveCSS("pointer-events", "none");
  await code(page, "JS", probe);
  await apply(page);
  await expect(preview(page)).not.toHaveAttribute(
    "data-instance",
    original ?? "",
  );
  await expect(page.locator(".hg-runtime-frame")).toHaveCount(1);
  await page.getByRole("switch", { name: "미리보기 시험 모드" }).uncheck();
  await page.getByLabel("제목", { exact: true }).fill("내 초안");
  await page.getByLabel("제목", { exact: true }).press("Enter");
  await page.evaluate(() => {
    const key = "webcg-html-catalog-v1:news";
    const catalog = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    catalog[0].version++;
    catalog[0].document.values.headline = "다른 저장본";
    catalog[0].document.revision = crypto.randomUUID();
    sessionStorage.setItem(key, JSON.stringify(catalog));
  });
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("현재 초안은 보존");
  await expect(page.getByLabel("제목", { exact: true })).toHaveValue("내 초안");
  await expect(
    page.getByRole("button", { name: "목업 저장", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "저장본 불러오기", exact: true })
    .click();
  await expect(page.getByLabel("제목", { exact: true })).toHaveValue(
    "다른 저장본",
  );
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.getByLabel("제목", { exact: true })).toHaveValue("내 초안");
});
