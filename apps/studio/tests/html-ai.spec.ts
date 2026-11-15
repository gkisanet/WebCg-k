import { expect, type Page, type Route, test } from "@playwright/test";
import { createGrid } from "../src/features/grid/grid-model";
import {
  type HtmlAiRequest,
  type HtmlAiResponse,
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
import { closeWorkSettings, openWorkSettings } from "./work-settings";

const storageKey = "webcg-html-session-v1:news:designer:html-0";
function seed() {
  const document = personExample(
    createHtmlDocument(htmlLayout(createGrid("lower"), ["caption"])),
  );
  document.js = "";
  const graphic: HtmlGraphic = {
    id: "html-0",
    title: "인물",
    program: "뉴스",
    owner: "디자인",
    date: "오늘",
    detail: "",
    status: "작성 중",
    variant: 0,
    version: 1,
    document,
  };
  return {
    ...newHtmlSession(graphic),
    aiModel: "dots",
    brief: "푸른 브랜드 색 유지. 이름 전체 표시.",
  };
}
function proposal(
  input: HtmlAiRequest,
  patch: Partial<HtmlAiResponse["patch"]> = {},
) {
  return {
    proposal: {
      requestId: input.requestId,
      baseRevision: input.document.revision,
      reply: "지정한 부분을 수정했습니다.",
      patch: {
        html: null,
        css: null,
        js: null,
        fields: null,
        defaults: null,
        steps: null,
        ...patch,
      },
    },
    model: input.modelId,
    provider: "fixture",
  };
}
async function connection(page: Page) {
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({
      json: {
        token: "fixture-token",
        models: htmlAiModels.map((m) => ({ ...m, configured: true })),
      },
    }),
  );
}
async function enter(page: Page) {
  await connection(page);
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.evaluate(
    ({ storageKey, session }) => {
      sessionStorage.setItem(storageKey, JSON.stringify(session));
    },
    { storageKey, session: seed() },
  );
  await page.goto("/html-graphics/html-0/edit/");
  await expect(
    page.getByRole("button", { name: "AI로 수정", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator('.hg-runtime-frame[data-active="true"]'),
  ).toHaveCount(1);
}
async function send(page: Page, text: string, status = "applied") {
  await page.getByRole("textbox", { name: "AI 수정 요청" }).fill(text);
  await page.getByRole("button", { name: "AI로 수정", exact: true }).click();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    status,
  );
}
async function session(page: Page): Promise<HtmlSession> {
  return page.evaluate(
    (key) => JSON.parse(sessionStorage.getItem(key) ?? "null"),
    storageKey,
  );
}

test("12턴의 그리드·수동 입력·조건·모델 전환·되돌림을 이어가고 브라우저 보관본으로 재개한다", async ({
  page,
}) => {
  const requests: HtmlAiRequest[] = [];
  await page.route("**/api/html-ai/generate", async (route) => {
    const input = route.request().postDataJSON() as HtmlAiRequest;
    requests.push(input);
    await route.fulfill({
      json: proposal(input, {
        css: `${input.document.css}\n/* turn ${requests.length} */`,
      }),
    });
  });
  await enter(page);
  await page.getByRole("switch", { name: "미리보기 시험 모드" }).check();
  await page
    .getByLabel("이름", { exact: true })
    .fill("아주 긴 이름도 유지하는 박지은");
  await page.getByLabel("이름", { exact: true }).press("Enter");
  for (let i = 1; i <= 12; i++) {
    if (i === 6) {
      await openWorkSettings(page);
      await page
        .getByLabel("AI 모델", { exact: true })
        .selectOption("glm-openrouter");
      await closeWorkSettings(page);
    }
    await send(page, `${i}번째 색상 수정`);
  }
  const last = requests.at(-1);
  if (!last) throw new Error("Expected AI request");
  expect(last.recent).toHaveLength(6);
  expect(last.earlier).toHaveLength(5);
  expect(last.modelId).toBe("glm-openrouter");
  expect(last.document.layout.selectedIds).toEqual(["caption"]);
  expect(last.testValues["field-name"]).toBe("아주 긴 이름도 유지하는 박지은");
  expect(last.document.values.personName).toBe("김민서");
  expect(last.brief).toContain("이름 전체");
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await send(page, "앞선 시안에서 계속");
  expect(requests.at(-1)?.recent.at(-1)?.status).toContain("previous-version");
  await expect(page.getByLabel("이름", { exact: true })).toHaveValue(
    "아주 긴 이름도 유지하는 박지은",
  );
  // Removing only tab storage simulates recovery from the browser backup.
  await page.evaluate((key) => sessionStorage.removeItem(key), storageKey);
  await page.reload();
  await expect(page.locator(".hg-turn")).toHaveCount(13);
  await openWorkSettings(page);
  await expect(page.getByLabel("AI 모델", { exact: true })).toHaveValue(
    "glm-openrouter",
  );
  await closeWorkSettings(page);
  await send(page, "다시 연 문서에서 계속");
  expect(requests.at(-1)?.document.css).toContain("turn 13");
});

test("입력 삭제·기본값 변경은 확인 후 원자 적용되고 되돌리면 개인 시험값도 다시 연결된다", async ({
  page,
}) => {
  await page.route("**/api/html-ai/generate", (route) => {
    const input = route.request().postDataJSON() as HtmlAiRequest;
    return route.fulfill({
      json: proposal(input, {
        html: '<h1 data-field="personName"></h1>',
        fields: input.document.fields.filter((f) => f.id === "field-name"),
        defaults: [{ key: "personName", value: "새 기본 이름" }],
      }),
    });
  });
  await enter(page);
  await page.getByRole("switch", { name: "미리보기 시험 모드" }).check();
  await page.getByLabel("직함", { exact: true }).fill("내 시험 직함");
  await page.getByLabel("직함", { exact: true }).press("Enter");
  const before = await session(page);
  await send(page, "이름만 남기고 기본 이름 변경", "review");
  expect((await session(page)).history).toEqual(before.history);
  await page.getByText("입력·단계 변경 내용 확인", { exact: true }).click();
  await expect(
    page.getByText("입력 삭제: 직함", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "변경 확인 후 적용" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "변경 확인 후 적용" }).click();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "applied",
  );
  await expect(page.getByLabel("직함", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("이름", { exact: true })).toHaveValue(
    "새 기본 이름",
  );
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.getByLabel("직함", { exact: true })).toHaveValue(
    "내 시험 직함",
  );
  await expect(page.getByLabel("이름", { exact: true })).toHaveValue("김민서");
});

test("실행 오류·잘린 응답·무료 한도 실패 후 현재 문서와 미리보기를 유지하고 오류를 다음 턴에 전달한다", async ({
  page,
}) => {
  const seen: HtmlAiRequest[] = [];
  await page.route("**/api/html-ai/generate", (route) => {
    const input = route.request().postDataJSON() as HtmlAiRequest;
    seen.push(input);
    if (seen.length === 1)
      return route.fulfill({
        json: proposal(input, {
          js: "export default () => ({ prepare(){ throw new Error('fixture runtime error'); } })",
        }),
      });
    if (seen.length === 2)
      return route.fulfill({
        status: 502,
        json: { error: "AI 변경안 JSON이 완성되지 않았습니다." },
      });
    if (seen.length === 3)
      return route.fulfill({
        status: 429,
        json: { error: "무료 호출 한도에 도달했습니다." },
      });
    return route.fulfill({
      json: proposal(input, { css: `${input.document.css}\nbody{color:#abc}` }),
    });
  });
  await enter(page);
  const initial = await session(page);
  const frame = await page
    .locator('.hg-runtime-frame[data-active="true"]')
    .getAttribute("data-instance");
  await send(page, "모션 변경", "failed");
  await expect(page.locator(".hg-turn").last()).toContainText(
    "fixture runtime error",
  );
  expect((await session(page)).history).toEqual(initial.history);
  await expect(
    page.locator('.hg-runtime-frame[data-active="true"]'),
  ).toHaveAttribute("data-instance", frame ?? "missing");
  await send(page, "실행 오류 수정", "failed");
  expect(seen[1]?.previousFailure?.candidate?.js).toContain(
    "fixture runtime error",
  );
  await send(page, "다시 수정", "failed");
  await send(page, "색만 수정");
  expect((await session(page)).history).toHaveLength(2);
});

test("생성 취소와 생성 중 수동 코드 편집은 늦은 응답을 적용하지 않고 요청·코드를 보존한다", async ({
  page,
}) => {
  let held: Route | null = null;
  await page.route("**/api/html-ai/generate", (route) => {
    held = route;
  });
  await enter(page);
  const initial = await session(page);
  await page.getByLabel("AI 수정 요청").fill("취소할 요청");
  await page.getByRole("button", { name: "AI로 수정" }).click();
  await expect.poll(() => held !== null).toBe(true);
  const cancelled = held as unknown as Route;
  await page.getByRole("button", { name: "생성 취소" }).click();
  await cancelled
    .fulfill({
      json: proposal(cancelled.request().postDataJSON(), {
        css: "body{color:red}",
      }),
    })
    .catch(() => {});
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "cancelled",
  );
  await expect(page.getByLabel("AI 수정 요청")).toHaveValue("취소할 요청");
  held = null;
  await page.getByLabel("AI 수정 요청").fill("늦은 응답");
  await page.getByRole("button", { name: "AI로 수정" }).click();
  await expect.poll(() => held !== null).toBe(true);
  const stale = held as unknown as Route;
  await page.getByRole("tab", { name: "코드 보기", exact: true }).click();
  await page.getByRole("tab", { name: "CSS", exact: true }).click();
  await page
    .getByRole("textbox", { name: "CSS 코드 보기", exact: true })
    .fill("body{color:green}");
  await stale.fulfill({
    json: proposal(stale.request().postDataJSON(), { css: "body{color:red}" }),
  });
  await page.getByRole("tab", { name: "AI 대화", exact: true }).click();
  await expect(page.locator(".hg-turn").last()).toHaveAttribute(
    "data-status",
    "stale",
  );
  const result = await session(page);
  expect(result.history).toEqual(initial.history);
  expect(result.codeDraft?.css).toBe("body{color:green}");
});

test("연결 화면은 좁은 폭에서도 모델·요청을 유지하며 오류 없는 후보만 적용한다", async ({
  page,
}) => {
  await page.route("**/api/html-ai/generate", (route) => {
    const input = route.request().postDataJSON() as HtmlAiRequest;
    return route.fulfill({
      json: proposal(input, { css: `${input.document.css}\n/* visual */` }),
    });
  });
  await enter(page);
  for (const width of [1440, 960, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await openWorkSettings(page);
    await expect(page.getByLabel("AI 모델", { exact: true })).toBeVisible();
    await closeWorkSettings(page);
    await send(page, `${width}px에서 수정`);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `.local/v2/html-ai-validation/ai-${width}.png`,
      fullPage: true,
    });
  }
});

test("로컬 AI 서버는 교차 출처·누락 토큰을 거절하고 설정에 비밀을 반환하지 않는다", async ({
  request,
}) => {
  const denied = await request.get("/api/html-ai/config");
  expect(denied.status()).toBe(403);
  const cross = await request.get("/api/html-ai/config", {
    headers: { "X-WebCG-HTML-AI": "1", Origin: "https://example.com" },
  });
  expect(cross.status()).toBe(403);
  const configResponse = await request.get("/api/html-ai/config", {
    headers: { "X-WebCG-HTML-AI": "1" },
  });
  expect(configResponse.status()).toBe(200);
  const config = await configResponse.json();
  expect(Object.keys(config).sort()).toEqual([
    "defaultModelId",
    "enabled",
    "models",
    "token",
    "workspaceId",
  ]);
  for (const model of config.models) {
    expect(Object.keys(model).sort()).toEqual([
      "configured",
      "id",
      "label",
      "reason",
    ]);
    expect(typeof model.configured).toBe("boolean");
  }
  const missing = await request.post("/api/html-ai/generate", {
    headers: { "X-WebCG-HTML-AI": "1" },
    data: {},
  });
  expect(missing.status()).toBe(403);
  const invalid = await request.post("/api/html-ai/generate", {
    headers: { "X-WebCG-HTML-AI": "1", "X-WebCG-AI-Token": config.token },
    data: { modelId: "paid" },
  });
  expect(invalid.status()).toBe(400);
});

test("AI의 새 필드와 실제 JS 3단계를 검사해 함께 적용하고 갱신·단계 이동을 이어간다", async ({
  page,
}) => {
  await page.route("**/api/html-ai/generate", (route) => {
    const input = route.request().postDataJSON() as HtmlAiRequest;
    return route.fulfill({
      json: proposal(input, {
        fields: [
          ...input.document.fields,
          { id: "career", key: "career", type: "multiline", label: "경력" },
        ],
        defaults: [{ key: "career", value: "첫째\n둘째\n셋째" }],
        steps: [
          ...input.document.steps,
          { id: "career", label: "경력" },
          { id: "thanks", label: "마무리" },
        ],
        html: `${input.document.html}<section data-step="career"><h1 data-field="career"></h1></section><section data-step="thanks">감사합니다</section>`,
        js: `export default ({targets}) => {
        const record = async ({step,signal}) => {
          for (const {root} of targets) {
            const body = root.querySelector('body'); body.dataset.aiStep = step;
            const motion = body.animate([{opacity:0},{opacity:1}],{duration:20});
            const cancel = () => motion.cancel(); signal.addEventListener('abort',cancel,{once:true});
            try { await motion.finished; } finally { signal.removeEventListener('abort',cancel); }
          }
        };
        return {show:record,goto:record,out:record,dispose:()=>targets.forEach(({root})=>root.querySelector('body').getAnimations().forEach(a=>a.cancel()))};
      }`,
      }),
    });
  });
  await enter(page);
  await send(page, "경력 세 줄과 마무리 단계, 등장 모션을 추가해줘");
  await expect(page.getByLabel("경력", { exact: true })).toHaveValue(
    "첫째\n둘째\n셋째",
  );
  await page.getByRole("button", { name: "단계", exact: true }).click();
  await page.getByRole("button", { name: "02 경력", exact: true }).click();
  const frame = page.frameLocator('.hg-runtime-frame[data-active="true"]');
  await expect(frame.locator("[data-ai-step='career']")).toHaveCount(1);
  await expect(
    frame.getByRole("heading", { name: "첫째 둘째 셋째" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "03 마무리", exact: true }).click();
  await expect(frame.getByText("감사합니다", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 1000 });
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await page.getByRole("button", { name: "다시 실행", exact: true }).click();
  await expect(
    page.locator('[aria-label="HTML 그래픽 미리보기"]').first(),
  ).toHaveAttribute("data-phase", "ready", { timeout: 12000 });
});

test("AI 후보의 퇴장 오류나 응답 없는 hook도 정상 작업본을 교체하지 않는다", async ({
  page,
}) => {
  let count = 0;
  await page.route("**/api/html-ai/generate", (route) => {
    const input = route.request().postDataJSON() as HtmlAiRequest;
    count++;
    return route.fulfill({
      json: proposal(input, {
        js:
          count === 1
            ? "export default () => ({out(){throw new Error('candidate out failure')}})"
            : "export default () => ({out(){return new Promise(()=>{})}})",
      }),
    });
  });
  await enter(page);
  const initial = await session(page);
  await send(page, "퇴장 변경", "failed");
  await expect(page.locator(".hg-turn").last()).toContainText(
    "candidate out failure",
  );
  await send(page, "퇴장 다시 변경", "failed");
  expect((await session(page)).history).toEqual(initial.history);
  await expect(page.getByTitle("AI 변경안 실행 검사")).toHaveCount(0);
});
