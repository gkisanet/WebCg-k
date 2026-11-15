import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  buildPlayoutOutputCandidate,
  claimPlayoutLease,
  createPlayoutLease,
  createPlayoutOutputSnapshot,
  type PlayoutExecutionSession,
  playoutExecutionSessionSchema,
  playoutOutputPreparationPayload,
  playoutOutputSnapshotKey,
  releasePlayoutLease,
  renewPlayoutLease,
  transferPlayoutLease,
} from "@webcg/contracts";
import { htmlTransitionFixture } from "../../../tests/v2/fixtures/html-transitions";

test("controls preserve ownership and PVW preparation is reused only on explicit TAKE", async ({
  page,
}) => {
  const project = htmlTransitionFixture().project;
  const sessions: PlayoutExecutionSession[] = [];
  const controllers = new Map<
    string,
    {
      controllerId: string;
      actorId: string;
      label: string;
      qualified: boolean;
      lastSeenAtMs: number;
      role: "main" | "backup";
    }
  >();
  const writes: string[] = [];
  const preparations: string[] = [];
  const stages: Array<{ preparationId: string }> = [];
  const outputCommands: Array<{ command: { preparationId: string } }> = [];
  const errors: string[] = [];
  let finishCommand: () => void = () => {};
  const commandGate = new Promise<void>((resolve) => {
    finishCommand = resolve;
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript((value) => {
    window.playoutControlProject = value;
  }, project);
  await page.route("**/control-api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const body = request.method() === "POST" ? request.postDataJSON() : null;
    let session = sessions.find((s) =>
      path.includes(`/${s.identity.sessionId}`),
    );
    const reply = (json: unknown) => route.fulfill({ json });
    if (path.endsWith("/presence"))
      return reply({ serverNowMs: Date.now(), participants: [] });
    if (path.endsWith("/output-preparations") && body) {
      const candidate = buildPlayoutOutputCandidate(
        project,
        body,
        htmlTransitionFixture().materials,
      );
      const payload = { candidate, assets: [] };
      const id = `prepared-${preparations.length + 1}`;
      preparations.push(id);
      return reply({
        preparation: {
          ...payload,
          id,
          status: "candidate",
          createdAt: project.createdAt,
          digest: createHash("sha256")
            .update(playoutOutputPreparationPayload(payload))
            .digest("hex"),
        },
      });
    }
    if (path.endsWith("/stage") && body) {
      stages.push(body);
      return reply({ staged: true });
    }
    if (path.endsWith("/commands") && body) {
      outputCommands.push(body);
      await commandGate;
      // Renderer presence below is an API double. This control fixture does
      // not render frames or claim that output application succeeded.
      return route.fulfill({
        status: 409,
        json: { error: { code: "playout_renderer_not_ready" } },
      });
    }
    if (request.method() === "GET") {
      if (path.endsWith("/controllers"))
        return reply({ controllers: [...controllers.values()] });
      return reply({
        ...(session ? { session } : { sessions }),
        serverNowMs: Date.now(),
      });
    }
    writes.push(body.kind ?? "create");
    if (path.endsWith("/sessions")) {
      session = sessions.find((s) => s.identity.kind === body.kind);
      if (!session) {
        const snapshot = createPlayoutOutputSnapshot({
          workspaceId: project.workspaceId,
          projectId: project.id,
          profile: "hd",
        });
        const hash = createHash("sha256")
          .update(playoutOutputSnapshotKey(snapshot))
          .digest("hex");
        session = playoutExecutionSessionSchema.parse({
          identity: {
            workspaceId: project.workspaceId,
            projectId: project.id,
            sessionId: `session-${body.kind}`,
            runId: `run-${body.kind}`,
            outputId: `output-${body.kind}`,
            profile: "hd",
            kind: body.kind,
            bindingRevision: 1,
          },
          revision: 1,
          sequence: 0,
          progress: 0,
          lease: structuredClone(sessions[0]?.lease ?? createPlayoutLease()),
          armedSequence: {
            id: project.sequences[0]?.id ?? "sequence-missing",
            revision: 1,
            projectRevision: project.revision,
          },
          desired: { hash, snapshot },
          observed: {
            hash,
            snapshot,
            sequence: 0,
            bootId: "control-fixture-renderer",
            confirmedAtMs: Date.now(),
          },
          // Staging requires a restored renderer. Model that prerequisite;
          // the product correctly skips /stage when renderer is null.
          renderer: {
            bootId: "control-fixture-renderer",
            generation: 1,
            lastSeenAtMs: Date.now(),
            restored: true,
          },
          pendingCommandId: null,
          reconciliationRequired: false,
          createdAtMs: Date.now(),
        });
        sessions.push(session);
      }
    } else if (path.endsWith("/mode") && session) {
      session.identity.kind = body.kind;
      session.revision++;
    } else if (path.endsWith("/lease") && session) {
      const holder = { actorId: "editor", controllerId: body.controllerId };
      controllers.set(body.controllerId, {
        ...holder,
        label: "예시 조작자",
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
      if (body.kind === "transfer") {
        const target = controllers.get(body.targetControllerId);
        if (!target) throw Error("Missing transfer target");
        session.lease = transferPlayoutLease(session.lease, {
          ...assertion,
          target: {
            actorId: target.actorId,
            controllerId: target.controllerId,
          },
        });
      }
      if (body.kind === "request")
        session.controlRequests = [{ ...holder, requestedAtMs: Date.now() }];
      if (body.kind === "cancel-request") session.controlRequests = [];
      if (body.kind === "claim")
        session.lease = claimPlayoutLease(session.lease, assertion);
      if (body.kind === "renew")
        session.lease = renewPlayoutLease(session.lease, assertion);
      if (body.kind === "release")
        session.lease = releasePlayoutLease(session.lease, {
          holder,
          expectedEpoch: body.expectedEpoch,
          nowMs: Date.now(),
        });
      for (const other of sessions) {
        other.lease = structuredClone(session.lease);
        other.controlRequests = structuredClone(session.controlRequests ?? []);
        other.revision++;
      }
    } else throw Error(`Unexpected output write: ${path}`);
    return reply({ session, serverNowMs: Date.now() });
  });
  await page.route("**/playout-controls-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-controls.tsx"></script></body></html>',
    }),
  );
  await page.goto("/playout-controls-fixture/");
  await expect(
    page.getByRole("button", { name: "조작하기", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".playout-operator-status, .playout-output-status"),
  ).toHaveCount(0);
  await expect(
    page.getByRole("radio", { name: "본방송", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "조작하기", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  expect(sessions[0]?.lease.holder).not.toBeNull();
  const holder = sessions[0]?.lease.holder;
  await page.getByRole("radio", { name: "본방송", exact: true }).click();
  await expect(
    page.getByRole("radio", { name: "본방송", exact: true }),
  ).toBeChecked();
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  expect(
    sessions.find((s) => s.identity.kind === "live")?.lease.holder,
  ).toEqual(holder);
  expect(sessions.every((s) => s.observed.snapshot.layers.length === 0)).toBe(
    true,
  );
  await expect(
    page.getByRole("button", { name: "출력 설정", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "작업 설정" });
  const categories = settings.getByRole("navigation", { name: "설정 분류" });
  await settings.getByLabel("배치 이름").fill("내 송출 배치");
  await categories
    .getByRole("button", { name: "패널·모니터", exact: true })
    .click();
  await settings.getByLabel("방송 순서 패널 위치").selectOption("right");
  await categories
    .getByRole("button", { name: "작업공간·배치", exact: true })
    .click();
  await expect(settings.getByLabel("배치 이름")).toHaveValue("내 송출 배치");
  await settings
    .getByRole("button", { name: "배치 저장", exact: true })
    .click();
  await expect(
    settings.getByRole("button", {
      name: "내 송출 배치 불러오기",
      exact: true,
    }),
  ).toBeVisible();
  await categories
    .getByRole("button", { name: "출력·조작권", exact: true })
    .click();
  await expect(
    settings.getByLabel("출력 크기", { exact: true }),
  ).toBeDisabled();
  await expect(page.getByText("조작 가능 사용자 관리")).toHaveCount(0);
  await page.screenshot({
    path: "../../.local/v2/playout-workflow/output-settings.png",
  });
  await page.keyboard.press("Escape");
  await page.screenshot({
    path: "../../.local/v2/playout-workflow/controls.png",
  });
  await page.getByRole("button", { name: "조작 중", exact: true }).click();
  await expect(
    page.getByRole("menu", { name: "조작 중", exact: true }),
  ).toBeVisible();
  expect(sessions[0]?.lease.holder).toEqual(holder);
  await page
    .getByRole("menuitem", { name: "조작권 내려놓기", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "조작하기", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "조작하기", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  expect(writes.filter((kind) => kind === "claim")).toHaveLength(2);
  // stage requires a restored renderer. Execution below is still a controlled
  // rejection, so this readiness fixture does not assert real output success.
  const warmingSession = sessions[0];
  if (!warmingSession) throw Error("missing session");
  // Keep an existing renderer identity stable while preparation is in flight.
  warmingSession.renderer ??= {
    bootId: "fixture-renderer",
    generation: 1,
    restored: true,
    lastSeenAtMs: Date.now(),
  };
  await expect
    .poll(() =>
      page.evaluate(
        () => window.playoutControlExecution.session?.renderer?.restored,
      ),
    )
    .toBe(true);
  await page.evaluate(() => {
    const sequence = window.playoutControlProject.sequences[0];
    if (!sequence?.blocks[0]) throw Error("missing fixture position");
    window.playoutControlExecution.warmPosition({
      sequenceId: sequence.id,
      positionGu: sequence.blocks[0].startGu,
    });
  });
  await expect.poll(() => preparations.length).toBe(1);
  expect(outputCommands).toHaveLength(0);
  await expect.poll(() => stages.length).toBe(1);
  expect(stages[0]?.preparationId).toBe(preparations[0]);
  const renewalsBeforeTake = writes.filter((kind) => kind === "renew").length;
  await page.evaluate(() => {
    const sequence = window.playoutControlProject.sequences[0];
    if (!sequence?.blocks[0]) throw Error("missing fixture position");
    void window.playoutControlExecution.takePosition(
      sequence.id,
      sequence.blocks[0].startGu,
    );
  });
  await expect.poll(() => outputCommands.length).toBe(1);
  await expect
    .poll(() => writes.filter((kind) => kind === "renew").length, {
      timeout: 8000,
    })
    .toBeGreaterThan(renewalsBeforeTake);
  expect(await page.evaluate(() => window.playoutControlExecution.busy)).toBe(
    true,
  );
  finishCommand();
  await expect
    .poll(() => page.evaluate(() => window.playoutControlExecution.busy))
    .toBe(false);
  const commandError = await page.evaluate(
    () => window.playoutControlExecution.error,
  );
  expect(commandError).not.toBe("");
  await page.evaluate(() => window.playoutControlExecution.refresh());
  expect(await page.evaluate(() => window.playoutControlExecution.error)).toBe(
    commandError,
  );
  expect(preparations).toHaveLength(1);
  expect(outputCommands[0]?.command.preparationId).toBe(preparations[0]);
  await page.evaluate(() => {
    const sequence = window.playoutControlProject.sequences[0];
    if (!sequence?.blocks[0]) throw Error("missing fixture position");
    window.playoutControlExecution.warmPosition({
      sequenceId: sequence.id,
      positionGu: sequence.blocks[0].startGu,
    });
  });
  await expect.poll(() => preparations.length).toBe(2);
  expect(outputCommands).toHaveLength(1);
  const requester = {
    controllerId: "backup-window",
    actorId: "backup-editor",
    label: "다른 조작자",
    qualified: true,
    lastSeenAtMs: Date.now(),
    role: "backup" as const,
  };
  controllers.set(requester.controllerId, requester);
  for (const session of sessions)
    session.controlRequests = [
      {
        controllerId: requester.controllerId,
        actorId: requester.actorId,
        requestedAtMs: Date.now(),
      },
    ];
  await page.evaluate(() => window.playoutControlExecution.refresh());
  await page.getByRole("button", { name: "조작 중", exact: true }).click();
  await expect(
    page.getByRole("menuitem", {
      name: "다른 조작자님에게 넘겨주기",
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole("menuitem", { name: "다른 조작자님에게 넘겨주기", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "조작 요청", exact: true }),
  ).toBeVisible();
  expect(
    sessions.find((s) => s.identity.kind === "live")?.lease.holder
      ?.controllerId,
  ).toBe(requester.controllerId);
  await page.getByRole("button", { name: "조작 요청", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "요청 취소", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "요청 취소", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "조작 요청", exact: true }),
  ).toBeVisible();
  expect(outputCommands).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("connection errors appear once in the band and clear after a successful read without writing output", async ({
  page,
}) => {
  let offline = true;
  const writes: string[] = [];
  await page.addInitScript((project) => {
    window.playoutControlProject = project;
  }, htmlTransitionFixture().project);
  await page.route("**/control-api/**", (route) => {
    if (route.request().url().endsWith("/presence"))
      return route.fulfill({
        json: { serverNowMs: Date.now(), participants: [] },
      });
    if (route.request().method() !== "GET") writes.push(route.request().url());
    return offline
      ? route.abort("connectionfailed")
      : route.fulfill({ json: { sessions: [], serverNowMs: Date.now() } });
  });
  await page.route("**/playout-alert-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-controls.tsx"></script></body></html>',
    }),
  );
  await page.goto("/playout-alert-fixture/");
  const message =
    "서버에 연결하지 못했습니다. 현재 작업을 유지하고 다시 시도하세요.";
  const band = page.locator(".playout-alert-band");
  await expect(band).toContainText(message);
  await expect(page.getByRole("alert")).toHaveCount(1);
  await expect(page.locator("header")).not.toContainText(message);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(band).toHaveCSS("animation-name", "none");
  const details = band.getByRole("button", { name: /^알림 전체 보기/ });
  await details.click();
  await expect(
    page.getByRole("dialog", { name: "송출 중요 알림", exact: true }),
  ).toContainText(message);
  await page.keyboard.press("Escape");
  await expect(details).toBeFocused();
  offline = false;
  await band
    .getByRole("button", { name: "연결 다시 확인", exact: true })
    .click();
  await expect(band).toHaveCount(0);
  await expect(page.locator(".playout-alert-slot")).toHaveCSS("height", "28px");
  offline = true;
  await expect(band).toContainText(message);
  await band.getByRole("button", { name: /^알림 전체 보기/ }).click();
  offline = false;
  await expect(
    page.getByRole("dialog", { name: "송출 중요 알림", exact: true }),
  ).toHaveCount(0);
  offline = true;
  await expect(band).toContainText(message);
  await expect(
    page.getByRole("dialog", { name: "송출 중요 알림", exact: true }),
  ).toHaveCount(0);
  expect(writes).toEqual([]);
});
