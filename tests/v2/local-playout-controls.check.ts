/** Actual Auth/API/renderer checks; writes only a new project in the disposable execution fixture. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import {
  type HtmlGraphicPublication,
  isHtmlPlayoutInput,
  type PlayoutExecutionSession,
  type PlayoutProject,
} from "@webcg/contracts";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/playout-controls-ui";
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
const id = `controls-${randomUUID().slice(0, 8)}`;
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
    title: "송출 조작 정리 검증",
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
await context.routeWebSocket("**", (socket) => socket.close());
const page = await context.newPage();
page.setDefaultTimeout(20000);
const errors: string[] = [];
const rendererMessages: string[] = [];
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
  output.on("console", (message) => {
    if (["error", "warning"].includes(message.type()))
      rendererMessages.push(message.text());
  });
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
  await seek(child.startGu + 2);
  const idle = (await state()).progress;
  await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
  await timelineRoot.focus();
  await page.keyboard.press("Space");
  const first = await applied(idle);
  assert.equal(first.observed.snapshot.layers.length, 2);
  await expect(page.locator(".playout-pgm-view")).toHaveAttribute(
    "data-live",
    "true",
    { timeout: 20000 },
  );
  const overlayCommands = commands.length;
  await page
    .getByRole("button", { name: "PGM 투명 격자", exact: true })
    .click();
  await page
    .getByRole("button", { name: "PGM 참고 안전영역", exact: true })
    .click();
  assert.equal(commands.length, overlayCommands);

  const pgm = page.locator(".playout-monitor.pgm [data-observed-hash]");
  await expect(pgm).toHaveAttribute("data-observed-hash", first.observed.hash, {
    timeout: 20000,
  });
  await expect(pgm).toHaveAttribute("data-layer-count", "2");
  assert(
    first.observed.snapshot.layers.every(
      (layer) => "step" in layer.input && layer.input.step === "second",
    ),
  );
  await expect(page.getByRole("button", { name: /NEXT$/ })).toHaveCount(0);
  const beforeDialogs = commands.length;
  const listButton = page.getByRole("button", {
    name: "출력 세부 조작",
    exact: true,
  });
  await expect(
    page.locator(".playout-center > .playout-active-graphics"),
  ).toHaveCount(0);
  await expect(page.locator(".playout-timeline-context")).toHaveCount(0);
  await listButton.click();
  await page.getByRole("menuitem", { name: /출력 그래픽 목록/ }).click();
  const list = page.getByRole("dialog", { name: "출력 그래픽", exact: true });
  await expect(list.getByRole("button", { name: /개별 OUT$/ })).toHaveCount(2);
  await list.getByRole("heading").click();
  await page.keyboard.press("Space");
  assert.equal(commands.length, beforeDialogs);
  await page.keyboard.press("Escape");
  await expect(listButton).toBeFocused();
  const cooperation = page.getByRole("button", {
    name: "공동 조작 설정",
    exact: true,
  });
  await cooperation.click();
  const follow = page.getByRole("dialog", { name: "공동 조작", exact: true });
  await expect(
    follow.getByLabel("메인 추종 방식", { exact: true }),
  ).toBeVisible();
  await follow.getByRole("heading").click();
  await page.keyboard.press("Space");
  assert.equal(commands.length, beforeDialogs);
  await page.keyboard.press("Escape");
  await expect(cooperation).toBeFocused();
  checks.push(
    "output list and collaboration are collapsed; Space inside dialogs never sends; Escape restores focus",
  );

  await page
    .locator(`.playout-block-shell[data-block-id="${child.id}"] .playout-block`)
    .click();
  await listButton.click();
  const update = page.getByRole("menuitem", {
    name: "출력 내용 갱신",
    exact: true,
  });
  await expect(update).toBeEnabled();
  await page.route(
    `**/sessions/${sessionId}/output-preparations`,
    async (route) => {
      await route.fetch();
      await route.abort("failed");
    },
    { times: 1 },
  );
  await update.click();
  const failedReview = page.getByRole("dialog", {
    name: "출력 내용 갱신",
    exact: true,
  });
  await expect(
    failedReview.getByText(
      "변경 내용을 확인하지 못했습니다. 닫은 뒤 다시 시도하세요.",
      { exact: true },
    ),
  ).toBeVisible();
  await failedReview
    .getByRole("button", { name: "결과 확인", exact: true })
    .click();
  await expect(
    failedReview.getByRole("button", { name: "결과 확인", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(listButton).toBeFocused();
  assert.equal(commands.length, beforeDialogs);
  checks.push(
    "lost comparison response can be recovered and dismissed without issuing output",
  );
  await listButton.click();
  await update.click();
  const review = page.getByRole("dialog", {
    name: "출력 내용 갱신",
    exact: true,
  });
  await expect(
    review.getByText("현재 출력과 저장된 입력·보정이 같습니다.", {
      exact: true,
    }),
  ).toBeVisible();
  assert.equal(commands.length, beforeDialogs);
  await page.keyboard.press("Escape");
  await expect(listButton).toBeFocused();
  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  await page
    .getByRole("navigation", { name: "설정 분류" })
    .getByRole("button", { name: "패널·모니터", exact: true })
    .click();
  await page
    .getByRole("button", { name: "선택 그래픽 열기", exact: true })
    .click();
  await page.keyboard.press("Escape");
  const boundary = page.locator(".playout-step-property output").first();
  const originalBoundary = Number((await boundary.innerText()).split(" ")[0]);
  await page
    .getByRole("button", { name: "1번 분할선 앞으로 한 칸", exact: true })
    .click();
  await expect(boundary).toHaveText(`${originalBoundary - 1}`);
  await page
    .getByRole("button", { name: "1번 분할선 뒤로 한 칸", exact: true })
    .click();
  await expect(boundary).toHaveText(`${originalBoundary}`);
  assert.equal(commands.length, beforeDialogs);
  await page.getByRole("tab", { name: "방송 순서", exact: true }).click();
  await page.getByRole("tab", { name: "선택 그래픽", exact: true }).click();
  await page
    .getByLabel("프로젝트 입력 제목", { exact: true })
    .fill("갱신한 방송 문구");
  await page
    .getByRole("button", { name: "프로젝트에 입력 적용", exact: true })
    .click();
  await expect.poll(async () => (await state()).pendingCommandId).toBeNull();
  await listButton.click();
  await expect(update).toBeEnabled();
  const beforeUpdate = await state();
  const initialEvents = await events();
  await update.click();
  await expect(
    review.getByText("갱신한 방송 문구", { exact: true }),
  ).toBeVisible();
  assert.equal(commands.length, beforeDialogs, "comparison never sends output");
  await review.getByRole("button", { name: "취소", exact: true }).click();
  await expect(review).not.toBeVisible();
  assert.equal(commands.length, beforeDialogs);
  await listButton.click();
  await update.click();
  await expect(
    review.getByText("갱신한 방송 문구", { exact: true }),
  ).toBeVisible();
  await review
    .getByRole("button", { name: "확인한 내용 반영", exact: true })
    .click();
  const updated = await applied(beforeUpdate.progress);
  await expect(review).not.toBeVisible();
  const updatedChild = updated.observed.snapshot.layers.find(
    (item) => item.blockId === child.id,
  );
  assert(updatedChild && isHtmlPlayoutInput(updatedChild.input));
  assert.equal(updatedChild.input.data.headline, "갱신한 방송 문구");
  assert.equal(updatedChild.input.step, "second");
  assert.deepEqual(
    updated.observed.snapshot.layers.find((item) => item.blockId === block.id),
    beforeUpdate.observed.snapshot.layers.find(
      (item) => item.blockId === block.id,
    ),
  );
  assert.equal(
    (await events()).filter((event) => event.operation === "show").length,
    initialEvents.filter((event) => event.operation === "show").length,
  );
  assert.equal(commands.at(-1)?.kind, "update");
  checks.push(
    "selected output compares saved changes without legacy prepare UI, requires explicit apply, preserves other layer and HTML step without replay",
  );

  await listButton.click();
  await page
    .getByRole("menuitem", { name: "선택 그래픽 OUT", exact: true })
    .click();
  const one = await applied(updated.progress);
  assert.deepEqual(
    one.observed.snapshot.layers.map((item) => item.blockId),
    [block.id],
  );
  await listButton.click();
  await expect(list.getByRole("button", { name: /개별 OUT$/ })).toHaveCount(1);
  await list.getByRole("button", { name: /개별 OUT$/ }).click();
  const empty = await applied(one.progress);
  assert.equal(empty.observed.snapshot.layers.length, 0);
  await expect(page.locator(".playout-pgm-view")).toHaveAttribute(
    "data-live",
    "false",
    { timeout: 20000 },
  );
  await expect(
    list.getByText("출력 그래픽이 없습니다.", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "선택 그래픽 패널 숨기기", exact: true })
    .click();
  await page.screenshot({ path: `${out}/workspace.png` });
  await output.close();
  checks.push(
    "selected OUT and list OUT keep individual targets and remove layers normally; empty output stays understandable",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      { projectId: project.id, checks, commands, errors, rendererMessages },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ checks, commands, errors }));
} catch (error) {
  await writeFile(
    `${out}/failure.json`,
    JSON.stringify(
      { projectId: project.id, checks, commands, errors, rendererMessages },
      null,
      2,
    ),
  );
  await page.screenshot({ path: `${out}/failure.png` });
  throw error;
} finally {
  await browser.close();
}
