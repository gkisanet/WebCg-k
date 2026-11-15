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
import { htmlTransitionFixture } from "./fixtures/html-transitions";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/playout-position-ui";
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
const id = `position-${randomUUID().slice(0, 8)}`;
const document = htmlTransitionFixture().publication.document;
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
    title: "플레이헤드 Space 송출 검증",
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
const block = project.sequences[0]?.blocks[0];
assert(block);
assert.deepEqual(block.transitions, {
  in: { kind: "fade", durationMs: 300 },
  out: { kind: "fade", durationMs: 300 },
});

const sequence = project.sequences[0];
const child = sequence?.blocks.find((item) => item.parentBlockId);
assert(sequence && child);
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
});
await context.addInitScript(`globalThis.__name = value => value;
window.__positionEvents=[];
window.addEventListener('message', event=> { if(event.data?.fixture==='html-transition') window.__positionEvents.push(event.data); });`);
const page = await context.newPage();
page.setDefaultTimeout(20000);
const errors: string[] = [];
const commands: { key: string; kind: string }[] = [];
context.on("page", (p) =>
  p.on("pageerror", (error) => errors.push(error.message)),
);
page.on("pageerror", (error) => errors.push(error.message));
context.on("request", (request) => {
  if (
    /\/sessions\/[^/]+\/commands$/.test(new URL(request.url()).pathname) &&
    request.method() === "POST"
  )
    commands.push({
      key: request.headers()["idempotency-key"] ?? "",
      kind: request.postDataJSON().command.kind,
    });
});
const checks: string[] = [];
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
  await expect(
    page.getByRole("button", { name: "송출 후보 준비", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("송출 후보 없음", { exact: true })).toHaveCount(
    0,
  );
  await page
    .getByRole("button", { name: "리허설 연결 설정", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "리허설 연결과 조작권",
    exact: true,
  });
  await dialog
    .getByRole("button", { name: "리허설 시작", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "조작권 갱신", exact: true }),
  ).toBeVisible();
  const outputPromise = context.waitForEvent("page");
  await dialog
    .getByRole("button", { name: "출력 창 열기", exact: true })
    .click();
  const output = await outputPromise;
  const sessions = await api<{ sessions: PlayoutExecutionSession[] }>(
    `/playout-projects/${project.id}/sessions`,
  );
  const sessionId = sessions.sessions[0]?.identity.sessionId;
  assert(sessionId);
  const sessionPath = `/playout-projects/${project.id}/sessions/${sessionId}`;
  const state = async () =>
    (await api<{ session: PlayoutExecutionSession }>(sessionPath)).session;
  await expect
    .poll(async () => (await state()).renderer?.restored, { timeout: 20000 })
    .toBe(true);
  await dialog.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  const timelineRoot = page.locator(".playout-timeline");
  const seek = async (gu: number) => {
    const field = page.getByRole("spinbutton", { name: "미리보기 위치" });
    await field.fill(String(gu));
    await field.press("Enter");
    await timelineRoot.focus();
  };
  const applied = async (previous: number) => {
    await expect
      .poll(async () => (await state()).progress, { timeout: 15000 })
      .toBeGreaterThan(previous);
    await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
    return state();
  };
  const events = () =>
    output.evaluate(
      () =>
        (
          window as unknown as {
            __positionEvents: { operation: string; step: string }[];
          }
        ).__positionEvents,
    );
  await seek(child.startGu);
  const idle = (await state()).progress;
  await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
  await timelineRoot.focus();
  await page.keyboard.press("Space");
  const first = await applied(idle);
  assert.equal(first.observed.snapshot.layers.length, 2);
  const pgm = page.locator(".playout-monitor.pgm [data-observed-hash]");
  await expect(pgm).toHaveAttribute("data-observed-hash", first.observed.hash, {
    timeout: 20000,
  });
  await expect(pgm).toHaveAttribute("data-layer-count", "2");
  assert(
    first.observed.snapshot.layers.every(
      (layer) => "step" in layer.input && layer.input.step === "first",
    ),
  );
  await expect(page.getByRole("button", { name: /NEXT$/ })).toHaveCount(0);
  const initialEvents = await events();
  const beforeRepeat = commands.length;
  await page.keyboard.down("Space");
  await page.keyboard.down("Space");
  await page.keyboard.down("Space");
  await page.keyboard.up("Space");
  const repeat = await applied(first.progress);
  assert.equal(commands.length, beforeRepeat + 1);
  assert.deepEqual(repeat.observed.snapshot, first.observed.snapshot);
  assert.deepEqual(await events(), initialEvents);
  checks.push(
    "Space outputs both tracks; held/repeated Space never restarts HTML or dispatches duplicate key-repeat commands",
  );
  const beforeInput = commands.length;
  const scroll = page.locator(".playout-timeline-scroll");
  const bounds = await scroll.boundingBox();
  assert(bounds);
  await timelineRoot.focus();
  await page.mouse.move(bounds.x + 400, bounds.y + 40);
  await page.mouse.down({ button: "middle" });
  await page.keyboard.press("Space");
  await page.keyboard.press("Space");
  await page.mouse.up({ button: "middle" });
  assert.equal(commands.length, beforeInput, "panning must not send output");
  await page.getByRole("spinbutton", { name: "미리보기 위치" }).focus();
  await page.keyboard.press("Space");
  await page
    .getByRole("button", { name: "리허설 연결 설정", exact: true })
    .click();
  await page.keyboard.press("Space");
  assert.equal(commands.length, beforeInput);
  await dialog.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  // Freeze the pressed position even if the user moves the playhead during preparation.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const intercepted = new Promise<void>((resolve) => {
    entered = resolve;
  });
  await page.route(
    `**/sessions/${sessionId}/output-preparations`,
    async (route) => {
      entered();
      await gate;
      await route.continue();
    },
    { times: 1 },
  );
  await seek(child.startGu + 2);
  await page.keyboard.press("Space");
  await intercepted;
  await seek(100);
  release();
  const stepped = await applied(repeat.progress);
  assert(
    stepped.observed.snapshot.layers.every(
      (layer) => "step" in layer.input && layer.input.step === "second",
    ),
  );
  assert(
    (await events()).some(
      (event) => event.operation === "goto" && event.step === "second",
    ),
  );
  checks.push(
    "Inputs/dialogs never emit Space; in-flight output keeps the position captured at key press and moves HTML with goto",
  );
  await page.keyboard.press("Space");
  const blank = await applied(stepped.progress);
  assert.equal(blank.observed.snapshot.layers.length, 0);
  await expect(output.locator("[data-output-layer]")).toHaveCount(0);
  checks.push(
    "Blank playhead sends position OUT and removes both faded layers without CUT",
  );
  for (const target of sequence.blocks) {
    await page
      .getByRole("button", {
        name: `${target.usage.title} OUT 전환`,
        exact: true,
      })
      .click();
    await expect(
      page.getByRole("button", {
        name: `${target.usage.title} OUT 전환`,
        exact: true,
      }),
    ).toHaveAttribute("data-transition", "cut");
    await page
      .getByRole("button", {
        name: `${target.usage.title} OUT 전환`,
        exact: true,
      })
      .click();
    await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
  }
  await seek(child.startGu);
  await page.locator(".playout-playhead-handle").focus();
  await page.keyboard.press("Space");
  const second = await applied(blank.progress);
  const beforeRecovery = await events();
  await page.route(
    `**/sessions/${sessionId}/commands`,
    async (route) => {
      await route.fetch();
      await route.abort("failed");
    },
    { times: 1 },
  );
  await timelineRoot.focus();
  await page.keyboard.press("Space");
  const recovery = page.getByRole("button", { name: "결과 확인", exact: true });
  await expect(recovery).toBeVisible();
  await recovery.click();
  const recovered = await applied(second.progress);
  assert.deepEqual(await events(), beforeRecovery);
  assert.equal(commands.at(-1)?.key, commands.at(-2)?.key);
  await seek(100);
  await page.keyboard.press("Space");
  const finalBlank = await applied(recovered.progress);
  await expect(pgm).toHaveAttribute(
    "data-observed-hash",
    finalBlank.observed.hash,
    { timeout: 20000 },
  );
  await expect(pgm).toHaveAttribute("data-layer-count", "0");
  await expect(
    page.getByText("현재 출력 없음 · 투명", { exact: true }),
  ).toBeVisible();
  await expect
    .poll(
      async () =>
        (await events()).filter((event) => event.operation === "out").length,
    )
    .toBe(2);
  assert(commands.every((command) => command.kind === "position"));
  checks.push(
    "Response-loss recovery reuses command key without replay; blank position executes each HTML's own OUT hook",
  );
  await page.screenshot({ path: `${out}/workspace.png` });
  await output.close();
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      { projectId: project.id, checks, commandCount: commands.length, errors },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({ checks, commandCount: commands.length, errors }),
  );
} catch (error) {
  await writeFile(
    `${out}/failure.json`,
    JSON.stringify({ checks, commands, errors }, null, 2),
  );
  await page.screenshot({ path: `${out}/failure.png` });
  throw error;
} finally {
  await browser.close();
}
