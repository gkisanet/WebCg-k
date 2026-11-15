import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  claimPlayoutLease,
  createPlayoutLease,
  type PlayoutExecutionCommand,
  playoutExecutionSessionSchema,
  playoutOutputSnapshotKey,
} from "@webcg/contracts";
import { htmlTransitionFixture } from "../../../tests/v2/fixtures/html-transitions";

test.beforeEach(async ({ page }) => {
  const data = htmlTransitionFixture();
  const now = Date.now();
  const sequence = data.project.sequences[0];
  if (!sequence) throw Error("Missing fixture sequence");
  const hash = createHash("sha256")
    .update(playoutOutputSnapshotKey(data.snapshot))
    .digest("hex");
  const session = playoutExecutionSessionSchema.parse({
    identity: {
      workspaceId: data.project.workspaceId,
      projectId: data.project.id,
      sessionId: "transport-session",
      runId: "transport-run",
      outputId: "transport-output",
      profile: "hd",
      kind: "rehearsal",
      bindingRevision: 1,
    },
    revision: 1,
    sequence: 0,
    progress: 0,
    lease: claimPlayoutLease(createPlayoutLease(), {
      holder: { actorId: "editor", controllerId: "window" },
      expectedEpoch: 0,
      nowMs: now,
      ttlMs: 60000,
    }),
    armedSequence: {
      id: sequence.id,
      revision: sequence.revision,
      projectRevision: data.project.revision,
    },
    desired: { hash, snapshot: data.snapshot },
    observed: {
      hash,
      snapshot: data.snapshot,
      sequence: 0,
      bootId: "renderer",
      confirmedAtMs: now,
    },
    renderer: {
      bootId: "renderer",
      generation: 1,
      restored: true,
      lastSeenAtMs: now,
    },
    pendingCommandId: null,
    reconciliationRequired: false,
    createdAtMs: now,
  });
  await page.addInitScript(
    (fixture) => {
      window.transportFixture = fixture;
      window.transportCalls = [];
    },
    {
      project: data.project,
      session,
      preparation: data.preparation,
    },
  );
  await page.route("**/transport-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-transport.tsx"></script></body></html>',
    }),
  );
  await page.goto("/transport-fixture/");
});

test("removes monitor action buttons and opens output inspection without sending a command", async ({
  page,
}) => {
  const actions = page.getByRole("region", {
    name: "리허설 출력 조작",
    exact: true,
  });
  await expect(actions.getByRole("button")).toHaveCount(1);
  await expect(actions.getByText("PGM", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "화면 적용", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "프로젝트 즉시 끄기", exact: true }),
  ).toHaveCount(0);
  await expect(
    page
      .locator("header")
      .getByRole("button", { name: "송출 중단", exact: true }),
  ).toBeVisible();
  const details = page.getByRole("button", {
    name: "출력 세부 조작",
    exact: true,
  });
  await details.click();
  await page.getByRole("menuitem", { name: /출력 그래픽 목록/ }).click();
  const dialog = page.getByRole("dialog", { name: "출력 그래픽", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: /개별 OUT/ })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(details).toBeFocused();
  expect(
    await page.evaluate(() => window.transportCalls.map((call) => call.action)),
  ).toEqual([]);
});

test("keeps update comparison mounted outside the menu and targets selected OUT and project CUT", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const details = page.getByRole("button", {
    name: "출력 세부 조작",
    exact: true,
  });
  await details.click();
  await page
    .getByRole("menuitem", { name: "출력 내용 갱신", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "출력 내용 갱신",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(
    "현재 출력과 저장된 입력·보정이 같습니다.",
  );
  await page.keyboard.press("Escape");
  await expect(details).toBeFocused();
  await details.click();
  await page
    .getByRole("menuitem", { name: "선택 그래픽 OUT", exact: true })
    .click();
  await page.getByRole("button", { name: "송출 중단", exact: true }).click();
  const calls = await page.evaluate(() => window.transportCalls);
  expect(calls.map((call) => call.action)).toEqual(["prepare", "out", "cut"]);
  expect(calls[1]?.args).toEqual([htmlTransitionFixture().block.id]);
  expect(errors).toEqual([]);
});

test("blocks drafts and non-owner output changes while retaining header emergency stop and inspection", async ({
  page,
}) => {
  await page
    .getByRole("button", { name: "미적용 입력 전환", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "송출 중단", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("button", { name: "출력 세부 조작", exact: true })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "출력 내용 갱신", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("menuitem", { name: "선택 그래픽 OUT", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "미적용 입력 전환", exact: true })
    .click();
  await page.getByRole("button", { name: "조작권 전환", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "송출 중단", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "출력 세부 조작", exact: true })
    .click();
  await expect(
    page.getByRole("menuitem", { name: /출력 그래픽 목록/ }),
  ).toBeEnabled();
  await expect(
    page.getByRole("menuitem", { name: "출력 내용 갱신", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("menuitem", { name: "선택 그래픽 OUT", exact: true }),
  ).toBeDisabled();
  expect(await page.evaluate(() => window.transportCalls)).toEqual([]);
});

test("groups mode and fixed actions; keyboard mode selection sends no output command", async ({
  page,
}) => {
  const control = page.getByRole("group", { name: "출력 제어", exact: true });
  await expect(
    control.getByRole("radiogroup", { name: "출력 모드" }),
  ).toBeVisible();
  await expect(
    control.getByRole("radio", { name: "리허설", exact: true }),
  ).toBeChecked();
  await expect(control.getByRole("status")).toHaveCount(0);
  await expect(
    control.getByRole("button", { name: "송출 중단", exact: true }),
  ).toHaveText("송출 중단");
  await control.getByRole("radio", { name: "리허설", exact: true }).focus();
  await page.keyboard.down("ArrowRight");
  await expect(
    control.getByRole("radio", { name: "본방송", exact: true }),
  ).toBeChecked();
  await page.keyboard.up("ArrowRight");
  await expect(control.getByRole("status")).toHaveCount(0);
  await expect(
    control.getByRole("button", { name: "송출 중단", exact: true }),
  ).toHaveText("송출 중단");
  await control.getByRole("radio", { name: "본방송", exact: true }).click();
  expect(
    await page.evaluate(() => window.transportCalls.map((c) => c.action)),
  ).toEqual(["mode"]);
});

test("keeps the stop label fixed and blocks duplicates until CUT applies", async ({
  page,
}) => {
  const control = page.getByRole("group", { name: "출력 제어", exact: true });
  await page.evaluate(() => window.transportSetExecution({ cutBusy: true }));
  await expect(control.getByRole("status")).toHaveCount(0);
  await expect(
    control.getByRole("button", { name: "송출 중단", exact: true }),
  ).toHaveText("송출 중단");
  await expect(
    control.getByRole("button", { name: "송출 중단", exact: true }),
  ).toBeDisabled();
  await page.evaluate(() => {
    const s = structuredClone(window.transportFixture.session);
    const empty = {
      ...s.observed.snapshot,
      layers: [],
      paintOrder: [],
      assets: [],
    };
    const hash = "b".repeat(64);
    const command: PlayoutExecutionCommand = {
      id: "cut-request",
      sequence: s.sequence + 1,
      actorId: "editor",
      controllerId: "window",
      epoch: s.lease.epoch,
      authorityRevision: 0,
      action: { kind: "cut" },
      status: "accepted",
      acceptedAtMs: Date.now(),
      expiresAtMs: Date.now() + 15000,
      snapshotHash: hash,
      snapshot: empty,
      rendererBootId: "renderer",
      rendererGeneration: 1,
      readyAtMs: null,
      applyUntilMs: null,
      appliedAtMs: null,
      failedAtMs: null,
      reason: null,
    };
    // Even an empty observation cannot confirm a still-pending CUT.
    window.transportSetExecution({
      cutBusy: false,
      command,
      session: {
        ...s,
        sequence: command.sequence,
        pendingCommandId: command.id,
        desired: { hash, snapshot: empty },
        observed: { ...s.observed, snapshot: empty },
      },
    });
  });
  await expect(control.getByRole("status")).toHaveCount(0);
  await expect(
    control.getByRole("button", { name: "송출 중단", exact: true }),
  ).toHaveText("송출 중단");
  await expect(
    control.getByRole("radio", { name: "본방송", exact: true }),
  ).toBeDisabled();
  await expect(
    control.getByRole("button", { name: "송출 중단", exact: true }),
  ).toBeEnabled();
  await page.evaluate(() => {
    const s = structuredClone(window.transportFixture.session);
    const empty = {
      ...s.observed.snapshot,
      layers: [],
      paintOrder: [],
      assets: [],
    };
    const hash = "b".repeat(64);
    const command: PlayoutExecutionCommand = {
      id: "cut-request",
      sequence: s.sequence + 1,
      actorId: "editor",
      controllerId: "window",
      epoch: s.lease.epoch,
      authorityRevision: 0,
      action: { kind: "cut" },
      status: "applied",
      acceptedAtMs: Date.now(),
      expiresAtMs: Date.now() + 15000,
      snapshotHash: hash,
      snapshot: empty,
      rendererBootId: "renderer",
      rendererGeneration: 1,
      readyAtMs: Date.now(),
      applyUntilMs: Date.now() + 10000,
      appliedAtMs: Date.now(),
      failedAtMs: null,
      reason: null,
    };
    window.transportSetExecution({
      command,
      session: {
        ...s,
        sequence: command.sequence,
        progress: command.sequence,
        pendingCommandId: null,
        desired: { hash, snapshot: empty },
        observed: {
          ...s.observed,
          hash,
          snapshot: empty,
          sequence: command.sequence,
          confirmedAtMs: Date.now(),
        },
      },
    });
  });
  await expect(control.getByRole("status")).toHaveCount(0);
  await expect(
    control.getByRole("button", { name: "송출 중단", exact: true }),
  ).toHaveText("송출 중단");
  await expect(
    control.getByRole("button", { name: "송출 중단", exact: true }),
  ).toBeEnabled();
  expect(await page.evaluate(() => window.transportCalls)).toEqual([]);
});

test("keeps actions in place when connection is lost or output is uncertain", async ({
  page,
}) => {
  const control = page.getByRole("group", { name: "출력 제어", exact: true });
  await page.evaluate(() => {
    const s = structuredClone(window.transportFixture.session);
    if (s.renderer) s.renderer.lastSeenAtMs = s.createdAtMs - 6000;
    window.transportSetExecution({ session: s });
  });
  await expect(control.getByRole("status")).toHaveCount(0);
  await expect(
    control.getByRole("button", { name: "송출 중단", exact: true }),
  ).toHaveText("송출 중단");
  await page.evaluate(() => window.transportSetExecution({ uncertain: true }));
  await expect(control.getByRole("status")).toHaveCount(0);
  await expect(
    control.getByRole("button", { name: "송출 중단", exact: true }),
  ).toHaveText("송출 중단");
  expect(await page.evaluate(() => window.transportCalls)).toEqual([]);
});

for (const width of [1280, 1440, 1920]) {
  test(`keeps all output action positions stable at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const control = page.getByRole("group", { name: "출력 제어", exact: true });
    const stop = control.getByRole("button", {
      name: "송출 중단",
      exact: true,
    });
    const open = control.getByRole("button", {
      name: "출력창 메뉴",
      exact: true,
    });
    const reset = page.getByRole("button", {
      name: /^타임라인 초기화(?: · .+)?$/,
    });
    const buttons = [stop, open, reset];
    const bounds = await Promise.all(
      buttons.map((button) => button.boundingBox()),
    );
    const assertStable = async () => {
      for (const [index, button] of buttons.entries()) {
        await expect(button).toBeVisible();
        expect(await button.boundingBox()).toEqual(bounds[index]);
      }
      const box = await control.boundingBox();
      expect(box?.width).toBeLessThan(470);
    };
    await control.getByRole("radio", { name: "본방송", exact: true }).click();
    await expect(reset).toBeDisabled();
    await assertStable();
    await reset.dispatchEvent("click");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await control.getByRole("radio", { name: "리허설", exact: true }).click();
    for (const resetState of [
      "requesting",
      "waiting",
      "failed",
      "complete",
      "idle",
    ] as const) {
      await page.evaluate(
        (state) => window.transportSetExecution({ resetState: state }),
        resetState,
      );
      await expect(reset).toHaveAttribute(
        "aria-busy",
        String(resetState === "requesting" || resetState === "waiting"),
      );
      await assertStable();
    }
    await page.evaluate(() => window.transportSetExecution({ cutBusy: true }));
    await expect(stop).toBeDisabled();
    await assertStable();
    await page.evaluate(() =>
      window.transportSetExecution({ cutBusy: false, uncertain: true }),
    );
    await expect(
      control.getByRole("radio", { name: "본방송", exact: true }),
    ).toBeDisabled();
    await assertStable();
    await page.evaluate(() =>
      window.transportSetExecution({ uncertain: false }),
    );
    await open.click();
    await page
      .getByRole("menuitem", { name: "출력 창 열기", exact: true })
      .click();
    await reset.click();
    await page
      .getByRole("button", { name: "리허설 출력 끄고 초기화", exact: true })
      .click();
    expect(
      await page.evaluate(() =>
        window.transportCalls.map((call) => call.action),
      ),
    ).toEqual(["mode", "mode", "open", "reset"]);
    await page.screenshot({
      path: `.local/v2/compact-output-controls-${width}.png`,
    });
  });
}

test("groups online operators and viewers, merges windows and requires explicit handoff", async ({
  page,
}) => {
  await page.evaluate(() => {
    const base = { qualified: true, lastSeenAtMs: Date.now() };
    window.transportSetExecution({
      presence: {
        status: "connected",
        participants: [
          {
            ...base,
            actorId: "editor",
            controllerId: "window",
            label: "김",
            role: "main",
          },
          {
            ...base,
            actorId: "editor",
            controllerId: "another-window",
            label: "김",
            role: "backup",
          },
          {
            ...base,
            actorId: "backup",
            controllerId: "backup-window",
            label: "이",
            role: "backup",
          },
          {
            ...base,
            actorId: "viewer",
            controllerId: "viewer-window",
            label: "박",
            qualified: false,
            role: "viewer",
          },
        ],
      },
    });
  });
  const dashboard = page.getByRole("region", { name: "송출 운영 대시보드" });
  const operators = dashboard.getByRole("group", {
    name: "송출 담당",
    exact: true,
  });
  const viewers = dashboard.getByRole("group", {
    name: "조회 참여",
    exact: true,
  });
  await expect(operators.getByRole("button")).toHaveCount(2);
  await expect(viewers.getByRole("button")).toHaveCount(1);
  await expect(operators.getByRole("button").first()).toHaveAccessibleName(
    "김 · 나 · 현재 조작자",
  );
  await operators
    .getByRole("button", { name: "이 · 인계 가능", exact: true })
    .click();
  expect(await page.evaluate(() => window.transportCalls)).toEqual([]);
  await page
    .getByRole("button", { name: "이님에게 조작권 넘기기", exact: true })
    .click();
  expect(await page.evaluate(() => window.transportCalls)).toEqual([
    { action: "lease", args: ["transfer", "backup-window"] },
  ]);
  await viewers.getByRole("button").click();
  await expect(page.getByRole("dialog")).toContainText("조회 참여");
  await expect(
    page.getByRole("button", { name: /님에게 조작권 넘기기/ }),
  ).toHaveCount(0);
});

test("withdraws handoff when the participant leaves and never gives a viewer output control", async ({
  page,
}) => {
  await page.evaluate(() =>
    window.transportSetExecution({
      presence: {
        status: "connected",
        participants: [
          {
            actorId: "backup",
            controllerId: "backup-window",
            label: "이",
            role: "backup",
            qualified: true,
            lastSeenAtMs: Date.now(),
          },
        ],
      },
    }),
  );
  await page
    .getByRole("button", { name: "이 · 인계 가능", exact: true })
    .click();
  await page.evaluate(() =>
    window.transportSetExecution({
      presence: { status: "connected", participants: [] },
    }),
  );
  await expect(
    page.getByRole("button", { name: "이님에게 조작권 넘기기", exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole("dialog")).toContainText(
    "현재 접속을 확인할 수 없습니다.",
  );
  await page.keyboard.press("Escape");
  await expect(
    page.getByText("인계 가능자 없음", { exact: true }),
  ).toBeVisible();
  await page.evaluate(() =>
    window.transportSetExecution({
      role: "viewer",
      eligible: false,
      presence: { status: "error", participants: [] },
    }),
  );
  await expect(
    page.getByRole("button", { name: "송출 중단", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "타임라인 초기화", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByText("접속 현황 확인 불가", { exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => window.transportCalls)).toEqual([]);
});

test("keeps overflow participants accessible without expanding the dashboard", async ({
  page,
}) => {
  const dashboard = page.getByRole("region", { name: "송출 운영 대시보드" });
  const initialHeight = (await dashboard.boundingBox())?.height;
  await page.evaluate(() =>
    window.transportSetExecution({
      presence: {
        status: "connected",
        participants: Array.from({ length: 7 }, (_, i) => ({
          actorId: `v${i}`,
          controllerId: `v${i}`,
          label: `조회${i}`,
          role: "viewer",
          qualified: false,
          lastSeenAtMs: Date.now(),
        })),
      },
    }),
  );
  expect((await dashboard.boundingBox())?.height).toBe(initialHeight);
  await dashboard
    .getByRole("button", { name: "조회 참여 3명 더 보기" })
    .click();
  await page.getByRole("menuitem", { name: "조회6 · 조회 참여" }).click();
  await expect(page.getByRole("dialog")).toContainText("조회6");
  expect(await page.evaluate(() => window.transportCalls)).toEqual([]);
});

test("one output menu contains connection status, the current output window and separate 2K/4K copy actions", async ({
  page,
}) => {
  const control = page.getByRole("group", { name: "출력 제어", exact: true });
  const menu = control.getByRole("button", {
    name: "출력창 메뉴",
    exact: true,
  });
  await expect(
    control.getByRole("button", { name: "출력 주소 복사", exact: true }),
  ).toHaveCount(0);
  await menu.click();
  await expect(
    page.getByText("연결된 출력창 없음", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("menuitem", { name: "2K 출력 주소 복사", exact: true })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "2K 출력 주소 복사", exact: true }),
  ).toContainText("복사됨");
  await page
    .getByRole("menuitem", { name: "4K 출력 주소 복사", exact: true })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "4K 출력 주소 복사", exact: true }),
  ).toContainText("복사됨");
  await page
    .getByRole("menuitem", { name: "출력 창 열기", exact: true })
    .click();
  expect(await page.evaluate(() => window.transportCalls)).toEqual([
    { action: "copy", args: ["hd"] },
    { action: "copy", args: ["uhd"] },
    { action: "open", args: [] },
  ]);
  await expect(menu).toBeFocused();
  await menu.click();
  for (const theme of ["light", "dark"]) {
    await page.evaluate(
      (theme) =>
        document.documentElement.classList.toggle("dark", theme === "dark"),
      theme,
    );
    await page
      .getByRole("menu", { name: "출력창 메뉴", exact: true })
      .screenshot({ path: `.local/v2/output-menu-${theme}.png` });
  }
});
