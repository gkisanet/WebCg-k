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
const out = ".local/v2/playout-step-dividers";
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
const id = `dividers-${randomUUID().slice(0, 8)}`;
const document = htmlTransitionFixture().publication.document;
document.steps.push({ id: "third", label: "셋째 단계" });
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
  items: [usage],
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
const block = project.sequences[0]?.blocks[0];
assert(block);
assert.deepEqual(block.transitions, {
  in: { kind: "fade", durationMs: 300 },
  out: { kind: "fade", durationMs: 300 },
});

const sequence = project.sequences[0];
assert(sequence && block);
project = (
  await api<{ project: PlayoutProject }>(
    `/playout-projects/${project.id}/commands`,
    "POST",
    {
      expectedRevision: project.revision,
      edit: {
        kind: "block.place",
        sequenceId: sequence.id,
        blockId: block.id,
        startGu: 0,
        widthGu: 10,
        trackId: block.trackId,
      },
    },
  )
).project;
const readProject = async () =>
  (await api<{ project: PlayoutProject }>(`/playout-projects/${project.id}`))
    .project;
const saved = async () => {
  const value = (await readProject()).sequences[0]?.blocks[0];
  assert(value);
  return value;
};
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
});
await context.addInitScript(`globalThis.__name = value => value;
window.__positionEvents=[];
window.addEventListener('message', event=> { if(event.data?.fixture==='html-transition') window.__positionEvents.push(event.data); });`);
const page = await context.newPage();
page.setDefaultTimeout(20000);
const errors: string[] = [],
  checks: string[] = [],
  writes: string[] = [];
context.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (r.method() === "POST" && r.url().endsWith("/commands"))
    writes.push(r.postDataJSON().edit?.kind ?? r.postDataJSON().command?.kind);
});
const check = (label: string) => {
  checks.push(label);
  console.log(label);
};
const shell = page.locator(`.playout-block-shell[data-block-id="${block.id}"]`);
const divider = (index: number) => shell.getByRole("slider").nth(index);
const timelineRoot = page.locator(".playout-timeline");
const boundaries = async (value: number[]) => {
  await expect
    .poll(async () => (await saved()).stepBoundariesGu)
    .toEqual(value);
  await expect(divider(0)).toBeEnabled();
};
const undo = async (redo = false) => {
  await timelineRoot.focus();
  await page.keyboard.press(redo ? "Control+Shift+z" : "Control+z");
};
const drag = async (
  index: number,
  delta: number,
  end: "save" | "escape" | "cancel" = "save",
) => {
  const rect = await divider(index).boundingBox();
  assert(rect);
  const frame = await shell.boundingBox();
  assert(frame);
  const width = (await saved()).widthGu;
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  await expect(timelineRoot).toHaveAttribute("data-editing", "true");
  await page.keyboard.down("Alt");
  await page.mouse.move(
    rect.x + rect.width / 2 + (delta * frame.width) / width,
    rect.y + rect.height / 2,
    { steps: 8 },
  );
  await page.keyboard.up("Alt");
  if (end === "escape") await page.keyboard.press("Escape");
  if (end === "cancel") await divider(index).dispatchEvent("pointercancel");
  await page.mouse.up();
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
  const url = `http://127.0.0.1:5278/playout/${project.id}/?workspace=${fixture.workspace}`;
  await page.goto(url);
  await expect(divider(1)).toHaveAttribute("aria-valuenow", "3");
  await drag(1, 4.3);
  await boundaries([2, 7]);
  await drag(0, 2.3);
  await boundaries([4, 7]);
  await undo();
  await boundaries([2, 7]);
  await undo(true);
  await boundaries([4, 7]);
  check(
    "fractional pointer drag snaps to GU even with Alt; server save and undo/redo preserve steps",
  );

  const beforeCancel = writes.length;
  await drag(1, -1.4, "escape");
  await drag(1, -1.4, "cancel");
  await boundaries([4, 7]);
  assert.equal(writes.length, beforeCancel);
  await drag(0, 20);
  await boundaries([6, 7]);
  await undo();
  await boundaries([4, 7]);
  await drag(1, -20);
  await boundaries([4, 5]);
  await undo();
  await boundaries([4, 7]);
  await divider(0).focus();
  await page.keyboard.press("ArrowLeft");
  await boundaries([3, 7]);
  await undo();
  await boundaries([4, 7]);
  check(
    "Escape and pointer cancellation do not save; adjacent dividers keep one GU; keyboard arrows work",
  );

  const resize = async (delta: number) => {
    const target = shell.getByRole("button", { name: /끝 폭 조절$/ });
    const rect = await target.boundingBox(),
      frame = await shell.boundingBox();
    assert(rect && frame);
    const width = (await saved()).widthGu;
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      rect.x + rect.width / 2 + (delta * frame.width) / width,
      rect.y + rect.height / 2,
      { steps: 8 },
    );
    await page.mouse.up();
  };
  await resize(2);
  await expect.poll(async () => (await saved()).widthGu).toBe(12);
  await boundaries([4, 7]);
  await resize(-10);
  await expect.poll(async () => (await saved()).widthGu).toBe(8);
  await boundaries([4, 7]);
  await undo();
  await expect.poll(async () => (await saved()).widthGu).toBe(12);
  await undo();
  await expect.poll(async () => (await saved()).widthGu).toBe(10);
  await shell.locator(".playout-block").focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await saved()).startGu).toBe(1);
  await boundaries([4, 7]);
  await undo();
  await expect.poll(async () => (await saved()).startGu).toBe(0);
  await page.reload();
  await expect(divider(0)).toHaveAttribute("aria-valuenow", "4");
  await expect(divider(1)).toHaveAttribute("aria-valuenow", "7");
  check(
    "extend keeps positions; shrink stops at final-step one GU; block move and mixed undo preserve dividers; reload persists",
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
  for (const [gu, step] of [
    [3, "first"],
    [4, "second"],
    [7, "third"],
  ] as const) {
    await seek(gu);
    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            (
              window as unknown as { __positionEvents: { step: string }[] }
            ).__positionEvents.at(-1)?.step,
        ),
      )
      .toBe(step);
    const progress = (await state()).progress;
    await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
    await timelineRoot.focus();
    await page.keyboard.press("Space");
    const current = await applied(progress);
    assert.equal(current.observed.snapshot.layers.length, 1);
    assert.equal(
      (
        current.observed.snapshot.layers[0]?.input as
          | { step?: string }
          | undefined
      )?.step,
      step,
    );
  }
  const beforeRepeat = await events(),
    stateBefore = await state();
  await timelineRoot.focus();
  await page.keyboard.press("Space");
  const repeated = await applied(stateBefore.progress);
  assert.deepEqual(repeated.observed.snapshot, stateBefore.observed.snapshot);
  assert.deepEqual(await events(), beforeRepeat);
  const beforeEditSpace = writes.length;
  const rect = await divider(0).boundingBox();
  assert(rect);
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.keyboard.press("Space");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(writes.length, beforeEditSpace);
  check(
    "PVW and actual PGM use new step boundaries; repeated Space does not restart HTML; divider editing blocks Space",
  );
  await seek(20);
  await timelineRoot.focus();
  await page.keyboard.press("Space");
  await expect
    .poll(async () => (await state()).observed.snapshot.layers.length)
    .toBe(0);
  await expect(
    page.locator(".playout-monitor.pgm [data-observed-hash]"),
  ).toHaveAttribute("data-layer-count", "0");
  await expect(
    page.getByText("현재 출력 없음 · 투명", { exact: true }),
  ).toBeVisible();
  await seek(4);
  await expect(
    page.locator(".playout-monitor.pvw [data-status]"),
  ).toHaveAttribute("data-status", "ready");
  await page.screenshot({ path: `${out}/workspace.png` });
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/result.json`,
    JSON.stringify({ projectId: project.id, checks, writes, errors }, null, 2),
  );
  console.log(
    JSON.stringify({ checks: checks.length, writes: writes.length, errors }),
  );
} catch (error) {
  await page.screenshot({ path: `${out}/failure.png` });
  throw error;
} finally {
  await browser.close();
}
