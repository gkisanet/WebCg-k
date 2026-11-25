import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { createApi } from "../../../apps/api/src/app";
import { bootstrapWorkspace } from "../../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../../apps/api/src/db";
import { PlayoutSessionStore } from "../../../apps/api/src/playout-sessions";
import { adjacentTimelineStop } from "../../../apps/studio/src/features/playout/timeline-position";
import { newUsage } from "../../../apps/studio/src/services/usage";
import {
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
} from "../../../tests/v2/api/fixture-db";
import {
  authoringRect,
  emptyAuthoringDraft,
} from "../../../tests/v2/fixtures/authoring";
import { htmlTransitionFixture } from "../../../tests/v2/fixtures/html-transitions";

// Disposable database and synthetic auth; renderer receipts stay inside fixtures, without external output.
process.env.WEBCG_V2_WORKLOAD_DOMAIN = `workflow-audit-${randomUUID()}`;
const pool = createPool(fixtureDatabaseUrl());
const tokens = new Map<string, string>();
const app = createApi({
  pool,
  authenticate: async (token) => {
    const id = tokens.get(token);
    return id ? { id } : null;
  },
  htmlValidator: fixtureHtmlValidator,
});
test.beforeAll(async () => {
  await migrate(pool);
  await app.ready();
});
test.afterAll(async () => {
  await app.close();
  await pool.end();
});

async function setup(
  page: Page,
  role: "designer" | "other" = "designer",
  editable = true,
  withField = false,
) {
  const actor = randomUUID(),
    workspace = `workflow-audit-${randomUUID()}`;
  const token = `${Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: actor, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.synthetic`;
  tokens.set(token, actor);
  await bootstrapWorkspace(pool, {
    actorId: actor,
    workspaceId: workspace,
    jobRole: role,
    capabilities: [
      "draft.read",
      "draft.edit",
      "graphic.publish",
      "cuesheet.edit",
      "playout.edit",
      "asset.use",
    ],
  });
  const base = `/api/v2/workspaces/${workspace}`;
  const api = async (
    path: string,
    method: "GET" | "POST" | "PUT" = "GET",
    body?: unknown,
  ) => {
    const r = await app.inject({
      method,
      url: base + path,
      headers: {
        authorization: `Bearer ${token}`,
        "idempotency-key": randomUUID(),
      },
      ...(body ? { payload: body } : {}),
    });
    expect(r.statusCode, r.body).toBeLessThan(400);
    return r.json();
  };
  await api("/programs", "POST", { id: "weekend", title: "점검 프로그램" });
  const draft = emptyAuthoringDraft(workspace, "점검용 방송 그래픽");
  draft.scene.elements = [authoringRect()];
  if (withField) {
    draft.scene.fields = [
      {
        id: "headline",
        type: "string",
        label: "제목",
        required: false,
        default: "",
      },
    ];
    draft.form = [{ fieldId: "headline", help: "", semanticId: null }];
  }
  await api("/drafts", "POST", { draft });
  const publication = (
    await api(`/drafts/${draft.id}/publish`, "POST", { expectedRevision: 1 })
  ).publication;
  await api("/cuesheets", "POST", {
    id: "cue",
    title: "점검 큐시트",
    airDate: "2026-10-29",
    programId: "weekend",
  });
  const usage = newUsage("cue", workspace, publication, "item", "점검 그래픽");
  await api("/cuesheets/cue", "PUT", {
    expectedRevision: 1,
    title: "점검 큐시트",
    airDate: "2026-10-29",
    programId: "weekend",
    items: [usage],
  });
  if (!editable)
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=$3 WHERE workspace_id=$1 AND actor_id=$2",
      [workspace, actor, ["draft.read", "asset.use"]],
    );
  const user = {
    id: actor,
    aud: "authenticated",
    role: "authenticated",
    email: "audit@example.test",
    app_metadata: {},
    user_metadata: {},
    created_at: new Date().toISOString(),
  };
  await page.route("https://auth.example.test/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/logout")) return route.fulfill({ status: 204 });
    if (url.pathname.endsWith("/user")) return route.fulfill({ json: user });
    return route.fulfill({
      json: {
        access_token: token,
        refresh_token: "audit-refresh",
        token_type: "bearer",
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user,
      },
    });
  });
  const writes: Array<{
    path: string;
    body: unknown;
    key: string | undefined;
    status: number;
  }> = [];
  let loseNextCreate = false,
    failCueList = false;
  const reads: string[] = [];
  let missNextCreate = false;
  await page.route("**/api/v2/**", async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      method = request.method() as "GET" | "POST" | "PUT" | "DELETE";
    if (method === "GET") reads.push(url.pathname);
    if (
      missNextCreate &&
      method === "POST" &&
      url.pathname === `${base}/playout-projects`
    ) {
      missNextCreate = false;
      return route.abort("failed");
    }
    if (url.pathname.endsWith("/events")) return route.fulfill({ status: 204 });
    if (failCueList && url.pathname === `${base}/cuesheets` && method === "GET")
      return route.fulfill({
        status: 503,
        json: { error: { code: "temporary_unavailable" } },
      });
    const r = await app.inject({
      method,
      url: url.pathname + url.search,
      headers: request.headers(),
      ...(request.postData() ? { payload: request.postData() ?? "" } : {}),
    });
    if (method !== "GET")
      writes.push({
        path: url.pathname,
        body: request.postDataJSON(),
        key: request.headers()["idempotency-key"],
        status: r.statusCode,
      });
    if (
      loseNextCreate &&
      method === "POST" &&
      url.pathname === `${base}/playout-projects` &&
      r.statusCode === 201
    ) {
      loseNextCreate = false;
      return route.abort("failed");
    }
    const headers = Object.fromEntries(
      Object.entries(r.headers)
        .filter(
          ([key]) =>
            !["content-length", "transfer-encoding", "connection"].includes(
              key,
            ),
        )
        .map(([key, value]) => [key, String(value)]),
    );
    await route.fulfill({ status: r.statusCode, headers, body: r.body });
  });
  await page.goto("/login/");
  await page.getByLabel("이메일", { exact: true }).fill("audit@example.test");
  await page
    .getByLabel("비밀번호", { exact: true })
    .fill("disposable-audit-password");
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  const url = (path: string, query: Record<string, string> = {}) =>
    `${path}?${new URLSearchParams({ workspace, ...query })}`;
  const dialog = page.getByRole("dialog", {
    name: "큐시트에서 프로젝트 만들기",
  });
  const open = async () => {
    await page.goto(url("/playout/", { cue: "cue", create: "project" }));
    await expect(dialog).toBeVisible();
  };
  const create = () =>
    dialog
      .getByRole("button", { name: "프로젝트 만들기", exact: true })
      .click();
  return {
    workspace,
    base,
    api,
    url,
    dialog,
    open,
    create,
    writes,
    reads,
    missNext: () => {
      missNextCreate = true;
    },
    restoreCueList: () => {
      failCueList = false;
    },
    loseNext: () => {
      loseNextCreate = true;
    },
    failCueList: () => {
      failCueList = true;
    },
  };
}

test("product login → workspace → cuesheet → project → reload; no output starts", async ({
  page,
}) => {
  const f = await setup(page);
  await page.getByRole("link", { name: "작업공간 열기" }).click();
  await expect(page).toHaveURL(/dashboard/);
  await page.goto(f.url("/cuesheets/"));
  await page
    .getByRole("row")
    .filter({ hasText: "점검 큐시트" })
    .getByRole("link", { name: "프로젝트 만들기" })
    .click();
  await expect(
    f.dialog.getByLabel("프로젝트 원본 큐시트", { exact: true }),
  ).toHaveValue("cue");
  await expect(f.dialog).toContainText("r2을 고정합니다.");
  await f.create();
  await expect(page).toHaveURL(/\/playout\/[^/?]+\//);
  await expect(
    page.getByRole("button", { name: "조작하기", exact: true }),
  ).toBeEnabled();
  const projects = await f.api("/playout-projects");
  expect(projects.items).toHaveLength(1);
  expect(projects.items[0].source).toMatchObject({
    cuesheetId: "cue",
    revision: 2,
  });
  await page.reload();
  await expect(
    page.getByRole("button", { name: "조작하기", exact: true }),
  ).toBeEnabled();
  expect(
    (await f.api(`/playout-projects/${projects.items[0].id}/sessions`))
      .sessions,
  ).toHaveLength(0);
  expect(f.writes.filter((w) => w.path.includes("/sessions/"))).toHaveLength(0);
});

test("rapid keyboard playhead movement accumulates every key before a React render and never sends output", async ({
  page,
}) => {
  const f = await setup(page);
  const { cuesheet, items } = await f.api("/cuesheets/cue");
  await f.api("/cuesheets/cue", "PUT", {
    expectedRevision: cuesheet.revision,
    title: cuesheet.title,
    airDate: cuesheet.airDate,
    programId: cuesheet.programId,
    items: Array.from({ length: 8 }, (_, i) => ({
      ...items[0],
      id: `burst-${i}`,
    })),
  });
  const { project } = await f.api("/playout-projects", "POST", {
    id: "keyboard",
    title: "키보드 반응 확인",
    outlet: "1TV",
    cuesheet: { id: "cue", expectedRevision: cuesheet.revision + 1 },
    layout: {},
  });
  await page.goto(f.url(`/playout/${project.id}/`));
  const handle = page.locator(".playout-playhead-handle");
  await handle.focus();
  const before = f.writes.length;
  await handle.evaluate((node) => {
    for (let i = 0; i < 5; i++)
      node.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowRight",
          code: "ArrowRight",
          bubbles: true,
          repeat: i > 0,
        }),
      );
  });
  let expected = 0;
  for (let i = 0; i < 5; i++)
    expected = adjacentTimelineStop(project.sequences[0], expected, 1);
  await expect(page.getByLabel("미리보기 위치", { exact: true })).toHaveValue(
    String(expected),
  );
  await handle.evaluate((node) => {
    node.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        code: "ArrowLeft",
        shiftKey: true,
        bubbles: true,
      }),
    );
  });
  expected = adjacentTimelineStop(project.sequences[0], expected, -1, 5);
  await expect(page.getByLabel("미리보기 위치", { exact: true })).toHaveValue(
    String(expected),
  );
  expect(f.writes.slice(before)).toHaveLength(0);
  await expect(handle).toBeFocused();
  // Text editing keeps its own arrow keys instead of moving the timeline.
  const name = page.getByLabel("미리보기 위치", { exact: true });
  await name.focus();
  await page.keyboard.press("ArrowRight");
  await expect(name).toHaveValue(String(expected));
});

test("Space captures the latest cursor before rendering and pending output never blocks navigation or queues another TAKE", async ({
  page,
}) => {
  const f = await setup(page);
  const { project } = await f.api("/playout-projects", "POST", {
    id: "keyboard-take",
    title: "커서와 TAKE 확인",
    outlet: "1TV",
    cuesheet: { id: "cue", expectedRevision: 2 },
    layout: {},
  });
  await page.goto(f.url(`/playout/${project.id}/`));
  await page.getByRole("button", { name: "조작하기", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  const { sessions } = await f.api(`/playout-projects/${project.id}/sessions`);
  const session = sessions[0];
  const { key } = await f.api(
    `/playout-projects/${project.id}/program-output`,
    "POST",
    { profile: "hd" },
  );
  const store = new PlayoutSessionStore(pool);
  const { credential } = await store.connectProgramOutput(key, {
    projectId: project.id,
    profile: "hd",
    connectionId: randomUUID(),
  });
  expect(credential).not.toBeNull();
  if (!credential?.session.renderer) throw Error("fixture renderer missing");
  const refreshed = page.waitForResponse(async (r) => {
    if (
      !r.url().includes(`/sessions/${session.identity.sessionId}`) ||
      r.request().method() !== "GET" ||
      !r.ok()
    )
      return false;
    const value = await r.json();
    return value.session?.renderer?.restored === true;
  });
  await store.applied(credential.rendererToken, {
    kind: "restore",
    bootId: credential.session.renderer.bootId,
    generation: credential.session.renderer.generation,
    sequence: session.progress,
    snapshotHash: session.observed.hash,
  });
  await refreshed;
  const handle = page.locator(".playout-playhead-handle");
  await handle.focus();
  const firstStop = adjacentTimelineStop(project.sequences[0], 0, 1);
  await handle.evaluate((node) => {
    node.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowRight",
        code: "ArrowRight",
        bubbles: true,
      }),
    );
    node.dispatchEvent(
      new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }),
    );
  });
  const commandWrites = () =>
    f.writes.filter(
      (w) => w.path.endsWith("/commands") && w.path.includes("/sessions/"),
    );
  await expect.poll(() => commandWrites().length).toBe(1);
  const body = commandWrites()[0]?.body as {
    command: { preparationId: string };
  };
  const prepared = (
    await pool.query(
      "SELECT document FROM v2_authoring.playout_output_preparations WHERE workspace_id=$1 AND id=$2",
      [f.workspace, body.command.preparationId],
    )
  ).rows[0]?.document;
  expect(prepared.candidate.positionGu).toBe(firstStop);
  await expect(page.getByLabel("미리보기 위치", { exact: true })).toHaveValue(
    String(firstStop),
  );
  await page.keyboard.press("ArrowRight");
  const nextStop = adjacentTimelineStop(project.sequences[0], firstStop, 1);
  await expect(page.getByLabel("미리보기 위치", { exact: true })).toHaveValue(
    String(nextStop),
  );
  await page.keyboard.press("Space");
  await expect(
    page.getByText("현재 요청의 완료를 기다리세요.", { exact: true }),
  ).toHaveCount(0);
  await expect.poll(() => commandWrites().length).toBe(2);
  const current = (
    await f.api(
      `/playout-projects/${project.id}/sessions/${session.identity.sessionId}`,
    )
  ).session;
  const { command } = await f.api(
    `/playout-projects/${project.id}/sessions/${session.identity.sessionId}/commands/${current.pendingCommandId}`,
  );
  expect(command.sequence).toBe(2);
  const history = await f.api(
    `/playout-projects/${project.id}/sessions/${session.identity.sessionId}/commands`,
  );
  expect(
    history.commands.find((c: { sequence: number }) => c.sequence === 1),
  ).toMatchObject({
    status: "unconfirmed",
    reason: "superseded_by_command",
  });
  const receipt = {
    bootId: credential.session.renderer.bootId,
    generation: credential.session.renderer.generation,
    commandId: command.id,
    sequence: command.sequence,
    snapshotHash: command.snapshotHash,
  };
  await store.ready(credential.rendererToken, receipt);
  await store.applied(credential.rendererToken, {
    kind: "command",
    ...receipt,
  });
  await expect(
    page.getByText("현재 요청의 완료를 기다리세요.", { exact: true }),
  ).toHaveCount(0);
  expect(commandWrites()).toHaveLength(2);
  const locationBeforeActivity = page.url();
  const activityBell = page.getByRole("button", {
    name: /^송출 작업 기록 열기/,
  });
  await activityBell.click();
  const activityDialog = page.getByRole("dialog", {
    name: "송출 작업 기록",
    exact: true,
  });
  const takeRows = activityDialog
    .getByRole("row")
    .filter({ hasText: "위치 TAKE" });
  await expect(takeRows).toHaveCount(2);
  await expect(takeRows.first()).toContainText("적용 확인");
  await expect(takeRows.nth(1)).toContainText("superseded_by_command");
  expect(page.url()).toBe(locationBeforeActivity);
  await page.keyboard.press("Escape");
  await expect(activityBell).toBeFocused();
  await f.api(
    `/playout-projects/${project.id}/sessions/${session.identity.sessionId}/force-stop`,
    "POST",
    {
      controllerId: session.lease.holder.controllerId,
      expectedEpoch: session.lease.epoch,
    },
  );
});

test("rehearsal reset clears aired block colors only after output confirms and survives reopening", async ({
  page,
}) => {
  test.setTimeout(90000);
  await mkdir(".local/v2/playout-reset", { recursive: true });
  const f = await setup(page);
  const { project } = await f.api("/playout-projects", "POST", {
    id: "reset-workflow",
    title: "초기화 흐름 확인",
    outlet: "1TV",
    cuesheet: { id: "cue", expectedRevision: 2 },
    layout: {},
  });
  await page.goto(f.url(`/playout/${project.id}/`));
  await page.getByRole("button", { name: "조작하기", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  const sessionPath = `/playout-projects/${project.id}/sessions/${(await f.api(`/playout-projects/${project.id}/sessions`)).sessions[0].identity.sessionId}`;
  const { key } = await f.api(
    `/playout-projects/${project.id}/program-output`,
    "POST",
    { profile: "hd" },
  );
  const store = new PlayoutSessionStore(pool);
  const { credential } = await store.connectProgramOutput(key, {
    projectId: project.id,
    profile: "hd",
    connectionId: randomUUID(),
  });
  if (!credential?.session.renderer) throw Error("fixture renderer missing");
  const renderer = credential.session.renderer;
  const restored = page.waitForResponse(async (response) => {
    if (
      !response.url().endsWith(sessionPath) ||
      response.request().method() !== "GET" ||
      !response.ok()
    )
      return false;
    return (await response.json()).session?.renderer?.restored === true;
  });
  await store.applied(credential.rendererToken, {
    kind: "restore",
    bootId: renderer.bootId,
    generation: renderer.generation,
    sequence: credential.session.progress,
    snapshotHash: credential.session.observed.hash,
  });
  await restored;
  let heartbeat: Promise<void> | undefined;
  const heartbeatErrors: unknown[] = [];
  const keepAlive = setInterval(() => {
    if (heartbeat) return;
    heartbeat = (async () => {
      const value = await store.sync(credential.rendererToken);
      if (value.directive.kind !== "idle") return;
      // The real renderer confirms its committed frame periodically, in
      // addition to keeping the connection alive. Mirror that in this fixture.
      await store.applied(credential.rendererToken, {
        kind: "restore",
        bootId: renderer.bootId,
        generation: renderer.generation,
        sequence: value.session.progress,
        snapshotHash: value.session.observed.hash,
      });
    })()
      .catch((error: unknown) => {
        if (
          !(
            error instanceof Error &&
            "code" in error &&
            error.code === "playout_progress_conflict"
          )
        )
          heartbeatErrors.push(error);
      })
      .finally(() => {
        heartbeat = undefined;
      });
  }, 1000);
  const apply = async (command: {
    id: string;
    sequence: number;
    snapshotHash: string;
  }) => {
    const receipt = {
      bootId: renderer.bootId,
      generation: renderer.generation,
      commandId: command.id,
      sequence: command.sequence,
      snapshotHash: command.snapshotHash,
    };
    await store.ready(credential.rendererToken, receipt);
    await store.applied(credential.rendererToken, {
      kind: "command",
      ...receipt,
    });
  };
  try {
    const block = page.locator(".playout-block").first();
    await expect(block).toBeVisible();
    const originalColor = await block.evaluate(
      (node) => getComputedStyle(node).backgroundColor,
    );
    const resetWidth = (
      await page.locator(".playout-reset-rehearsal").boundingBox()
    )?.width;
    const handle = page.locator(".playout-playhead-handle");
    await handle.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Space");
    await expect
      .poll(async () => (await f.api(sessionPath)).session.pendingCommandId)
      .toBeTruthy();
    let session = (await f.api(sessionPath)).session;
    await apply(
      (await f.api(`${sessionPath}/commands/${session.pendingCommandId}`))
        .command,
    );
    await expect(block).toHaveAttribute("data-active", "true");
    session = (await f.api(sessionPath)).session;
    const { command: cut } = await f.api(`${sessionPath}/commands`, "POST", {
      controllerId: session.lease.holder.controllerId,
      epoch: session.lease.epoch,
      expectedProgress: session.progress,
      expectedObservedHash: session.observed.hash,
      expiresAtMs: Date.now() + 15000,
      command: { kind: "cut" },
    });
    await apply(cut);
    await expect(block).toHaveAttribute("data-aired", "true");
    const airedColor = await block.evaluate(
      (node) => getComputedStyle(node).backgroundColor,
    );
    await handle.focus();
    await page.keyboard.press("ArrowRight");
    await expect(
      page.getByLabel("미리보기 위치", { exact: true }),
    ).not.toHaveValue("0");
    await block.click();
    await expect(block).toHaveAttribute("data-selected", "true");
    await page
      .getByRole("button", { name: "타임라인 초기화", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "타임라인 초기화", exact: true })
      .getByRole("button", { name: "리허설 출력 끄고 초기화", exact: true })
      .click();
    await expect
      .poll(async () => (await f.api(sessionPath)).session.pendingCommandId)
      .toBeTruthy();
    session = (await f.api(sessionPath)).session;
    const { command: failedReset } = await f.api(
      `${sessionPath}/commands/${session.pendingCommandId}`,
    );
    expect(failedReset.action).toEqual({ kind: "cut", resetRehearsal: true });
    await expect(page.locator(".playout-reset-rehearsal")).toContainText(
      "출력 확인 중",
    );
    await expect(block).toHaveAttribute("data-aired", "true");
    await page.screenshot({ path: ".local/v2/playout-reset/waiting.png" });
    await store.failed(credential.rendererToken, {
      bootId: renderer.bootId,
      generation: renderer.generation,
      commandId: failedReset.id,
      sequence: failedReset.sequence,
      snapshotHash: failedReset.snapshotHash,
      reason: "render_failed",
    });
    await expect(page.locator(".playout-reset-rehearsal")).toContainText(
      "초기화 재시도",
    );
    await expect(block).toHaveAttribute("data-aired", "true");
    await expect(
      page.getByLabel("미리보기 위치", { exact: true }),
    ).not.toHaveValue("0");
    await page.locator(".playout-reset-rehearsal").click();
    await page
      .getByRole("dialog", { name: "타임라인 초기화", exact: true })
      .getByRole("button", { name: "초기화 다시 시도", exact: true })
      .click();
    await expect
      .poll(async () => (await f.api(sessionPath)).session.pendingCommandId)
      .toBeTruthy();
    session = (await f.api(sessionPath)).session;
    const { command: reset } = await f.api(
      `${sessionPath}/commands/${session.pendingCommandId}`,
    );
    await apply(reset);
    await expect(block).toHaveAttribute("data-aired", "false");
    await expect(block).toHaveAttribute("data-active", "false");
    await expect(block).toHaveAttribute("data-selected", "false");
    expect(
      await block.evaluate((node) => getComputedStyle(node).backgroundColor),
    ).toBe(originalColor);
    expect(originalColor).not.toBe(airedColor);
    await expect(page.getByLabel("미리보기 위치", { exact: true })).toHaveValue(
      "0",
    );
    await expect(
      page.getByRole("button", {
        name: "타임라인 초기화 · 초기화 완료",
        exact: true,
      }),
    ).toHaveAttribute("title", /초기화 완료/);
    expect(
      (await page.locator(".playout-reset-rehearsal").boundingBox())?.width,
    ).toBe(resetWidth);
    await page.screenshot({ path: ".local/v2/playout-reset/complete.png" });
    // A reset accepted from another controller must also reset this window's PVW cursor.
    await handle.focus();
    await page.keyboard.press("ArrowRight");
    await expect(
      page.getByLabel("미리보기 위치", { exact: true }),
    ).not.toHaveValue("0");
    session = (await f.api(sessionPath)).session;
    const { command: remoteReset } = await f.api(
      `${sessionPath}/commands`,
      "POST",
      {
        controllerId: session.lease.holder.controllerId,
        epoch: session.lease.epoch,
        expectedProgress: session.progress,
        expectedObservedHash: session.observed.hash,
        expiresAtMs: Date.now() + 15000,
        command: { kind: "cut", resetRehearsal: true },
      },
    );
    await apply(remoteReset);
    await expect(page.getByLabel("미리보기 위치", { exact: true })).toHaveValue(
      "0",
    );
    await page.reload();
    await expect(block).toHaveAttribute("data-aired", "false");
    await page.getByRole("button", { name: "조작하기", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "조작 중", exact: true }),
    ).toBeEnabled();
    await handle.focus();
    await page.keyboard.press("ArrowRight");
    await expect(
      page.getByLabel("미리보기 위치", { exact: true }),
    ).not.toHaveValue("0");
    await page.keyboard.press("Space");
    await expect
      .poll(async () => (await f.api(sessionPath)).session.pendingCommandId)
      .toBeTruthy();
    session = (await f.api(sessionPath)).session;
    await apply(
      (await f.api(`${sessionPath}/commands/${session.pendingCommandId}`))
        .command,
    );
    await expect(block).toHaveAttribute("data-active", "true");
    session = (await f.api(sessionPath)).session;
    const { command: replayCut } = await f.api(
      `${sessionPath}/commands`,
      "POST",
      {
        controllerId: session.lease.holder.controllerId,
        epoch: session.lease.epoch,
        expectedProgress: session.progress,
        expectedObservedHash: session.observed.hash,
        expiresAtMs: Date.now() + 15000,
        command: { kind: "cut" },
      },
    );
    await apply(replayCut);
    await expect(block).toHaveAttribute("data-aired", "true");
    await page.reload();
    await expect(block).toHaveAttribute("data-aired", "true");
    expect((await f.api(`${sessionPath}/commands`)).commands).toHaveLength(7);
    expect(
      (await f.api(`/playout-projects/${project.id}`)).project.revision,
    ).toBe(project.revision);
    expect(heartbeatErrors).toEqual([]);
  } finally {
    clearInterval(keepAlive);
    await heartbeat;
    const session = (await f.api(sessionPath)).session;
    await f.api(`${sessionPath}/force-stop`, "POST", {
      controllerId: session.lease.holder.controllerId,
      expectedEpoch: session.lease.epoch,
    });
  }
});

test("automatic PGM observation keeps refresh enabled while explicit refresh has a busy state", async ({
  page,
}) => {
  const f = await setup(page);
  const { project } = await f.api("/playout-projects", "POST", {
    id: "stable-pgm",
    title: "PGM 상태 갱신 확인",
    outlet: "1TV",
    cuesheet: { id: "cue", expectedRevision: 2 },
    layout: {},
  });
  await page.goto(f.url(`/playout/${project.id}/`));
  const button = page.getByRole("button", {
    name: "PGM 상태 새로고침",
    exact: true,
  });
  await expect(button).toBeEnabled();
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/playout-observations?*", async (route) => {
    await gate;
    await route.fallback();
  });
  try {
    await page.waitForRequest((r) =>
      r.url().includes("/playout-observations?"),
    );
    await expect(button).toBeEnabled();
    await button.click();
    await expect(button).toHaveAttribute("aria-busy", "true");
    await expect(button).toBeDisabled();
  } finally {
    release?.();
  }
  await expect(button).toBeEnabled();
  await expect(button).toHaveAttribute("aria-busy", "false");
});

test("HTML drafts keep monitor/timeline geometry stable and project activity opens in place with saved edit details", async ({
  page,
}) => {
  test.setTimeout(90000);
  const f = await setup(page);
  const html = htmlTransitionFixture();
  const htmlDocument = html.publication.document;
  await f.api("/catalog/html", "POST", {
    id: "activity-html",
    scope: "private",
    value: {
      kind: "html",
      title: "기록 확인 HTML",
      description: "",
      width: 1920,
      height: 1080,
      html: htmlDocument.html,
      document: htmlDocument,
    },
  });
  const publication = await f.api(
    "/catalog/html/activity-html/publications",
    "POST",
    { expectedRevision: 1, programId: null },
  );
  const { cuesheet } = await f.api("/cuesheets/cue");
  const usage = {
    ...html.block.usage,
    workspaceId: f.workspace,
    cuesheetId: "cue",
    ref: { id: publication.id, revision: publication.revision },
  };
  await f.api("/cuesheets/cue", "PUT", {
    expectedRevision: cuesheet.revision,
    title: cuesheet.title,
    airDate: cuesheet.airDate,
    programId: cuesheet.programId,
    items: [usage],
  });
  const { project } = await f.api("/playout-projects", "POST", {
    id: "activity",
    title: "송출 기록과 높이 유지",
    outlet: "1TV",
    cuesheet: { id: "cue", expectedRevision: cuesheet.revision + 1 },
    layout: {},
  });
  let failHistory = false;
  await page.route("**/playout-projects/*/history", (route) =>
    failHistory
      ? route.fulfill({
          status: 503,
          json: { error: { code: "temporarily_unavailable" } },
        })
      : route.fallback(),
  );
  await page.goto(f.url(`/playout/${project.id}/`));
  const locationBeforeActivity = page.url();
  await page
    .getByRole("button", { name: `타임라인 ${usage.title}`, exact: true })
    .click();
  const field = page.getByRole("textbox", {
    name: "프로젝트 입력 제목",
    exact: true,
  });
  if (!(await field.isVisible())) {
    await page.getByRole("button", { name: "화면 구성", exact: true }).click();
    await page
      .getByRole("checkbox", { name: "선택 그래픽 표시", exact: true })
      .check();
    await page.keyboard.press("Escape");
  }
  await expect(field).toBeVisible();
  expect(f.reads.filter((path) => path.endsWith("/history"))).toHaveLength(0);
  const geometry = () =>
    page.evaluate(() =>
      [".playout-work-body", ".playout-monitors", ".playout-timeline"].map(
        (selector) => {
          const bounds = document
            .querySelector(selector)
            ?.getBoundingClientRect();
          if (!bounds) throw Error(`missing ${selector}`);
          return [bounds.x, bounds.y, bounds.width, bounds.height];
        },
      ),
    );
  await mkdir(".local/v2/playout-activity", { recursive: true });
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(field).toBeVisible();
    const before = await geometry();
    await field.fill(`수정 제목 ${width}`);
    await field.press("Enter");
    await expect(
      page.getByRole("button", {
        name: "송출 작업 기록 열기 · 미적용 1개",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.locator(".playout-workspace > .playout-dirty-summary"),
    ).toHaveCount(0);
    const after = await geometry();
    for (let i = 0; i < before.length; i++)
      for (let j = 0; j < 4; j++)
        expect(
          Math.abs((after[i]?.[j] ?? 0) - (before[i]?.[j] ?? 0)),
        ).toBeLessThan(1);
    await page.screenshot({
      path: `.local/v2/playout-activity/draft-${width}.png`,
    });
    const bell = page.getByRole("button", { name: /^송출 작업 기록 열기/ });
    await bell.click();
    const dialog = page.getByRole("dialog", {
      name: "송출 작업 기록",
      exact: true,
    });
    await expect(
      dialog.getByRole("group", { name: "미적용 입력", exact: true }),
    ).toContainText("HTML 입력");
    expect(page.url()).toBe(locationBeforeActivity);
    await page.screenshot({
      path: `.local/v2/playout-activity/dialog-${width}.png`,
    });
    await page.keyboard.press("Escape");
    await expect(bell).toBeFocused();
    await page
      .getByRole("button", { name: "프로젝트에 입력 적용", exact: true })
      .click();
    await expect(
      page.getByRole("button", {
        name: "송출 작업 기록 열기 · 미적용 1개",
        exact: true,
      }),
    ).toHaveCount(0);
    await bell.click();
    await expect(
      dialog.getByRole("row").filter({ hasText: "HTML 입력 수정" }).first(),
    ).toContainText("입력 1개 (제목)");
    await expect(
      dialog.getByRole("row").filter({ hasText: "HTML 입력 수정" }).first(),
    ).toContainText(usage.title);
    await dialog
      .getByLabel("송출 작업 기록 검색")
      .fill("검색 결과가 없는 작업");
    await expect(dialog).toContainText("표시할 항목이 없습니다.");
    await dialog.getByLabel("송출 작업 기록 검색").fill("");
    await page.keyboard.press("Escape");
  }
  failHistory = true;
  await page.getByRole("button", { name: /^송출 작업 기록 열기/ }).click();
  const dialog = page.getByRole("dialog", {
    name: "송출 작업 기록",
    exact: true,
  });
  await expect(dialog.getByRole("alert")).toBeVisible();
  failHistory = false;
  await dialog
    .getByRole("button", { name: "송출 작업 기록 새로고침", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog).toContainText("HTML 입력 수정");
  await page.keyboard.press("Escape");
  await expect(field).toHaveValue("수정 제목 1920");
  expect(page.url()).toBe(locationBeforeActivity);
  expect(f.reads.some((path) => path.endsWith("/communication/news"))).toBe(
    false,
  );
});

test("creation response loss is recoverable in the same screen without a duplicate", async ({
  page,
}) => {
  const f = await setup(page);
  await f.open();
  f.loseNext();
  await f.create();
  await expect(
    f.dialog.getByRole("button", { name: "저장 결과 확인", exact: true }),
  ).toBeVisible();
  await expect(
    f.dialog.getByRole("button", { name: "저장 결과 확인", exact: true }),
  ).toBeEnabled();
  expect((await f.api("/playout-projects")).items).toHaveLength(1);
  await f.dialog
    .getByRole("button", { name: "저장 결과 확인", exact: true })
    .click();
  await expect(page).toHaveURL(/\/playout\/[^/?]+\//);
  expect((await f.api("/playout-projects")).items).toHaveLength(1);
});

test("reload recovers the committed project with its original identity and no second POST", async ({
  page,
}) => {
  const f = await setup(page);
  await f.open();
  f.loseNext();
  await f.create();
  await expect(
    f.dialog.getByRole("button", { name: "저장 결과 확인", exact: true }),
  ).toBeEnabled();
  const original = (await f.api("/playout-projects")).items[0];
  const unloadDialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    unloadDialogs.push(dialog.type());
    await dialog.accept();
  });
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/playout/${original.id}/`));
  expect(unloadDialogs).toEqual(["beforeunload"]);
  expect((await f.api("/playout-projects")).items).toHaveLength(1);
  expect(
    f.writes.filter((w) => w.path === `${f.base}/playout-projects`),
  ).toHaveLength(1);
});

test("cue list failure stays inside creation dialog and does not block existing projects", async ({
  page,
}) => {
  const f = await setup(page);
  await f.api("/playout-projects", "POST", {
    id: "project",
    title: "조회 가능한 프로젝트",
    outlet: "1TV",
    cuesheet: { id: "cue", expectedRevision: 2 },
    layout: {},
  });
  f.failCueList();
  await page.goto(f.url("/playout/"));
  const link = page.getByRole("link", {
    name: "조회 가능한 프로젝트",
    exact: true,
  });
  await expect(link).toBeVisible();
  expect(f.reads.filter((path) => path === `${f.base}/cuesheets`)).toHaveLength(
    0,
  );
  await page.getByRole("button", { name: "새 프로젝트", exact: true }).click();
  await expect(
    f.dialog.getByRole("button", { name: "큐시트 다시 확인" }),
  ).toBeVisible();
  f.restoreCueList();
  await f.dialog.getByRole("button", { name: "큐시트 다시 확인" }).click();
  await expect(f.dialog.getByLabel("프로젝트 원본 큐시트")).toBeEnabled();
  await page.keyboard.press("Escape");
  await link.click();
  await expect(
    page.getByRole("button", { name: "조작하기", exact: true }),
  ).toBeEnabled();
});

test("cuesheet editor opens creation with its saved source selected", async ({
  page,
}) => {
  const f = await setup(page);
  await page.goto(f.url("/cuesheets/cue/"));
  await expect(page.locator(".connected-cue-workspace")).toBeVisible();
  await page.getByRole("button", { name: "송출 준비", exact: true }).click();
  await expect(f.dialog.getByLabel("프로젝트 원본 큐시트")).toHaveValue("cue");
  await expect(f.dialog).toContainText("r2을 고정합니다.");
});

test("read-only users can browse the lists without project creation actions", async ({
  page,
}) => {
  const f = await setup(page, "other", false);
  await page.goto(f.url("/playout/"));
  await expect(
    page.getByRole("heading", { name: "송출 프로젝트", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "새 프로젝트", exact: true }),
  ).toHaveCount(0);
  await page.goto(f.url("/cuesheets/"));
  await expect(
    page.getByRole("link", { name: "프로젝트 만들기", exact: true }),
  ).toHaveCount(0);
  await page.goto(f.url("/cuesheets/cue/"));
  await expect(page.locator(".connected-cue-state")).toHaveText("읽기 전용");
  await expect(
    page.getByRole("button", { name: "송출 준비", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "큐시트 되돌리기", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "큐시트 더보기", exact: true })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "가져오기…", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("menuitem", { name: "내보내기…", exact: true }),
  ).toBeVisible();
});

test("an uncommitted request restores on reload and retries the same key only after lookup", async ({
  page,
}) => {
  const f = await setup(page);
  await f.open();
  f.missNext();
  await f.create();
  await expect(
    f.dialog.getByRole("button", { name: "저장 결과 확인", exact: true }),
  ).toBeEnabled();
  const before = await page.evaluate(
    () =>
      Object.entries(localStorage).find(([key]) =>
        key.startsWith("webcg-playout-create-v1:"),
      )?.[1],
  );
  expect(before).toBeTruthy();
  page.on("dialog", (dialog) => dialog.accept());
  await page.reload();
  await expect(f.dialog).toContainText("완료 결과가 아직 없습니다");
  await f.dialog
    .getByRole("button", { name: "동일 요청 재시도", exact: true })
    .click();
  await expect(page).toHaveURL(/\/playout\/[^/?]+\//);
  const first = f.writes.find((w) => w.path === `${f.base}/playout-projects`);
  expect(first?.key).toBe(JSON.parse(before ?? "null").key);
  expect((await f.api("/playout-projects")).items).toHaveLength(1);
});

test("storage failure prevents creation before any POST", async ({ page }) => {
  const f = await setup(page);
  await f.open();
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("webcg-playout-create-v1:"))
        throw new DOMException("full", "QuotaExceededError");
      original.call(this, key, value);
    };
  });
  await f.create();
  await expect(f.dialog).toContainText("생성을 시작하지 않았습니다");
  expect(
    f.writes.filter((w) => w.path === `${f.base}/playout-projects`),
  ).toHaveLength(0);
});

test("unsaved cuesheet input blocks playout entry without discarding the draft", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const f = await setup(page, "designer", true, true);
  await page.goto(f.url("/cuesheets/cue/"));
  const field = page.getByRole("textbox", {
    name: "방송 문구 제목",
    exact: true,
  });
  await field.fill("아직 저장하지 않은 방송 문구");
  const prepare = page.getByRole("button", { name: "송출 준비", exact: true });
  await expect(prepare).toBeInViewport();
  const bounds = await prepare.boundingBox();
  if (!bounds) throw Error("missing prepare button");
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(1280);
  await expect(prepare).toBeDisabled();
  await expect(prepare).toHaveAttribute(
    "title",
    "미저장 입력을 먼저 저장하세요.",
  );
  await expect(field).toHaveValue("아직 저장하지 않은 방송 문구");
  expect((await f.api("/playout-projects")).items).toHaveLength(0);
});

test("cuesheet header groups file actions and keeps playout preparation in the status row", async ({
  page,
}) => {
  const f = await setup(page, "designer", true, true);
  const source = await f.api("/cuesheets/cue");
  const title = "저녁 종합뉴스 · 10월 29일 목요일 · 방송 그래픽 준비 예시";
  await f.api("/cuesheets/cue", "PUT", {
    expectedRevision: source.cuesheet.revision,
    title,
    airDate: source.cuesheet.airDate,
    programId: source.cuesheet.programId,
    items: source.items,
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(f.url("/cuesheets/cue/"));
  const header = page.locator(".work-header-slot");
  const more = header.getByRole("button", {
    name: "큐시트 더보기",
    exact: true,
  });
  await expect(more).toBeVisible();
  await expect(header).toContainText("저장됨");
  await expect(
    header.getByRole("button", {
      name: /회차 복제|최신본 확인|송출 준비|큐시트 되돌리기|방송 문구 교정/,
    }),
  ).toHaveCount(0);
  const tools = page.getByRole("group", {
    name: "큐시트 편집 도구",
    exact: true,
  });
  await expect(
    tools.getByRole("button", { name: "큐시트 되돌리기", exact: true }),
  ).toBeVisible();
  await expect(
    tools.getByRole("button", { name: "방송 문구 교정", exact: true }),
  ).toBeVisible();
  const prepare = page
    .locator(".cue-document-statebar")
    .getByRole("button", { name: "송출 준비", exact: true });
  await mkdir(".local/v2/cuesheet-header", { recursive: true });
  await expect(
    page.getByLabel("그래픽 준비 상태", { exact: true }).locator("summary"),
  ).not.toContainText("확인 중");
  await expect(page.locator(".connected-cue-playout-summary")).toHaveText(
    "리허설 출력 없음",
  );
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(prepare).toBeInViewport();
    const bounds = await prepare.boundingBox();
    if (!bounds) throw Error("missing prepare button");
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await page.screenshot({
      path: `.local/v2/cuesheet-header/header-${width}.png`,
    });
    if (width === 1440)
      await page.screenshot({
        path: ".local/v2/cuesheet-header/guide-header.png",
        clip: { x: 0, y: 0, width, height: 205 },
      });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.screenshot({ path: ".local/v2/cuesheet-header/header-dark.png" });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await tools.locator("summary").click();
  await expect(
    tools.getByRole("button", { name: "현황 새로고침", exact: true }),
  ).toBeInViewport();
  await tools.locator("summary").click();
  await more.click();
  await page.getByRole("menuitem", { name: "내보내기…", exact: true }).click();
  const exportDialog = page.getByRole("dialog", {
    name: "JSON 내보내기",
    exact: true,
  });
  await expect(exportDialog).toBeVisible();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(exportDialog).toHaveCount(0);
  await expect(more).toBeFocused();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "가져오기…", exact: true }).click();
  const importDialog = page.getByRole("dialog", {
    name: "현재 큐시트에 가져오기",
    exact: true,
  });
  await expect(importDialog).toBeVisible();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(importDialog).toHaveCount(0);
  await expect(more).toBeFocused();
  const reads = f.reads.filter(
    (path) => path === `${f.base}/cuesheets/cue`,
  ).length;
  await more.click();
  await page
    .getByRole("menuitem", { name: "저장본 다시 확인", exact: true })
    .click();
  await expect
    .poll(
      () => f.reads.filter((path) => path === `${f.base}/cuesheets/cue`).length,
    )
    .toBe(reads + 1);
  await expect(
    page.getByRole("status").filter({ hasText: "최신 저장본을 확인했습니다." }),
  ).toBeVisible();
  await page.goto(f.url("/cuesheets/"));
  await page
    .getByRole("row")
    .filter({ has: page.getByRole("link", { name: title, exact: true }) })
    .getByRole("button", { name: "회차 복제", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "큐시트 회차 복제", exact: true }),
  ).toBeVisible();
  expect(f.writes).toHaveLength(0);
  expect(errors).toEqual([]);
});

test("cuesheet menu compares the saved source while retaining unsaved input", async ({
  page,
}) => {
  const f = await setup(page, "designer", true, true);
  await page.goto(f.url("/cuesheets/cue/"));
  const field = page.getByRole("textbox", {
    name: "방송 문구 제목",
    exact: true,
  });
  await field.fill("보존해야 할 미저장 문구");
  await expect(page.locator(".connected-cue-state")).toHaveText("미저장 1개");
  await expect(page.locator(".cue-prepare-hint")).toHaveText(
    "미저장 1개 · 저장 후 준비 가능",
  );
  await page
    .getByRole("button", { name: "큐시트 더보기", exact: true })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "가져오기…", exact: true }),
  ).toHaveAttribute("data-disabled", "");
  await page
    .getByRole("menuitem", { name: "저장본 다시 확인", exact: true })
    .click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "최신 저장본과 내 입력을 비교해 주세요." }),
  ).toBeVisible();
  await expect(field).toHaveValue("보존해야 할 미저장 문구");
  await expect(
    page.getByRole("button", { name: "송출 준비", exact: true }),
  ).toBeDisabled();
  expect(f.writes).toHaveLength(0);
});

test("new cuesheet opens with its persisted default section after creation and reload", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const s = await setup(page);
  await page.goto(s.url("/cuesheets"));
  await page.getByRole("button", { name: "새 큐시트", exact: true }).click();
  const create = page.getByRole("dialog", { name: "새 큐시트", exact: true });
  await create.getByLabel("이름", { exact: true }).fill("기본 섹션 생성 확인");
  await create
    .getByRole("button", { name: "목록에 추가", exact: true })
    .click();
  await expect(create).toBeHidden();
  await page
    .getByRole("link", { name: "기본 섹션 생성 확인", exact: true })
    .click();
  await expect(page).toHaveURL(/\/cuesheets\//);
  await expect(
    page.getByText("기본 섹션", { exact: true }).first(),
  ).toBeVisible();
  const creates = s.writes.filter((w) => w.path.endsWith("/cuesheets"));
  expect(creates).toHaveLength(1);
  expect(creates[0]?.status).toBe(201);
  const created = creates[0];
  if (!created) throw Error("missing create request");
  const id = (created.body as { id: string }).id;
  const saved = await s.api(`/cuesheets/${id}`);
  expect(saved.items).toHaveLength(1);
  expect(saved.items[0]).toMatchObject({ kind: "section", title: "기본 섹션" });
  await page.reload();
  await expect(
    page.getByText("기본 섹션", { exact: true }).first(),
  ).toBeVisible();
  expect((await s.api(`/cuesheets/${id}`)).items).toEqual(saved.items);
  expect(errors).toEqual([]);
});
