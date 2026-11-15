/** Explicit local web rehearsal demo, using only the dedicated automation profile. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import sharp from "sharp";
import { WebCgApi } from "../../apps/mcp/src/api-client";
import { configFromEnvironment } from "../../apps/mcp/src/config";
import { existingEntry, readSetupFile } from "../../apps/mcp/src/setup";

const root = resolve(import.meta.dirname, "../..");
const out = resolve(root, ".local/v2/mcp-three-step");
await mkdir(out, { recursive: true });
const entry = existingEntry(
  (await readSetupFile(resolve(root, ".local/mcp/profiles/automation.json")))
    .config,
);
const config = configFromEnvironment(entry.env);
assert.equal(config.apiOrigin, "http://127.0.0.1:4280");
assert.equal(config.defaultWorkspaceId, "webcg-automation");
const api = new WebCgApi(config);
const dataOf = (reply: unknown) => {
  const data = (reply as { structuredContent?: { data?: unknown } })
    .structuredContent?.data;
  assert(data && typeof data === "object" && !Array.isArray(data));
  return data as Record<string, unknown>;
};
const transportFor = () =>
  new StdioClientTransport({
    command: entry.command,
    args: entry.args,
    cwd: entry.cwd,
    env: entry.env,
    stderr: "pipe",
  });
let transport = transportFor();
transport.stderr?.on("data", () => undefined);
const clientFor = () =>
  new Client({
    name: "local-three-step-acceptance",
    version: "1",
  });
let client = clientFor();
const args = {
  workflowId: randomUUID(),
  gridName: "재난자막",
  areaName: "재난자막",
  title: "3단계 방송 그래픽 · MCP 예시",
  steps: [
    "기상 상황을 확인하세요",
    "안전한 장소로 이동하세요",
    "안내 방송을 확인하세요",
  ],
  stepSeconds: 1,
};
await writeFile(resolve(out, "request.json"), JSON.stringify(args, null, 2));
try {
  await client.connect(transport);
  let result: Record<string, unknown> = {};
  let disconnected = false;
  const startedAt = Date.now();
  do {
    const reply = await client.callTool(
      { name: "webcg_run_three_step_workflow", arguments: args },
      { timeout: 30000 },
    );
    assert(!reply.isError, JSON.stringify(reply));
    result = dataOf(reply);
    console.info(
      JSON.stringify({
        status: result.status,
        stage: result.stage,
        elapsedMs: Date.now() - startedAt,
        error: result.error,
      }),
    );
    if (!["running", "starting"].includes(String(result.status))) break;
    if (!disconnected) {
      // A headless CLI may exit while the independent playback is still running.
      await client.close();
      await transport.close();
      transport = transportFor();
      transport.stderr?.on("data", () => undefined);
      client = clientFor();
      await client.connect(transport);
      disconnected = true;
    }
    await delay(500);
  } while (Date.now() - startedAt < 210000);
  await writeFile(resolve(out, "result.json"), JSON.stringify(result, null, 2));
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.equal(result.outputEnded, true);
  assert.equal(result.appliedCommands, 13);
  assert.equal(result.completedCycles, 3);
  const evidence = String(result.evidenceDir);
  for (let cycle = 1; cycle <= 3; cycle++)
    for (let index = 0; index < 4; index++) {
      const png = await readFile(
        resolve(evidence, `cycle-${cycle}-${index}.png`),
      );
      const image = sharp(png).ensureAlpha();
      const { channels } = await image.stats();
      assert.equal(
        (channels[3]?.max ?? 0) > 0,
        index < 3,
        `cycle ${cycle}, stage ${index}: visible pixels`,
      );
      if (index < 3) {
        const outsidePng = await sharp(png)
          .extract({ left: 0, top: 0, width: 400, height: 200 })
          .toBuffer();
        const outside = await sharp(outsidePng).ensureAlpha().stats();
        assert.equal(
          outside.channels[3]?.max,
          0,
          "Pixels outside selected grid area stay transparent",
        );
      }
    }
  const final = await sharp(resolve(evidence, "finished.png"))
    .ensureAlpha()
    .stats();
  assert.equal(final.channels[3]?.max, 0);
  const sessions = (await api.get("webcg-automation", [
    "playout-projects",
    String(result.projectId),
    "sessions",
  ])) as {
    sessions: {
      identity: { kind: string };
      lease: { holder: unknown };
      observed: { snapshot: { layers: unknown[] } };
      pendingCommandId: unknown;
      reconciliationRequired: boolean;
    }[];
  };
  assert.equal(sessions.sessions.length, 1);
  const session = sessions.sessions[0];
  assert(session);
  assert.equal(session.identity.kind, "rehearsal");
  assert.equal(session.lease.holder, null);
  assert.equal(session.observed.snapshot.layers.length, 0);
  assert.equal(session.pendingCommandId, null);
  assert.equal(session.reconciliationRequired, false);
  const replay = await client.callTool({
    name: "webcg_run_three_step_workflow",
    arguments: args,
  });
  assert.deepEqual(
    dataOf(replay),
    result,
    "Same ID only reads the existing result",
  );
  const conflict = await client.callTool({
    name: "webcg_run_three_step_workflow",
    arguments: { ...args, steps: ["변경", "둘", "셋"] },
  });
  assert.equal(conflict.isError, true);
  assert(JSON.stringify(conflict).includes("workflow_id_conflict"));
  await writeFile(
    resolve(out, "validation.json"),
    JSON.stringify(
      {
        status: "passed",
        workflowId: args.workflowId,
        cycles: 3,
        appliedCommands: 13,
        visibleFrames: 9,
        transparentFrames: 4,
        leaseReleased: true,
        replayDidNotRepeat: true,
        clientRestartedDuringPlayback: disconnected,
        changedInputRejected: true,
        elapsedMs: Date.now() - startedAt,
      },
      null,
      2,
    ),
  );
  console.info("Local MCP three-step rehearsal verified.");
} finally {
  await client.close();
  await transport.close();
}
