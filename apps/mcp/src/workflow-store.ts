import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { canonicalJson } from "@webcg/contracts";
import { z } from "zod";
import { configSchema, type McpConfig } from "./config";
import { McpFailure } from "./errors";
import { graphicsWorkflowInput, type WorkflowTarget } from "./workflow-input";

export const workflowRequestSchema = z.strictObject({
  version: z.literal(1),
  config: configSchema,
  input: graphicsWorkflowInput,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  startedAt: z.number().int().positive(),
});
export type WorkflowRequest = z.infer<typeof workflowRequestSchema>;
export type WorkflowState = {
  workflowId: string;
  workspaceId: string;
  status:
    | "starting"
    | "preparing"
    | "waiting_renderer"
    | "playing"
    | "stopping"
    | "completed"
    | "stopped"
    | "needs_attention";
  stage: string;
  startedAt: number;
  updatedAt: number;
  pid?: number;
  sessionId?: string;
  outputStarted: boolean;
  outputEnded: boolean;
  completedCycles: number;
  appliedCommands: number;
  projectId?: string;
  cuesheetId?: string;
  htmlId?: string;
  rendererWaitUntil?: number;
  error?: string;
  cleanupError?: string;
  stopRequested?: boolean;
  pendingCommand?: { operationKey: string; action: string };
};

export function workflowPaths(
  config: McpConfig,
  target: WorkflowTarget,
  actorId: string,
) {
  const identity = createHash("sha256")
    .update(
      canonicalJson([
        "graphics-v1",
        config.apiOrigin,
        actorId,
        target.workspaceId,
        target.workflowId,
      ]),
    )
    .digest("hex");
  const directory = `${config.credentialFile}.workflows`;
  const base = join(directory, identity);
  return {
    directory,
    request: `${base}.graphics.request.json`,
    state: `${base}.graphics.state.json`,
    stop: `${base}.graphics.stop.json`,
    link: `${base}.graphics.link.json`,
    journal: `${base}.graphics.journal.json`,
  };
}
export type WorkflowPaths = ReturnType<typeof workflowPaths>;

export async function checkWorkflowDirectory(path: string, create = false) {
  if (create) await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (stat.mode & 0o777) !== 0o700 ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw new McpFailure("unsafe_workflow_directory");
}

export async function readWorkflowFile(path: string): Promise<unknown> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      (stat.mode & 0o777) !== 0o600 ||
      (process.getuid && stat.uid !== process.getuid()) ||
      stat.size > 3 * 1024 * 1024
    )
      throw new McpFailure("unsafe_workflow_file");
    return JSON.parse(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
}

async function syncedFile(path: string, value: unknown) {
  const file = await open(path, "wx", 0o600);
  try {
    await file.writeFile(JSON.stringify(value));
    await file.sync();
  } finally {
    await file.close();
  }
}
async function syncDirectory(path: string) {
  const file = await open(dirname(path), constants.O_RDONLY);
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

export async function writeWorkflowFile(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await syncedFile(temporary, value);
    await rename(temporary, path);
    await syncDirectory(path);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

/** Publish only complete immutable records; one concurrent caller wins. */
export async function publishWorkflowFile(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await syncedFile(temporary, value);
    try {
      await link(temporary, path);
      await syncDirectory(path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      return false;
    }
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

export async function workflowStopRequested(paths: WorkflowPaths) {
  try {
    await readWorkflowFile(paths.stop);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export function workerAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
