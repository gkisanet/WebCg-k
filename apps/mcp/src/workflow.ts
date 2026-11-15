import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { type Capability, canonicalJson } from "@webcg/contracts";
import { z } from "zod";
import type { WebCgApi } from "./api-client";
import { McpFailure } from "./errors";
import {
  type GraphicsWorkflowInput,
  validateWorkflowBudget,
  type WorkflowTarget,
} from "./workflow-input";
import {
  checkWorkflowDirectory,
  publishWorkflowFile,
  readWorkflowFile,
  type WorkflowPaths,
  type WorkflowState,
  workerAlive,
  workflowPaths,
  workflowRequestSchema,
  workflowStopRequested,
  writeWorkflowFile,
} from "./workflow-store";

const running = new Set([
  "starting",
  "preparing",
  "waiting_renderer",
  "playing",
  "stopping",
]);

async function authorizeWorkflow(
  api: WebCgApi,
  target: WorkflowTarget,
  create = false,
  signal?: AbortSignal,
) {
  let context = await api.context(undefined, signal);
  const actorId = context.actorId;
  let workspace = context.workspaces.find(
    (space) => space.id === target.workspaceId,
  );
  const cursors = new Set<string>();
  while (!workspace && context.nextCursor) {
    if (cursors.size >= 100 || cursors.has(context.nextCursor))
      throw new McpFailure("invalid_response");
    cursors.add(context.nextCursor);
    context = await api.context(context.nextCursor, signal);
    workspace = context.workspaces.find(
      (space) => space.id === target.workspaceId,
    );
  }
  const required: Capability[] = create
    ? [
        "draft.read",
        "draft.edit",
        "graphic.publish",
        "cuesheet.edit",
        "playout.edit",
        "playout.rehearse",
      ]
    : ["draft.read"];
  if (
    !workspace ||
    required.some((capability) => !workspace.capabilities.includes(capability))
  )
    throw new McpFailure("workflow_permissions_required");
  return actorId;
}

async function publicStatus(paths: WorkflowPaths, target: WorkflowTarget) {
  const raw = await readWorkflowFile(paths.state);
  const state = z
    .object({
      workflowId: z.literal(target.workflowId),
      workspaceId: z.literal(target.workspaceId),
      status: z.enum([
        "starting",
        "preparing",
        "waiting_renderer",
        "playing",
        "stopping",
        "completed",
        "stopped",
        "needs_attention",
      ]),
      stage: z.string(),
      startedAt: z.number(),
      updatedAt: z.number(),
      pid: z.number().int().positive().optional(),
      outputStarted: z.boolean(),
      outputEnded: z.boolean(),
      completedCycles: z.number(),
      appliedCommands: z.number(),
      projectId: z.string().optional(),
      cuesheetId: z.string().optional(),
      htmlId: z.string().optional(),
      sessionId: z.string().optional(),
      rendererWaitUntil: z.number().optional(),
      error: z.string().optional(),
      cleanupError: z.string().optional(),
      pendingCommand: z
        .object({ operationKey: z.string(), action: z.string() })
        .optional(),
    })
    .parse(raw);
  if (
    running.has(state.status) &&
    ((state.pid && !workerAlive(state.pid)) ||
      (!state.pid && Date.now() - state.startedAt > 10000))
  )
    Object.assign(state, {
      status: "needs_attention",
      error: "workflow_worker_stopped",
      outputEnded: false,
    });
  const stopRequested = await workflowStopRequested(paths);
  let rendererUrl: string | undefined;
  if (state.status === "waiting_renderer" && !stopRequested) {
    const link = z
      .object({ url: z.string().url() })
      .parse(await readWorkflowFile(paths.link));
    const url = new URL(link.url);
    if (
      url.protocol !== "http:" ||
      url.hostname !== "127.0.0.1" ||
      !url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^\/output\/[A-Za-z0-9_-]{43}$/.test(url.pathname)
    )
      throw new McpFailure("invalid_response");
    rendererUrl = link.url;
  }
  return {
    ...state,
    stopRequested,
    ...(state.error === "workflow_worker_stopped"
      ? {
          recovery:
            "기존 프로젝트와 실행 원장을 확인하세요. 같은 ID를 다시 시작하거나 새 ID로 대체 재생하지 마세요.",
        }
      : {}),
    ...(rendererUrl
      ? {
          rendererUrl,
          next: "이 링크를 같은 기기에서 열면 렌더러 연결·준비 확인 후 지정 횟수만큼 자동 재생합니다.",
        }
      : {}),
    ...(state.projectId
      ? {
          studioPath: `/playout/${encodeURIComponent(state.projectId)}/?workspace=${encodeURIComponent(target.workspaceId)}`,
        }
      : {}),
    ...(running.has(state.status)
      ? { retryAfterMs: state.status === "waiting_renderer" ? 5000 : 2000 }
      : {}),
  };
}

async function existing(
  api: WebCgApi,
  target: WorkflowTarget,
  signal?: AbortSignal,
) {
  const actorId = await authorizeWorkflow(api, target, false, signal);
  const paths = workflowPaths(api.config, target, actorId);
  try {
    await checkWorkflowDirectory(paths.directory);
    const request = workflowRequestSchema.parse(
      await readWorkflowFile(paths.request),
    );
    if (
      request.config.expectedActorId !== actorId ||
      request.input.workspaceId !== target.workspaceId ||
      request.input.workflowId !== target.workflowId ||
      request.config.apiOrigin !== api.config.apiOrigin
    )
      throw new McpFailure("invalid_response");
    return { paths, request };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new McpFailure("workflow_not_found");
    throw error;
  }
}

export async function startGraphicsWorkflow(
  api: WebCgApi,
  input: GraphicsWorkflowInput,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  validateWorkflowBudget(input);
  api.workflowProject(input.workspaceId, input.workflowId);
  const actorId = await authorizeWorkflow(api, input, true, signal);
  const paths = workflowPaths(api.config, input, actorId);
  const fingerprint = createHash("sha256")
    .update(canonicalJson(input))
    .digest("hex");
  await checkWorkflowDirectory(paths.directory, true);
  const request = {
    version: 1,
    config: { ...api.config, expectedActorId: actorId },
    input,
    fingerprint,
    startedAt: Date.now(),
  };
  signal.throwIfAborted();
  const created = await publishWorkflowFile(paths.request, request);
  if (!created) {
    const prior = workflowRequestSchema.parse(
      await readWorkflowFile(paths.request),
    );
    if (prior.fingerprint !== fingerprint)
      throw new McpFailure("workflow_id_conflict");
  } else {
    const initial: WorkflowState = {
      workflowId: input.workflowId,
      workspaceId: input.workspaceId,
      status: "starting",
      stage: "start",
      startedAt: request.startedAt,
      updatedAt: request.startedAt,
      outputStarted: false,
      outputEnded: false,
      completedCycles: 0,
      appliedCommands: 0,
    };
    await writeWorkflowFile(paths.state, initial);
    const worker = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        fileURLToPath(new URL("./workflow-worker.ts", import.meta.url)),
        paths.request,
      ],
      {
        cwd: fileURLToPath(new URL("../", import.meta.url)),
        detached: true,
        stdio: "ignore",
      },
    );
    worker.on(
      "error",
      () =>
        void writeWorkflowFile(paths.state, {
          ...initial,
          status: "needs_attention",
          error: "workflow_worker_start_failed",
        }).catch(() => undefined),
    );
    worker.unref();
  }
  const until = Date.now() + 20000;
  for (;;) {
    signal.throwIfAborted();
    try {
      const state = await publicStatus(paths, input);
      if (
        !["starting", "preparing"].includes(state.status) ||
        Date.now() >= until
      )
        return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (Date.now() >= until) throw new McpFailure("workflow_start_unconfirmed");
    await delay(200, undefined, { signal });
  }
}

export async function getGraphicsWorkflow(
  api: WebCgApi,
  target: WorkflowTarget,
  signal?: AbortSignal,
) {
  const { paths } = await existing(api, target, signal);
  return publicStatus(paths, target);
}

export async function stopGraphicsWorkflow(
  api: WebCgApi,
  target: WorkflowTarget,
  signal: AbortSignal,
) {
  const { paths } = await existing(api, target, signal);
  let state = await publicStatus(paths, target);
  if (!running.has(state.status)) return state;
  await publishWorkflowFile(paths.stop, {
    workflowId: target.workflowId,
    requestedAt: Date.now(),
  });
  const until = Date.now() + 5000;
  do {
    signal.throwIfAborted();
    await delay(200, undefined, { signal });
    state = await publicStatus(paths, target);
  } while (running.has(state.status) && Date.now() < until);
  return { ...state, stopRequested: true };
}
