import { mkdir } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import type { ViteDevServer } from "vite";
import { createAiSettingsStore } from "../server/ai-settings";
import { htmlAiPlugin } from "../server/html-ai";
import type { ProofreadRequest } from "../src/features/ai/ai-proofread";
import {
  createHtmlDocument,
  type HtmlGraphic,
} from "../src/features/html-editor/html-graphic-document";
import { prepareHtmlPublication } from "../src/features/html-editor/html-publication";

const evidence = fileURLToPath(
  new URL("../../../.local/v2/ai-proofread-validation", import.meta.url),
);
const modal = (page: Page) =>
  page.getByRole("dialog", { name: "방송 문구 교정", exact: true });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const execution = {
  id: "execution-fixture",
  workspaceId: "news",
  feature: "proofread",
  actor: "producer",
  model: "z-ai/glm-5.3",
  startedAt: "2026-09-28T00:00:00Z",
  durationMs: 100,
  status: "success",
  usage: { inputTokens: 150, outputTokens: 60, costUsd: 0.00042 },
};
async function enter(page: Page) {
  const store = createAiSettingsStore({ OPENROUTER_API_KEY: "fixture-only" });
  const calls: ProofreadRequest[] = [];
  await page.route("**/api/ai/config", (route) =>
    route.fulfill({
      json: { token: "test-token", ...store.config("news", "proofread") },
    }),
  );
  await page.route("**/api/ai/run", (route) => {
    const input = route.request().postDataJSON() as ProofreadRequest;
    calls.push(input);
    return route.fulfill({
      json: {
        proposal: {
          requestId: input.requestId,
          changes: input.texts
            .filter((t) => /뵈요|함꼐/.test(t.text))
            .map((t) => ({
              id: t.id,
              before: t.text,
              after: t.text
                .replaceAll("뵈요", "봬요")
                .replaceAll("함꼐", "함께"),
              reason: "맞춤법을 바로잡았습니다.",
            })),
        },
        execution,
        model: "z-ai/glm-5.3",
        provider: "openrouter",
      },
    });
  });
  await page.goto("/cuesheets/cuesheets-1/");
  await page.locator(".cue-work-entry [data-cue-select]").first().click();
  await expect(page.getByLabel("방송 문구", { exact: true })).toBeVisible();
  return { store, calls };
}
async function saveText(page: Page, text: string) {
  await page.getByLabel("방송 문구", { exact: true }).fill(text);
  await button(page, "입력 저장").click();
}
async function open(page: Page) {
  await button(page, "문구 교정").click();
  await expect(modal(page).locator(".proofread-controls")).toContainText(
    "GLM 5.3 · OpenRouter · 유료",
  );
}
async function check(page: Page) {
  await open(page);
  await modal(page)
    .getByRole("button", { name: "AI로 검사", exact: true })
    .click();
  await expect(
    modal(page).getByText("수정안을 검토하고 적용할 항목을 선택하세요."),
  ).toBeVisible();
}

test("저장한 문구의 선택 적용·이력·취소 후 검토 복원과 미저장 입력 보호", async ({
  page,
}) => {
  const { calls } = await enter(page);
  await page
    .getByLabel("방송 문구", { exact: true })
    .fill("내일 뵈요. 함꼐 합니다.");
  await open(page);
  await modal(page)
    .getByRole("button", { name: "AI로 검사", exact: true })
    .click();
  await expect(modal(page).getByRole("alert")).toContainText("저장하지 않은");
  expect(calls).toHaveLength(0);
  await page.keyboard.press("Escape");
  await button(page, "입력 저장").click();
  await page.locator(".cue-work-entry [data-cue-select]").nth(1).click();
  await saveText(page, "다음에 뵈요");
  await page.locator(".cue-work-entry [data-cue-select]").first().click();
  await check(page);
  await expect(modal(page).getByRole("checkbox")).toHaveCount(2);
  await expect(
    modal(page).getByText("내일 봬요. 함께 합니다.", { exact: true }),
  ).toBeVisible();
  await expect(modal(page).getByText(/\$0.000420/)).toBeVisible();
  await expect(
    modal(page).getByRole("button", { name: "선택 0개 적용", exact: true }),
  ).toBeDisabled();
  await modal(page).getByRole("checkbox").first().check();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("방송 문구", { exact: true })).toHaveValue(
    "내일 뵈요. 함꼐 합니다.",
  );
  await open(page);
  await expect(modal(page).getByRole("checkbox").first()).toBeChecked();
  await modal(page)
    .getByRole("button", { name: "선택 1개 적용", exact: true })
    .click();
  await expect(modal(page).getByRole("status")).toContainText(
    "1개 문구에 적용",
  );
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("방송 문구", { exact: true })).toHaveValue(
    "내일 봬요. 함께 합니다.",
  );
  await page.locator(".cue-work-entry [data-cue-select]").nth(1).click();
  await expect(page.getByLabel("방송 문구", { exact: true })).toHaveValue(
    "다음에 뵈요",
  );
  await page.locator(".cue-work-entry [data-cue-select]").first().click();
  await button(page, "되돌리기").click();
  await expect(page.getByLabel("방송 문구", { exact: true })).toHaveValue(
    "내일 뵈요. 함꼐 합니다.",
  );
  await button(page, "다시 실행").click();
  await expect(page.getByLabel("방송 문구", { exact: true })).toHaveValue(
    "내일 봬요. 함께 합니다.",
  );
  expect(calls).toHaveLength(1);
  expect(calls[0]?.modelId).toBe("glm-openrouter");
  expect(Object.keys(calls[0]?.texts[0] ?? {}).sort()).toEqual([
    "id",
    "label",
    "maxLength",
    "text",
  ]);
});

test("검사 후 원문이 바뀌면 일괄 적용을 거절하고 입력을 보존한다", async ({
  page,
}) => {
  await enter(page);
  await saveText(page, "내일 뵈요");
  await check(page);
  await modal(page).getByRole("checkbox").first().check();
  await page.keyboard.press("Escape");
  await saveText(page, "새로 확인한 원문");
  await open(page);
  await modal(page)
    .getByRole("button", { name: "선택 1개 적용", exact: true })
    .click();
  await expect(modal(page).getByRole("alert")).toContainText(
    "원문이나 게시본이 바뀌었습니다",
  );
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("방송 문구", { exact: true })).toHaveValue(
    "새로 확인한 원문",
  );
});

test("실패·요청 취소·늦은 응답은 기존 문구와 검토 결과를 바꾸지 않는다", async ({
  page,
}) => {
  await enter(page);
  await saveText(page, "내일 뵈요");
  await check(page);
  await page.route("**/api/ai/run", (route) =>
    route.fulfill({
      status: 402,
      json: {
        error: "잔액이 부족합니다.",
        execution: {
          ...execution,
          status: "error",
          usage: { inputTokens: null, outputTokens: null, costUsd: null },
        },
      },
    }),
  );
  await modal(page)
    .getByRole("button", { name: "AI로 검사", exact: true })
    .click();
  await expect(modal(page).getByRole("alert")).toHaveText("잔액이 부족합니다.");
  await expect(
    modal(page).getByText("내일 봬요", { exact: true }),
  ).toBeVisible();
  await expect(modal(page).getByText(/비용 미확인/)).toBeVisible();
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/ai/run", async (route) => {
    await held;
    try {
      await route.fulfill({
        json: {
          proposal: {
            requestId: route.request().postDataJSON().requestId,
            changes: [],
          },
          execution,
        },
      });
    } catch {}
  });
  await modal(page)
    .getByRole("button", { name: "AI로 검사", exact: true })
    .click();
  await expect(
    modal(page).getByRole("button", { name: "요청 취소", exact: true }),
  ).toBeVisible();
  await modal(page)
    .getByRole("button", { name: "요청 취소", exact: true })
    .click();
  release();
  await expect(
    modal(page).getByText("내일 봬요", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("방송 문구", { exact: true })).toHaveValue(
    "내일 뵈요",
  );
});

test("모델 정책·빈 검사·모바일/다크·읽기 전용 역할", async ({ page }) => {
  const { store } = await enter(page);
  await saveText(page, "문제 없는 문구");
  await open(page);
  await modal(page)
    .getByRole("button", { name: "AI로 검사", exact: true })
    .click();
  await expect(modal(page).getByRole("status")).toContainText(
    "수정할 문구를 찾지 못했습니다",
  );
  await expect(
    modal(page).getByRole("button", { name: "선택 0개 적용", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await saveText(page, "내일 뵈요");
  await check(page);
  await mkdir(evidence, { recursive: true });
  await page.screenshot({
    path: `${evidence}/proofread-1440.png`,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(modal(page)).toBeInViewport();
  await expect(
    modal(page)
      .locator('[data-slot="dialog-footer"]')
      .getByRole("button", { name: "닫기", exact: true }),
  ).toBeInViewport();
  await expect(
    modal(page).getByRole("button", { name: "선택 0개 적용", exact: true }),
  ).toBeInViewport();
  await page.screenshot({
    path: `${evidence}/proofread-390.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.screenshot({
    path: `${evidence}/proofread-dark.png`,
    fullPage: true,
    animations: "disabled",
  });
  const settings = store.read("news"),
    assignment = settings.assignments.find((a) => a.id === "proofread");
  if (!assignment) throw Error("fixture");
  store.change("news", "admin", settings.revision, {
    type: "save-assignment",
    value: { ...assignment, enabled: false },
  });
  await page.keyboard.press("Escape");
  await open(page);
  await expect(
    modal(page).getByRole("button", { name: "AI로 검사", exact: true }),
  ).toBeDisabled();
  await expect(modal(page).getByText(/교정이 꺼져/)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/cuesheets/cuesheets-1/");
  await expect(button(page, "문구 교정")).toHaveCount(0);
});

test("HTML 방송 입력은 실행 검사 후 적용하며 숫자·단계·게시본을 유지한다", async ({
  page,
}) => {
  const graphic: HtmlGraphic = {
    id: "proofread-html",
    title: "교정 HTML",
    program: "이브닝 뉴스",
    programId: "programs-1",
    owner: "디자인",
    status: "작성 중",
    date: "오늘",
    detail: "",
    variant: 0,
    version: 1,
    document: {
      ...createHtmlDocument(),
      html: '<h1 data-field="title"></h1>',
      css: "h1{font-size:80px;color:white}",
      fields: [
        { id: "title", key: "title", label: "제목", type: "text" },
        { id: "count", key: "count", label: "숫자", type: "number" },
      ],
      values: { title: "내일 뵈요", count: 3 },
    },
  };
  graphic.publications = [prepareHtmlPublication(graphic)];
  await page.addInitScript((graphic) => {
    if (
      window === window.top &&
      !sessionStorage.getItem("webcg-html-catalog-v1:news")
    )
      sessionStorage.setItem(
        "webcg-html-catalog-v1:news",
        JSON.stringify([graphic]),
      );
  }, graphic);
  await enter(page);
  const library = page.getByRole("region", {
    name: "그래픽 라이브러리",
    exact: true,
  });
  await library.getByLabel("그래픽 형식").selectOption("html");
  await library
    .getByRole("button", { name: "교정 HTML 담기", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "담기", exact: true })
    .click();
  await expect(
    page.locator(".html-cue-fields").getByLabel("제목", { exact: true }),
  ).toHaveValue("내일 뵈요");
  await open(page);
  await modal(page).getByLabel("검사 범위").selectOption("selected");
  await modal(page)
    .getByRole("button", { name: "AI로 검사", exact: true })
    .click();
  await modal(page).getByRole("checkbox").check();
  await modal(page)
    .getByRole("button", { name: "선택 1개 적용", exact: true })
    .click();
  await expect(modal(page).getByRole("status")).toContainText(
    "1개 문구에 적용",
  );
  await page.keyboard.press("Escape");
  await expect(
    page.locator(".html-cue-fields").getByLabel("제목", { exact: true }),
  ).toHaveValue("내일 봬요");
  await expect(
    page.locator(".html-cue-fields").getByLabel("숫자", { exact: true }),
  ).toHaveValue("3");
  const catalog = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("webcg-html-catalog-v1:news") ?? "[]"),
  );
  expect(catalog[0].publications[0].document.values.title).toBe("내일 뵈요");
});

test("관리자 사용 기록의 검색·작업 필터·정렬·페이지와 미확인 비용", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "webcg-mockup-v1",
      JSON.stringify({ person: "admin", workspace: "news" }),
    ),
  );
  await page.route("**/api/ai-admin/state", (route) =>
    route.fulfill({
      json: { token: "test", settings: createAiSettingsStore({}).read("news") },
    }),
  );
  await page.route("**/api/ai-admin/usage", (route) =>
    route.fulfill({
      json: {
        executions: Array.from({ length: 12 }, (_, i) => ({
          ...execution,
          id: String(i),
          feature: i % 2 ? "html" : "proofread",
          usage:
            i === 0
              ? { inputTokens: null, outputTokens: null, costUsd: null }
              : execution.usage,
        })),
      },
    }),
  );
  await page.goto("/settings/ai/");
  await button(page, "사용 기록").click();
  const history = page.getByRole("dialog", {
    name: "AI 사용 기록",
    exact: true,
  });
  await expect(history.getByRole("table").locator("tbody tr")).toHaveCount(10);
  await history.getByLabel("사용 기록 작업").selectOption("문구 교정");
  await expect(history.getByRole("table").locator("tbody tr")).toHaveCount(6);
  await expect(history.getByRole("table")).toContainText("비용 미확인");
  await history.getByLabel("사용 기록 검색").fill("missing");
  await expect(history.getByText("표시할 사용 기록이 없습니다.")).toBeVisible();
});

test("실제 로컬 API는 역할·토큰·작업 선택과 사용 기록의 공간 격리를 검증한다", async () => {
  let handler: (
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ) => unknown = () => {
    throw Error("missing");
  };
  let calls = 0;
  const plugin = htmlAiPlugin(
    { OPENROUTER_API_KEY: "private-fixture-key" },
    async (url, init) => {
      calls++;
      if (String(url).endsWith("/models"))
        return Response.json({
          data: [
            {
              id: "z-ai/glm-5.3",
              pricing: { prompt: "0.0000014", completion: "0.0000044" },
            },
          ],
        });
      const body = JSON.parse(String(init?.body));
      expect(body.max_tokens).toBe(4096);
      expect(body.response_format.json_schema.name).toBe("broadcast_proofread");
      const input = JSON.parse(body.messages[1].content);
      return Response.json({
        usage: { prompt_tokens: 150, completion_tokens: 60, cost: 0.00042 },
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                requestId: input.requestId,
                changes: [],
              }),
            },
          },
        ],
      });
    },
  );
  if (typeof plugin.configureServer !== "function") throw Error("hook");
  await plugin.configureServer.call(
    {} as never,
    {
      middlewares: {
        use: (middleware: typeof handler) => {
          handler = middleware;
        },
      },
    } as unknown as ViteDevServer,
  );
  const server = createServer(
    (req, res) =>
      void handler(req, res, () => {
        res.statusCode = 404;
        res.end();
      }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("address");
  const url = `http://127.0.0.1:${address.port}`;
  const headers = {
    "X-WebCG-HTML-AI": "1",
    "X-WebCG-Workspace": "news",
    "X-WebCG-Person": "producer",
    "Content-Type": "application/json",
  };
  try {
    expect(
      (
        await fetch(`${url}/api/ai/config`, {
          headers: { ...headers, "X-WebCG-Person": "designer" },
        })
      ).status,
    ).toBe(403);
    const config = await (
      await fetch(`${url}/api/ai/config`, { headers })
    ).json();
    expect(config.defaultModelId).toBe("glm-openrouter");
    const payload = {
      requestId: "job",
      modelId: "glm-openrouter",
      texts: [{ id: "f", label: "문구", text: "시험 문구", maxLength: 500 }],
    };
    const post = (token: string) =>
      fetch(`${url}/api/ai/run`, {
        method: "POST",
        headers: { ...headers, "X-WebCG-AI-Token": token },
        body: JSON.stringify(payload),
      });
    expect((await post("wrong")).status).toBe(403);
    expect(calls).toBe(0);
    const response = await post(config.token);
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.execution.usage.costUsd).toBe(0.00042);
    expect(calls).toBe(2);
    expect((await fetch(`${url}/api/ai-admin/usage`, { headers })).status).toBe(
      403,
    );
    const records = await (
      await fetch(`${url}/api/ai-admin/usage`, {
        headers: { ...headers, "X-WebCG-Person": "admin" },
      })
    ).json();
    expect(records.executions).toHaveLength(1);
    expect(JSON.stringify(records)).not.toContain("시험 문구");
    expect(JSON.stringify(records)).not.toContain("private-fixture-key");
    const other = await (
      await fetch(`${url}/api/ai-admin/usage`, {
        headers: {
          ...headers,
          "X-WebCG-Person": "admin",
          "X-WebCG-Workspace": "culture",
        },
      })
    ).json();
    expect(other.executions).toEqual([]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
