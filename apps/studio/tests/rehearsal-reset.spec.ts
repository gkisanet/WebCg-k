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

test("rehearsal reset retries a lost receipt, waits for blank output, and preserves editing and control", async ({
  page,
}) => {
  const f = htmlTransitionFixture();
  const hash = (snapshot: typeof f.blank) =>
    createHash("sha256")
      .update(playoutOutputSnapshotKey(snapshot))
      .digest("hex");
  const session = playoutExecutionSessionSchema.parse({
    identity: {
      workspaceId: f.project.workspaceId,
      projectId: f.project.id,
      sessionId: "reset-session",
      runId: "reset-run",
      outputId: "reset-output",
      profile: "hd",
      kind: "rehearsal",
      bindingRevision: 1,
    },
    revision: 1,
    sequence: 0,
    progress: 0,
    lease: createPlayoutLease(),
    armedSequence: {
      id: f.project.sequences[0]?.id ?? "missing-sequence",
      revision: 1,
      projectRevision: f.project.revision,
    },
    desired: { hash: hash(f.snapshot), snapshot: f.snapshot },
    observed: {
      hash: hash(f.snapshot),
      snapshot: f.snapshot,
      sequence: 0,
      bootId: "boot",
      confirmedAtMs: Date.now(),
    },
    renderer: null,
    pendingCommandId: null,
    reconciliationRequired: false,
    createdAtMs: Date.now(),
  });
  // Renderer is absent until the explicit restoration below. A blank HTTP
  // receipt or an old blank observation must never complete reset.
  let command: PlayoutExecutionCommand | null = null;
  const keys: string[] = [];
  const methods: string[] = [];
  let loseReply = true;
  let controllerId = "";
  let delayParticipants = false;
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((project) => {
    window.playoutControlProject = project;
  }, f.project);
  await page.route("**/control-api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const body = request.method() === "POST" ? request.postDataJSON() : null;
    const reply = (json: unknown) => route.fulfill({ json });
    if (path.endsWith("/presence"))
      return reply({ serverNowMs: Date.now(), participants: [] });
    if (!body) {
      if (path.endsWith("/controllers")) {
        if (delayParticipants)
          await new Promise((resolve) => setTimeout(resolve, 150));
        return reply({
          controllers: controllerId
            ? [
                {
                  controllerId,
                  actorId: "editor",
                  label: "조작자",
                  qualified: true,
                  lastSeenAtMs: Date.now(),
                  role: "main",
                },
              ]
            : [],
        });
      }
      if (path.includes("/commands/")) return reply({ command });
      return reply(
        path.endsWith("/sessions")
          ? { sessions: [session], serverNowMs: Date.now() }
          : { session, serverNowMs: Date.now() },
      );
    }
    if (path.endsWith("/lease")) {
      methods.push(body.kind);
      controllerId = body.controllerId;
      if (body.kind === "claim")
        session.lease = claimPlayoutLease(session.lease, {
          holder: { actorId: "editor", controllerId },
          expectedEpoch: body.expectedEpoch,
          nowMs: Date.now(),
          ttlMs: 60000,
        });
      session.revision++;
      return reply({ session, serverNowMs: Date.now() });
    }
    if (path.endsWith("/commands")) {
      expect(body.command.kind).toBe("cut");
      expect(body.command.resetRehearsal).toBe(true);
      keys.push(request.headers()["idempotency-key"] ?? "");
      command ??= {
        id: "reset-cut",
        sequence: 1,
        actorId: "editor",
        controllerId,
        epoch: session.lease.epoch,
        authorityRevision: 1,
        action: { kind: "cut", resetRehearsal: true },
        status: "accepted",
        acceptedAtMs: Date.now(),
        expiresAtMs: Date.now() + 15000,
        snapshot: f.blank,
        snapshotHash: hash(f.blank),
        rendererBootId: null,
        rendererGeneration: null,
        readyAtMs: null,
        applyUntilMs: null,
        appliedAtMs: null,
        failedAtMs: null,
        reason: null,
      };
      session.pendingCommandId = command.id;
      session.sequence = 1;
      session.revision++;
      if (loseReply) {
        loseReply = false;
        return route.abort("failed");
      }
      return reply({ session, command, serverNowMs: Date.now() });
    }
    throw Error(`Unexpected mutation: ${path}`);
  });
  await page.route("**/rehearsal-reset-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-controls.tsx"></script></body></html>',
    }),
  );
  await page.goto("/rehearsal-reset-fixture/");
  await page.getByRole("button", { name: "조작하기", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  const holder = structuredClone(session.lease.holder);
  const reset = page.getByRole("button", {
    name: /^타임라인 초기화(?: · .+)?$/,
  });
  await reset.click();
  await expect(page.getByRole("dialog")).toContainText("편집 내용");
  await page.getByRole("button", { name: "리허설 출력 끄고 초기화" }).click();
  await expect(reset).toHaveAttribute("title", /초기화 미완료/);
  await expect(reset).toBeEnabled();
  expect(
    await page.evaluate(() => window.playoutControlExecution.uncertain),
  ).toBe(true);
  await reset.click();
  await page.getByRole("button", { name: "초기화 다시 시도" }).click();
  await expect(reset).toHaveAttribute("title", /초기화 대기/);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toBe(keys[1]);
  expect(
    await page.evaluate(() => window.playoutControlExecution.resetCount),
  ).toBe(0);
  await page.getByRole("button", { name: "출력창 메뉴", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "출력 창 열기", exact: true }),
  ).toBeEnabled();
  await page.keyboard.press("Escape");
  // Even an applied ledger entry is insufficient while the renderer is absent.
  const applied = command as unknown as PlayoutExecutionCommand;
  applied.status = "applied";
  applied.appliedAtMs = Date.now();
  session.pendingCommandId = null;
  session.observed = {
    snapshot: f.blank,
    hash: hash(f.blank),
    sequence: 1,
    bootId: "boot",
    confirmedAtMs: Date.now(),
  };
  session.revision++;
  await page.evaluate(() => window.playoutControlExecution.refresh());
  expect(
    await page.evaluate(() => window.playoutControlExecution.resetCount),
  ).toBe(0);
  session.renderer = {
    bootId: "boot",
    generation: 1,
    restored: true,
    lastSeenAtMs: Date.now(),
  };
  session.progress++;
  session.rehearsalStartSequence = applied.sequence;
  session.revision++;
  delayParticipants = true;
  // Completion can arrive while resolve is still awaiting its participant read.
  await page.evaluate(() => window.playoutControlExecution.resolve());
  await expect(reset).toHaveAttribute("title", /초기화 완료/);
  expect(
    await page.evaluate(() => window.playoutControlExecution.resetCount),
  ).toBe(1);
  expect(
    await page.evaluate(
      () => window.playoutControlExecution.localPgm.snapshot().active,
    ),
  ).toBeNull();
  expect(await page.evaluate(() => window.playoutControlProject)).toEqual(
    f.project,
  );
  expect(session.lease.holder).toEqual(holder);
  expect(methods).not.toContain("release");
  expect(errors).toEqual([]);
});
