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
const out = ".local/v2/workspace-w2";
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
  const response = await fetch(`http://127.0.0.1:4280${base}${path}`, {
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
const id = `html-control-${randomUUID().slice(0, 8)}`;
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
const firstInput = async () => {
  const input = (await state()).observed.snapshot.layers.find(
    (layer) => layer.blockId === block.id,
  )?.input;
  assert(input && "kind" in input && input.kind === "html");
  return input;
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
    await view("송출");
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
    await view("HTML 제어");
  };
  await take();
  await view("HTML 제어");
  const panel = page.locator(
    `[data-panel-body="html"] [data-html-card="${block.id}"]`,
  );
  await panel
    .getByLabel("HTML 조작 대상", { exact: true })
    .selectOption("program");
  const pinned = (await state()).observed.snapshot.layers.find(
    (layer) => layer.blockId === block.id,
  )?.executionId;
  assert(pinned);
  const outputFrame = output.locator(
    `[data-output-layer="${block.id}"][style*="opacity: 1"] iframe`,
  );
  await outputFrame.waitFor();
  const frameHandle = await outputFrame.elementHandle();
  assert(frameHandle);
  for (let n = 0; n < 4; n++)
    await panel.getByRole("button", { name: "점수 +1", exact: true }).click();
  await expect.poll(async () => (await firstInput()).data.score).toBe(4);
  await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
  const connected = await frameHandle.evaluate((node) => node.isConnected);
  if (!connected)
    await writeFile(
      `${out}/frame-replacement.json`,
      JSON.stringify(
        await output.locator("[data-output-layer]").evaluateAll((nodes) =>
          nodes.map((node) => ({
            id: node.getAttribute("data-output-layer"),
            style: node.getAttribute("style"),
            frames: node.querySelectorAll("iframe").length,
          })),
        ),
        null,
        2,
      ),
    );
  assert(connected);
  checks.push(
    "four rapid increments are applied exactly in order; HTML frame retained",
  );
  const original = (
    await api<{ project: PlayoutProject }>(`/playout-projects/${project.id}`)
  ).project;
  assert.deepEqual(
    original.sequences[0]?.blocks[0]?.usage,
    project.sequences[0]?.blocks[0]?.usage,
  );
  checks.push(
    "runtime values never overwrite project inputs or publication defaults",
  );
  await panel
    .getByRole("button", { name: "두 번째 장면", exact: true })
    .click();
  await expect.poll(async () => (await firstInput()).step).toBe("second");
  await view("변경 검토");
  await view("HTML 제어");
  await expect(panel.getByLabel("HTML 조작 대상", { exact: true })).toHaveValue(
    "program",
  );
  assert(await frameHandle.evaluate((node) => node.isConnected));
  checks.push(
    "view changes preserve pinned target and running frame; explicit scene command preserves values",
  );
  const lostKeys: string[] = [];
  let loseOnce = true;
  await page.route("**/sessions/*/commands", async (route) => {
    const request = route.request();
    const body = request.postDataJSON();
    if (body?.command?.kind !== "html-control") return route.continue();
    lostKeys.push(request.headers()["idempotency-key"] ?? "");
    if (loseOnce) {
      loseOnce = false;
      const response = await route.fetch();
      assert.equal(response.status(), 202);
      await route.abort("failed");
    } else await route.continue();
  });
  await panel.getByRole("button", { name: "점수 +1", exact: true }).click();
  await expect(
    panel.getByRole("button", { name: "같은 요청 결과 확인" }),
  ).toBeVisible();
  await panel.getByRole("button", { name: "같은 요청 결과 확인" }).click();
  await expect.poll(async () => (await firstInput()).data.score).toBe(5);
  await expect(
    panel.getByRole("button", { name: "같은 요청 결과 확인" }),
  ).toHaveCount(0);
  assert(lostKeys.length >= 2 && lostKeys.every((key) => key === lostKeys[0]));
  await page.unroute("**/sessions/*/commands");
  checks.push(
    "lost committed response retries the identical request key with exactly one increment",
  );
  await panel.getByRole("button", { name: /타이머 진행/ }).click();
  await expect.poll(async () => (await firstInput()).data.running).toBe(true);
  const clock = outputFrame.contentFrame().locator(".clock");
  await expect(clock).not.toHaveText("01:00", { timeout: 7000 });
  const started = (await firstInput()).data.startedAtMs;
  await panel.getByRole("button", { name: "점수 +1", exact: true }).click();
  await expect.poll(async () => (await firstInput()).data.score).toBe(6);
  assert.equal((await firstInput()).data.startedAtMs, started);
  await output.addInitScript(() => {
    const now = Date.now;
    Date.now = () => now() + 3600000;
  });
  await output.reload();
  await expect.poll(async () => (await state()).renderer?.restored).toBe(true);
  await expect(
    output.locator("iframe").first().contentFrame().locator(".clock"),
  ).not.toHaveText("01:00");
  await expect(
    output.locator("iframe").first().contentFrame().locator(".clock"),
  ).not.toHaveText("00:00");
  assert.equal((await firstInput()).data.startedAtMs, started);
  const seconds = (value: string) => {
    const [minutes, remainder] = value.split(":").map(Number);
    return (minutes ?? 0) * 60 + (remainder ?? 0);
  };
  await expect
    .poll(async () => {
      const independent = await output
        .locator("iframe")
        .first()
        .contentFrame()
        .locator(".clock")
        .innerText();
      const monitor = await page
        .locator(".playout-monitor.pgm iframe")
        .first()
        .contentFrame()
        .locator(".clock")
        .innerText();
      return Math.abs(seconds(independent) - seconds(monitor));
    })
    .toBeLessThanOrEqual(1);

  checks.push(
    "timer survives unrelated updates and renderer reload with one-hour wall clock skew",
  );
  await panel.getByRole("button", { name: /타이머 진행/ }).click();
  await expect.poll(async () => (await firstInput()).data.running).toBe(false);
  assert(Number((await firstInput()).data.elapsedMs) > 1000);
  await panel.getByRole("button", { name: "시간 초기화", exact: true }).click();
  await expect.poll(async () => (await firstInput()).data.elapsedMs).toBe(0);
  checks.push(
    "server pause/reset retain and clear accumulated time atomically",
  );
  await view("송출");
  await page
    .getByRole("button", {
      name: `타임라인 ${sequence.blocks[1]?.usage.title}`,
      exact: true,
    })
    .click();
  await view("HTML 제어");
  await expect(panel.getByLabel("HTML 조작 대상", { exact: true })).toHaveValue(
    "program",
  );
  checks.push(
    "selecting a different timeline block never changes the pinned output",
  );
  await panel.getByText("고급 입력", { exact: true }).click();
  const scalar = panel.getByLabel("출력 입력 점수", { exact: true });
  await scalar.fill("9");
  await scalar.press("Enter");
  await expect.poll(async () => (await firstInput()).data.score).toBe(9);
  await panel.getByText("고급 입력", { exact: true }).click();
  await panel.locator(".html-execution-body").evaluate((element) => {
    element.scrollTop = 0;
  });
  checks.push(
    "schema-based advanced inputs use explicit commit without changing the project",
  );
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: `${out}/html-control-${width}.png` });
  }
  await page.getByRole("button", { name: "송출중단", exact: true }).click();
  await expect
    .poll(async () => (await state()).observed.snapshot.layers.length)
    .toBe(0);
  await expect(panel.locator('p[role="status"]')).toContainText(
    "대상을 다시 선택",
  );
  await take();
  const nextId = (await state()).observed.snapshot.layers[0]?.executionId;
  assert.notEqual(nextId, pinned);
  const current = await state();
  const stale = await fetch(
    `http://127.0.0.1:4280${base}/playout-projects/${project.id}/sessions/${current.identity.sessionId}/commands`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify({
        controllerId: current.lease.holder?.controllerId,
        epoch: current.lease.epoch,
        expectedProgress: current.progress,
        expectedObservedHash: current.observed.hash,
        expiresAtMs: Date.now() + 10000,
        command: {
          kind: "html-control",
          blockId: block.id,
          executionId: pinned,
          operation: { kind: "control", controlId: "score-up" },
        },
      }),
    },
  );
  assert.equal(stale.status, 409);

  await expect(panel.locator('p[role="status"]')).toContainText(
    "대상을 다시 선택",
  );
  await panel
    .getByLabel("HTML 조작 대상", { exact: true })
    .selectOption("preview");
  await panel
    .getByLabel("HTML 조작 대상", { exact: true })
    .selectOption("program");
  await expect(
    panel.getByRole("button", { name: "점수 +1", exact: true }),
  ).toBeEnabled();
  checks.push(
    "CUT and re-TAKE invalidate old activation; explicit reselection required",
  );
  const successor = await context.newPage();
  await successor.goto(
    `http://127.0.0.1:5278/playout/${project.id}/?workspace=${fixture.workspace}`,
  );
  await expect(
    successor.getByRole("button", { name: "이 창에서 조작", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "조작 중", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "조작권 내려놓기", exact: true })
    .click();
  await successor
    .getByRole("button", { name: "조작하기", exact: true })
    .click();
  await expect(
    successor.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  await expect(panel.locator('p[role="status"]')).toContainText(
    "대상을 다시 선택",
  );
  checks.push(
    "handoff to another controller invalidates the old panel epoch without retargeting",
  );
  await successor
    .getByRole("button", { name: "송출중단", exact: true })
    .click();
  await expect
    .poll(async () => (await state()).observed.snapshot.layers.length)
    .toBe(0);
  await successor.getByRole("button", { name: "조작 중", exact: true }).click();
  await successor
    .getByRole("menuitem", { name: "조작권 내려놓기", exact: true })
    .click();
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify({ projectId: project.id, checks, errors }, null, 2),
  );
  console.log(JSON.stringify({ checks: checks.length, errors: errors.length }));
} catch (error) {
  await page.screenshot({ path: `${out}/failure.png` }).catch(() => {});
  throw error;
} finally {
  await browser.close();
}
