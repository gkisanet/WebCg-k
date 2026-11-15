import { setTimeout as delay } from "node:timers/promises";
import {
  isHtmlPlayoutInput,
  type PlayoutExecute,
  playoutExecutionSessionSchema,
} from "@webcg/contracts";
import { z } from "zod";
import type { WebCgApi } from "./api-client";
import { failureCode, McpFailure } from "./errors";
import { rehearsalResult, rehearsalWrite } from "./rehearsal";
import { createWorkflowOutputLink } from "./workflow-output-link";
import {
  type PreparedWorkflow,
  prepareGraphicsWorkflow,
} from "./workflow-prepare";
import {
  type WorkflowPaths,
  type WorkflowRequest,
  type WorkflowState,
  workflowStopRequested,
  writeWorkflowFile,
} from "./workflow-store";

export async function runGraphicsWorkflow(
  api: WebCgApi,
  request: WorkflowRequest,
  paths: WorkflowPaths,
) {
  const { input } = request;
  const scoped = api.workflowProject(input.workspaceId, input.workflowId);
  const signal = AbortSignal.timeout(3_600_000);
  const controllerId = `${input.workflowId}-controller`;
  const target = {
    workspaceId: input.workspaceId,
    runId: `${input.workflowId}-run-1`,
  };
  let prepared: PreparedWorkflow | undefined;
  let sessionId: string | undefined;
  let epoch = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let renewing = false;
  let renewal: Promise<unknown> = Promise.resolve();
  let renewalCounter = 0;
  let leaseError: unknown;
  let link: Awaited<ReturnType<typeof createWorkflowOutputLink>> | undefined;
  const state: WorkflowState = {
    workflowId: input.workflowId,
    workspaceId: input.workspaceId,
    status: "preparing",
    stage: "grid",
    startedAt: request.startedAt,
    updatedAt: Date.now(),
    pid: process.pid,
    outputStarted: false,
    outputEnded: false,
    completedCycles: 0,
    appliedCommands: 0,
  };
  const trace: { event: string; commandId: string; status: "applied" }[] = [];
  const save = async (patch: Partial<WorkflowState> = {}) => {
    Object.assign(state, patch, { updatedAt: Date.now() });
    await writeWorkflowFile(paths.state, state);
  };
  const check = async (ignoreStop = false) => {
    signal.throwIfAborted();
    if (leaseError) throw leaseError;
    if (!ignoreStop && (await workflowStopRequested(paths)))
      throw new McpFailure("workflow_stop_requested");
  };
  const pause = async (milliseconds: number) => {
    const until = performance.now() + milliseconds;
    do {
      await check();
      await delay(
        Math.min(200, Math.max(0, until - performance.now())),
        undefined,
        { signal },
      );
    } while (performance.now() < until);
  };
  const current = async (readSignal = signal) => {
    if (!prepared || !sessionId) throw new McpFailure("invalid_response");
    const result = z
      .object({
        session: playoutExecutionSessionSchema,
        serverNowMs: z.number(),
      })
      .parse(
        await scoped.get(
          input.workspaceId,
          ["playout-projects", prepared.projectId, "sessions", sessionId],
          {},
          readSignal,
        ),
      );
    const identity = result.session.identity;
    if (
      identity.kind !== "rehearsal" ||
      identity.projectId !== prepared.projectId ||
      identity.workspaceId !== input.workspaceId ||
      identity.sessionId !== sessionId
    )
      throw new McpFailure("invalid_response");
    return result;
  };
  const waitRenderer = async (deadline: number) => {
    while (Date.now() < deadline) {
      await check();
      const snapshot = await current();
      if (
        snapshot.session.lease.holder?.controllerId !== controllerId ||
        snapshot.session.lease.epoch !== epoch
      )
        throw new McpFailure("workflow_control_changed");
      const renderer = snapshot.session.renderer;
      if (
        renderer?.restored &&
        snapshot.serverNowMs - renderer.lastSeenAtMs < 10000
      )
        return snapshot;
      await pause(250);
    }
    throw new McpFailure("workflow_renderer_timeout");
  };
  const actions = {
    open: "playout.session.create",
    lease: "playout.session.lease",
    arm: "playout.session.arm",
    prepare: "playout.rehearsal.prepare",
  } as const;
  async function write<A extends keyof typeof actions>(
    action: A,
    operationKey: string,
    body: Parameters<typeof rehearsalWrite<A>>[1]["request"],
  ) {
    await check();
    await writeWorkflowFile(paths.journal, {
      stage: state.stage,
      action: actions[action],
      operationKey,
      request: body,
      recordedAt: Date.now(),
    });
    try {
      return await rehearsalWrite(
        scoped,
        {
          ...target,
          sessionId: action === "open" ? undefined : sessionId,
          operationKey,
          request: body,
        },
        signal,
        action,
      );
    } catch (error) {
      if (
        !(error instanceof McpFailure) ||
        error.code !== "rehearsal_outcome_unknown"
      )
        throw error;
      for (let attempt = 0; attempt < 10; attempt++) {
        const result = await rehearsalResult(
          scoped,
          { ...target, action: actions[action], operationKey },
          signal,
        );
        if (result.status === "committed") return result;
        await delay(100, undefined, { signal });
      }
      throw error;
    }
  }
  async function execute(
    command: PlayoutExecute["command"],
    event: string,
    cleanup = false,
  ) {
    if (!prepared || !sessionId) throw new McpFailure("invalid_response");
    if (!cleanup) await check();
    const commandSignal = cleanup ? AbortSignal.timeout(25000) : signal;
    const before = cleanup
      ? await current(commandSignal)
      : await waitRenderer(Date.now() + 30000);
    if (
      before.session.pendingCommandId ||
      before.session.reconciliationRequired ||
      before.session.desired.hash !== before.session.observed.hash
    )
      throw new McpFailure("workflow_output_unconfirmed");
    const operationKey = `${input.workflowId}-${event}`;
    const body = {
      automationRunId: target.runId,
      controllerId,
      epoch,
      expectedProgress: before.session.progress,
      expectedObservedHash: before.session.observed.hash,
      expectedProjectRevision: prepared.revision,
      expiresAtMs: before.serverNowMs + 20000,
      command,
    };
    await writeWorkflowFile(paths.journal, {
      action: "playout.session.execute",
      operationKey,
      request: body,
      recordedAt: Date.now(),
    });
    await save({ pendingCommand: { operationKey, action: command.kind } });
    try {
      await scoped.rehearsal(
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
      ) {
        await save({ pendingCommand: undefined });
        throw error;
      }
    }
    const until = Date.now() + 22000;
    while (Date.now() < until) {
      // A stop request does not interrupt confirmation of an accepted command.
      const result = await rehearsalResult(
        scoped,
        { ...target, action: "playout.session.execute", operationKey },
        commandSignal,
      );
      if (result.status === "committed" && "command" in result) {
        if (result.command.status === "applied") {
          trace.push({
            event,
            commandId: result.command.id,
            status: "applied",
          });
          await writeWorkflowFile(paths.journal, {
            status: "confirmed",
            trace,
          });
          await save({
            pendingCommand: undefined,
            appliedCommands: trace.length,
            ...(command.kind === "take" ? { outputStarted: true } : {}),
          });
          return (await current(commandSignal)).session;
        }
        if (["failed", "unconfirmed"].includes(result.command.status))
          throw new McpFailure("workflow_output_unconfirmed");
      }
      await delay(100, undefined, { signal: commandSignal });
    }
    throw new McpFailure("rehearsal_outcome_unknown");
  }
  async function stopRenewal() {
    if (timer) clearInterval(timer);
    await renewal.catch(() => undefined);
  }
  async function release() {
    await stopRenewal();
    if (!prepared || !sessionId || !epoch) return;
    try {
      await scoped.rehearsal(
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
    } catch (error) {
      if (
        !(error instanceof McpFailure) ||
        error.code !== "rehearsal_outcome_unknown"
      )
        throw error;
    }
    const released = (await current(AbortSignal.timeout(10000))).session;
    if (released.lease.holder?.controllerId === controllerId)
      throw new McpFailure("workflow_release_unconfirmed");
  }
  try {
    await save();
    prepared = await prepareGraphicsWorkflow(
      scoped,
      input,
      signal,
      async (stage) => {
        await check();
        await save({
          stage,
          ...(stage === "validate-html"
            ? { htmlId: `${input.workflowId}-html` }
            : {}),
          ...(stage === "save-time-plan"
            ? {
                projectId: `${input.workflowId}-project`,
                cuesheetId: `${input.workflowId}-cue`,
              }
            : {}),
        });
      },
      pause,
    );
    await save({
      stage: "open-session",
      projectId: prepared.projectId,
      cuesheetId: prepared.cuesheetId,
      htmlId: prepared.htmlId,
    });
    const opened = await write("open", `${input.workflowId}-open`, {
      expectedRevision: prepared.revision,
      profile: input.playback.profile,
      kind: "rehearsal",
    });
    if (!("session" in opened)) throw new McpFailure("invalid_response");
    sessionId = opened.session.identity.sessionId;
    await save({ stage: "acquire-control", sessionId });
    const joined = await write("lease", `${input.workflowId}-join`, {
      kind: "join",
      controllerId,
    });
    if (!("session" in joined)) throw new McpFailure("invalid_response");
    epoch = joined.session.lease.epoch;
    await write("arm", `${input.workflowId}-arm`, {
      controllerId,
      epoch,
      expectedProgress: joined.session.progress,
      expectedRevision: prepared.revision,
      sequenceId: prepared.sequenceId,
    });
    timer = setInterval(() => {
      if (renewing || leaseError || !prepared) return;
      renewing = true;
      renewal = scoped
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
    const rendererWaitUntil =
      Date.now() + input.playback.rendererWaitSeconds * 1000;
    link = await createWorkflowOutputLink({
      rendererOrigin: scoped.config.workflowRendererOrigin as string,
      waiting: async () =>
        state.status === "waiting_renderer" &&
        !(await workflowStopRequested(paths)) &&
        !(await current()).session.renderer?.restored,
      bootstrap: () => {
        if (!prepared || !sessionId) throw new McpFailure("invalid_response");
        return scoped.workflowBootstrap(
          input.workspaceId,
          prepared.projectId,
          sessionId,
          { controllerId, epoch },
          signal,
        );
      },
    });
    await writeWorkflowFile(paths.link, { url: link.url });
    await save({
      status: "waiting_renderer",
      stage: "renderer-connection",
      rendererWaitUntil,
    });
    await waitRenderer(rendererWaitUntil);
    await link.close();
    await save({ status: "playing", stage: "prepare-output" });
    const candidates = new Map<string, { id: string; digest: string }>();
    for (const [index, blockId] of prepared.blockIds.entries()) {
      const result = await write(
        "prepare",
        `${input.workflowId}-prepare-${index + 1}`,
        {
          expectedRevision: prepared.revision,
          sequenceId: prepared.sequenceId,
          blockId,
          profile: input.playback.profile,
        },
      );
      if (!("preparation" in result)) throw new McpFailure("invalid_response");
      candidates.set(blockId, result.preparation);
    }
    const perCycle = prepared.events.length / input.playback.repeatCount;
    let currentStep = 0;
    for (const [index, event] of prepared.events.entries()) {
      await save({ stage: event.id });
      await pause(event.delayMs);
      const candidate = candidates.get(event.blockId);
      if (!candidate) throw new McpFailure("invalid_response");
      const command: PlayoutExecute["command"] =
        event.action === "take"
          ? {
              kind: "take",
              preparationId: candidate.id,
              digest: candidate.digest,
              targetBlockId: event.blockId,
            }
          : event.action === "out"
            ? { kind: "out", blockId: event.blockId }
            : {
                kind: "next",
                blockId: event.blockId,
                expectedStep: input.graphic.steps[currentStep]?.id ?? "",
              };
      const confirmed = await execute(command, event.id);
      if (event.action === "take") currentStep = 0;
      else if (event.action === "next") currentStep++;
      if (event.action === "out") {
        if (confirmed.observed.snapshot.layers.length)
          throw new McpFailure("workflow_output_not_empty");
      } else {
        const layer = confirmed.observed.snapshot.layers[0];
        if (
          confirmed.observed.snapshot.layers.length !== 1 ||
          layer?.blockId !== event.blockId ||
          !isHtmlPlayoutInput(layer.input) ||
          layer.input.step !== input.graphic.steps[currentStep]?.id
        )
          throw new McpFailure("workflow_step_mismatch");
      }
      if ((index + 1) % perCycle === 0)
        await save({ completedCycles: (index + 1) / perCycle });
    }
    await save({ stage: "finish" });
    const ended = await execute({ kind: "cut" }, "finish");
    if (
      ended.observed.snapshot.layers.length ||
      ended.pendingCommandId ||
      ended.reconciliationRequired ||
      ended.desired.hash !== ended.observed.hash
    )
      throw new McpFailure("workflow_output_not_empty");
    await save({ outputEnded: true });
    await release();
    await save({ status: "completed", stage: "completed" });
  } catch (error) {
    const stopping =
      error instanceof McpFailure && error.code === "workflow_stop_requested";
    let cleanupError: string | undefined;
    if (stopping)
      await save({ status: "stopping", stage: "stop", stopRequested: true });
    try {
      if (!sessionId) {
        await save({ outputEnded: true });
      } else if (prepared && epoch) {
        const snapshot = (await current(AbortSignal.timeout(10000))).session;
        if (
          snapshot.lease.holder?.controllerId === controllerId &&
          snapshot.lease.epoch === epoch &&
          !snapshot.pendingCommandId &&
          !snapshot.reconciliationRequired &&
          !state.pendingCommand
        ) {
          if (
            !snapshot.observed.snapshot.layers.length &&
            snapshot.desired.hash === snapshot.observed.hash
          )
            await save({ outputEnded: true });
          else {
            const ended = await execute({ kind: "cut" }, "stop-cleanup", true);
            await save({
              outputEnded:
                !ended.observed.snapshot.layers.length &&
                !ended.pendingCommandId &&
                !ended.reconciliationRequired &&
                ended.desired.hash === ended.observed.hash,
            });
          }
          await release();
        }
      }
    } catch (failure) {
      cleanupError = failureCode(failure);
    }
    await save({
      status:
        stopping && state.outputEnded && !cleanupError
          ? "stopped"
          : "needs_attention",
      stage: stopping ? "stopped" : state.stage,
      error: stopping ? undefined : failureCode(error),
      cleanupError,
    });
  } finally {
    await stopRenewal();
    await link?.close();
  }
}
