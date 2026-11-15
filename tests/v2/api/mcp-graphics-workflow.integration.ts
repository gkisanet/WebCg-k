import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { type Browser, chromium } from "@playwright/test";
import sharp from "sharp";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { chromiumHtmlValidator } from "../../../apps/api/src/html-validation-renderer";
import { WebCgApi } from "../../../apps/mcp/src/api-client";
import { parseConfig } from "../../../apps/mcp/src/config";
import { saveCredential } from "../../../apps/mcp/src/credentials";
import { createWebCgMcp } from "../../../apps/mcp/src/server";
import {
  getGraphicsWorkflow,
  stopGraphicsWorkflow,
} from "../../../apps/mcp/src/workflow";
import { graphicsWorkflowFixture } from "../fixtures/graphics-workflow";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let validationUi: ViteDevServer;
let renderer: ViteDevServer;
let browser: Browser;
let app: ReturnType<typeof createApi>;
let apiOrigin: string;
let rendererOrigin: string;
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let actorId: string;
let loseCommandResponse = false;
let lostResponses = 0;
const postedCommandKeys: string[] = [];
const tasks: {
  api: WebCgApi;
  input: ReturnType<typeof graphicsWorkflowFixture>;
  directory: string;
  client: Client;
  server: ReturnType<typeof createWebCgMcp>;
}[] = [];
const evidence = resolve(".local/v2/mcp-graphics-workflow", String(Date.now()));

beforeAll(async () => {
  await migrate(pool);
  await mkdir(evidence, { recursive: true });
  validationUi = await createServer({
    root: resolve("apps/studio"),
    configFile: false,
    resolve: { tsconfigPaths: true },
    optimizeDeps: { entries: ["html-validation.html"] },
    server: { host: "127.0.0.1", port: 0 },
  });
  await validationUi.listen();
  const validationOrigin = validationUi.resolvedUrls?.local[0];
  if (!validationOrigin) throw new Error("validation server unavailable");
  app = createApi({
    pool,
    authenticate: async (token) =>
      token === "fixture-editor"
        ? { id: actorId }
        : fixtureAuthentication(token),
    htmlValidator: chromiumHtmlValidator(
      `${validationOrigin}html-validation.html`,
    ),
  });
  app.addHook("onSend", async (request, reply, payload) => {
    const key = String(request.headers["idempotency-key"] ?? "");
    if (
      request.method === "POST" &&
      request.url.endsWith("/commands") &&
      key.includes("-cycle-")
    )
      postedCommandKeys.push(key);
    if (
      loseCommandResponse &&
      key.endsWith("-cycle-1-item-1-take") &&
      request.method === "POST" &&
      request.url.endsWith("/commands")
    ) {
      loseCommandResponse = false;
      lostResponses++;
      reply.raw.destroy();
    }
    return payload;
  });
  apiOrigin = await app.listen({ host: "127.0.0.1", port: 0 });
  const previous = process.env.WEBCG_V2_API_PROXY;
  process.env.WEBCG_V2_API_PROXY = apiOrigin;
  try {
    renderer = await createServer({
      root: resolve("apps/renderer"),
      configFile: resolve("apps/renderer/vite.config.ts"),
      server: { host: "127.0.0.1", port: 0 },
    });
    await renderer.listen();
  } finally {
    if (previous === undefined) delete process.env.WEBCG_V2_API_PROXY;
    else process.env.WEBCG_V2_API_PROXY = previous;
  }
  rendererOrigin = new URL(renderer.resolvedUrls?.local[0] ?? "").origin;
  browser = await chromium.launch({ headless: true });
}, 90000);

beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  // Each MCP account lists only its own fixture workspace, even when the
  // disposable database retains workspaces from previous test runs.
  actorId = `workflow-${randomUUID()}`;
  await pool.query(
    "UPDATE v2_authoring.memberships SET actor_id=$2,capabilities=array_cat(capabilities,ARRAY['playout.edit','playout.rehearse']) WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId, actorId],
  );
  const grid = await app.inject({
    method: "POST",
    url: `${fixture.base}/catalog/grid`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": "fixture-grid-create",
    },
    payload: {
      id: "grid",
      scope: "workspace",
      value: {
        kind: "grid",
        title: "자동화 그리드",
        description: "fixture",
        width: 1920,
        height: 1080,
        columns: 2,
        rows: 2,
        safePercent: 5,
      },
    },
  });
  expect(grid.statusCode).toBe(201);
});

afterEach(async () => {
  loseCommandResponse = false;
  for (const task of tasks.splice(0)) {
    try {
      await stopGraphicsWorkflow(
        task.api,
        task.input,
        AbortSignal.timeout(30000),
      );
      const status = await until(
        () => getGraphicsWorkflow(task.api, task.input),
        (value) =>
          ["completed", "stopped", "needs_attention"].includes(value.status),
        30000,
      );
      expect(["completed", "stopped", "needs_attention"]).toContain(
        status.status,
      );
      await writeFile(
        join(evidence, `${task.input.workflowId}-final.json`),
        JSON.stringify(status, null, 2),
      );
    } finally {
      await task.client.close();
      await task.server.close();
    }
    await rm(task.directory, { recursive: true, force: true });
  }
});
afterAll(async () => {
  await browser?.close();
  await renderer?.close();
  await validationUi?.close();
  await app?.close();
  await pool.end();
});

async function start(
  options: { repeats?: number; seconds?: number; invalidHtml?: boolean } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), "webcg-workflow-browser-"));
  const config = parseConfig({
    apiOrigin,
    credentialFile: join(directory, "credential.json"),
    workspaceIds: [fixture.workspaceId],
    defaultWorkspaceId: fixture.workspaceId,
    expectedActorId: actorId,
    allowLocalHttp: true,
    workflowRendererOrigin: rendererOrigin,
    toolset: "basic",
  });
  await saveCredential(config.credentialFile, {
    version: 1,
    apiOrigin,
    actorId,
    accessToken: "fixture-editor",
    expiresAt: Date.now() + 3600000,
  });
  const api = new WebCgApi(config);
  const input = graphicsWorkflowFixture(fixture.workspaceId);
  input.playback.repeatCount = options.repeats ?? 2;
  input.playback.stepSeconds = options.seconds ?? 1;
  if (options.invalidHtml)
    input.graphic.js =
      'export default () => ({show(){throw new Error("fixture failure")}});';
  const server = createWebCgMcp(api);
  const client = new Client({
    name: "workflow-browser-integration",
    version: "1",
  });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await client.connect(ct);
  tasks.push({ api, input, directory, client, server });
  const { workspaceId: _workspace, ...args } = input;
  const result = await client.callTool(
    { name: "webcg_start_graphics_workflow", arguments: args },
    { timeout: 30000 },
  );
  expect(result.isError, JSON.stringify(result)).toBeUndefined();
  return { api, input, client, server, directory, result, args };
}

async function until<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeout = 90000,
) {
  const deadline = Date.now() + timeout;
  let value: T;
  do {
    value = await read();
    if (done(value)) return value;
    await delay(200);
  } while (Date.now() < deadline);
  throw new Error(`workflow condition timeout: ${JSON.stringify(value)}`);
}
async function waiting(task: Awaited<ReturnType<typeof start>>) {
  const status = await until(
    () => getGraphicsWorkflow(task.api, task.input),
    (value) => ["waiting_renderer", "needs_attention"].includes(value.status),
  );
  await writeFile(
    join(evidence, `${task.input.workflowId}-status.json`),
    JSON.stringify(status, null, 2),
  );
  if (status.status === "needs_attention") {
    const validations = await pool.query(
      "SELECT status,diagnostics FROM v2_authoring.html_validations WHERE workspace_id=$1",
      [fixture.workspaceId],
    );
    throw new Error(
      `workflow preparation failed: ${JSON.stringify({ status, validations: validations.rows })}`,
    );
  }
  expect(status.status, JSON.stringify(status)).toBe("waiting_renderer");
  if (!("rendererUrl" in status) || typeof status.rendererUrl !== "string")
    throw new Error("renderer link missing");
  return status.rendererUrl;
}

it("prepares real HTML/data, waits for the external renderer, survives a lost reply/reload and finishes exactly two cycles", async () => {
  // Allow PNG inspection and reload between confirmed commands. A one-second
  // hold can expire during those probes and reload an already pending NEXT.
  const task = await start({ seconds: 3 });
  const url = await waiting(task);
  const before = await pool.query(
    "SELECT count(*)::int AS n FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(before.rows[0].n).toBe(0);
  loseCommandResponse = true;
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(url);
    await page
      .locator('#scene[data-connection="connected"]')
      .waitFor({ state: "attached", timeout: 30000 });
    await until(
      () => getGraphicsWorkflow(task.api, task.input),
      (value) =>
        value.appliedCommands >= 1 || value.status === "needs_attention",
    );
    expect(await page.locator("#rehearsal-notice").isVisible()).toBe(true);
    // The rehearsal notice is UI, separate from the graphics alpha check.
    const badgeStyle = await page.addStyleTag({
      content: "#rehearsal-notice { visibility: hidden !important; }",
    });
    const first = await page.screenshot({
      path: join(evidence, "first.png"),
      omitBackground: true,
    });
    expect(
      (await sharp(first).ensureAlpha().stats()).channels[3]?.max,
    ).toBeGreaterThan(0);
    for (const region of [
      { left: 960, top: 0, width: 960, height: 1080 },
      { left: 0, top: 540, width: 960, height: 540 },
    ]) {
      const cropped = await sharp(first).extract(region).toBuffer();
      expect(
        (await sharp(cropped).ensureAlpha().stats()).channels[3]?.max,
      ).toBe(0);
    }
    await badgeStyle.evaluate((element) =>
      element.parentNode?.removeChild(element),
    );
    await page.reload();
    await page
      .locator('#scene[data-connection="connected"]')
      .waitFor({ state: "attached", timeout: 30000 });
    // The detached worker continues after the MCP connection/server are closed.
    await task.client.close();
    await task.server.close();
    const recoveryServer = createWebCgMcp(task.api);
    const recoveryClient = new Client({
      name: "workflow-recovery",
      version: "1",
    });
    const [recoveryCt, recoverySt] = InMemoryTransport.createLinkedPair();
    await recoveryServer.connect(recoverySt);
    await recoveryClient.connect(recoveryCt);
    const tracked = tasks.find(
      (value) => value.input.workflowId === task.input.workflowId,
    );
    if (!tracked) throw new Error("missing fixture task");
    tracked.client = recoveryClient;
    tracked.server = recoveryServer;
    const repeated = await recoveryClient.callTool({
      name: "webcg_start_graphics_workflow",
      arguments: task.args,
    });
    expect(repeated.isError).toBeUndefined();
    const final = await until(
      () => getGraphicsWorkflow(task.api, task.input),
      (value) => ["completed", "needs_attention"].includes(value.status),
    );
    expect(final.status, JSON.stringify(final)).toBe("completed");
    expect(final.completedCycles).toBe(2);
    expect(final.appliedCommands).toBe(13);
    expect(final.outputEnded).toBe(true);
    expect(lostResponses).toBe(1);
    const keys = postedCommandKeys.filter((key) =>
      key.startsWith(task.input.workflowId),
    );
    expect(keys).toHaveLength(12);
    expect(new Set(keys).size).toBe(12);
    const png = await page.screenshot({
      path: join(evidence, "finished.png"),
      omitBackground: true,
    });
    expect((await sharp(png).ensureAlpha().stats()).channels[3]?.max).toBe(0);
    const sessions = (await task.api.get(fixture.workspaceId, [
      "playout-projects",
      `${task.input.workflowId}-project`,
      "sessions",
    ])) as {
      sessions: {
        lease: { holder: unknown };
        pendingCommandId: unknown;
        observed: { snapshot: { layers: unknown[] } };
        reconciliationRequired: boolean;
      }[];
    };
    expect(sessions.sessions[0]?.lease.holder).toBeNull();
    expect(sessions.sessions[0]?.pendingCommandId).toBeNull();
    expect(sessions.sessions[0]?.observed.snapshot.layers).toEqual([]);
    expect(sessions.sessions[0]?.reconciliationRequired).toBe(false);
    expect(
      (await getGraphicsWorkflow(task.api, task.input)).completedCycles,
    ).toBe(2);
    expect(errors).toEqual([]);
    console.info("Workflow browser evidence", evidence, JSON.stringify(final));
  } finally {
    await context.close();
  }
}, 180000);

it("stops while waiting without sending output commands and does not restart on replay", async () => {
  const task = await start();
  await waiting(task);
  const result = await task.client.callTool({
    name: "webcg_stop_workflow",
    arguments: { workflowId: task.input.workflowId },
  });
  expect(result.isError).toBeUndefined();
  const final = await until(
    () => getGraphicsWorkflow(task.api, task.input),
    (value) => ["stopped", "needs_attention"].includes(value.status),
  );
  expect(final.status, JSON.stringify(final)).toBe("stopped");
  expect(final.outputStarted).toBe(false);
  expect(final.outputEnded).toBe(true);
  const commands = await pool.query(
    "SELECT count(*)::int AS n FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(commands.rows[0].n).toBe(0);
  const replay = await task.client.callTool({
    name: "webcg_start_graphics_workflow",
    arguments: task.args,
  });
  expect(replay.structuredContent).toMatchObject({
    data: { status: "stopped", outputEnded: true },
  });
}, 120000);

it("fails closed on HTML runtime validation before publishing or creating an output session", async () => {
  const task = await start({ invalidHtml: true });
  const final = await until(
    () => getGraphicsWorkflow(task.api, task.input),
    (value) => value.status === "needs_attention",
  );
  expect(final.error).toBe("html_validation_failed");
  expect(final.outputStarted).toBe(false);
  expect(final.outputEnded).toBe(true);
  expect(final.projectId).toBeUndefined();
  expect(final.sessionId).toBeUndefined();
  const executions = await pool.query(
    "SELECT count(*)::int AS n FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(executions.rows[0].n).toBe(0);
}, 120000);

it("confirms an early stop on the real renderer without completing the requested repeats", async () => {
  const task = await start({ repeats: 5, seconds: 2 });
  const url = await waiting(task);
  const page = await browser.newPage({
    viewport: { width: 1920, height: 1080 },
  });
  try {
    await page.goto(url);
    await until(
      () => getGraphicsWorkflow(task.api, task.input),
      (value) =>
        value.appliedCommands >= 1 || value.status === "needs_attention",
    );
    await stopGraphicsWorkflow(
      task.api,
      task.input,
      AbortSignal.timeout(30000),
    );
    const final = await until(
      () => getGraphicsWorkflow(task.api, task.input),
      (value) => ["stopped", "needs_attention"].includes(value.status),
    );
    expect(final.status, JSON.stringify(final)).toBe("stopped");
    expect(final.outputEnded).toBe(true);
    expect(final.completedCycles).toBeLessThan(5);
    expect(
      (
        await sharp(await page.screenshot({ omitBackground: true }))
          .ensureAlpha()
          .stats()
      ).channels[3]?.max,
    ).toBe(0);
  } finally {
    await page.close();
  }
}, 120000);
