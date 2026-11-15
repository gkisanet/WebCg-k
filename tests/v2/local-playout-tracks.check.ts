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
const out = ".local/v2/playout-tracks-ui";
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
const id = `tracks-${randomUUID().slice(0, 8)}`;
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
const project = (
  await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
    id,
    title: "플레이헤드 Space 송출 검증",
    outlet: "1TV",
    cuesheet: { id, expectedRevision: 2 },
    layout: {},
  })
).project;
const block = project.sequences[0]?.blocks[0];
assert(block);
assert.deepEqual(block.transitions, {
  in: { kind: "fade", durationMs: 300 },
  out: { kind: "fade", durationMs: 300 },
});

const sequence = project.sequences[0];
const child = sequence?.blocks.find((item) => item.parentBlockId);
assert(sequence && child);

const readProject = async () =>
  (await api<{ project: PlayoutProject }>(`/playout-projects/${project.id}`))
    .project;
const parent = sequence.blocks.find((item) => !item.parentBlockId);
assert(parent);
await api(`/playout-projects/${project.id}/commands`, "POST", {
  expectedRevision: project.revision,
  edit: {
    kind: "block.transitions",
    sequenceId: sequence.id,
    blockId: parent.id,
    transitions: {
      in: { kind: "fade", durationMs: 300 },
      out: { kind: "builtin" },
    },
  },
});
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
});
await context.routeWebSocket("**", (socket) => socket.close());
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

  const track = (index: number) => page.locator(".playout-track").nth(index);
  const lock = (index: number) =>
    track(index).getByRole("button", {
      name: `트랙 ${index + 1} 잠금`,
      exact: true,
    });
  const hide = (index: number) =>
    track(index).getByRole("button", {
      name: `트랙 ${index + 1} 숨김`,
      exact: true,
    });
  const childShell = page.locator(
    `.playout-block-shell[data-block-id="${child.id}"]`,
  );
  const parentShell = page.locator(
    `.playout-block-shell[data-block-id="${parent.id}"]`,
  );
  const editRequests: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().endsWith(`/playout-projects/${project.id}/commands`)
    )
      editRequests.push(request.postDataJSON().edit.kind);
  });
  await page.getByRole("button", { name: "트랙 추가", exact: true }).click();
  await expect(track(2)).toBeVisible();
  await expect
    .poll(async () => (await readProject()).sequences[0]?.tracks.length)
    .toBe(3);
  const header = await track(0).locator(".playout-track-title").boundingBox(),
    icon = await lock(0).boundingBox();
  assert(
    header &&
      icon &&
      icon.x >= header.x &&
      icon.x + icon.width <= header.x + header.width,
  );
  await lock(1).click();
  await expect(lock(1)).toHaveAttribute("aria-pressed", "true");
  await expect(childShell.locator(".playout-resize-end")).toBeDisabled();
  await expect(childShell.getByRole("slider")).toBeDisabled();
  const editCount = editRequests.length;
  await childShell.locator(".playout-block").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Delete");
  await page.keyboard.press("Control+d");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.equal(editRequests.length, editCount);
  await parentShell.locator(".playout-block").click();
  await page.keyboard.press("ArrowRight");
  assert.equal(editRequests.length, editCount);
  console.log(`Completed group ${checks.length + 1}`);
  checks.push(
    "track controls stay in name gutter; added empty track persists; locked track blocks trim, step, keys, delete/copy and indirect parent move",
  );

  await seek(child.startGu);
  let previous = (await state()).progress;
  await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
  await timelineRoot.focus();
  await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
  await page.keyboard.press("Space");
  let current = await applied(previous);
  assert.equal(current.observed.snapshot.layers.length, 2);
  const beforeHide = commands.length,
    beforeOut = (await events()).filter(
      (event) => event.operation === "out",
    ).length;
  await hide(0).click();
  await expect(hide(0)).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.locator(".playout-monitor.pvw [data-status]"),
  ).toHaveAttribute("data-status", "ready");
  await expect(page.locator(".playout-monitor.pvw iframe")).toHaveCount(1);
  assert.equal(commands.length, beforeHide);
  assert.equal((await state()).observed.snapshot.layers.length, 2);
  previous = current.progress;
  await timelineRoot.focus();
  await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
  await page.keyboard.press("Space");
  current = await applied(previous);
  assert.equal(current.observed.snapshot.layers.length, 1);
  assert.equal(current.observed.snapshot.layers[0]?.blockId, child.id);
  assert.equal(current.observed.snapshot.layers[0]?.parentBlockId, null);
  await expect
    .poll(
      async () =>
        (await events()).filter((event) => event.operation === "out").length,
    )
    .toBe(beforeOut + 1);
  assert.equal(
    (await readProject()).sequences[0]?.blocks.find((b) => b.id === child.id)
      ?.parentBlockId,
    parent.id,
  );
  console.log(`Completed group ${checks.length + 1}`);
  checks.push(
    "hiding parent track immediately removes only its PVW layer; PGM waits for Space then runs configured HTML OUT; visible child remains with original authoring relation",
  );

  await hide(1).click();
  await expect(hide(1)).toHaveAttribute("aria-pressed", "true");
  assert.equal((await state()).observed.snapshot.layers.length, 1);
  previous = current.progress;
  await timelineRoot.focus();
  await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
  await page.keyboard.press("Space");
  current = await applied(previous);
  assert.equal(current.observed.snapshot.layers.length, 0);
  await hide(0).click();
  await expect(hide(0)).toHaveAttribute("aria-pressed", "false");
  assert.equal((await state()).observed.snapshot.layers.length, 0);
  previous = current.progress;
  await timelineRoot.focus();
  await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
  await page.keyboard.press("Space");
  current = await applied(previous);
  assert.deepEqual(
    current.observed.snapshot.layers.map((layer) => layer.blockId),
    [parent.id],
  );
  await lock(0).click();
  await expect(lock(0)).toHaveAttribute("aria-pressed", "true");
  previous = current.progress;
  await timelineRoot.focus();
  await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
  await page.keyboard.press("Space");
  assert.deepEqual(
    (await applied(previous)).observed.snapshot,
    current.observed.snapshot,
  );
  console.log(`Completed group ${checks.length + 1}`);
  checks.push(
    "hide works while locked; all-hidden Space fades remaining layer OUT; show needs Space; locking does not change or restart output",
  );

  await seek(20);
  await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
  await timelineRoot.focus();
  await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
  await page.keyboard.press("Space");
  await expect
    .poll(async () => (await state()).observed.snapshot.layers.length)
    .toBe(0);
  await expect(
    page.getByText("현재 출력 없음 · 투명", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(track(2)).toBeVisible();
  await expect(lock(0)).toHaveAttribute("aria-pressed", "true");
  await expect(lock(1)).toHaveAttribute("aria-pressed", "true");
  await expect(hide(1)).toHaveAttribute("aria-pressed", "true");
  await lock(1).click();
  await expect(lock(1)).toHaveAttribute("aria-pressed", "false");
  await expect(childShell.locator(".playout-resize-end")).toBeEnabled();
  await childShell.getByRole("slider").focus();
  await page.keyboard.press("ArrowLeft");
  await expect
    .poll(
      async () =>
        (await readProject()).sequences[0]?.blocks.find(
          (b) => b.id === child.id,
        )?.stepBoundariesGu,
    )
    .toEqual([1]);
  await lock(1).click();
  await expect(lock(1)).toHaveAttribute("aria-pressed", "true");
  await lock(1).click();
  await expect(lock(1)).toHaveAttribute("aria-pressed", "false");
  await timelineRoot.focus();
  await page.keyboard.press("Control+z");
  await expect
    .poll(
      async () =>
        (await readProject()).sequences[0]?.blocks.find(
          (b) => b.id === child.id,
        )?.stepBoundariesGu,
    )
    .toBeUndefined();
  console.log(`Completed group ${checks.length + 1}`);
  checks.push(
    "reload retains track states and added track; unlock restores editing; lock toggles preserve edit undo history",
  );
  await seek(child.startGu);
  await expect(
    page.locator(".playout-monitor.pvw [data-status]"),
  ).toHaveAttribute("data-status", "ready");
  await page.screenshot({ path: `${out}/workspace.png` });
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      { projectId: project.id, checks, editRequests, commands, errors },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      checks,
      edits: editRequests.length,
      commands: commands.length,
      errors,
    }),
  );
} catch (error) {
  await page.screenshot({ path: `${out}/failure.png` });
  await writeFile(
    `${out}/failure.json`,
    JSON.stringify(
      {
        projectId: project.id,
        checks,
        commands,
        errors,
        sendTitle: await page
          .locator(".playout-playhead-handle")
          .getAttribute("title"),
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await browser.close();
}
