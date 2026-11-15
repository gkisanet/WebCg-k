/** Actual Auth/API/renderer checks; writes only a new project in the disposable execution fixture. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import type {
  HtmlGraphicPublication,
  PlayoutExecutionSession,
  PlayoutProject,
} from "@webcg/contracts";
import { htmlControlExample } from "../../apps/studio/src/features/html-editor/html-control-examples";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/whiteboard-v1-flow";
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
const id = `whiteboard-output-${randomUUID().slice(0, 8)}`;
const document = htmlControlExample(
  "timer",
  htmlTransitionFixture().publication.document.layout,
);
document.fields.push({
  id: "score",
  key: "score",
  label: "점수",
  type: "number",
});
document.values.score = 0;
document.controls?.push({
  id: "score-up",
  label: "점수 +1",
  kind: "action",
  effects: [{ op: "increment", fieldId: "score", amount: 1, min: 0, max: 999 }],
});
document.html += '<output data-field="score" class="score"></output>';
document.steps = [
  { id: "first", label: "첫 장면" },
  { id: "second", label: "두 번째 장면" },
];
await api("/catalog/html", "POST", {
  id,
  scope: "private",
  value: {
    kind: "html",
    title: "전환 검증 HTML",
    description: "",
    width: 1920,
    height: 1080,
    html: document.html,
    document,
  },
});
const publication = await api<HtmlGraphicPublication>(
  `/catalog/html/${id}/publications`,
  "POST",
  { expectedRevision: 1, programId: null },
);
await api("/cuesheets", "POST", {
  id,
  title: "전환 검증 큐시트",
  airDate: null,
});
const usage = {
  ...htmlTransitionFixture().block.usage,
  workspaceId: fixture.workspace,
  cuesheetId: id,
  htmlInputs: {},
  htmlStep: "first",
  ref: { id: publication.id, revision: publication.revision },
};
await api(`/cuesheets/${id}`, "PUT", {
  expectedRevision: 1,
  title: "전환 검증 큐시트",
  airDate: null,
  items: [
    usage,
    {
      ...usage,
      id: "child-html",
      parentId: usage.id,
      title: "두 번째 트랙 HTML",
    },
  ],
});
let project = (
  await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
    id,
    title: "송출 흐름 검증 · 예시 화면",
    outlet: "1TV",
    cuesheet: { id, expectedRevision: 2 },
    layout: {},
  })
).project;
for (const item of project.sequences[0]?.blocks ?? []) {
  project = (
    await api<{ project: PlayoutProject }>(
      `/playout-projects/${project.id}/commands`,
      "POST",
      {
        expectedRevision: project.revision,
        edit: {
          kind: "block.transitions",
          sequenceId: project.sequences[0]?.id,
          blockId: item.id,
          transitions: {
            in: { kind: "fade", durationMs: 300 },
            out: { kind: "fade", durationMs: 300 },
          },
        },
      },
    )
  ).project;
}

const sequence = project.sequences[0];
const block = sequence?.blocks[0];
assert(sequence && block);
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
});
await context.routeWebSocket("**", (socket) => socket.close());
// Keep the existing Auth-allowed Studio origin; forward real API requests to our isolated process.
await context.route("**/api/v2/**", async (route) => {
  try {
    const incoming = new URL(route.request().url());
    const response = await route.fetch({
      url: `http://127.0.0.1:4183${incoming.pathname}${incoming.search}`,
    });
    await route.fulfill({ response });
  } catch {
    try {
      await route.abort();
    } catch {}
  }
});
const page = await context.newPage();
const errors: string[] = [];
context.on("page", (page) =>
  page.on("pageerror", (error) => errors.push(error.message)),
);
page.on("pageerror", (error) => errors.push(error.message));
page.setDefaultTimeout(20000);
const checks: string[] = [];
const state = async () => {
  const sessions = await api<{ sessions: PlayoutExecutionSession[] }>(
    `/playout-projects/${project.id}/sessions`,
  );
  const session = sessions.sessions.find(
    (item) => item.identity.kind === "rehearsal",
  );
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
    `http://127.0.0.1:5278/playout/${project.id}/?workspace=${fixture.workspace}`,
  );
  await page.getByRole("button", { name: "조작하기", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  const outputPromise = context.waitForEvent("page");
  await page.getByRole("button", { name: "출력창 메뉴", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "출력 창 열기", exact: true })
    .click();
  const output = await outputPromise;
  await expect.poll(async () => (await state()).renderer?.restored).toBe(true);
  await page.bringToFront();
  const take = async () => {
    await page
      .getByRole("spinbutton", { name: "미리보기 위치", exact: true })
      .fill(String(block.startGu));
    await page
      .getByRole("spinbutton", { name: "미리보기 위치", exact: true })
      .press("Enter");
    const before = (await state()).progress;
    await page.locator(".playout-playhead-handle").focus();
    await page.keyboard.press("Space");
    await expect
      .poll(async () => (await state()).progress)
      .toBeGreaterThan(before);
  };
  await take();
  await view("판서");
  const panel = page.locator('[data-panel-body="whiteboard"]');
  const boardA = randomUUID(),
    boardB = randomUUID();
  for (const [id, name] of [
    [boardA, "에디터 실시간 판서"],
    [boardB, "다른 준비 보드"],
  ])
    await api(`/whiteboards/${id}`, "PUT", {
      expectedRevision: 0,
      content: { name, width: 1920, height: 1080, strokes: [] },
    });
  await panel
    .getByRole("button", { name: "목록 새로고침", exact: true })
    .click();
  await panel.getByLabel("송출할 판서 보드").selectOption(boardA);
  const preview = panel.getByRole("img", { name: "판서 PVW · 읽기 전용" });
  await expect(preview).toHaveAttribute("data-strokes", "0");
  await expect(
    panel.getByRole("button", { name: "새 보드", exact: true }),
  ).toHaveCount(0);
  await expect(panel.getByLabel("판서 입력 캔버스")).toHaveCount(0);
  await expect(panel.getByLabel("판서 보드 이름")).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "펜", exact: true }),
  ).toHaveCount(0);
  checks.push(
    "playout panel contains only board selection, read-only PVW and output controls",
  );
  const editorPromise = context.waitForEvent("page");
  await panel.getByRole("link", { name: "에디터 열기", exact: true }).click();
  const editor = await editorPromise;
  const drawing = editor.getByLabel("판서 입력 캔버스");
  await expect(drawing).toBeVisible();
  await expect(
    editor.getByRole("status", { name: "에디터 실시간 연결" }),
  ).toContainText("연결됨");
  const draw = async (target = editor, canvas = drawing, held = false) => {
    await target.bringToFront();
    const box = await canvas.boundingBox();
    assert(box && box.width > 100 && box.height > 100);
    await target.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.65);
    await target.mouse.down();
    await target.mouse.move(
      box.x + box.width * 0.7,
      box.y + box.height * 0.65,
      { steps: 20 },
    );
    if (!held) await target.mouse.up();
  };
  await draw();
  await expect(preview).toHaveAttribute("data-strokes", "1");
  assert(!(await state()).observed.snapshot.whiteboard);
  checks.push("separate editor changes stream into PVW before any PGM command");
  await page.bringToFront();
  await panel.getByRole("button", { name: "PVW → PGM", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await state()).observed.snapshot.whiteboard?.content.strokes.length,
    )
    .toBe(1);
  const originalFrame = await output
    .locator(`[data-output-layer="${block.id}"][style*="opacity: 1"] iframe`)
    .elementHandle();
  assert(originalFrame);
  await draw(editor, drawing, true);
  await expect
    .poll(
      async () =>
        (await state()).observed.snapshot.whiteboard?.content.strokes.length,
      { timeout: 10000 },
    )
    .toBe(2);
  await editor.mouse.up();
  await expect(preview).toHaveAttribute("data-strokes", "2");
  assert(await originalFrame.evaluate((n) => n.isConnected));
  checks.push(
    "explicit PVW to PGM links live editor strokes without restarting existing graphics",
  );
  await editor.waitForTimeout(600);
  await expect
    .poll(
      async () =>
        JSON.stringify(
          (await state()).observed.snapshot.whiteboard?.content.strokes,
        ) ===
        JSON.stringify(
          (
            await api<{ content: { strokes: unknown[] } }>(
              `/whiteboards/${boardA}/live`,
            )
          ).content.strokes,
        ),
    )
    .toBe(true);
  const before = (await state()).observed.snapshot.whiteboard?.revision;
  await draw(page, preview);
  await page.waitForTimeout(800);
  assert.equal((await state()).observed.snapshot.whiteboard?.revision, before);
  await expect(preview).toHaveAttribute("data-strokes", "2");
  checks.push("pointer actions on playout PVW cannot edit the board or output");
  await editor
    .getByRole("button", { name: "판서 실행 취소", exact: true })
    .click();
  await expect(preview).toHaveAttribute("data-strokes", "1");
  await expect
    .poll(
      async () =>
        (await state()).observed.snapshot.whiteboard?.content.strokes.length,
    )
    .toBe(1);
  await editor
    .getByRole("button", { name: "판서 다시 실행", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await state()).observed.snapshot.whiteboard?.content.strokes.length,
    )
    .toBe(2);
  await editor
    .getByRole("button", { name: "판서 전체 지우기", exact: true })
    .click();
  await editor
    .getByRole("button", { name: "모두 지우기", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await state()).observed.snapshot.whiteboard?.content.strokes.length,
    )
    .toBe(0);
  await editor
    .getByRole("button", { name: "판서 실행 취소", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await state()).observed.snapshot.whiteboard?.content.strokes.length,
    )
    .toBe(2);
  checks.push("editor undo/redo/clear propagate to linked PVW and PGM");
  await page.bringToFront();
  await panel.getByLabel("송출할 판서 보드").selectOption(boardB);
  await expect(preview).toHaveAttribute("data-strokes", "0");
  assert.equal((await state()).observed.snapshot.whiteboard?.boardId, boardA);
  await panel.getByLabel("송출할 판서 보드").selectOption(boardA);
  await expect(preview).toHaveAttribute("data-strokes", "2");
  await panel.getByRole("button", { name: "PVW → PGM", exact: true }).click();
  await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
  await view("송출");
  await take();
  assert.equal((await state()).observed.snapshot.whiteboard?.boardId, boardA);
  await view("판서");
  await expect(preview).toHaveAttribute("data-strokes", "2");
  checks.push(
    "board selection affects only PVW; panel/timeline operations preserve current PGM",
  );
  await editor.getByRole("button", { name: "저장", exact: true }).click();
  await expect(
    editor.getByRole("button", { name: "저장", exact: true }),
  ).toBeDisabled();
  const saved = await api<{
    revision: number;
    content: { strokes: unknown[] };
  }>(`/whiteboards/${boardA}`);
  assert.equal(saved.revision, 2);
  assert.equal(saved.content.strokes.length, 2);
  await editor.reload();
  await expect(
    editor.getByRole("status", { name: "에디터 실시간 연결" }),
  ).toContainText("연결됨");
  await expect(drawing).toHaveAttribute("data-strokes", "2");
  await output.reload();
  await expect.poll(async () => (await state()).renderer?.restored).toBe(true);
  await expect(output.locator('[data-whiteboard-output="true"]')).toHaveCount(
    1,
  );
  assert.equal(
    (await state()).observed.snapshot.whiteboard?.content.strokes.length,
    2,
  );
  checks.push(
    "document save remains independent and renderer reconnect restores confirmed board",
  );
  await page.bringToFront();
  await panel.getByRole("button", { name: "판서 끄기", exact: true }).click();
  await expect
    .poll(async () => !!(await state()).observed.snapshot.whiteboard)
    .toBe(false);
  assert((await state()).observed.snapshot.layers.length > 0);
  await draw();
  await expect(preview).toHaveAttribute("data-strokes", "3");
  assert(!(await state()).observed.snapshot.whiteboard);
  checks.push(
    "OFF removes only whiteboard; further editor changes stay in PVW",
  );
  await page.bringToFront();
  await panel.getByRole("button", { name: "PVW → PGM", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await state()).observed.snapshot.whiteboard?.content.strokes.length,
    )
    .toBe(3);
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: `${out}/readonly-playout-${width}.png` });
  }
  await editor.screenshot({ path: `${out}/floating-editor.png` });
  await output.screenshot({ path: `${out}/renderer.png` });
  await editor.close();
  await expect(
    panel.getByRole("status", { name: "판서 미리보기 상태" }),
  ).toContainText("마지막 확인 화면", { timeout: 16000 });
  assert.equal(
    (await state()).observed.snapshot.whiteboard?.content.strokes.length,
    3,
  );
  checks.push(
    "editor disconnect retains the last confirmed draft and PGM without reverting to saved content",
  );
  await page.getByRole("button", { name: "송출중단", exact: true }).click();
  await expect
    .poll(async () => {
      const s = await state();
      return (
        s.observed.snapshot.layers.length === 0 &&
        !s.observed.snapshot.whiteboard
      );
    })
    .toBe(true);
  await page.getByRole("button", { name: "조작 중", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "조작권 내려놓기", exact: true })
    .click();
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify({ projectId: project.id, checks, errors }, null, 2),
  );
  console.log(JSON.stringify({ checks: checks.length, errors: errors.length }));
} catch (e) {
  await page.screenshot({ path: `${out}/failure.png` });
  throw e;
} finally {
  await context.unrouteAll({ behavior: "ignoreErrors" });
  await browser.close();
}
