import { EventEmitter } from "node:events";
import { chmod, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { WebCgApi } from "../../apps/mcp/src/api-client";
import { parseConfig } from "../../apps/mcp/src/config";
import {
  getGraphicsWorkflow,
  startGraphicsWorkflow,
  stopGraphicsWorkflow,
} from "../../apps/mcp/src/workflow";
import {
  graphicsWorkflowInput,
  validateWorkflowBudget,
  workflowPlan,
} from "../../apps/mcp/src/workflow-input";
import {
  checkWorkflowDirectory,
  readWorkflowFile,
  type WorkflowState,
  workflowPaths,
  workflowRequestSchema,
  writeWorkflowFile,
} from "../../apps/mcp/src/workflow-store";
import { graphicsWorkflowFixture } from "./fixtures/graphics-workflow";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn }));
const cleanup: string[] = [];
afterEach(async () => {
  spawn.mockReset();
  await Promise.all(
    cleanup.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function fixture(actorId = "actor") {
  const directory = await mkdtemp(join(tmpdir(), "webcg-workflow-"));
  cleanup.push(directory);
  const capabilities = [
    "draft.read",
    "draft.edit",
    "graphic.publish",
    "cuesheet.edit",
    "playout.edit",
    "playout.rehearse",
  ];
  const config = parseConfig({
    apiOrigin: "http://127.0.0.1:4280",
    credentialFile: join(directory, "credential.json"),
    workspaceIds: ["allowed"],
    defaultWorkspaceId: "allowed",
    expectedActorId: actorId,
    allowLocalHttp: true,
    workflowRendererOrigin: "http://127.0.0.1:5277",
    toolset: "basic",
  });
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      actorId,
      workspaces: [{ id: "allowed", capabilities }],
      nextCursor: null,
    }),
  );
  const api = new WebCgApi(config, fetcher, async () => ({
    version: 1,
    apiOrigin: config.apiOrigin,
    actorId,
    accessToken: "fixture",
    expiresAt: Date.now() + 60000,
  }));
  const input = graphicsWorkflowFixture();
  const paths = workflowPaths(config, input, actorId);
  const state: WorkflowState = {
    workflowId: input.workflowId,
    workspaceId: input.workspaceId,
    status: "completed",
    stage: "completed",
    startedAt: Date.now(),
    updatedAt: Date.now(),
    outputStarted: true,
    outputEnded: true,
    completedCycles: 2,
    appliedCommands: 13,
    projectId: `${input.workflowId}-project`,
  };
  spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    void writeWorkflowFile(paths.state, state);
    return child;
  });
  return { directory, config, capabilities, fetcher, api, input, paths, state };
}

it("creates a plan for every data row and step with exactly the requested cycles", () => {
  const input = graphicsWorkflowFixture();
  const plan = workflowPlan(input, ["a", "b"]);
  expect(plan).toHaveLength(12);
  expect(
    plan
      .filter((event) => event.action === "take")
      .map((event) => event.blockId),
  ).toEqual(["a", "b", "a", "b"]);
  expect(plan.filter((event) => event.action === "next")).toHaveLength(4);
  expect(plan.filter((event) => event.action === "out")).toHaveLength(4);
  expect(
    plan
      .filter((event) => event.action !== "take")
      .every((event) => event.delayMs === 500),
  ).toBe(true);
  input.playback.repeatCount = 5;
  input.graphic.steps = [{ id: "single", label: "하나" }];
  expect(workflowPlan(input, ["a", "b"])).toHaveLength(20);
});

it("rejects unsupported budgets, unknown data fields and duplicate areas before starting a worker", async () => {
  const f = await fixture();
  const signal = AbortSignal.timeout(5000);
  for (const changed of [
    { ...f.input, playback: { ...f.input.playback, repeatCount: 100 } },
    {
      ...f.input,
      items: [{ title: "잘못된 필드", values: { missing: "value" } }],
    },
    { ...f.input, grid: { ...f.input.grid, selectedIds: ["same", "same"] } },
  ])
    await expect(
      startGraphicsWorkflow(f.api, changed, signal),
    ).rejects.toThrow();
  expect(spawn).not.toHaveBeenCalled();
  expect(f.fetcher).not.toHaveBeenCalled();
  expect(await readdir(f.directory)).toEqual([]);
});

it("deduplicates concurrent starts, keeps immutable input and reads status without replay", async () => {
  const f = await fixture();
  const results = await Promise.all(
    Array.from({ length: 8 }, () =>
      startGraphicsWorkflow(f.api, f.input, AbortSignal.timeout(5000)),
    ),
  );
  expect(spawn).toHaveBeenCalledTimes(1);
  expect(results.every((result) => result.status === "completed")).toBe(true);
  expect((await getGraphicsWorkflow(f.api, f.input)).completedCycles).toBe(2);
  await expect(
    startGraphicsWorkflow(
      f.api,
      { ...f.input, title: "다른 입력" },
      AbortSignal.timeout(5000),
    ),
  ).rejects.toThrow("workflow_id_conflict");
  expect(spawn).toHaveBeenCalledTimes(1);
  const request = workflowRequestSchema.parse(
    await readWorkflowFile(f.paths.request),
  );
  expect(request.config.expectedActorId).toBe("actor");
  expect(request.input.graphic.html).toBe(f.input.graphic.html);
  expect(await readFile(f.paths.request, "utf8")).not.toContain(
    '"accessToken"',
  );
});

it("checks current permission and keeps another actor from reading an existing workflow", async () => {
  const f = await fixture();
  f.capabilities.splice(f.capabilities.indexOf("playout.rehearse"), 1);
  await expect(
    startGraphicsWorkflow(f.api, f.input, AbortSignal.timeout(5000)),
  ).rejects.toThrow("workflow_permissions_required");
  expect(spawn).not.toHaveBeenCalled();
  f.capabilities.push("playout.rehearse");
  await startGraphicsWorkflow(f.api, f.input, AbortSignal.timeout(5000));
  const other = new WebCgApi(
    { ...f.config, expectedActorId: "other" },
    async () =>
      Response.json({
        actorId: "other",
        workspaces: [{ id: "allowed", capabilities: ["draft.read"] }],
        nextCursor: null,
      }),
    async () => ({
      version: 1,
      apiOrigin: f.config.apiOrigin,
      actorId: "other",
      accessToken: "other",
      expiresAt: Date.now() + 60000,
    }),
  );
  await expect(getGraphicsWorkflow(other, f.input)).rejects.toThrow(
    "workflow_not_found",
  );
});

it("reports a dead worker as uncertain and never starts a replacement or claims a stopped output", async () => {
  const f = await fixture();
  await startGraphicsWorkflow(f.api, f.input, AbortSignal.timeout(5000));
  await writeWorkflowFile(f.paths.state, {
    ...f.state,
    status: "playing",
    pid: 2147483647,
    outputEnded: false,
  });
  const result = await getGraphicsWorkflow(f.api, f.input);
  expect(result.status).toBe("needs_attention");
  expect(result.outputEnded).toBe(false);
  expect(
    (await stopGraphicsWorkflow(f.api, f.input, AbortSignal.timeout(5000)))
      .status,
  ).toBe("needs_attention");
  expect(spawn).toHaveBeenCalledTimes(1);
});

it("refuses unsafe private records and does not accept a project URL or live mode as input", async () => {
  const f = await fixture();
  await startGraphicsWorkflow(f.api, f.input, AbortSignal.timeout(5000));
  await chmod(f.paths.request, 0o644);
  await expect(getGraphicsWorkflow(f.api, f.input)).rejects.toThrow(
    "unsafe_workflow_file",
  );
  expect(
    graphicsWorkflowInput.safeParse({
      ...f.input,
      projectId: "existing-project",
    }).success,
  ).toBe(false);
  expect(
    graphicsWorkflowInput.safeParse({
      ...f.input,
      playback: { ...f.input.playback, mode: "live" },
    }).success,
  ).toBe(false);
  await checkWorkflowDirectory(f.paths.directory);
  validateWorkflowBudget(f.input);
});
