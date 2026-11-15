import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  open,
  readFile,
  rename,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { type Capability, canonicalJson } from "@webcg/contracts";
import type { WebCgApi } from "./api-client";
import { McpFailure } from "./errors";
import type { ThreeStepInput } from "./three-step-prepare";

export async function writeWorkflowState(path: string, value: object) {
  const temporary = `${path}.${process.pid}.tmp`;
  const file = await open(temporary, "wx", 0o600);
  try {
    await file.writeFile(JSON.stringify(value));
  } finally {
    await file.close();
  }
  try {
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

/** One immutable request per ID. A process crash never starts a replacement playback. */
export async function threeStepWorkflow(
  api: WebCgApi,
  input: ThreeStepInput,
  signal: AbortSignal,
) {
  api.workflowProject(input.workspaceId, input.workflowId); // operator opt-in before writes
  let context = await api.context(undefined, signal);
  let workspace = context.workspaces.find((w) => w.id === input.workspaceId);
  const cursors = new Set<string>();
  while (!workspace && context.nextCursor) {
    if (cursors.size >= 100 || cursors.has(context.nextCursor))
      throw new McpFailure("invalid_response");
    cursors.add(context.nextCursor);
    context = await api.context(context.nextCursor, signal);
    workspace = context.workspaces.find((w) => w.id === input.workspaceId);
  }
  const required: Capability[] = [
    "draft.read",
    "draft.edit",
    "graphic.publish",
    "cuesheet.edit",
    "playout.edit",
    "playout.rehearse",
  ];
  if (!workspace || required.some((c) => !workspace.capabilities.includes(c)))
    throw new McpFailure("workflow_permissions_required");
  const fingerprint = createHash("sha256")
    .update(canonicalJson(input))
    .digest("hex");
  const directory = `${api.config.credentialFile}.workflows`;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await lstat(directory);
  if (
    !stat.isDirectory() ||
    (stat.mode & 0o777) !== 0o700 ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw new McpFailure("unsafe_workflow_directory");
  const identity = createHash("sha256")
    .update(
      canonicalJson([
        api.config.apiOrigin,
        context.actorId,
        input.workspaceId,
        input.workflowId,
      ]),
    )
    .digest("hex");
  const requestPath = join(directory, `${identity}.request.json`);
  const statePath = join(directory, `${identity}.state.json`);
  const startedAt = Date.now();
  const temporaryRequest = `${requestPath}.${randomUUID()}.tmp`;
  const requestFile = await open(temporaryRequest, "wx", 0o600);
  try {
    await requestFile.writeFile(
      JSON.stringify({
        config: { ...api.config, expectedActorId: context.actorId },
        input,
        fingerprint,
        statePath,
        startedAt,
      }),
    );
  } finally {
    await requestFile.close();
  }
  let created = false;
  try {
    // Publish only a complete request. Concurrent callers never read a partial JSON file.
    await link(temporaryRequest, requestPath);
    created = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    await unlink(temporaryRequest);
  }
  if (!created) {
    const file = await open(
      requestPath,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        (stat.mode & 0o777) !== 0o600 ||
        (process.getuid && stat.uid !== process.getuid())
      )
        throw new McpFailure("unsafe_workflow_file");
      const previous = JSON.parse(await file.readFile("utf8"));
      if (previous.fingerprint !== fingerprint)
        throw new McpFailure("workflow_id_conflict");
    } finally {
      await file.close();
    }
  } else {
    await writeWorkflowState(statePath, {
      status: "starting",
      workflowId: input.workflowId,
      startedAt: Date.now(),
    });
    const worker = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        fileURLToPath(new URL("./three-step-worker.ts", import.meta.url)),
        requestPath,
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
        void writeWorkflowState(statePath, {
          status: "needs_attention",
          workflowId: input.workflowId,
          error: "workflow_worker_start_failed",
          outputEnded: false,
        }),
    );
    worker.unref();
  }
  // Most demos finish within one call; slower validation continues independently of the CLI.
  const until = Date.now() + 20000;
  for (;;) {
    signal.throwIfAborted();
    let state: {
      status: string;
      startedAt: number;
      pid?: number;
      [key: string]: unknown;
    };
    try {
      state = JSON.parse(await readFile(statePath, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      state = { status: "starting", workflowId: input.workflowId, startedAt };
    }
    if (!["starting", "running"].includes(state.status)) return state;
    if (state.pid) {
      try {
        process.kill(state.pid, 0);
      } catch {
        return {
          ...state,
          status: "needs_attention",
          error: "workflow_worker_stopped",
          outputEnded: false,
        };
      }
    } else if (Date.now() - state.startedAt > 10000) {
      return {
        ...state,
        status: "needs_attention",
        error: "workflow_worker_start_unconfirmed",
        outputEnded: false,
      };
    }
    if (Date.now() >= until)
      return {
        ...state,
        retryAfterMs: 1000,
        recovery:
          "같은 workflowId와 동일한 입력으로 이 도구를 다시 호출하면 상태만 조회합니다. 재생은 중복 실행하지 않습니다.",
      };
    await delay(250, undefined, { signal });
  }
}
