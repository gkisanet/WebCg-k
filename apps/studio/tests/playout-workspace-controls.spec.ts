import { createHash } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import {
  buildPlayoutOutputCandidate,
  buildPlayoutProjectSourceReview,
  claimPlayoutLease,
  createPlayoutLease,
  createPlayoutOutputSnapshot,
  type PlayoutExecutionSession,
  playoutExecutionSessionSchema,
  playoutOutputPreparationPayload,
  playoutOutputSnapshotKey,
  renewPlayoutLease,
} from "@webcg/contracts";
import { htmlTransitionFixture } from "../../../tests/v2/fixtures/html-transitions";

type Mode = "rehearsal" | "live";
async function workspace(
  page: Page,
  options = { canEdit: true, eligible: true },
) {
  const data = htmlTransitionFixture();
  const project = data.project;
  const sequence = project.sequences[0];
  if (!sequence) throw Error("Missing workspace sequence");
  const errors: string[] = [];
  const writes: Array<{
    path: string;
    key?: string;
    body: { kind?: Mode; command?: { kind: string } };
  }> = [];
  const sessions = new Map<Mode, PlayoutExecutionSession>();
  const controllers = new Map<
    string,
    {
      controllerId: string;
      actorId: string;
      label: string;
      qualified: boolean;
      lastSeenAtMs: number;
      role: "backup";
    }
  >();
  const createSession = (mode: Mode) => {
    const found = sessions.values().next().value;
    if (found) {
      if (found.identity.kind !== mode) {
        sessions.clear();
        found.identity.kind = mode;
        found.lease.epoch++;
        found.revision++;
        sessions.set(mode, found);
      }
      return found;
    }
    const snapshot = createPlayoutOutputSnapshot({
      workspaceId: project.workspaceId,
      projectId: project.id,
      profile: "hd",
    });
    const hash = createHash("sha256")
      .update(playoutOutputSnapshotKey(snapshot))
      .digest("hex");
    const now = Date.now();
    const session = playoutExecutionSessionSchema.parse({
      identity: {
        workspaceId: project.workspaceId,
        projectId: project.id,
        sessionId: "workspace-output",
        runId: "run-output",
        outputId: "output-project",
        profile: "hd",
        kind: mode,
        bindingRevision: 1,
      },
      revision: 1,
      sequence: 0,
      progress: 0,
      lease: structuredClone(
        sessions.values().next().value?.lease ?? createPlayoutLease(),
      ),
      armedSequence: {
        id: sequence.id,
        revision: sequence.revision,
        projectRevision: project.revision,
      },
      desired: { hash, snapshot },
      observed: {
        hash,
        snapshot,
        sequence: 0,
        bootId: "fixture-renderer",
        confirmedAtMs: now,
      },
      renderer: {
        bootId: "fixture-renderer",
        generation: 1,
        restored: true,
        lastSeenAtMs: now,
      },
      pendingCommandId: null,
      reconciliationRequired: false,
      createdAtMs: now,
    });
    sessions.set(mode, session);
    return session;
  };
  const source = buildPlayoutProjectSourceReview(
    project,
    {
      workspaceId: project.workspaceId,
      cuesheetId: project.source.cuesheetId,
      revision: project.source.revision,
      items: project.source.items,
    },
    sequence.id,
  );
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (
      request.url().includes("/workspace-api/") &&
      request.method() === "POST"
    )
      writes.push({
        path: new URL(request.url()).pathname,
        key: request.headers()["idempotency-key"],
        body: request.postDataJSON(),
      });
  });
  await page.addInitScript(
    (value) => {
      window.playoutWorkspaceFixture = value;
    },
    { project, ...options },
  );
  await page.route("**/workspace-api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const body = request.method() === "POST" ? request.postDataJSON() : null;
    const reply = (json: unknown) => route.fulfill({ json });
    if (path.includes("/thumbnails/"))
      return route.fulfill({
        status: 404,
        json: { error: { code: "not_found" } },
      });
    const session = [...sessions.values()].find((s) =>
      path.includes(`/${s.identity.sessionId}`),
    );
    if (path.endsWith("/presence"))
      return reply({ serverNowMs: Date.now(), participants: [] });
    if (path.endsWith("/playout-observations"))
      return reply({
        workspaceId: project.workspaceId,
        outlet: project.outlet,
        serverNowMs: Date.now(),
        items: [],
        nextCursor: null,
      });
    if (path.endsWith("/source-review"))
      return reply({
        review: source,
        token: "a".repeat(64),
        output: {
          blockIds: [],
          confirmed: false,
          serverNowMs: Date.now(),
          lastConfirmedAtMs: null,
        },
      });
    if (path.endsWith("/history")) return reply({ items: [] });
    if (path.includes("/html-publications/")) return reply(data.publication);
    if (request.method() === "GET") {
      if (path.endsWith("/program-output")) return reply({ connections: [] });
      if (path.endsWith("/controllers"))
        return reply({ controllers: [...controllers.values()] });
      if (path.endsWith("/sessions"))
        return reply({
          sessions: [...sessions.values()],
          serverNowMs: Date.now(),
        });
      if (session) {
        if (session.renderer) session.renderer.lastSeenAtMs = Date.now();
        session.observed.confirmedAtMs = Date.now();
        return reply({ session, serverNowMs: Date.now() });
      }
      if (path.endsWith(`/${project.id}`))
        return reply({
          project,
          currentSourceRevision: project.source.revision,
        });
    }
    if (path.endsWith("/mode") && body)
      return reply({
        session: createSession(body.kind),
        serverNowMs: Date.now(),
      });
    if (path.endsWith("/sessions") && body)
      return reply({
        session: createSession(body.kind),
        serverNowMs: Date.now(),
      });
    if (path.endsWith("/lease") && session) {
      const holder = { actorId: "editor", controllerId: body.controllerId };
      controllers.set(body.controllerId, {
        ...holder,
        label: "격리 예시 조작자",
        qualified: true,
        lastSeenAtMs: Date.now(),
        role: "backup",
      });
      const assertion = {
        holder,
        expectedEpoch: body.expectedEpoch,
        nowMs: Date.now(),
        ttlMs: 15000,
      };
      if (body.kind === "claim")
        session.lease = claimPlayoutLease(session.lease, assertion);
      if (body.kind === "renew")
        session.lease = renewPlayoutLease(session.lease, assertion);
      for (const other of sessions.values()) {
        other.lease = structuredClone(session.lease);
        other.revision++;
      }
      return reply({ session, serverNowMs: Date.now() });
    }
    if (path.endsWith("/output-preparations")) {
      const candidate = buildPlayoutOutputCandidate(
        project,
        body,
        data.materials,
      );
      const payload = { candidate, assets: [] };
      return reply({
        preparation: {
          ...payload,
          id: `prepared-${writes.length}`,
          status: "candidate",
          createdAt: project.createdAt,
          digest: createHash("sha256")
            .update(playoutOutputPreparationPayload(payload))
            .digest("hex"),
        },
      });
    }
    if (path.endsWith("/stage")) return reply({ staged: true });
    if (path.endsWith("/commands"))
      // The fixture checks submission and rejects it; no renderer executes output.
      return route.fulfill({
        status: 409,
        json: { error: { code: "playout_renderer_not_ready" } },
      });
    if (request.method() === "GET" && path === "/workspace-api/whiteboards")
      return route.fulfill({ json: { items: [], nextCursor: null } });
    if (
      request.method() === "GET" &&
      path === "/workspace-api/html-publications"
    )
      return route.fulfill({ json: { items: [], nextCursor: null } });
    if (
      path.startsWith(
        `/workspace-api/playout-projects/${project.id}/html-card-states`,
      )
    ) {
      if (request.method() === "GET")
        return route.fulfill({ json: { items: [] } });
      if (request.method() === "PUT")
        return route.fulfill({
          json: {
            blockId: path.split("/").pop() ?? "block",
            state: request.postDataJSON() ?? {},
            updatedAt: project.updatedAt,
          },
        });
      if (request.method() === "DELETE")
        return route.fulfill({ status: 204, body: "" });
    }
    throw Error(`Unexpected workspace request: ${request.method()} ${path}`);
  });
  await page.route("**/playout-workspace-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-workspace.tsx"></script></body></html>',
    }),
  );
  await page.goto("/playout-workspace-fixture/");
  await expect(page.locator(".playout-timeline")).toBeVisible();
  const commands = () =>
    writes.filter((write) => write.path.endsWith("/commands"));
  const modeWrites = () =>
    writes.filter((write) => write.path.endsWith("/mode"));
  const claim = async () => {
    await page.getByRole("button", { name: "조작하기", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "조작 중", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("radio", { name: "본방송", exact: true }),
    ).toBeEnabled();
    // Claim also refreshes the controller and focuses the timeline after its response.
    await expect(page.locator(".playout-timeline")).toBeFocused();
  };
  return {
    errors,
    writes,
    sessions,
    createSession,
    commands,
    modeWrites,
    claim,
  };
}

test("mode arrows and panel separators keep their own focus and never seek PVW or send output", async ({
  page,
}) => {
  const state = await workspace(page);
  await state.claim();
  const gu = page.getByLabel("미리보기 위치", { exact: true });
  const live = page.getByRole("radio", { name: "본방송", exact: true });
  await page.getByRole("radio", { name: "리허설", exact: true }).focus();
  await page.keyboard.down("ArrowRight");
  await expect(live).toBeChecked();
  await page.keyboard.up("ArrowRight");
  await expect(live).toBeFocused();
  await expect(gu).toHaveValue("0");
  // Selection is acknowledged before the controller/lease refresh unlocks the next change.
  await expect(live).toBeEnabled();
  await page.keyboard.down("ArrowLeft");
  await expect(
    page.getByRole("radio", { name: "리허설", exact: true }),
  ).toBeChecked();
  await page.keyboard.up("ArrowLeft");
  await expect(gu).toHaveValue("0");

  await pickWorkspaceView(page, "작업 수정");
  for (const side of ["왼쪽", "오른쪽"]) {
    const separator = page.getByRole("separator", {
      name: `${side} 패널 너비 조절`,
      exact: true,
    });
    const before = Number(await separator.getAttribute("aria-valuenow"));
    await separator.press("ArrowRight");
    await expect(separator).toHaveAttribute(
      "aria-valuenow",
      String(before + (side === "왼쪽" ? 10 : -10)),
    );
    await expect(separator).toBeFocused();
    await expect(gu).toHaveValue("0");
  }
  await page.locator(".playout-playhead-handle").press("ArrowRight");
  await expect(gu).toHaveValue("1");
  expect(state.commands()).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("qualified readers can submit Space while project editing stays disabled", async ({
  page,
}) => {
  const state = await workspace(page, { canEdit: false, eligible: true });
  await state.claim();
  await expect(page.getByText("읽기 전용", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "시퀀스 이름 변경", exact: true }),
  ).toBeDisabled();
  await page.getByLabel("미리보기 위치", { exact: true }).fill("1");
  await page.locator(".playout-playhead-handle").press("Space");
  await expect.poll(() => state.commands().length).toBe(1);
  expect(state.commands()[0]?.body.command?.kind).toBe("position");
  expect(state.commands()[0]?.path).toContain("/workspace-output/commands");
  expect(state.errors).toEqual([]);
});

test("unqualified viewers can seek PVW but cannot submit output", async ({
  page,
}) => {
  const state = await workspace(page, { canEdit: false, eligible: false });
  await expect(
    page.getByRole("button", { name: "조작하기", exact: true }),
  ).toBeDisabled();
  await page.locator(".playout-playhead-handle").press("ArrowRight");
  await expect(page.getByLabel("미리보기 위치", { exact: true })).toHaveValue(
    "1",
  );
  await page.locator(".playout-playhead-handle").press("Space");
  expect(state.commands()).toEqual([]);
  expect(state.modeWrites()).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("a rejected mode change retains live control and can be attempted again", async ({
  page,
}) => {
  const state = await workspace(page);
  await state.claim();
  const live = page.getByRole("radio", { name: "본방송", exact: true });
  const rehearsal = page.getByRole("radio", { name: "리허설", exact: true });
  await live.click();
  await expect(live).toBeChecked();
  await expect(rehearsal).toBeEnabled();
  await page.route("**/workspace-api/**/sessions/*/mode", async (route) => {
    if (route.request().method() === "POST")
      await route.fulfill({
        status: 409,
        json: { error: { code: "revision_conflict" } },
      });
    else await route.fallback();
  });
  await rehearsal.click();
  await expect(page.locator(".playout-alert-band")).toBeVisible();
  await expect(live).toBeChecked();
  await expect(rehearsal).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "송출 중단", exact: true }),
  ).toBeEnabled();
  expect(state.commands()).toEqual([]);
  await page.unroute("**/workspace-api/**/sessions/*/mode");
  await rehearsal.click();
  await expect(rehearsal).toBeChecked();
  await expect(live).toBeEnabled();
  expect(state.errors).toEqual([]);
});

test("a lost mode response discovers the server mode and resolves the same request", async ({
  page,
}) => {
  const state = await workspace(page);
  await state.claim();
  let loseReply = true;
  await page.route("**/workspace-api/**/sessions/*/mode", async (route) => {
    if (route.request().method() === "POST" && loseReply) {
      loseReply = false;
      state.createSession("live");
      await route.fulfill({
        status: 503,
        json: { error: { code: "unavailable" } },
      });
    } else await route.fallback();
  });
  await page.getByRole("radio", { name: "본방송", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "결과 확인", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("radio", { name: "본방송", exact: true }),
  ).toBeChecked();
  await expect(
    page.getByRole("button", { name: "송출 중단", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "결과 확인", exact: true }).click();
  await expect(
    page.getByRole("radio", { name: "본방송", exact: true }),
  ).toBeChecked();
  await expect(
    page.getByRole("radio", { name: "리허설", exact: true }),
  ).toBeEnabled();
  const attempts = state
    .modeWrites()
    .filter((write) => write.body.kind === "live");
  expect(attempts).toHaveLength(2);
  expect(attempts[0]?.key).toBeTruthy();
  expect(attempts[0]?.key).toBe(attempts[1]?.key);
  expect(state.commands()).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("a mismatched destination cannot replace the current output and a valid retry can switch", async ({
  page,
}) => {
  const state = await workspace(page);
  await state.claim();
  let mismatch = true;
  await page.route("**/workspace-api/**/sessions/*/mode", async (route) => {
    if (route.request().method() === "POST" && mismatch) {
      mismatch = false;
      const active = state.sessions.values().next().value;
      if (!active) throw Error("fixture session missing");
      const session = structuredClone(active);
      session.identity.kind = "live";
      session.identity.workspaceId = "other-workspace";
      await route.fulfill({ json: { session, serverNowMs: Date.now() } });
    } else await route.fallback();
  });
  await page.getByRole("radio", { name: "본방송", exact: true }).click();
  const retry = page.getByRole("button", { name: "결과 확인", exact: true });
  await expect(retry).toBeEnabled();
  await expect(
    page.getByRole("radio", { name: "리허설", exact: true }),
  ).toBeChecked();
  await expect(
    page.getByRole("button", { name: "송출 중단", exact: true }),
  ).toBeEnabled();
  await retry.click();
  await expect(
    page.getByRole("radio", { name: "본방송", exact: true }),
  ).toBeChecked();
  expect(state.commands()).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("emergency CUT supersedes a pending mode change and targets the original live session", async ({
  page,
}) => {
  const state = await workspace(page);
  await state.claim();
  const live = page.getByRole("radio", { name: "본방송", exact: true });
  await live.click();
  await expect(live).toBeChecked();
  await expect(
    page.getByRole("radio", { name: "리허설", exact: true }),
  ).toBeEnabled();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered = false;
  await page.route("**/workspace-api/**/sessions/*/mode", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    entered = true;
    await gate;
    await route.fulfill({
      status: 409,
      json: { error: { code: "playout_progress_conflict" } },
    });
  });
  await page.getByRole("radio", { name: "리허설", exact: true }).click();
  await expect.poll(() => entered).toBe(true);
  await expect(live).toBeChecked();
  await expect(live).toBeDisabled();
  await page.getByRole("button", { name: "송출 중단", exact: true }).click();
  await expect.poll(() => state.commands().length).toBe(1);
  expect(state.commands()[0]?.path).toContain("/workspace-output/commands");
  expect(state.commands()[0]?.body.command?.kind).toBe("cut");
  release();
  await expect(live).toBeEnabled();
  await expect(live).toBeChecked();
  expect(state.errors).toEqual([]);
});

for (const width of [1280, 1440])
  test(`long error captions stay on one line and expose their full text at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await workspace(page);
    await state.claim();
    await page.route("**/workspace-api/**/sessions/*/mode", async (route) => {
      if (route.request().method() === "POST")
        await route.fulfill({
          status: 503,
          json: { error: { code: "unavailable" } },
        });
      else await route.fallback();
    });
    await page.getByRole("radio", { name: "본방송", exact: true }).click();
    const message = page.locator(".playout-alert-message");
    await expect(message).toBeVisible();
    expect(
      await message.evaluate((node) => ({
        whiteSpace: getComputedStyle(node).whiteSpace,
        clientHeight: node.clientHeight,
        scrollHeight: node.scrollHeight,
      })),
    ).toEqual({ whiteSpace: "nowrap", clientHeight: 22, scrollHeight: 22 });
    const text = await message.innerText();
    await message.click();
    const dialog = page.getByRole("dialog", {
      name: "송출 중요 알림",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    for (const notice of text.split(" · "))
      await expect(dialog).toContainText(notice);
    expect(state.commands()).toEqual([]);
    expect(state.errors).toEqual([]);
  });

async function pickWorkspaceView(page: Page, name: string) {
  await page.getByRole("button", { name: "화면 구성", exact: true }).click();
  await page
    .getByRole("dialog", { name: "화면 구성", exact: true })
    .getByRole("button", { name, exact: true })
    .click();
  await page.keyboard.press("Escape");
}
async function panelSettings(page: Page) {
  await page.getByRole("button", { name: "화면 구성", exact: true }).click();
  return page.getByRole("dialog", { name: "화면 구성", exact: true });
}
async function personalPlayout(page: Page) {
  const personal = await page.context().newPage();
  await personal.route("**/work-preferences-fixture/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/tests/fixtures/work-preferences.tsx"></script></body></html>',
    }),
  );
  await personal.goto(
    "/work-preferences-fixture/?owner=editor&workspace=motion-session-space&section=playout",
  );
  await expect(
    personal.getByRole("heading", { name: "송출 화면 구성", exact: true }),
  ).toBeVisible();
  return personal;
}

test("one layout popover combines presets, panel visibility and saved arrangements without changing output", async ({
  page,
}) => {
  const state = await workspace(page);
  await state.claim();
  const originalOutput = structuredClone(
    state.sessions.get("rehearsal")?.observed,
  );
  const trigger = page.getByRole("button", { name: "화면 구성", exact: true });
  const menu = page.getByRole("dialog", { name: "화면 구성", exact: true });
  await expect(trigger).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "패널 열기", exact: true }),
  ).toHaveCount(0);
  await trigger.click();
  await menu.getByRole("button", { name: "HTML 제어", exact: true }).click();
  await expect(
    menu.getByRole("button", { name: "HTML 제어", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  // Exercise keyboard input while this page still owns the output lease.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Space");
  expect(state.commands()).toEqual([]);
  await menu
    .getByRole("checkbox", { name: "타임라인 표시", exact: true })
    .check();
  await expect(menu.locator(".playout-workspace-current")).toHaveText(
    "사용자 지정",
  );
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await page
    .getByRole("button", { name: "타임라인 패널 메뉴", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "나란히 보기", exact: true })
    .click();
  await trigger.click();
  await menu.getByRole("checkbox", { name: "PGM 표시", exact: true }).uncheck();
  await menu.getByLabel("배치 이름", { exact: true }).fill("사용자 지정");
  await expect(
    menu.getByRole("button", { name: "배치 저장", exact: true }),
  ).toBeDisabled();
  await menu.getByLabel("배치 이름", { exact: true }).fill("내 HTML 송출");
  await menu.getByRole("button", { name: "배치 저장", exact: true }).click();
  await expect(menu.locator(".playout-workspace-current")).toHaveText(
    "내 HTML 송출",
  );
  await expect(
    menu.getByRole("button", { name: "내 HTML 송출 · 내 배치", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await menu.getByRole("checkbox", { name: "PVW 표시", exact: true }).uncheck();
  await expect(menu.locator(".playout-workspace-current")).toHaveText(
    "사용자 지정",
  );
  await menu.getByLabel("배치 이름", { exact: true }).fill("내 HTML 송출");
  await menu.getByRole("button", { name: "덮어쓰기", exact: true }).click();
  await expect(
    menu.getByRole("button", { name: "내 HTML 송출 · 내 배치", exact: true }),
  ).toHaveCount(1);
  await menu
    .getByRole("button", { name: "기본 배치 복원", exact: true })
    .click();
  await expect(
    menu.getByRole("button", { name: "송출", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    menu.getByRole("checkbox", { name: "PGM 표시", exact: true }),
  ).toBeChecked();
  await page.keyboard.press("Escape");
  await page.reload();
  await trigger.click();
  await menu
    .getByRole("button", { name: "내 HTML 송출 · 내 배치", exact: true })
    .click();
  await expect(
    menu.getByRole("checkbox", { name: "PGM 표시", exact: true }),
  ).not.toBeChecked();
  await expect(
    menu.getByRole("checkbox", { name: "PVW 표시", exact: true }),
  ).not.toBeChecked();
  const current = await page.evaluate(
    () =>
      JSON.parse(
        localStorage.getItem(
          'webcg:playout:layout:["editor","motion-session-space"]:panels:v2',
        ) ?? "null",
      ).current,
  );
  expect(current.panels).toMatchObject({ html: "main", timeline: "secondary" });
  for (const width of [1280, 1920]) {
    await page.setViewportSize({ width, height: 720 });
    const box = await menu.boundingBox();
    if (!box) throw Error("layout popover is not visible");
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.y + box.height).toBeLessThanOrEqual(720);
    await menu.screenshot({ path: `../../.local/v2/layout-menu-${width}.png` });
  }
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowRight");
  expect(state.commands()).toEqual([]);
  expect(state.sessions.get("rehearsal")?.observed).toEqual({
    ...originalOutput,
    confirmedAtMs: expect.any(Number),
  });
  expect(state.errors).toEqual([]);
});

test("layout panel toggles can turn off the automatic wide-screen outline", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const state = await workspace(page);
  const trigger = page.getByRole("button", { name: "화면 구성", exact: true });
  const menu = page.getByRole("dialog", { name: "화면 구성", exact: true });
  await trigger.click();
  const outline = menu.getByRole("checkbox", {
    name: "방송 순서 표시",
    exact: true,
  });
  await expect(outline).toBeChecked();
  await outline.uncheck();
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-panel-body="outline"]')).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(page.locator('[data-panel-body="outline"]')).toBeHidden();
  await trigger.click();
  await menu
    .getByRole("button", { name: "기본 배치 복원", exact: true })
    .click();
  await expect(outline).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-panel-body="outline"]')).toBeVisible();
  expect(state.commands()).toEqual([]);
});

async function checkPanelBounds(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const bounds = document
          .querySelector(".panel-workspace")
          ?.getBoundingClientRect();
        if (!bounds || bounds.height < 100) return ["missing workspace"];
        const errors: string[] = [];
        for (const node of document.querySelectorAll<HTMLElement>(
          ".pw-group-heading,.pw-panel-body:not([hidden]),.pw-monitors",
        )) {
          const r = node.getBoundingClientRect();
          if (
            r.width < 1 ||
            r.height < 1 ||
            r.x < bounds.x - 1 ||
            r.y < bounds.y - 1 ||
            r.right > bounds.right + 1 ||
            r.bottom > bounds.bottom + 1
          )
            errors.push(node.className);
        }
        const header = document
          .querySelector(".app-header")
          ?.getBoundingClientRect();
        if (!header) errors.push("missing header");
        if (header)
          for (const button of document.querySelectorAll<HTMLElement>(
            ".app-header button",
          )) {
            const r = button.getBoundingClientRect();
            if (
              r.width &&
              r.height &&
              (r.y < header.y - 1 ||
                r.bottom > header.bottom + 1 ||
                r.right > innerWidth + 1)
            )
              errors.push(
                `header clipped: ${button.getAttribute("aria-label") ?? button.textContent}`,
              );
          }
        if (
          document.documentElement.scrollWidth > innerWidth + 1 ||
          document.documentElement.scrollHeight > innerHeight + 1
        )
          errors.push("page overflow");
        return errors;
      }),
    )
    .toEqual([]);
  await expect(page.locator(".playout-monitor.pvw h2")).toBeInViewport();
  await expect(page.locator(".playout-monitor.pgm")).toBeInViewport();
  await expect(
    page.getByRole("button", { name: "송출 중단", exact: true }),
  ).toBeInViewport();
}

test("product panel workspaces keep real timeline and monitor bounds at five desktop sizes", async ({
  page,
}) => {
  test.setTimeout(120000);
  const state = await workspace(page);
  for (const [width, height] of [
    [1280, 720],
    [1366, 768],
    [1440, 900],
    [1920, 1080],
    [2560, 1440],
    [854, 620],
  ]) {
    await page.setViewportSize({ width: width ?? 1280, height: height ?? 720 });
    for (const name of ["송출", "작업 수정", "변경 검토"]) {
      await pickWorkspaceView(page, name);
      await checkPanelBounds(page);
      if (width === 1440 || width === 854)
        await page.screenshot({
          path: `../../.local/v2/workspace-w1/${name}-${width}.png`,
        });
    }
  }
  expect(state.commands()).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("product drafts and runtime survive docking, folding, hidden monitors and view restoration", async ({
  page,
}) => {
  const state = await workspace(page);
  await state.claim();
  await pickWorkspaceView(page, "작업 수정");
  await page.locator(".playout-block").first().click();
  const draft = page.getByLabel("프로젝트 입력 제목", { exact: true });
  await draft.fill("패널 이동 후에도 보존할 문구");
  const frame = page.locator(".playout-monitor.pvw iframe").first();
  await expect(frame).toBeAttached();
  await frame.evaluate((node) => {
    (window as unknown as { w1Frame: Element }).w1Frame = node;
  });
  const timeline = page.locator(".playout-timeline");
  await timeline.evaluate((node) => {
    (window as unknown as { w1Timeline: Element }).w1Timeline = node;
  });
  await page
    .getByRole("button", { name: "선택 그래픽 패널 메뉴", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "하단 오른쪽로 이동", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "화면 구성", exact: true });
  await expect(draft).toHaveValue("패널 이동 후에도 보존할 문구");
  await page.setViewportSize({ width: 850, height: 620 });
  await draft.focus();
  await expect(draft).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await pickWorkspaceView(page, "송출");
  await page.getByRole("button", { name: "화면 구성", exact: true }).click();
  await page
    .getByRole("checkbox", { name: "선택 그래픽 표시", exact: true })
    .check();
  await page.keyboard.press("Escape");
  await expect(draft).toHaveValue("패널 이동 후에도 보존할 문구");
  await panelSettings(page);
  await dialog.getByLabel("PVW 표시").uncheck();
  await dialog.getByLabel("PGM 표시").uncheck();
  await page.keyboard.press("Escape");
  await expect(page.locator(".playout-monitor.pvw")).toBeHidden();
  await expect(
    page.getByRole("button", { name: "송출 중단", exact: true }),
  ).toBeVisible();
  await panelSettings(page);
  await dialog.getByLabel("PVW 표시").check();
  await dialog.getByLabel("PGM 표시").check();
  await page.keyboard.press("Escape");
  expect(
    await frame.evaluate(
      (node) => node === (window as unknown as { w1Frame: Element }).w1Frame,
    ),
  ).toBe(true);
  expect(
    await timeline.evaluate(
      (node) =>
        node === (window as unknown as { w1Timeline: Element }).w1Timeline,
    ),
  ).toBe(true);
  await page
    .getByRole("separator", {
      name: "모니터와 타임라인 영역 조절",
      exact: true,
    })
    .press("Space");
  expect(state.commands()).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("product named layouts and legacy device settings migrate without touching output", async ({
  page,
}) => {
  const legacyKey = 'webcg:playout:layout:["editor","motion-session-space"]';
  await page.addInitScript(
    ({ key }) => {
      if (window.top !== window || localStorage.getItem(key)) return;
      localStorage.setItem(
        key,
        JSON.stringify({
          current: {
            panels: {
              outline: "left",
              inspector: "right",
              changes: "hidden",
              history: "bottom",
              markers: "hidden",
            },
            left: 260,
            right: 340,
            monitors: 300,
            timeline: 300,
            pvw: true,
            pgm: true,
          },
          saved: [
            {
              name: "기존 개인 배치",
              layout: {
                panels: {
                  outline: "hidden",
                  inspector: "right",
                  changes: "hidden",
                  history: "hidden",
                  markers: "hidden",
                },
                left: 260,
                right: 340,
                monitors: 300,
                timeline: 300,
                pvw: true,
                pgm: false,
              },
            },
          ],
        }),
      );
    },
    { key: legacyKey },
  );
  const state = await workspace(page);
  const old = await page.evaluate(
    (key) => localStorage.getItem(key),
    legacyKey,
  );
  await expect(page.locator('[data-panel-body="outline"]')).toBeVisible();
  await expect(page.locator('[data-panel-body="history"]')).toBeVisible();
  const personal = await personalPlayout(page);
  const dialog = personal.getByRole("region", {
    name: "송출 화면 구성",
    exact: true,
  });
  await dialog
    .getByRole("button", { name: "기존 개인 배치 불러오기", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".playout-monitor.pgm")).toBeHidden();
  await personal.bringToFront();
  await dialog.getByLabel("배치 이름", { exact: true }).fill("새 복합 배치");
  await dialog.getByRole("button", { name: "배치 저장", exact: true }).click();
  await dialog
    .getByRole("button", { name: "새 복합 배치 배치 이름 변경", exact: true })
    .click();
  await dialog
    .getByLabel("배치 새 이름", { exact: true })
    .fill("나의 송출 보기");
  await dialog
    .getByRole("button", { name: "이름 변경 적용", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await page.reload();
  await pickWorkspaceView(page, "나의 송출 보기 · 내 배치");
  await expect(page.locator(".playout-monitor.pgm")).toBeHidden();
  expect(
    await page.evaluate((key) => localStorage.getItem(key), legacyKey),
  ).toBe(old);
  expect(state.commands()).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("HTML TAKE waits for an output connection and reports a renderer race without an authoring conflict", async ({
  page,
}) => {
  const state = await workspace(page);
  await state.claim();
  await page.getByRole("button", { name: "화면 구성", exact: true }).click();
  await page
    .getByRole("dialog", { name: "화면 구성", exact: true })
    .getByRole("button", { name: "HTML 제어", exact: true })
    .click();
  await page.keyboard.press("Escape");
  const card = page.locator(".html-graphic-card").first();
  const session = state.sessions.get("rehearsal");
  if (!session) throw Error("missing fixture session");
  const renderer = session.renderer;
  session.renderer = null;
  session.revision++;
  await expect(
    card.getByRole("button", { name: "출력 연결 필요", exact: true }),
  ).toBeDisabled();
  await expect(
    card.getByText("출력창을 열거나 다시 연결한 뒤 송출하세요.", {
      exact: true,
    }),
  ).toBeVisible();
  expect(state.commands()).toHaveLength(0);
  session.renderer = renderer;
  session.revision++;
  await card.getByRole("button", { name: "PVW 보기", exact: true }).click();
  await expect(
    card.getByRole("button", { name: "PVW → PGM", exact: true }),
  ).toBeEnabled();
  await card.getByRole("button", { name: "PVW → PGM", exact: true }).click();
  await expect(
    card.getByText(
      "출력창의 연결 또는 준비 완료를 확인하지 못했습니다. 출력창을 열거나 다시 연결한 뒤 송출하세요.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    page.getByText(
      "다른 곳에서 원본이 수정되었습니다. 서버 내용과 내 변경을 비교하세요.",
      { exact: true },
    ),
  ).toHaveCount(0);
  expect(state.commands()).toHaveLength(1);
  expect(state.errors).toEqual([]);
});
