import { mkdir } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { fileURLToPath } from "node:url";
import { expect, type Page, type Route, test } from "@playwright/test";
import type { ViteDevServer } from "vite";
import { createAiSettingsStore } from "../server/ai-settings";
import { htmlAiPlugin } from "../server/html-ai";
import type { CueDraftRequest } from "../src/features/ai/ai-cuesheet";

const evidence = fileURLToPath(
  new URL("../../../.local/v2/ai-cuesheet-validation", import.meta.url),
);
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const graphics = (page: Page) =>
  page.locator(".cue-tree-graphic [data-cue-select]");
const sections = (page: Page) =>
  page.locator(".cue-tree-section [data-cue-select]");
const source =
  "김민서는 환경 연구원입니다. 박지은은 지역 기자입니다. 이서연은 문화 해설가입니다.";
function proposal(input: CueDraftRequest) {
  const template = input.templates[0];
  if (!template) throw new Error("fixture template missing");
  const item = (id: string, name: string, parentId: string | null) => ({
    id,
    parentId,
    templateId: template.id,
    inputs: template.fields.map((f, index) => ({
      fieldId: f.id,
      text: index ? "환경 연구원" : name,
    })),
    sourceQuote: `${source.split(". ")[0]}.`,
  });
  return {
    requestId: input.requestId,
    title: "인물 소식 초안",
    sections: [
      {
        id: "s1",
        title: "환경 소식",
        notes: "취재 내용 확인",
        items: [
          item("a", "김민서", null),
          item("a1", "박지은", "a"),
          item("b", "이서연", null),
        ],
      },
      {
        id: "s2",
        title: "지역 소식",
        notes: "",
        items: [item("c", "김민서 지역", null)],
      },
    ],
  };
}
async function enter(page: Page) {
  const calls: CueDraftRequest[] = [];
  const store = createAiSettingsStore({ OPENROUTER_API_KEY: "fixture-only" });
  await page.route("**/api/ai/cuesheet/config", (route) =>
    route.fulfill({
      json: { token: "fixture-token", ...store.config("news", "cuesheet") },
    }),
  );
  await page.route("**/api/ai/cuesheet/run", (route) => {
    const input = route.request().postDataJSON() as CueDraftRequest;
    calls.push(input);
    return route.fulfill({
      json: {
        proposal: proposal(input),
        model: "z-ai/glm-5.3",
        execution: {
          id: "call",
          workspaceId: "news",
          feature: "cuesheet",
          model: "z-ai/glm-5.3",
          actor: "producer",
          startedAt: "2026-09-28T02:00:00Z",
          durationMs: 100,
          status: "success",
          usage: { inputTokens: 200, outputTokens: 100, costUsd: 0.0008 },
        },
      },
    });
  });
  await page.goto("/tools/ai-cuesheets/");
  await expect(
    page.getByRole("heading", { name: "AI 큐시트 초안", exact: true }),
  ).toBeVisible();
  await page.getByLabel("방송 원고", { exact: true }).fill(source);
  return { calls, store };
}
async function generate(page: Page) {
  await button(page, "AI 초안 생성").click();
  await expect(graphics(page)).toHaveCount(4);
}
test("원고 → 섹션·하위 그래픽 트리 → 순서/묶음/문구 검토 → 독립 큐시트", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { calls } = await enter(page);
  await page.getByLabel("초안 방송 일자").fill("2026-09-28");
  await generate(page);
  expect(calls).toHaveLength(1);
  await expect(
    page.getByRole("tree", { name: "큐시트 항목 트리" }),
  ).toBeVisible();
  await expect(
    page.locator('.cue-tree-graphic[data-treeview-level="3"]'),
  ).toHaveCount(1);
  await sections(page).nth(1).click();
  await button(page, "초안 항목 위로").click();
  await expect(sections(page).first()).toContainText("지역 소식");
  await button(page, "되돌리기").click();
  await expect(sections(page).first()).toContainText("환경 소식");
  await graphics(page).nth(2).click();
  await button(page, "이전 항목 아래 묶기").click();
  await expect(
    page.locator('.cue-tree-graphic[data-treeview-level="3"]'),
  ).toHaveCount(2);
  await button(page, "묶음 밖으로").click();
  await expect(
    page.locator('.cue-tree-graphic[data-treeview-level="3"]'),
  ).toHaveCount(1);
  await graphics(page).first().click();
  const field = page.getByLabel(/^초안 입력/).first();
  await field.fill("김민서 수정");
  await field.blur();
  await expect(graphics(page).first()).toContainText("김민서 수정");
  await button(page, "되돌리기").click();
  await expect(field).toHaveValue("김민서");
  await button(page, "다시 실행").click();
  await expect(field).toHaveValue("김민서 수정");
  await expect(page.locator(".ai-cue-quote")).toContainText(
    "김민서는 환경 연구원입니다.",
  );
  await button(page, "검토한 초안으로 큐시트 만들기").click();
  await expect(page).toHaveURL(/\/cuesheets\/(?!cuesheets-1)/);
  await expect(
    page.getByRole("heading", { name: "인물 소식 초안", exact: true }),
  ).toBeVisible();
  await expect(graphics(page)).toHaveCount(4);
  await expect(
    page.locator('.cue-tree-graphic[data-treeview-level="3"]'),
  ).toHaveCount(1);
  await expect(graphics(page).first()).toContainText("김민서 수정");
  expect(errors).toEqual([]);
});

test("실패·취소·늦은 응답은 원고와 검토 초안을 보존하고 재열기/새로고침 복원", async ({
  page,
}) => {
  await enter(page);
  await generate(page);
  await graphics(page).first().click();
  await page
    .getByLabel(/^초안 입력/)
    .first()
    .fill("보존할 문구");
  await page.unroute("**/api/ai/cuesheet/run");
  await page.route("**/api/ai/cuesheet/run", (route) =>
    route.fulfill({ status: 402, json: { error: "잔액을 확인하세요." } }),
  );
  await button(page, "초안 다시 생성").click();
  await expect(page.getByRole("alert")).toContainText("잔액");
  await expect(graphics(page).first()).toContainText("보존할 문구");
  await page.unroute("**/api/ai/cuesheet/run");
  let pending: Route | undefined;
  await page.route("**/api/ai/cuesheet/run", (route) => {
    pending = route;
  });
  await button(page, "초안 다시 생성").click();
  await expect.poll(() => !!pending).toBe(true);
  await button(page, "취소").click();
  if (pending)
    await pending
      .fulfill({
        json: { proposal: proposal(pending.request().postDataJSON()) },
      })
      .catch(() => {});
  await expect(graphics(page).first()).toContainText("보존할 문구");
  await page.reload();
  await expect(page.getByLabel("방송 원고", { exact: true })).toHaveValue(
    source,
  );
  await expect(graphics(page).first()).toContainText("보존할 문구");
  await button(page, "새 원고로 시작").click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "취소", exact: true })
    .click();
  await expect(graphics(page)).toHaveCount(4);
});

test("접힌 섹션·그래픽은 문구 수정 후 유지되고 키보드로 다시 펼친다", async ({
  page,
}) => {
  await enter(page);
  await generate(page);
  await button(page, "환경 소식 접기").click();
  await expect(graphics(page)).toHaveCount(1);
  await graphics(page).first().click();
  await page
    .getByLabel(/^초안 입력/)
    .first()
    .fill("지역 이름 수정");
  await expect(graphics(page)).toHaveCount(1);
  await expect(button(page, "환경 소식 펼치기")).toBeVisible();
  const section = page.getByRole("tree").getByRole("treeitem").first();
  await section.focus();
  await page.keyboard.press("ArrowRight");
  await expect(graphics(page)).toHaveCount(4);
  await button(page, "김민서 접기").click();
  await expect(graphics(page)).toHaveCount(3);
  await graphics(page).first().click();
  await page
    .getByLabel(/^초안 입력/)
    .first()
    .fill("부모 이름 수정");
  await expect(graphics(page)).toHaveCount(3);
  await button(page, "부모 이름 수정 펼치기").click();
  await expect(graphics(page)).toHaveCount(4);
});

test("Tab/Shift+Tab 들여쓰기·3층 한도·포커스·입력 Tab·Esc 이탈", async ({
  page,
}) => {
  await enter(page);
  await generate(page);
  const row = (name: string) =>
    page
      .locator(".cue-tree-graphic")
      .filter({ has: button(page, `그래픽 ${name}`) });
  const focused = async (name: string) => {
    expect(
      await page.evaluate(() =>
        document.activeElement
          ?.querySelector("[data-cue-select]")
          ?.getAttribute("aria-label"),
      ),
    ).toBe(`그래픽 ${name}`);
  };
  await graphics(page).nth(2).click();
  await page.keyboard.press("Tab");
  await expect(row("이서연")).toHaveAttribute("data-treeview-level", "3");
  await focused("이서연");
  await page.keyboard.press("Tab");
  await expect(row("이서연")).toHaveAttribute("data-treeview-level", "4");
  await focused("이서연");
  const parentBox = await row("박지은").locator("strong").boundingBox();
  const childBox = await row("이서연").locator("strong").boundingBox();
  expect(parentBox).not.toBeNull();
  expect(childBox).not.toBeNull();
  expect((childBox?.x ?? 0) - (parentBox?.x ?? 0)).toBeCloseTo(22, 0);
  // The section occupies aria-level 1; the three graphic layers occupy 2–4.
  await row("김민서 지역").locator("[data-cue-move]").dragTo(row("박지은"));
  await button(page, "그래픽 김민서 지역").click();
  await page.keyboard.press("Tab");
  await expect(row("김민서 지역")).toHaveAttribute("data-treeview-level", "4");
  await expect(page.locator('[data-treeview-level="5"]')).toHaveCount(0);
  await focused("김민서 지역");
  await expect(button(page, "이전 항목 아래 묶기")).toBeDisabled();
  await page.keyboard.press("Shift+Tab");
  await expect(row("김민서 지역")).toHaveAttribute("data-treeview-level", "3");
  await focused("김민서 지역");
  await button(page, "그래픽 박지은").click();
  await page.keyboard.press("Shift+Tab");
  await expect(row("박지은")).toHaveAttribute("data-treeview-level", "2");
  await expect(row("이서연")).toHaveAttribute("data-treeview-level", "3");
  await focused("박지은");
  await page.keyboard.press("Escape");
  await expect(page.locator("#ai-cue-detail-title")).toBeFocused();
  const field = page.getByLabel(/^초안 입력/).first();
  await field.focus();
  await page.keyboard.press("Tab");
  await expect(field).not.toBeFocused();
  await expect(row("박지은")).toHaveAttribute("data-treeview-level", "2");
  await expect(row("이서연")).toHaveAttribute("data-treeview-level", "3");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /최도현/ }).click();
  await page.goto("/cuesheets/cuesheets-1/");
  await graphics(page).last().click();
  await page.keyboard.press("Tab");
  expect(
    await page.evaluate(
      () => !!document.activeElement?.closest('[role="tree"]'),
    ),
  ).toBe(false);
  await expect(
    page.locator('.cue-tree-graphic[data-treeview-level="3"]'),
  ).toHaveCount(0);
});

test("끌어서 그래픽 아래로 묶고 가지 전체를 다른 섹션으로 옮긴다", async ({
  page,
}) => {
  await enter(page);
  await generate(page);
  const rows = page.locator(".cue-tree-graphic");
  await rows.nth(2).locator("[data-cue-move]").dragTo(rows.first());
  await expect(
    page.locator('.cue-tree-graphic[data-treeview-level="3"]'),
  ).toHaveCount(2);
  await rows
    .first()
    .locator("[data-cue-move]")
    .dragTo(page.locator(".cue-tree-section").nth(1));
  const section = page
    .locator('li[role="treeitem"]')
    .filter({ has: button(page, "섹션 지역 소식") });
  await expect(section.locator(".cue-tree-graphic")).toHaveCount(4);
  await expect(sections(page).first()).toContainText("그래픽 0개");
  await button(page, "되돌리기").click();
  await expect(section.locator(".cue-tree-graphic")).toHaveCount(1);
  await expect(sections(page).first()).toContainText("그래픽 3개");
});

test("기존 큐시트도 shadcn 트리로 탐색·묶음·가지 복제/삭제/undo", async ({
  page,
}) => {
  await page.goto("/cuesheets/cuesheets-1/");
  await expect(graphics(page)).toHaveCount(2);
  await graphics(page).nth(1).click();
  await page.keyboard.press("Tab");
  await expect(
    page.locator('.cue-tree-graphic[data-treeview-level="3"]'),
  ).toHaveCount(1);
  await graphics(page).first().click();
  await button(page, "선택 항목 복제").click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "복제하기" })
    .click();
  await expect(graphics(page)).toHaveCount(4);
  await expect(
    page.locator('.cue-tree-graphic[data-treeview-level="3"]'),
  ).toHaveCount(2);
  await button(page, "선택 항목 삭제").click();
  await expect(page.getByRole("dialog")).toContainText("그래픽 2개");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "삭제", exact: true })
    .click();
  await expect(graphics(page)).toHaveCount(2);
  await button(page, "되돌리기").click();
  await expect(graphics(page)).toHaveCount(4);
  const tree = page.getByRole("tree");
  await tree.getByRole("treeitem").first().focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("End");
  expect(
    await page.evaluate(() => document.activeElement?.getAttribute("role")),
  ).toBe("treeitem");
  await mkdir(evidence, { recursive: true });
  await page.screenshot({
    path: `${evidence}/workspace-tree.png`,
    animations: "disabled",
  });
});

test("모바일·다크 시각, 빈 원고/잘못된 응답, 역할 제한", async ({ page }) => {
  await mkdir(evidence, { recursive: true });
  await enter(page);
  await page.getByLabel("방송 원고", { exact: true }).fill("");
  await expect(button(page, "AI 초안 생성")).toBeDisabled();
  await page.getByLabel("방송 원고", { exact: true }).fill(source);
  await generate(page);
  await page.screenshot({ path: `${evidence}/draft-1440.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("navigation", { name: "AI 초안 작업 패널" })
    .getByRole("button", { name: "구성", exact: true })
    .click();
  await expect(graphics(page).first()).toBeVisible();
  await page.screenshot({ path: `${evidence}/draft-390.png`, fullPage: true });
  await graphics(page).first().click();
  await expect(page.getByLabel(/^초안 입력/).first()).toBeVisible();
  await expect(button(page, "검토한 초안으로 큐시트 만들기")).toBeInViewport();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await button(page, "작업 설정").click();
  const settings = page.getByRole("dialog", { name: "작업 설정" });
  await settings
    .getByRole("navigation", { name: "설정 분류" })
    .getByRole("button", { name: "화면", exact: true })
    .click();
  await settings.getByLabel("화면 테마", { exact: true }).selectOption("dark");
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCount(0);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.screenshot({
    path: `${evidence}/draft-dark.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.unroute("**/api/ai/cuesheet/run");
  await page.route("**/api/ai/cuesheet/run", (route) =>
    route.fulfill({ json: { proposal: { requestId: "wrong", sections: [] } } }),
  );
  await button(page, "초안 다시 생성").click();
  await expect(page.getByRole("alert")).toContainText("확인할 수 없습니다");
  await expect(graphics(page)).toHaveCount(4);
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/tools/ai-cuesheets/");
  await expect(button(page, "AI 초안 생성")).toHaveCount(0);
});

test("로컬 큐시트 AI API의 작업 정책·출력 한도·사용 기록과 권한 검증", async () => {
  let handler: (
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ) => unknown = () => {
    throw new Error("middleware missing");
  };
  let calls = 0;
  const plugin = htmlAiPlugin(
    { OPENROUTER_API_KEY: "private-fixture-key" },
    async (url, init) => {
      if (String(url).endsWith("/models"))
        return Response.json({
          data: [
            {
              id: "z-ai/glm-5.3",
              pricing: { prompt: "0.0000014", completion: "0.0000044" },
            },
          ],
        });
      calls++;
      const body = JSON.parse(String(init?.body));
      expect(body.max_tokens).toBe(8192);
      expect(body.response_format.json_schema.name).toBe("cuesheet_draft");
      const input = JSON.parse(body.messages[1].content);
      return Response.json({
        usage: { prompt_tokens: 200, completion_tokens: 100, cost: 0.0008 },
        choices: [
          {
            finish_reason: "stop",
            message: { content: JSON.stringify(proposal(input)) },
          },
        ],
      });
    },
  );
  if (typeof plugin.configureServer !== "function")
    throw new Error("hook missing");
  await plugin.configureServer.call(
    {} as never,
    {
      middlewares: {
        use: (m: typeof handler) => {
          handler = m;
        },
      },
    } as unknown as ViteDevServer,
  );
  const server = createServer((req, res) => {
    void handler(req, res, () => {
      res.statusCode = 404;
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("address missing");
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
        await fetch(`${url}/api/ai/cuesheet/config`, {
          headers: { ...headers, "X-WebCG-Person": "designer" },
        })
      ).status,
    ).toBe(403);
    const config = await (
      await fetch(`${url}/api/ai/cuesheet/config`, { headers })
    ).json();
    const input: CueDraftRequest = {
      requestId: "job",
      modelId: "glm-openrouter",
      source,
      brief: "",
      templates: [
        {
          id: "g",
          title: "이름",
          kind: "graphic",
          fields: [{ id: "headline", label: "이름", maxLength: 500 }],
        },
      ],
    };
    const post = (token: string) =>
      fetch(`${url}/api/ai/cuesheet/run`, {
        method: "POST",
        headers: { ...headers, "X-WebCG-AI-Token": token },
        body: JSON.stringify(input),
      });
    expect((await post("wrong")).status).toBe(403);
    expect(calls).toBe(0);
    const response = await post(config.token);
    const result = await response.json();
    expect(response.status).toBe(200);
    expect(result.execution.feature).toBe("cuesheet");
    expect(result.execution.usage.costUsd).toBe(0.0008);
    expect(calls).toBe(1);
    const admin = { ...headers, "X-WebCG-Person": "admin" };
    const records = await (
      await fetch(`${url}/api/ai-admin/usage`, { headers: admin })
    ).json();
    expect(records.executions).toHaveLength(1);
    expect(JSON.stringify(records)).not.toContain(source);
    expect(JSON.stringify(records)).not.toContain("private-fixture-key");
    const state = await (
      await fetch(`${url}/api/ai-admin/state`, { headers: admin })
    ).json();
    const assignment = state.settings.assignments.find(
      (a: { id: string }) => a.id === "cuesheet",
    );
    const changed = await fetch(`${url}/api/ai-admin/command`, {
      method: "POST",
      headers: { ...admin, "X-WebCG-AI-Token": state.token },
      body: JSON.stringify({
        revision: state.settings.revision,
        command: {
          type: "save-assignment",
          value: { ...assignment, enabled: false },
        },
      }),
    });
    expect(changed.status).toBe(200);
    const updated = await (
      await fetch(`${url}/api/ai/cuesheet/config`, { headers })
    ).json();
    expect(updated.enabled).toBe(false);
    expect(calls).toBe(1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
