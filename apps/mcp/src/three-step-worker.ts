import { constants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  isHtmlPlayoutInput,
  type PlayoutExecute,
  playoutExecutionSessionSchema,
} from "@webcg/contracts";
import { type Browser, chromium } from "playwright";
import { z } from "zod";
import { WebCgApi } from "./api-client";
import { parseConfig } from "./config";
import { failureCode, McpFailure } from "./errors";
import { rehearsalResult, rehearsalWrite } from "./rehearsal";
import { prepareThreeStep, threeStepInput } from "./three-step-prepare";
import { writeWorkflowState } from "./three-step-workflow";

const requestPath = process.argv[2];
if (!requestPath) throw new McpFailure("invalid_request");
const file = await open(requestPath, constants.O_RDONLY | constants.O_NOFOLLOW);
let request: { config: unknown; input: unknown; statePath: string };
try {
  const stat = await file.stat();
  if (
    !stat.isFile() ||
    (stat.mode & 0o777) !== 0o600 ||
    (process.getuid && stat.uid !== process.getuid()) ||
    stat.size > 65536
  )
    throw new McpFailure("unsafe_workflow_file");
  request = z
    .object({ config: z.unknown(), input: z.unknown(), statePath: z.string() })
    .parse(JSON.parse(await file.readFile("utf8")));
} finally {
  await file.close();
}
const config = parseConfig(request.config);
const input = threeStepInput.parse(request.input);
const statePath = z.string().parse(request.statePath);
if (dirname(statePath) !== dirname(requestPath))
  throw new McpFailure("unsafe_workflow_file");
const api = new WebCgApi(config).workflowProject(
  input.workspaceId,
  input.workflowId,
);
const target = {
  workspaceId: input.workspaceId,
  runId: `${input.workflowId}-run`,
};
const controllerId = `${input.workflowId}-controller`;
const evidenceDir = join(dirname(statePath), `${input.workflowId}-evidence`);
const startedAt = Date.now();
const signal = AbortSignal.timeout(180000);
let browser: Browser | undefined;
let sessionId: string | undefined;
let epoch = 0;
let prepared: Awaited<ReturnType<typeof prepareThreeStep>> | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
let renewal: Promise<unknown> = Promise.resolve();
let leaseError: unknown;
let renewalCounter = 0;
let renewing = false;
let outputEnded = false;
const trace: { event: string; commandId: string; status: string }[] = [];
const base = {
  workflowId: input.workflowId,
  workspaceId: input.workspaceId,
  startedAt,
  pid: process.pid,
  mode: "web-rehearsal",
  repeatCount: 3,
};
let stage = "browser";
const save = (extra: Record<string, unknown>) => {
  if (typeof extra.stage === "string") stage = extra.stage;
  return writeWorkflowState(statePath, {
    ...base,
    ...prepared,
    events: undefined,
    trace,
    evidenceDir,
    outputEnded,
    stage,
    ...extra,
  });
};
async function state(readSignal = signal) {
  if (!prepared || !sessionId) throw new McpFailure("invalid_response");
  const raw = z
    .object({ session: playoutExecutionSessionSchema, serverNowMs: z.number() })
    .parse(
      await api.get(
        input.workspaceId,
        ["playout-projects", prepared.projectId, "sessions", sessionId],
        {},
        readSignal,
      ),
    );
  if (
    raw.session.identity.kind !== "rehearsal" ||
    raw.session.identity.projectId !== prepared.projectId ||
    raw.session.identity.workspaceId !== input.workspaceId ||
    raw.session.identity.sessionId !== sessionId
  )
    throw new McpFailure("invalid_response");
  return raw;
}
async function execute(
  command: PlayoutExecute["command"],
  label: string,
  commandSignal = signal,
) {
  if (!prepared) throw new McpFailure("invalid_response");
  if (leaseError && command.kind !== "cut") throw leaseError;
  const current = await state(commandSignal);
  const operationKey = `${input.workflowId}-${label}`;
  const body = {
    automationRunId: target.runId,
    controllerId,
    epoch,
    expectedProgress: current.session.progress,
    expectedObservedHash: current.session.observed.hash,
    expectedProjectRevision: prepared.revision,
    expiresAtMs: current.serverNowMs + 20000,
    command,
  };
  try {
    await api.rehearsal(
      input.workspaceId,
      prepared.projectId,
      "execute",
      sessionId,
      operationKey,
      body,
      commandSignal,
    );
  } catch (error) {
    if (
      !(error instanceof McpFailure) ||
      error.code !== "rehearsal_outcome_unknown"
    )
      throw error;
  }
  const deadline = Date.now() + 22000;
  while (Date.now() < deadline) {
    const result = await rehearsalResult(
      api,
      { ...target, action: "playout.session.execute", operationKey },
      commandSignal,
    );
    if (result.status === "unknown")
      throw new McpFailure("rehearsal_outcome_unknown");
    if ("command" in result) {
      if (result.command.status === "applied") {
        trace.push({
          event: label,
          commandId: result.command.id,
          status: "applied",
        });
        return (await state(commandSignal)).session;
      }
      if (["failed", "unconfirmed"].includes(result.command.status))
        throw new McpFailure("workflow_output_unconfirmed");
    }
    await delay(100, undefined, { signal: commandSignal });
  }
  throw new McpFailure("workflow_output_unconfirmed");
}
async function stopRenewal() {
  if (timer) clearInterval(timer);
  await renewal.catch(() => undefined);
}
async function release() {
  await stopRenewal();
  if (!prepared || !sessionId || !epoch) return;
  await api.rehearsal(
    input.workspaceId,
    prepared.projectId,
    "lease",
    sessionId,
    `${input.workflowId}-release`,
    {
      automationRunId: target.runId,
      kind: "release",
      controllerId,
      expectedEpoch: epoch,
    },
    AbortSignal.timeout(10000),
  );
}
try {
  await save({ status: "running", stage: "browser" });
  // Check the browser before making server-side resources.
  try {
    browser = await chromium.launch({ headless: true });
  } catch {
    throw new McpFailure("workflow_browser_unavailable");
  }
  await save({ status: "running", stage: "prepare" });
  prepared = await prepareThreeStep(api, input, signal);
  await save({ status: "running", stage: "session" });
  const opened = await rehearsalWrite(
    api,
    {
      ...target,
      operationKey: `${input.workflowId}-open`,
      request: {
        expectedRevision: prepared.revision,
        profile: "hd",
        kind: "rehearsal",
      },
    },
    signal,
    "open",
  );
  if (!("session" in opened)) throw new McpFailure("invalid_response");
  sessionId = opened.session.identity.sessionId;
  const joined = await rehearsalWrite(
    api,
    {
      ...target,
      sessionId,
      operationKey: `${input.workflowId}-join`,
      request: { kind: "join", controllerId },
    },
    signal,
    "lease",
  );
  if (!("session" in joined)) throw new McpFailure("invalid_response");
  epoch = joined.session.lease.epoch;
  await rehearsalWrite(
    api,
    {
      ...target,
      sessionId,
      operationKey: `${input.workflowId}-arm`,
      request: {
        controllerId,
        epoch,
        expectedProgress: joined.session.progress,
        expectedRevision: prepared.revision,
        sequenceId: prepared.sequenceId,
      },
    },
    signal,
    "arm",
  );
  timer = setInterval(() => {
    if (renewing || leaseError || !prepared) return;
    renewing = true;
    renewal = api
      .rehearsal(
        input.workspaceId,
        prepared.projectId,
        "lease",
        sessionId,
        `${input.workflowId}-renew-${++renewalCounter}`,
        {
          automationRunId: target.runId,
          kind: "renew",
          controllerId,
          expectedEpoch: epoch,
        },
        signal,
      )
      .catch((error) => {
        leaseError = error;
      })
      .finally(() => {
        renewing = false;
      });
  }, 3000);
  await mkdir(evidenceDir, { recursive: true, mode: 0o700 });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    recordVideo: { dir: evidenceDir, size: { width: 1920, height: 1080 } },
  });
  const page = await context.newPage();
  await save({ status: "running", stage: "renderer", sessionId });
  const bootstrap = await api.workflowBootstrap(
    input.workspaceId,
    prepared.projectId,
    sessionId,
    { controllerId, epoch },
    signal,
  );
  await page.goto(
    `${config.workflowRendererOrigin}/?mode=rehearsal#bootstrap=${encodeURIComponent(bootstrap.bootstrapToken)}`,
  );
  await page
    .locator('#scene[data-connection="connected"]')
    .waitFor({ timeout: 20000 });
  await save({ status: "running", stage: "output-preparation", sessionId });
  const candidate = await rehearsalWrite(
    api,
    {
      ...target,
      sessionId,
      operationKey: `${input.workflowId}-prepare`,
      request: {
        expectedRevision: prepared.revision,
        sequenceId: prepared.sequenceId,
        blockId: prepared.blockId,
        profile: "hd",
      },
    },
    signal,
    "prepare",
  );
  if (!("preparation" in candidate)) throw new McpFailure("invalid_response");
  await save({ status: "running", stage: "playback", sessionId });
  for (const [index, event] of prepared.events.entries()) {
    await delay(event.delayMs, undefined, { signal });
    let command: PlayoutExecute["command"];
    if (event.action === "take")
      command = {
        kind: "take",
        preparationId: candidate.preparation.id,
        digest: candidate.preparation.digest,
        targetBlockId: prepared.blockId,
      };
    else if (event.action === "out")
      command = { kind: "out", blockId: prepared.blockId };
    else
      command = {
        kind: "next",
        blockId: prepared.blockId,
        expectedStep: `step-${index % 4}`,
      };
    const current = await execute(command, event.id);
    if (event.action === "out" && current.observed.snapshot.layers.length !== 0)
      throw new McpFailure("workflow_output_not_empty");
    if (event.action !== "out") {
      const layer = current.observed.snapshot.layers[0];
      if (
        current.observed.snapshot.layers.length !== 1 ||
        layer?.blockId !== prepared.blockId ||
        !isHtmlPlayoutInput(layer.input) ||
        layer.input.step !== `step-${(index % 4) + 1}`
      )
        throw new McpFailure("workflow_step_mismatch");
    }
    await page.screenshot({
      path: join(evidenceDir, `${event.id}.png`),
      omitBackground: true,
    });
    await save({ status: "running", stage: "playback", sessionId });
  }
  await save({ status: "running", stage: "finish", sessionId });
  const final = await execute({ kind: "cut" }, "finish");
  outputEnded =
    final.observed.snapshot.layers.length === 0 &&
    final.pendingCommandId === null &&
    !final.reconciliationRequired &&
    final.observed.hash === final.desired.hash;
  if (!outputEnded) throw new McpFailure("workflow_output_not_empty");
  await page.screenshot({
    path: join(evidenceDir, "finished.png"),
    omitBackground: true,
  });
  await release();
  const videoPath = await page.video()?.path();
  await context.close();
  await save({
    status: "completed",
    sessionId,
    outputEnded: true,
    completedCycles: 3,
    appliedCommands: trace.length,
    videoPath,
    studioPath: `/playout/${encodeURIComponent(prepared.projectId)}/?workspace=${encodeURIComponent(input.workspaceId)}`,
  });
} catch (error) {
  // Only clear our own lease and only when no command is unresolved. Never take over.
  let cleanupError: string | undefined;
  try {
    if (prepared && sessionId && epoch) {
      const cleanupSignal = AbortSignal.timeout(25000);
      const current = (await state(cleanupSignal)).session;
      if (
        current.lease.holder?.controllerId === controllerId &&
        current.lease.epoch === epoch &&
        !current.pendingCommandId &&
        !current.reconciliationRequired
      ) {
        if (
          current.observed.snapshot.layers.length === 0 &&
          current.observed.hash === current.desired.hash
        ) {
          outputEnded = true;
        } else {
          const final = await execute(
            { kind: "cut" },
            "failure-cleanup",
            cleanupSignal,
          );
          outputEnded = final.observed.snapshot.layers.length === 0;
        }
      }
    }
  } catch (cleanup) {
    cleanupError = failureCode(cleanup);
  }
  try {
    await release();
  } catch (cleanup) {
    cleanupError ??= failureCode(cleanup);
  }
  await save({
    status: "needs_attention",
    sessionId,
    error: failureCode(error),
    cleanupError,
    recovery:
      "같은 workflowId로 상태를 확인하세요. 자동 재생 재시도·조작권 인수는 하지 않습니다.",
  });
} finally {
  await stopRenewal();
  await browser?.close().catch(() => undefined);
}
