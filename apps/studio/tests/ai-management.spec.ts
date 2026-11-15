import { mkdir } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import type { ViteDevServer } from "vite";
import { AiSettingsError, createAiSettingsStore } from "../server/ai-settings";
import { htmlAiPlugin } from "../server/html-ai";

const evidence = fileURLToPath(
  new URL("../../../.local/v2/ai-management-validation", import.meta.url),
);
async function enter(page: Page, workspace = "news") {
  const store = createAiSettingsStore({
    OPENROUTER_API_KEY: "fixture-env-secret",
  });
  await page.addInitScript(
    ({ workspace }) => {
      if (window.top !== window || localStorage.getItem("webcg-mockup-v1"))
        return;
      localStorage.setItem(
        "webcg-mockup-v1",
        JSON.stringify({ person: "admin", workspace }),
      );
    },
    { workspace },
  );
  await page.route("**/api/ai-admin/**", async (route) => {
    const request = route.request();
    const space = request.headers()["x-webcg-workspace"] ?? "news";
    try {
      const body = request.method() === "POST" ? request.postDataJSON() : null;
      const settings = body
        ? store.change(
            space,
            request.headers()["x-webcg-person"] ?? "",
            body.revision,
            body.command,
          )
        : store.read(space);
      await route.fulfill({ json: { token: "fixture-token", settings } });
    } catch (error) {
      await route.fulfill({
        status: error instanceof AiSettingsError ? error.status : 400,
        json: { error: error instanceof Error ? error.message : "실패" },
      });
    }
  });
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({
      json: {
        token: "fixture-token",
        ...store.config(
          route.request().headers()["x-webcg-workspace"] ?? "news",
        ),
      },
    }),
  );
  await page.goto("/settings/ai/");
  await expect(
    page.getByRole("button", { name: "HTML 그래픽 제작 설정", exact: true }),
  ).toBeVisible({ timeout: 20000 });
  return store;
}
async function tab(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "AI 관리 메뉴" })
    .getByRole("link", { name, exact: true })
    .click();
}
async function save(page: Page) {
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "저장", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("키 등록·교체·중지와 모델 연결, 작업별 선택을 실제 편집기에 전달한다", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const store = await enter(page);
  await tab(page, "API 키");
  await page.getByRole("button", { name: "API 키 추가", exact: true }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("키 이름", { exact: true }).fill("제작 전용 키");
  await dialog
    .getByLabel("API 키", { exact: true })
    .fill("fixture-private-1234");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "API 키 추가", exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "API 키 추가", exact: true }).click();
  dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("키 이름", { exact: true })).toHaveValue(
    "제작 전용 키",
  );
  await expect(dialog.getByLabel("API 키", { exact: true })).toHaveValue("");
  await dialog
    .getByLabel("API 키", { exact: true })
    .fill("fixture-private-1234");
  await save(page);
  await expect(page.getByRole("table")).toContainText("••••••••1234");
  const key = store.read("news").keys.find((k) => k.name === "제작 전용 키");
  if (!key) throw new Error("Missing fixture key");
  await tab(page, "AI 모델");
  await page
    .getByRole("button", { name: "Dots3-Note 설정", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("연결할 API 키").selectOption(key.id);
  await expect(
    dialog.getByRole("button", { name: "삭제", exact: true }),
  ).toBeDisabled();
  await save(page);
  await tab(page, "작업별 적용");
  await page
    .getByRole("button", { name: "HTML 그래픽 제작 설정", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("기본 모델").selectOption("dots");
  await dialog.getByLabel("작업자가 허용 모델 중 선택 가능").uncheck();
  await dialog.getByLabel("요청당 최대 출력 토큰").fill("4096");
  await save(page);
  expect(store.resolve("news", "html").maxOutputTokens).toBe(4096);
  await tab(page, "API 키");
  await page
    .getByRole("button", { name: "제작 전용 키 설정", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Dots3-Note");
  await dialog
    .getByLabel("교체할 API 키", { exact: true })
    .fill("fixture-rotated-5678");
  await save(page);
  expect(store.resolve("news", "html").secret).toBe("fixture-rotated-5678");
  expect(
    await page.evaluate(() =>
      JSON.stringify({
        local: { ...localStorage },
        session: { ...sessionStorage },
      }),
    ),
  ).not.toContain("fixture-private");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/html-graphics/html-0/edit/");
  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  await expect(page.getByLabel("AI 모델", { exact: true })).toHaveValue("dots");
  await expect(
    page.getByLabel("AI 모델", { exact: true }).locator("option"),
  ).toHaveCount(2);
  expect(errors).toEqual([]);
});

test("모델 등록·검색·필터·삭제, 능력별 배정과 초안/충돌 보호", async ({
  page,
}) => {
  const store = await enter(page);
  await tab(page, "AI 모델");
  await page.getByRole("button", { name: "모델 추가", exact: true }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("모델 이름", { exact: true }).fill("시각 검토 모델");
  await dialog.getByLabel("제공사", { exact: true }).selectOption("gemini");
  await dialog.getByLabel("모델 ID", { exact: true }).fill("review-model");
  await dialog.getByLabel("이미지 이해", { exact: true }).check();
  await save(page);
  await page.getByLabel("AI 설정 검색").fill("시각 검토");
  await expect(page.getByRole("table").locator("tbody tr")).toHaveCount(1);
  await page.getByLabel("제공사 필터").selectOption("OpenRouter");
  await expect(page.getByText("검색 결과가 없습니다.")).toBeVisible();
  await page.getByRole("button", { name: "필터 초기화" }).click();
  await tab(page, "작업별 적용");
  await page
    .getByRole("button", { name: "그래픽 시각 검토 설정", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("기본 모델").locator("option")).toHaveCount(2);
  await expect(
    dialog.getByLabel("기본 모델").locator('option[value="glm-openrouter"]'),
  ).toHaveCount(0);
  const model = store
    .read("news")
    .models.find((m) => m.name === "시각 검토 모델");
  if (!model) throw new Error("Missing fixture model");
  await dialog.getByLabel("기본 모델").selectOption(model.id);
  await dialog.getByLabel("이 작업에 AI 사용").check();
  await save(page);
  await page
    .getByRole("button", { name: "방송 문구 교정 설정", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("기본 모델").selectOption("qwen");
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "방송 문구 교정 설정", exact: true })
    .click();
  await expect(page.getByRole("dialog").getByLabel("기본 모델")).toHaveValue(
    "qwen",
  );
  const latest = store.read("news");
  const assignment = latest.assignments.find((a) => a.id === "html");
  if (!assignment) throw new Error("Missing assignment");
  store.change("news", "engineer", latest.revision, {
    type: "save-assignment",
    value: { ...assignment, enabled: false },
  });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "저장", exact: true })
    .click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "다른 화면",
  );
  await expect(page.getByRole("dialog").getByLabel("기본 모델")).toHaveValue(
    "qwen",
  );
  await page
    .getByRole("button", { name: "입력 유지하고 최신 설정 불러오기" })
    .click();
  await expect(page.getByRole("dialog").getByLabel("기본 모델")).toHaveValue(
    "qwen",
  );
  await save(page);
  expect(
    store.read("news").assignments.find((a) => a.id === "proofread")?.modelId,
  ).toBe("qwen");
  await expect(
    page.getByRole("row", { name: /HTML 그래픽 제작/ }),
  ).toContainText("사용 안 함");
});

test("빈 공간·권한 제한·다중 페이지 목록과 모바일/키보드/다크 화면", async ({
  page,
}) => {
  const store = await enter(page, "empty");
  await tab(page, "API 키");
  await expect(page.getByText("등록한 API 키가 없습니다.")).toBeVisible();
  for (let i = 0; i < 12; i++) {
    store.change("empty", "admin", store.read("empty").revision, {
      type: "save-key",
      value: {
        id: `key-${i}`,
        name: `제작용 ${String(i).padStart(2, "0")}`,
        provider: "openrouter",
        enabled: true,
      },
      secret: "fixture-secret",
    });
  }
  await page.getByRole("button", { name: "새로고침", exact: true }).click();
  await expect(page.getByRole("table").locator("tbody tr")).toHaveCount(10);
  await page.getByRole("button", { name: "다음 페이지", exact: true }).click();
  await expect(page.getByRole("table").locator("tbody tr")).toHaveCount(2);
  await page.getByRole("button", { name: "키 이름 정렬" }).click();
  await expect(page.getByRole("table").locator("tbody tr")).toHaveCount(10);
  await page.getByLabel("AI 설정 검색").fill("제작용 00");
  await page
    .getByRole("button", { name: "제작용 00 설정", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "삭제", exact: true })
    .click();
  await page.getByRole("button", { name: "삭제 확인", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(store.read("empty").keys).toHaveLength(11);
  await page.getByRole("button", { name: "필터 초기화", exact: true }).click();
  await mkdir(evidence, { recursive: true });
  for (const width of [1440, 960, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({
      path: `${evidence}/keys-${width}.png`,
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await page.getByRole("button", { name: "API 키 추가", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByLabel("키 이름", { exact: true })
    .fill("모바일 입력");
  await page.screenshot({ path: `${evidence}/key-dialog-390.png` });
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "API 키 추가", exact: true }),
  ).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.screenshot({
    animations: "disabled",
    path: `${evidence}/keys-dark.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /김하늘/ }).click();
  await page.goto("/settings/api-keys/");
  await expect(
    page.getByRole("heading", {
      name: "접근할 수 없는 페이지입니다",
      exact: true,
    }),
  ).toBeVisible();
});

test("AI 중지 설정과 실패한 저장은 화면과 입력에 정직하게 반영된다", async ({
  page,
}) => {
  await enter(page);
  await page
    .getByRole("button", { name: "HTML 그래픽 제작 설정", exact: true })
    .click();
  await page.getByRole("dialog").getByLabel("이 작업에 AI 사용").uncheck();
  await save(page);
  await mkdir(evidence, { recursive: true });
  await page.screenshot({
    path: `${evidence}/assignments-1440.png`,
    fullPage: true,
  });
  await tab(page, "AI 모델");
  await page.screenshot({
    path: `${evidence}/models-1440.png`,
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Dots3-Note 설정", exact: true })
    .click();
  await page.screenshot({ path: `${evidence}/model-dialog.png` });
  await page
    .getByRole("dialog")
    .getByLabel("모델 이름", { exact: true })
    .fill("보존할 입력");
  await page.route("**/api/ai-admin/command", (route) =>
    route.fulfill({ status: 503, json: { error: "서버 연결 실패" } }),
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "저장", exact: true })
    .click();
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText(
    "서버 연결 실패",
  );
  await expect(
    page.getByRole("dialog").getByLabel("모델 이름", { exact: true }),
  ).toHaveValue("보존할 입력");
});

test("로컬 HTTP API는 토큰·역할·출처·설정 개정과 최신 작업 중지를 검증한다", async () => {
  let middleware: (
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ) => unknown = () => {
    throw new Error("middleware missing");
  };
  const plugin = htmlAiPlugin({});
  if (typeof plugin.configureServer !== "function")
    throw new Error("plugin hook missing");
  await plugin.configureServer.call(
    {} as never,
    {
      middlewares: {
        use: (handler: typeof middleware) => {
          middleware = handler;
        },
      },
    } as unknown as ViteDevServer,
  );
  const server = createServer((req, res) => {
    void middleware(req, res, () => {
      res.statusCode = 404;
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("server missing");
  const url = `http://127.0.0.1:${address.port}`;
  const headers: Record<string, string> = {
    "X-WebCG-HTML-AI": "1",
    "X-WebCG-Person": "admin",
    "X-WebCG-Workspace": "news",
    "Content-Type": "application/json",
  };
  try {
    expect((await fetch(`${url}/api/ai-admin/state`)).status).toBe(403);
    expect(
      (
        await fetch(`${url}/api/ai-admin/state`, {
          headers: { ...headers, "X-WebCG-Person": "designer" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${url}/api/ai-admin/state`, {
          headers: { ...headers, Origin: "https://outside.invalid" },
        })
      ).status,
    ).toBe(403);
    const initial = await (
      await fetch(`${url}/api/ai-admin/state`, { headers })
    ).json();
    expect(
      initial.settings.assignments.find((a: { id: string }) => a.id === "html")
        .modelId,
    ).toBe("glm-openrouter");
    const command = {
      type: "save-assignment",
      value: {
        ...initial.settings.assignments.find(
          (a: { id: string }) => a.id === "html",
        ),
        enabled: false,
      },
    };
    const post = (token: string, revision = 0) =>
      fetch(`${url}/api/ai-admin/command`, {
        method: "POST",
        headers: { ...headers, "X-WebCG-AI-Token": token },
        body: JSON.stringify({ revision, command }),
      });
    expect((await post("wrong")).status).toBe(403);
    expect((await post(initial.token)).status).toBe(200);
    expect((await post(initial.token)).status).toBe(409);
    const config = await (
      await fetch(`${url}/api/html-ai/config`, { headers })
    ).json();
    expect(config.enabled).toBe(false);
    const generation = await fetch(`${url}/api/html-ai/generate`, {
      method: "POST",
      headers: { ...headers, "X-WebCG-AI-Token": initial.token },
      body: JSON.stringify({ modelId: "glm-openrouter" }),
    });
    expect(generation.status).toBe(400);
    expect((await generation.json()).error).toContain("꺼져");
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
