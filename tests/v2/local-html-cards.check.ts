/** Actual Auth/API/renderer checks; writes only a new project in the disposable execution fixture. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import type { PlayoutExecutionSession, PlayoutProject } from "@webcg/contracts";
import { htmlControlExample } from "../../apps/studio/src/features/html-editor/html-control-examples";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/html-cards";
await mkdir(out, { recursive: true });
const fixture = JSON.parse(
  await readFile(".local/v2/playout-execution/browser/fixture.json", "utf8"),
) as {
  workspace: string;
  accounts: Record<"A" | "B", { email: string; password: string }>;
};
assert(/^execution-team-[a-f0-9]+$/.test(fixture.workspace));
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string };
assert.equal(secrets.marker, "webcg-v2-local-v1");
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role: "anon", exp: Math.floor(Date.now() / 1000) + 3600 })}`;
const anon = `${jwt}.${createHmac("sha256", secrets.jwt).update(jwt).digest("base64url")}`;
const login = await fetch(
  "http://127.0.0.1:56441/auth/v1/token?grant_type=password",
  {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify(fixture.accounts.A),
  },
);
assert(login.ok);
const token = ((await login.json()) as { access_token: string }).access_token;
const base = `/api/v2/workspaces/${fixture.workspace}`;
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch(`http://127.0.0.1:4183${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(method === "GET" ? {} : { "idempotency-key": randomUUID() }),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
  });
  assert(response.ok, `${method} ${path}: ${response.status}`);
  return response.json() as Promise<T>;
}
// The execution fixture may stop before its old UI grants qualification.
// Qualify only this disposable workspace's authenticated owner through the API.
const actorId = JSON.parse(
  Buffer.from(token.split(".")[1] ?? "", "base64url").toString(),
).sub as string;
const operators = await api<{
  items: { actorId: string; allowed: boolean; authorityRevision: number }[];
}>("/rehearsal-operators");
const operator = operators.items.find((item) => item.actorId === actorId);
assert(operator);
if (!operator.allowed)
  await api(`/rehearsal-operators/${actorId}`, "PUT", {
    allowed: true,
    expectedRevision: operator.authorityRevision,
  });

const tag = randomUUID().slice(0, 8),
  id = `html-cards-${tag}`;
const titles = {
  scoreboard: `카드 검증 ${tag} 스코어보드`,
  timer: `카드 검증 ${tag} 타이머`,
};
for (const kind of ["scoreboard", "timer"] as const) {
  const document = htmlControlExample(
    kind,
    htmlTransitionFixture().publication.document.layout,
  );
  await api("/catalog/html", "POST", {
    id: `${id}-${kind}`,
    scope: "private",
    value: {
      kind: "html",
      title: titles[kind],
      description: "",
      width: 1920,
      height: 1080,
      html: document.html,
      document,
    },
  });
  await api(`/catalog/html/${id}-${kind}/publications`, "POST", {
    expectedRevision: 1,
    programId: null,
  });
}
await api("/cuesheets", "POST", {
  id,
  title: `카드 검증 ${tag} 큐시트`,
  airDate: null,
});
let project = (
  await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
    id,
    title: `HTML 제어 카드 ${tag}`,
    outlet: "1TV",
    cuesheet: { id, expectedRevision: 1 },
    layout: {},
  })
).project;
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
});
await context.routeWebSocket("**", (socket) => socket.close());
await context.route("**/api/v2/**", async (route) => {
  try {
    const url = new URL(route.request().url());
    const response = await route.fetch({
      url: `http://127.0.0.1:4183${url.pathname}${url.search}`,
    });
    await route.fulfill({ response });
  } catch {
    try {
      await route.abort();
    } catch {}
  }
});
const page = await context.newPage(),
  errors: string[] = [],
  checks: string[] = [];
context.on("page", (page) =>
  page.on("pageerror", (e) => errors.push(e.message)),
);
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(30000);
const panel = page.locator('[data-panel-body="html"]');
const card = (kind: "scoreboard" | "timer") =>
  panel.getByRole("article", {
    name: `${titles[kind]} 제어 카드`,
    exact: true,
  });
const state = async () => {
  const data = await api<{ sessions: PlayoutExecutionSession[] }>(
    `/playout-projects/${id}/sessions`,
  );
  const session = data.sessions.find((s) => s.identity.kind === "rehearsal");
  assert(session);
  return session;
};
const view = async (name: string) => {
  await page.getByRole("button", { name: "화면 구성", exact: true }).click();
  await page
    .getByRole("dialog", { name: "화면 구성", exact: true })
    .getByRole("button", { name, exact: true })
    .click();
  await page.keyboard.press("Escape");
};
try {
  await page.goto("http://127.0.0.1:5278/login/");
  await page
    .getByLabel("이메일", { exact: true })
    .fill(fixture.accounts.A.email);
  await page
    .getByLabel("비밀번호", { exact: true })
    .fill(fixture.accounts.A.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await page.getByRole("heading", { name: "워크스페이스 확인" }).waitFor();
  await page.goto(
    `http://127.0.0.1:5278/playout/${id}/?workspace=${fixture.workspace}`,
  );
  await view("HTML 제어");
  await expect(page.locator('[data-panel-body="timeline"]')).toBeHidden();
  await expect(
    panel.getByText("사용할 HTML 그래픽을 불러오세요.", { exact: true }),
  ).toBeVisible();
  await panel
    .getByRole("textbox", { name: "HTML 그래픽 검색", exact: true })
    .fill(`카드 검증 ${tag}`);
  await panel.getByRole("button", { name: "검색", exact: true }).click();
  for (const kind of ["scoreboard", "timer"] as const) {
    const thumb = panel.locator(
      `.html-cards-library [data-thumbnail-ref="html:${id}-${kind}@1"]`,
    );
    await expect(thumb).toHaveAttribute(
      "data-thumbnail-state",
      /poster|playing/,
      { timeout: 60000 },
    );
    await panel
      .getByRole("button", { name: `${titles[kind]} 불러오기`, exact: true })
      .click();
    await expect(card(kind)).toBeVisible();
  }
  project = (await api<{ project: PlayoutProject }>(`/playout-projects/${id}`))
    .project;
  assert(
    project.sequences[0]?.blocks.every(
      (block) => block.schedulingMode === "manual",
    ),
  );
  assert.equal(
    (await api<{ sessions: unknown[] }>(`/playout-projects/${id}/sessions`))
      .sessions.length,
    0,
  );
  checks.push("실제 썸네일·카드 두 개 불러오기·타임라인 배치/출력 명령 없음");
  await panel
    .getByRole("button", {
      name: `${titles.scoreboard} 카드로 이동`,
      exact: true,
    })
    .click();
  await expect(panel.locator("[data-html-card]")).toHaveCount(2);
  const score = card("scoreboard"),
    timer = card("timer");
  await score.getByRole("button", { name: "홈 +1", exact: true }).click();
  await score
    .getByRole("button", { name: "프로젝트에 입력 적용", exact: true })
    .click();
  await expect(
    score.getByRole("button", { name: "프로젝트에 입력 적용", exact: true }),
  ).toHaveCount(0);
  await expect
    .poll(async () => {
      const saved = (
        await api<{ project: PlayoutProject }>(`/playout-projects/${id}`)
      ).project;
      const usage = saved.sequences
        .flatMap((sequence) => sequence.blocks)
        .find((block) => block.usage.title === titles.scoreboard)?.usage;
      return usage && "kind" in usage && usage.kind === "html"
        ? usage.htmlInputs.home
        : null;
    })
    .toBe(1);
  await timer
    .getByRole("button", { name: `${titles.timer} 앞으로`, exact: true })
    .click();
  await score
    .getByRole("button", { name: `${titles.scoreboard} 접기`, exact: true })
    .click();
  await page.reload();
  await expect(card("timer")).toBeVisible();
  await expect(
    card("scoreboard").getByRole("button", { name: "PVW 보기", exact: true }),
  ).toBeHidden();
  await card("scoreboard")
    .getByRole("button", { name: `${titles.scoreboard} 펼치기`, exact: true })
    .click();
  await expect(
    card("scoreboard").getByLabel("홈 점수 현재 값", { exact: true }),
  ).toHaveText("1");
  checks.push("중복 불러오기·카드 순서/접힘·입력 저장과 새로고침 복원");
  await page.getByRole("button", { name: "조작하기", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  const opened = context.waitForEvent("page");
  await page.getByRole("button", { name: "출력창 메뉴", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "출력 창 열기", exact: true })
    .click();
  const output = await opened;
  await expect.poll(async () => (await state()).renderer?.restored).toBe(true);
  await page.bringToFront();
  await card("scoreboard")
    .getByRole("button", { name: "PVW 보기", exact: true })
    .click();
  await expect(
    card("timer").getByRole("button", { name: "송출", exact: true }),
  ).toBeEnabled();
  await card("timer")
    .getByRole("button", { name: "송출", exact: true })
    .click();
  await expect
    .poll(async () => (await state()).observed.snapshot.layers.length)
    .toBe(1);
  const timerId = await card("timer").getAttribute("data-html-card");
  assert.equal((await state()).observed.snapshot.layers[0]?.blockId, timerId);
  await expect(
    card("scoreboard").getByRole("button", { name: "송출", exact: true }),
  ).toBeEnabled();
  await card("scoreboard")
    .getByRole("button", { name: "송출", exact: true })
    .click();
  await expect
    .poll(async () => (await state()).observed.snapshot.layers.length)
    .toBe(2);
  checks.push("다른 카드 PVW 선택과 독립적인 카드별 송출·동시 합성");
  const scoreId = await card("scoreboard").getAttribute("data-html-card");
  await card("scoreboard")
    .getByLabel("HTML 조작 대상", { exact: true })
    .selectOption("program");
  await card("scoreboard")
    .getByRole("button", { name: "홈 +1", exact: true })
    .click();
  await expect
    .poll(async () => {
      const layer = (await state()).observed.snapshot.layers.find(
        (layer) => layer.blockId === scoreId,
      );
      return layer && "kind" in layer.input && layer.input.kind === "html"
        ? layer.input.data.home
        : null;
    })
    .toBe(2);
  const before = (await state()).observed.snapshot.layers.find(
    (layer) => layer.blockId === timerId,
  );
  await view("송출");
  await expect(page.locator(".playout-block")).toHaveCount(0);
  await page.locator(".playout-playhead-handle").focus();
  await page.keyboard.press("Space");
  await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
  assert.equal((await state()).observed.snapshot.layers.length, 2);
  assert.deepEqual(
    (await state()).observed.snapshot.layers.find(
      (layer) => layer.blockId === timerId,
    ),
    before,
  );
  await view("HTML 제어");
  await expect(
    card("scoreboard").getByLabel("HTML 조작 대상", { exact: true }),
  ).toHaveValue("program");
  checks.push("카드별 고정 출력 조작·타임라인 진행과 보기 전환에서 실행 보존");
  for (const [width, height] of [
    [1280, 720],
    [1440, 1000],
    [1920, 1080],
  ]) {
    assert(width && height);
    await page.setViewportSize({ width, height });
    await page.screenshot({ path: `${out}/html-cards-${width}.png` });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      ),
      false,
    );
  }
  await panel
    .getByRole("button", { name: "그래픽 라이브러리", exact: true })
    .click();
  await expect(panel.locator(".html-cards-library")).toBeHidden();
  await page
    .getByRole("button", { name: "HTML 제어 확대", exact: true })
    .click();
  await expect(page.locator(".pw-monitors")).toBeHidden();
  await page.screenshot({ path: `${out}/html-cards-expanded.png` });
  await page.keyboard.press("Escape");
  checks.push("1280/1440/1920px 카드 배치·라이브러리 접기·패널 전체 확대");
  await card("scoreboard")
    .getByRole("button", { name: "송출 종료", exact: true })
    .click();
  await expect
    .poll(async () => (await state()).observed.snapshot.layers.length)
    .toBe(1);
  assert.equal((await state()).observed.snapshot.layers[0]?.blockId, timerId);
  await card("scoreboard")
    .getByRole("button", {
      name: `${titles.scoreboard} 카드 제거`,
      exact: true,
    })
    .click();
  await expect(card("scoreboard")).toHaveCount(0);
  await card("timer")
    .getByRole("button", { name: "송출 종료", exact: true })
    .click();
  await expect
    .poll(async () => (await state()).observed.snapshot.layers.length)
    .toBe(0);
  checks.push("개별 종료·카드 제거에서 다른 출력 보존");
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify({ projectId: id, checks, errors }, null, 2),
  );
  console.info(JSON.stringify({ checks, errors }));
  await output.close();
} catch (error) {
  await page.screenshot({ path: `${out}/failure.png`, fullPage: true });
  await writeFile(`${out}/failure.txt`, String(error));
  throw error;
} finally {
  await browser.close();
}
