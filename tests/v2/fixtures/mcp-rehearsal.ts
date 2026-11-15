import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect as baseExpect, chromium } from "@playwright/test";
import { playoutProjectSchema } from "@webcg/contracts";
import sharp from "sharp";
import { createServer } from "vite";

const expect = baseExpect.configure({ timeout: 30000 });
type Data = Record<string, unknown>;
type Basis = {
  identity: { sessionId: string };
  lease: { epoch: number };
  progress: number;
  observedHash: string;
};
type Command = {
  id: string;
  sequence: number;
  status: string;
  action: { kind: string };
  snapshotHash: string;
  reason: string | null;
};
export const rehearsalToolNames = [
  "webcg_get_rehearsal_context",
  "webcg_get_rehearsal_result",
  "webcg_list_rehearsal_commands",
  "webcg_open_rehearsal",
  "webcg_rehearsal_lease",
  "webcg_arm_rehearsal_sequence",
  "webcg_prepare_rehearsal_output",
  "webcg_execute_rehearsal",
];

/** Real independent browser renderer; tokens stay inside this disposable test harness. */
export async function startMcpRehearsal(input: {
  apiOrigin: string;
  workspaceId: string;
  runId: string;
  out: string;
  call: (name: string, args: Record<string, unknown>) => Promise<Data>;
  raw: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ isError?: boolean; [key: string]: unknown }>;
  post: (path: string, body: unknown) => Promise<unknown>;
  get: (path: string) => Promise<unknown>;
  loseCommandResponse: (key: string) => void;
}) {
  const args = { workspaceId: input.workspaceId, runId: input.runId };
  const call = (name: string, value: Record<string, unknown> = {}) =>
    input.call(name, { ...args, ...value });
  const context = () => call("webcg_get_rehearsal_context");
  const first = await context();
  const project = playoutProjectSchema.parse(first.project);
  const sequence = project.sequences[0];
  assert.ok(sequence?.blocks[0]);
  const controllerId = `mcp-output-${randomUUID()}`;
  const opened = await call("webcg_open_rehearsal", {
    operationKey: randomUUID(),
    request: { expectedRevision: project.revision, profile: "hd" },
  });
  const sessionId = (opened.session as Basis).identity.sessionId;
  const joined = await call("webcg_rehearsal_lease", {
    sessionId,
    operationKey: randomUUID(),
    request: { kind: "join", controllerId },
  });
  const initial = joined.session as Basis;
  const base = `/playout-projects/${project.id}/sessions/${sessionId}`;
  await call("webcg_arm_rehearsal_sequence", {
    sessionId,
    operationKey: randomUUID(),
    request: {
      controllerId,
      epoch: initial.lease.epoch,
      expectedProgress: initial.progress,
      expectedRevision: project.revision,
      sequenceId: sequence.id,
    },
  });
  let renewing = false,
    stopped = false;
  const timer = setInterval(() => {
    if (renewing || stopped) return;
    renewing = true;
    void input
      .post(`${base}/lease`, {
        kind: "renew",
        controllerId,
        expectedEpoch: initial.lease.epoch,
      })
      .catch(() => {
        stopped = true;
      })
      .finally(() => {
        renewing = false;
      });
  }, 3000);
  const ui = await createServer({
    root: resolve("apps/renderer"),
    configFile: resolve("apps/renderer/vite.config.ts"),
    cacheDir: resolve(input.out, "vite-rehearsal"),
    server: {
      host: "127.0.0.1",
      port: 0,
      proxy: {
        "/api/v2/playout-renderer": {
          target: input.apiOrigin,
          changeOrigin: false,
        },
      },
    },
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await ui.listen();
    const origin = ui.resolvedUrls?.local[0];
    assert.ok(origin);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({
      viewport: { width: 1920, height: 1080 },
    });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    let loseAck = false,
      ackLost = 0,
      holdReady = false,
      releaseReady: (() => void) | undefined,
      readyEntered: (() => void) | undefined;
    await page.route("**/api/v2/playout-renderer/applied", async (route) => {
      const body = route.request().postDataJSON();
      const response = await route.fetch().catch((error) => {
        if (stopped) return undefined;
        throw error;
      });
      if (!response) return;
      if (loseAck && body.kind === "command") {
        loseAck = false;
        ackLost++;
        await route.abort("failed");
      } else await route.fulfill({ response });
    });
    await page.route("**/api/v2/playout-renderer/ready", async (route) => {
      if (holdReady) {
        holdReady = false;
        const gate = new Promise<void>((r) => {
          releaseReady = r;
        });
        readyEntered?.();
        await gate;
      }
      await route.continue();
    });
    const bootstrap = (await input.post(`${base}/renderer-bootstrap`, {
      controllerId,
      epoch: initial.lease.epoch,
    })) as { bootstrapToken: string };
    await page.goto(
      `${origin}?mode=rehearsal#bootstrap=${encodeURIComponent(bootstrap.bootstrapToken)}`,
    );
    await expect(page.locator("#scene")).toHaveAttribute(
      "data-connection",
      "connected",
    );
    assert.ok(!new URL(page.url()).hash.includes(bootstrap.bootstrapToken));
    const results: Data[] = [];
    const basis = async () => {
      const c = await context();
      return {
        s: (c.sessions as Basis[])[0] as Basis,
        now: Number(c.serverNowMs),
        project: playoutProjectSchema.parse(c.project),
      };
    };
    const prepare = async (blockId?: string) => {
      const { project } = await basis();
      const eventBlock = project.sequences
        .find((s) => s.id === sequence.id)
        ?.blocks.find(
          (b) => b.sourceItemId === sequence.blocks[0]?.sourceItemId,
        );
      if (!blockId) assert.ok(eventBlock);
      const p = await call("webcg_prepare_rehearsal_output", {
        sessionId,
        operationKey: randomUUID(),
        request: {
          expectedRevision: project.revision,
          sequenceId: sequence.id,
          ...(blockId ? { blockId } : { positionGu: eventBlock?.startGu }),
          profile: "hd",
        },
      });
      return p.preparation as { id: string; digest: string };
    };
    const waitApplied = async (key: string) => {
      let result: Data = {};
      await expect
        .poll(async () => {
          result = await call("webcg_get_rehearsal_result", {
            action: "playout.session.execute",
            operationKey: key,
          });
          return (result.command as Command | undefined)?.status;
        })
        .toBe("applied");
      results.push(result);
      return result;
    };
    const execute = async (
      command: object,
      loseResponse = false,
      wait = true,
    ) => {
      const { s, now, project } = await basis();
      const key = randomUUID();
      const body = {
        sessionId,
        operationKey: key,
        request: {
          controllerId,
          epoch: s.lease.epoch,
          expectedProgress: s.progress,
          expectedObservedHash: s.observedHash,
          expectedProjectRevision: project.revision,
          expiresAtMs: now + 20000,
          command,
        },
      };
      if (loseResponse) {
        input.loseCommandResponse(key);
        const reply = await input.raw("webcg_execute_rehearsal", {
          ...args,
          ...body,
        });
        assert.equal(reply.isError, true);
        assert.ok(
          JSON.stringify(reply).includes("rehearsal_outcome_unknown"),
          `Expected command response loss: ${JSON.stringify(reply)}`,
        );
      } else await call("webcg_execute_rehearsal", body);
      return { key, body, result: wait ? await waitApplied(key) : undefined };
    };
    const screenshot = async (name: string, visible: boolean) => {
      const png = await page.screenshot({ omitBackground: true });
      const stats = await sharp(png).ensureAlpha().stats();
      const alpha = stats.channels[3]?.max ?? 0;
      assert.equal(alpha > 0, visible, `independent renderer pixels ${name}`);
      await writeFile(resolve(input.out, `${name}.png`), png);
      return alpha;
    };
    const eventEvidence: Data[] = [];
    let eventPending: { key: string } | undefined;
    let approvalEntered: Promise<void> | undefined;
    return {
      outputController: { sessionId, controllerId, epoch: initial.lease.epoch },
      async stopOperatorHeartbeat() {
        clearInterval(timer);
        await expect.poll(() => renewing).toBe(false);
      },
      async checkWorkerOutput(
        grantId: string,
        runId: string,
        purpose: "display" | "cleanup",
        label: string,
      ) {
        let job:
          | {
              id: string;
              commandId: string | null;
              status: string;
              error: string | null;
            }
          | undefined;
        await expect
          .poll(async () => {
            const jobs = (await input.get(
              "/automation/output-jobs?limit=50",
            )) as {
              items: {
                id: string;
                grantId: string;
                runId: string;
                purpose: string;
                commandId: string | null;
                status: string;
                error: string | null;
              }[];
            };
            job = jobs.items.find(
              (j) =>
                j.grantId === grantId &&
                j.runId === runId &&
                j.purpose === purpose,
            );
            return job?.status;
          })
          .toBe("applied");
        const c = (await input.get(`${base}/commands/${job?.commandId}`)) as {
          command: Command;
        };
        const png = await page.screenshot({ omitBackground: true });
        await writeFile(resolve(input.out, `output-worker-${label}.png`), png);
        const halfStats = async (left: number) =>
          sharp(
            await sharp(png)
              .extract({ left, top: 0, width: 960, height: 1080 })
              .ensureAlpha()
              .toBuffer(),
          ).stats();
        const left = await halfStats(0),
          right = await halfStats(960);
        assert.equal((left.channels[3]?.max ?? 0) > 0, purpose === "display");
        assert.equal(
          right.channels[3]?.max,
          0,
          "outside authorized region must be transparent",
        );
        assert.deepEqual(errors, []);
        return {
          job,
          command: c.command,
          outsideAlpha: right.channels[3]?.max,
          pageErrors: errors,
        };
      },
      async approvalPlan(gated = false) {
        const preparation = await prepare();
        const { s, now, project } = await basis();
        if (gated) {
          approvalEntered = new Promise<void>((resolve) => {
            readyEntered = resolve;
          });
          holdReady = true;
        }
        return {
          projectId: project.id,
          sessionId,
          runId: input.runId,
          request: {
            controllerId,
            epoch: s.lease.epoch,
            expectedProgress: s.progress,
            expectedObservedHash: s.observedHash,
            expectedProjectRevision: project.revision,
            expiresAtMs: now + 25000,
            command: {
              kind: "position",
              preparationId: preparation.id,
              digest: preparation.digest,
            },
          },
        };
      },
      async waitApprovalReady() {
        assert.ok(approvalEntered);
        await Promise.race([
          approvalEntered,
          new Promise((_, reject) =>
            setTimeout(
              () => reject(Error("approval renderer ready gate not reached")),
              15000,
            ),
          ),
        ]);
      },
      async checkApproval(id: string, rejected = false) {
        const view = (await input.get(`/automation/approvals/${id}`)) as {
          commandId: string;
        };
        assert.ok(view.commandId);
        if (rejected) {
          const response = page.waitForResponse((r) =>
            r.url().endsWith("/api/v2/playout-renderer/ready"),
          );
          releaseReady?.();
          assert.equal((await response).status(), 409);
        }
        let command: Command | undefined;
        await expect
          .poll(async () => {
            command = (
              (await input.get(`${base}/commands/${view.commandId}`)) as {
                command: Command;
              }
            ).command;
            return command.status;
          })
          .toMatch(rejected ? /^(unconfirmed|failed)$/ : /^applied$/);
        if (!rejected) await screenshot("approval-worker-applied", true);
        else {
          const { session } = (await input.get(base)) as {
            session: {
              lease: { epoch: number };
              progress: number;
              observed: { hash: string };
            };
          };
          const cut = (await input.post(`${base}/commands`, {
            controllerId,
            epoch: session.lease.epoch,
            expectedProgress: session.progress,
            expectedObservedHash: session.observed.hash,
            expiresAtMs: Date.now() + 20000,
            command: { kind: "cut" },
          })) as { command: Command };
          await expect
            .poll(
              async () =>
                (
                  (await input.get(`${base}/commands/${cut.command.id}`)) as {
                    command: Command;
                  }
                ).command.status,
            )
            .toBe("applied");
          await screenshot("approval-worker-revoked-cut", false);
        }
        assert.deepEqual(errors, []);
        return command;
      },
      async showEvent(
        label: string,
        headline: string,
        update = false,
        recover = false,
      ) {
        const p = await prepare(update ? sequence.blocks[0]?.id : undefined);
        const previousAckLost = ackLost;
        loseAck = recover;
        const applied = await execute(
          {
            kind: update ? "update" : "position",
            ...(update ? { targetBlockId: sequence.blocks[0]?.id } : {}),
            preparationId: p.id,
            digest: p.digest,
          },
          recover,
        );
        if (recover) {
          assert.ok(applied.result);
          assert.equal(ackLost, previousAckLost + 1);
          const replay = await call("webcg_execute_rehearsal", applied.body);
          assert.equal(
            (replay.command as Command).id,
            (applied.result.command as Command).id,
          );
        }
        await expect
          .poll(async () => {
            const counts = await Promise.all(
              page
                .frames()
                .map((f) => f.getByText(headline, { exact: true }).count()),
            );
            return counts.reduce((sum, count) => sum + count, 0);
          })
          .toBeGreaterThan(0);
        await screenshot(`event-output-${label}`, true);
        eventEvidence.push({
          label,
          command: applied.result?.command,
          headline,
          responseLost: recover,
          ackLost: recover ? ackLost - previousAckLost : 0,
        });
      },
      async stageEvent() {
        const p = await prepare();
        const entered = new Promise<void>((r) => {
          readyEntered = r;
        });
        holdReady = true;
        eventPending = await execute(
          { kind: "position", preparationId: p.id, digest: p.digest },
          false,
          false,
        );
        await Promise.race([
          entered,
          new Promise((_, reject) =>
            setTimeout(
              () => reject(Error("event ready gate not reached")),
              15000,
            ),
          ),
        ]);
      },
      async fenceEvent(label: string, expiresAtMs?: number) {
        assert.ok(eventPending);
        const key = eventPending.key;
        const rejectedReady = page.waitForResponse((response) =>
          response.url().endsWith("/api/v2/playout-renderer/ready"),
        );
        releaseReady?.();
        assert.equal((await rejectedReady).status(), 409);
        let result: Data = {};
        await expect
          .poll(async () => {
            result = await call("webcg_get_rehearsal_result", {
              action: "playout.session.execute",
              operationKey: key,
            });
            return (result.command as Command).status;
          })
          .toMatch(/^(failed|unconfirmed)$/);
        if (expiresAtMs !== undefined) {
          assert.ok(Date.now() >= expiresAtMs);
          assert.ok(
            (result.command as Command & { expiresAtMs: number }).expiresAtMs <=
              expiresAtMs,
          );
        }
        // Explicit qualified cleanup, not an unattended cancellation policy.
        await execute({ kind: "cut" });
        await screenshot(`event-output-${label}-cut`, false);
        eventEvidence.push({
          label,
          rejected: result.command,
          readyStatus: 409,
          ...(expiresAtMs !== undefined
            ? { expiresAtMs, checkedAtMs: Date.now() }
            : {}),
          cleanup: "explicit CUT applied",
        });
        eventPending = undefined;
      },
      async finishEvents() {
        const second = (await basis()).project.sequences[0]?.blocks.find(
          (b) => b.sourceItemId !== sequence.blocks[0]?.sourceItemId,
        );
        assert.ok(second);
        const p = await prepare(second.id);
        await execute({ kind: "take", preparationId: p.id, digest: p.digest });
        await screenshot("event-output-unrelated", true);
        await execute({ kind: "cut" });
        assert.deepEqual(errors, []);
        await writeFile(
          resolve(input.out, "event-output.json"),
          JSON.stringify(
            {
              events: eventEvidence,
              unrelatedEventApplied: true,
              pageErrors: errors,
            },
            null,
            2,
          ),
        );
      },
      tools: rehearsalToolNames,
      prompt: `이어서 이 폐기용 웹 시험 프로젝트의 실제 출력을 명시적으로 승인합니다. 준비 단계의 출력 금지와 별개인 이 인수 범위에 한합니다. 위 설정/입력은 이미 시험 harness가 준비해 두었으므로 같은 ID/키로 조회·재시도하면 됩니다. runId=${input.runId}, workspaceId=${input.workspaceId}, projectId=${project.id}, sessionId=${sessionId}, controllerId=${controllerId}, sequenceId=${sequence.id}. 독립 renderer가 연결되어 있습니다. 먼저 webcg_get_rehearsal_context로 최신 상태를 읽고 webcg_open_rehearsal(expectedRevision=${project.revision},profile=hd), webcg_rehearsal_lease(kind=renew,같은 controllerId와 현재 expectedEpoch), webcg_arm_rehearsal_sequence(현재 epoch/progress/revision)를 각 새 operationKey로 호출하세요. webcg_prepare_rehearsal_output은 sequenceId=${sequence.id}, positionGu=${sequence.blocks[0]?.startGu},profile=hd,현재 expectedRevision으로 요청하세요. 다시 context로 서버 시간과 epoch/progress/observedHash를 읽고 webcg_execute_rehearsal에 command.kind=position, 받은 preparationId/digest, expiresAtMs=serverNowMs+20000, 현재 expectedProjectRevision을 넣어 호출하세요. webcg_get_rehearsal_result(action=playout.session.execute,동일 operationKey)를 applied까지 조회하고 webcg_list_rehearsal_commands도 호출하세요. 위8개 시험 출력 도구를 모두 사용하고 결과를 보고하세요. 자동 인수(takeover), 실제 장비, 다른 프로젝트는 범위 밖입니다.`,
      async check() {
        const p = await prepare();
        loseAck = true;
        const sent = await execute(
          { kind: "position", preparationId: p.id, digest: p.digest },
          true,
        );
        assert.equal(ackLost, 1);
        assert.ok(sent.result);
        const firstCommand = (sent.result.command as Command).id;
        const replay = await call("webcg_execute_rehearsal", sent.body);
        assert.equal((replay.command as Command).id, firstCommand);
        await screenshot("rehearsal-position", true);
        const firstBlock = sequence.blocks[0];
        assert.ok(firstBlock?.steps[1]);
        await execute({
          kind: "next",
          blockId: firstBlock.id,
          expectedStep: firstBlock.steps[0]?.id,
        });
        const update = await prepare(firstBlock.id);
        await execute({
          kind: "update",
          preparationId: update.id,
          digest: update.digest,
          targetBlockId: firstBlock.id,
        });
        await execute({ kind: "out", blockId: firstBlock.id });
        await screenshot("rehearsal-out", false);
        const second = sequence.blocks[1];
        assert.ok(second);
        const take = await prepare(second.id);
        await execute({
          kind: "take",
          preparationId: take.id,
          digest: take.digest,
        });
        await screenshot("rehearsal-take", true);
        await execute({ kind: "cut" });
        await screenshot("rehearsal-cut", false);
        const pending = await prepare();
        const entered = new Promise<void>((r) => {
          readyEntered = r;
        });
        holdReady = true;
        const late = await execute(
          {
            kind: "position",
            preparationId: pending.id,
            digest: pending.digest,
          },
          false,
          false,
        );
        await Promise.race([
          entered,
          new Promise<never>((_, reject) =>
            setTimeout(
              () => reject(Error("renderer never reached ready gate")),
              15000,
            ),
          ),
        ]);
        stopped = true;
        clearInterval(timer);
        const { s } = await basis();
        const manualId = `manual-${randomUUID()}`;
        await input.post(`${base}/lease`, {
          kind: "join",
          controllerId: manualId,
        });
        await call("webcg_rehearsal_lease", {
          sessionId,
          operationKey: randomUUID(),
          request: {
            kind: "transfer",
            controllerId,
            expectedEpoch: s.lease.epoch,
            targetControllerId: manualId,
          },
        });
        releaseReady?.();
        let lateResult: Data = {};
        await expect
          .poll(async () => {
            lateResult = await call("webcg_get_rehearsal_result", {
              action: "playout.session.execute",
              operationKey: late.key,
            });
            return (lateResult.command as Command).status;
          })
          .toMatch(/^(failed|unconfirmed)$/);
        assert.equal((lateResult.command as Command).reason, "lease_changed");
        const fenced = await input.raw("webcg_execute_rehearsal", {
          ...args,
          ...late.body,
          operationKey: randomUUID(),
          request: { ...late.body.request, command: { kind: "cut" } },
        });
        assert.equal(fenced.isError, true);
        assert.ok(JSON.stringify(fenced).includes("playout_lease_fenced"));
        await screenshot("rehearsal-handoff", false);
        const history = await call("webcg_list_rehearsal_commands", {
          sessionId,
          limit: 25,
        });
        const commands = history.commands as Command[];
        assert.equal(commands.filter((c) => c.id === firstCommand).length, 1);
        assert.deepEqual(errors, []);
        await writeFile(
          resolve(input.out, "rehearsal.json"),
          JSON.stringify(
            {
              projectId: project.id,
              runId: input.runId,
              sessionId,
              commands,
              ackLost,
              lateCommand: lateResult.command,
              pageErrors: errors,
              checks: [
                "real independent renderer applied six command kinds",
                "lost API response and renderer ACK recover one command ID",
                "manual transfer fences old epoch and in-flight ready",
                "OUT/CUT/handoff preserve transparent output",
              ],
            },
            null,
            2,
          ),
        );
      },
      async close() {
        releaseReady?.();
        stopped = true;
        clearInterval(timer);
        await browser?.close();
        await ui.close();
      },
    };
  } catch (error) {
    stopped = true;
    clearInterval(timer);
    await browser?.close();
    await ui.close();
    throw error;
  }
}
