/** Real API + local service process + built renderer in Chromium. Fixture auth.
 * Monotonic request -> visible-layer rAF observation, not physical SDI pixels. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect, type Page } from "@playwright/test";
import type {
  PlayoutExecutionCommand,
  PlayoutWarmAction,
} from "@webcg/contracts";
import { localOutputSystem } from "./fixtures/local-output-system";
import { calibrateClock } from "./playout-latency-probe";
import { PlayoutRequestTrace } from "./playout-request-trace";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const smoke = process.argv.includes("--smoke");
const recheck = process.argv.includes("--recheck");
const diagnose = process.argv.includes("--diagnose");
const localTrigger = process.argv.includes("--local-trigger");
const localOnly = process.argv.includes("--local-only");
assert(!localTrigger || localOnly, "local-trigger requires local-only");
const batchArgument = process.argv.find((arg) =>
  arg.startsWith("--batch-size="),
);
const batchSize = batchArgument
  ? Number(batchArgument.split("=")[1])
  : undefined;
assert(
  batchSize === undefined ||
    (localOnly &&
      recheck &&
      Number.isInteger(batchSize) &&
      batchSize >= 1 &&
      batchSize <= 500),
  "batch-size requires local-only recheck and an integer from 1 to 500",
);
assert(
  Number(smoke) + Number(recheck) + Number(diagnose) <= 1,
  "choose one mode",
);
const perGroup = batchSize ?? (smoke ? 2 : diagnose ? 10 : recheck ? 25 : 500);
const coldPerGroup = smoke ? 1 : recheck || diagnose ? 0 : 3;
const warmup = smoke ? 1 : diagnose ? 3 : recheck ? 5 : 10;
const out = `.local/v2/local-output-latency/${new Date().toISOString().replaceAll(":", "-")}${localTrigger ? "-trigger" : ""}${smoke ? "-smoke" : diagnose ? "-diagnose" : recheck ? "-recheck" : ""}`;
await mkdir(out, { recursive: true });
const trace = diagnose ? new PlayoutRequestTrace() : undefined;
const fixture = await localOutputSystem({ trace });
const reservation = createServer();
reservation.listen(0, "127.0.0.1");
await once(reservation, "listening");
const port = (reservation.address() as { port: number }).port;
await new Promise<void>((done) => reservation.close(() => done()));
const localOrigin = `http://127.0.0.1:${port}`;
const dataDir = join(fixture.root, "cache");
const configFile = join(fixture.root, "config.json");
await writeFile(
  configFile,
  JSON.stringify({
    apiUrl: `${fixture.origin}/api/v2`,
    registrationKeyFile: fixture.registrationKeyFile,
    dataDir,
    port,
    rendererDir: fixture.rendererDir,
  }),
  { mode: 0o600 },
);
const child = spawn(
  process.execPath,
  ["--import", "tsx", "src/main.ts", "--config", configFile],
  {
    cwd: fileURLToPath(new URL("../../apps/output-client/", import.meta.url)),
    stdio: ["ignore", "pipe", "pipe"],
  },
);
const exited = once(child, "exit");
let processErrors = "";
child.stderr.on("data", (bytes) => {
  processErrors += bytes.toString();
});
let localKey = "";
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const samples: Record<string, unknown>[] = [];
const cold: Record<string, unknown>[] = [];
const browserErrors: string[] = [];
let selection = 0;
type Mode = "central" | "local";
async function local<T>(
  path: string,
  method = "GET",
  body?: unknown,
  token = localKey,
): Promise<T> {
  const response = await fetch(localOrigin + path, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20_000),
  });
  const value = await response.json();
  assert(
    response.ok,
    `${method} ${path}: ${response.status} ${value.error?.code}`,
  );
  return value as T;
}
type Status = {
  freshness: string;
  downloaded: unknown;
  renderer: null | {
    prepared: string | null;
    active: null | { hash: string; sequence: number };
    authorized: boolean;
  };
};
async function stage(page: Page, action: PlayoutWarmAction) {
  const session = await fixture.refresh();
  const ready = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith("/stage-ready") &&
      response.status() === 200,
    { timeout: 20_000 },
  );
  const started = performance.now();
  await fixture.api(`${fixture.sessionPath}/stage`, "POST", {
    controllerId: fixture.controllerId,
    epoch: session.lease.epoch,
    selection: ++selection,
    expectedProgress: session.progress,
    expectedObservedHash: session.observed.hash,
    preparationId:
      "preparationId" in action ? action.preparationId : action.blockId,
    digest: "digest" in action ? action.digest : session.observed.hash,
    action,
  });
  await ready;
  return performance.now() - started;
}
async function execute(
  action: PlayoutWarmAction | { kind: "cut" },
  page: Page,
  measure = false,
) {
  const session = await fixture.refresh();
  const requestBody = {
    controllerId: fixture.controllerId,
    epoch: session.lease.epoch,
    expectedProgress: session.progress,
    expectedObservedHash: session.observed.hash,
    expiresAtMs: Date.now() + 15_000,
    command: action,
  };
  const armAt = performance.now();
  const reserved =
    localTrigger && action.kind === "position"
      ? await local<{ ticket: string; commandId: string; sequence: number }>(
          "/v1/commands/arm",
          "POST",
          requestBody,
          "fixture-editor",
        )
      : null;
  const armMs = reserved ? performance.now() - armAt : 0;
  if (measure)
    await page.evaluate(() => {
      const p = Reflect.get(window, "localLatency");
      p.watch = true;
      p.first = 0;
      p.complete = 0;
      p.started = 0;
      p.applied = 0;
      p.sequence = Number(
        document.querySelector<HTMLElement>("#scene")?.dataset.sequence ?? 0,
      );
      p.assets = 0;
      p.syncs = [];
    });
  const reads = fixture.fileReads();
  const at = performance.now();
  let accepted: { command: { id: string; sequence: number } };
  if (reserved) {
    await local("/v1/commands/trigger", "POST", undefined, reserved.ticket);
    accepted = {
      command: { id: reserved.commandId, sequence: reserved.sequence },
    };
  } else
    accepted = await fixture.api<{ command: PlayoutExecutionCommand }>(
      `${fixture.sessionPath}/commands`,
      "POST",
      requestBody,
    );
  const responseMs = performance.now() - at;
  if (measure)
    await page.waitForFunction(
      () => Reflect.get(window, "localLatency").complete > 0,
      undefined,
      { timeout: 15_000 },
    );
  await expect
    .poll(
      async () => {
        const latest = await fixture.refresh();
        if (
          latest.pendingCommandId === null &&
          latest.progress !== accepted.command.sequence
        ) {
          const result = await fixture.api<{
            command: PlayoutExecutionCommand;
          }>(`${fixture.sessionPath}/commands/${accepted.command.id}`);
          assert(
            result.command.status !== "failed",
            `command failed: ${result.command.reason}`,
          );
        }
        return latest.progress;
      },
      { timeout: 15_000, intervals: [10, 20, 50] },
    )
    .toBe(accepted.command.sequence);
  const probe = measure
    ? await page.evaluate(() => {
        const p = Reflect.get(window, "localLatency");
        p.watch = false;
        return {
          first: p.first,
          complete: p.complete,
          started: p.started,
          applied: p.applied,
          assets: p.assets,
          syncs: p.syncs as {
            sequence: number;
            headersAt: number;
            parsedAt: number;
            responseBytes: number;
          }[],
        };
      })
    : null;
  return {
    at,
    responseMs,
    armMs,
    probe,
    centralFileReads: fixture.fileReads() - reads,
    sequence: accepted.command.sequence,
  };
}
async function open(mode: Mode) {
  assert(browser);
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await page.addInitScript((diagnostics: boolean) => {
    Reflect.set(window, "__name", (value: unknown) => value);
    const p = {
      watch: false,
      first: 0,
      complete: 0,
      started: 0,
      applied: 0,
      sequence: 0,
      assets: 0,
      frameIntervals: [] as number[],
      syncs: [] as {
        sequence: number;
        headersAt: number;
        parsedAt: number;
        responseBytes: number;
      }[],
    };
    Reflect.set(window, "localLatency", p);
    const original = window.fetch.bind(window);
    window.fetch = (...args) => {
      const path = new URL(
        typeof args[0] === "string"
          ? args[0]
          : args[0] instanceof URL
            ? args[0].href
            : args[0].url,
        location.href,
      ).pathname;
      if (p.watch) {
        if (path.endsWith("/started")) p.started = performance.now();
        if (path.endsWith("/applied")) p.applied = performance.now();
        if (path.startsWith("/api/v2/playout-renderer/assets/")) p.assets++;
      }
      const result = original(...args);
      if (!diagnostics || !path.endsWith("/sync")) return result;
      return result.then((response) => {
        const headersAt = performance.now();
        const json = response.json.bind(response);
        response.json = async () => {
          const value = await json();
          if (p.watch && value?.directive?.kind === "command") {
            p.syncs.push({
              sequence: value.directive.command.sequence,
              headersAt,
              parsedAt: performance.now(),
              responseBytes: Number(response.headers.get("content-length")),
            });
            if (p.syncs.length > 8) p.syncs.shift();
          }
          return value;
        };
        return response;
      });
    };
    let previous = 0;
    const tick = (now: number) => {
      if (previous && p.watch) p.frameIntervals.push(now - previous);
      previous = now;
      if (p.frameIntervals.length > 512) p.frameIntervals.shift();
      if (p.watch) {
        const canvas = document.querySelector<HTMLElement>("#scene");
        const visible = [
          ...document.querySelectorAll<HTMLElement>("[data-output-layer]"),
        ].some(
          (node) =>
            Number(getComputedStyle(node).opacity) > 0.01 &&
            node.getBoundingClientRect().width > 0,
        );
        if (visible && !p.first) p.first = performance.now();
        if (
          p.first &&
          Number(canvas?.dataset.sequence ?? 0) > p.sequence &&
          !p.complete
        )
          p.complete = performance.now();
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, diagnose);
  const before = performance.now();
  const url =
    mode === "central"
      ? await fixture.remoteBootstrap()
      : (await local<{ rendererUrl: string }>("/v1/renderer-bootstrap", "POST"))
          .rendererUrl;
  await page.goto(url);
  await expect(page.locator("#scene")).toHaveAttribute("data-asset-mode", mode);
  const bootId = await page.locator("#scene").getAttribute("data-boot");
  await expect
    .poll(
      async () => {
        const renderer = (await fixture.refresh()).renderer;
        return renderer?.bootId === bootId && renderer.restored;
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  assert.equal(new URL(page.url()).hash, "");
  return { page, context, bootMs: performance.now() - before };
}
function stats(rows: Record<string, unknown>[], key: string) {
  const values = rows.map((r) => Number(r[key])).sort((a, b) => a - b);
  const quantile = (q: number) =>
    values[Math.max(0, Math.ceil(values.length * q) - 1)] ?? null;
  return {
    n: values.length,
    p50: quantile(0.5),
    p95: quantile(0.95),
    p99: quantile(0.99),
    max: values.at(-1) ?? null,
  };
}
try {
  await expect
    .poll(
      async () => {
        if (child.exitCode !== null)
          throw Error(`local client exited: ${processErrors}`);
        try {
          localKey = (
            await readFile(join(dataDir, "local.key"), "utf8")
          ).trim();
          return (await local<Status>("/v1/status")).freshness;
        } catch {
          return "starting";
        }
      },
      { timeout: 20_000 },
    )
    .toBe("recently-checked");
  assert((await local<Status>("/v1/status")).downloaded);
  assert.equal((await fetch(`${localOrigin}/v1/status`)).status, 401);
  browser = await chromium.launch();
  const modes: Mode[] = localOnly
    ? ["local"]
    : ["central", "local", "local", "central"];
  if (recheck && !localOnly) modes.push(...modes);
  for (const [group, mode] of modes.entries()) {
    for (let i = 0; i < coldPerGroup; i++) {
      const { page, context, bootMs } = await open(mode);
      const preparation = await fixture.prepare();
      const action: PlayoutWarmAction = {
        kind: "position",
        preparationId: preparation.id,
        digest: preparation.digest,
      };
      const reads = fixture.fileReads();
      const stageMs = await stage(page, action);
      const coldReads = fixture.fileReads() - reads;
      const clock = await calibrateClock(page);
      const result = await execute(action, page, true);
      assert(result.probe);
      cold.push({
        mode,
        group,
        bootMs,
        stageMs,
        centralFileReads: coldReads,
        requestToFirstFrameMs: result.probe.first + clock.offsetMs - result.at,
        uncertaintyMs: clock.uncertaintyMs,
      });
      if (i === 0) {
        const frame = page.frames().find((f) => f !== page.mainFrame());
        assert(frame);
        await expect(frame.locator("h1")).toBeVisible();
        assert(
          await frame
            .locator("img")
            .evaluate(
              (node) =>
                node instanceof HTMLImageElement &&
                node.complete &&
                node.naturalWidth > 0,
            ),
        );
        await page.screenshot({ path: `${out}/${mode}-${group}.png` });
      }
      if (smoke && mode === "local" && group === 1) {
        const next: PlayoutWarmAction = {
          kind: "next",
          blockId: fixture.block.id,
          expectedStep: "first",
        };
        await stage(page, next);
        await execute(next, page);
        const frame = page.frames().find((f) => f !== page.mainFrame());
        assert(frame);
        await expect(frame.locator("[data-step]")).toHaveText("second");
        const updatePreparation = (
          await fixture.api<{ preparation: { id: string; digest: string } }>(
            `/playout-projects/${fixture.project.id}/output-preparations`,
            "POST",
            {
              expectedRevision: fixture.project.revision,
              sequenceId: fixture.sequence.id,
              blockId: fixture.block.id,
              profile: "hd",
              htmlPreview: {
                inputs: { headline: "로컬 UPDATE 확인" },
                step: "first",
              },
            },
          )
        ).preparation;
        const update: PlayoutWarmAction = {
          kind: "update",
          preparationId: updatePreparation.id,
          digest: updatePreparation.digest,
          targetBlockId: fixture.block.id,
        };
        await stage(page, update);
        await execute(update, page);
        await expect(frame.locator("h1")).toHaveText("로컬 UPDATE 확인");
        const outAction: PlayoutWarmAction = {
          kind: "out",
          blockId: fixture.block.id,
        };
        await stage(page, outAction);
        await execute(outAction, page);
        assert.equal(
          (await fixture.refresh()).observed.snapshot.layers.length,
          0,
        );
        // A local scene that has not been warmed must fail explicitly, with no
        // central asset fallback and no substitution of an older frame.
        const idle = await fixture.refresh();
        const readCount = fixture.fileReads();
        const coldCommand = await fetch(
          `${fixture.origin}${fixture.fixture.base}${fixture.sessionPath}/commands`,
          {
            method: "POST",
            headers: {
              authorization: "Bearer fixture-editor",
              "content-type": "application/json",
              "idempotency-key": randomUUID(),
            },
            body: JSON.stringify({
              controllerId: fixture.controllerId,
              epoch: idle.lease.epoch,
              expectedProgress: idle.progress,
              expectedObservedHash: idle.observed.hash,
              expiresAtMs: Date.now() + 15000,
              command: action,
            }),
          },
        );
        assert.equal(coldCommand.status, 409);
        assert.equal(
          (await coldCommand.json()).error.code,
          "playout_local_not_prepared",
        );
        assert.equal(fixture.fileReads(), readCount);
        assert.equal(
          (await fixture.refresh()).observed.snapshot.layers.length,
          0,
        );
      }
      await execute({ kind: "cut" }, page);
      await context.close();
    }
    const { page, context } = await open(mode);
    let clock = await calibrateClock(page);
    for (let i = -warmup; i < perGroup; i++) {
      const preparation = await fixture.prepare();
      const action: PlayoutWarmAction = {
        kind: "position",
        preparationId: preparation.id,
        digest: preparation.digest,
      };
      const stageMs = await stage(page, action);
      if (i % 25 === 0) clock = await calibrateClock(page);
      const result = await execute(action, page, true);
      assert(result.probe);
      const first = result.probe.first + clock.offsetMs - result.at;
      assert(first >= -clock.uncertaintyMs);
      assert.equal(result.probe.assets, 0, "warm TAKE fetched an asset");
      assert.equal(
        result.centralFileReads,
        0,
        "warm TAKE read central asset bytes",
      );
      if (i >= 0)
        samples.push({
          mode,
          group,
          index: i,
          stageMs,
          armMs: result.armMs,
          requestToFirstFrameMs: first,
          requestToCompletionMs:
            result.probe.complete + clock.offsetMs - result.at,
          requestToStartedMs: result.probe.started + clock.offsetMs - result.at,
          commandResponseMs: result.responseMs,
          uncertaintyMs: clock.uncertaintyMs,
          rendererAssetRequests: result.probe.assets,
          centralFileReads: result.centralFileReads,
          ...(diagnose
            ? {
                sequence: result.sequence,
                requestAt: result.at,
                clockOffsetMs: clock.offsetMs,
                browserSyncs: result.probe.syncs,
              }
            : {}),
        });
      await execute({ kind: "cut" }, page);
      if (i >= 0 && (i + 1) % 50 === 0)
        console.info(
          JSON.stringify({ group, mode, completed: i + 1, perGroup }),
        );
    }
    await context.close();
    await writeFile(
      `${out}/progress.json`,
      JSON.stringify({ cold, samples }, null, 2),
    );
    console.info(
      JSON.stringify({ group, mode, done: true, samples: samples.length }),
    );
  }
  const session = await fixture.refresh();
  assert.equal(session.pendingCommandId, null);
  assert.equal(session.observed.snapshot.layers.length, 0);
  await fixture.api(`${fixture.sessionPath}/lease`, "POST", {
    kind: "release",
    controllerId: fixture.controllerId,
    expectedEpoch: session.lease.epoch,
  });
  assert.equal((await fixture.refresh()).lease.holder, null);
  assert.deepEqual(browserErrors, []);
  const summary = Object.fromEntries(
    (["central", "local"] as const).map((mode) => [
      mode,
      {
        coldBoot: stats(
          cold.filter((r) => r.mode === mode),
          "bootMs",
        ),
        coldPreparation: stats(
          cold.filter((r) => r.mode === mode),
          "stageMs",
        ),
        warmFirstFrame: stats(
          samples.filter((r) => r.mode === mode),
          "requestToFirstFrameMs",
        ),
        warmCompletion: stats(
          samples.filter((r) => r.mode === mode),
          "requestToCompletionMs",
        ),
        commandResponse: stats(
          samples.filter((r) => r.mode === mode),
          "commandResponseMs",
        ),
      },
    ]),
  );
  const evidence = {
    scope:
      "Loopback real HTTP + isolated PostgreSQL + separate local Node service + built Chromium renderer; fixture authentication; rAF style observation, not SDI/physical pixels",
    smoke,
    recheck,
    diagnose,
    localOnly,
    localTrigger,
    node: process.version,
    browser: browser.version(),
    profile: "hd",
    viewport: [1920, 1080],
    transition: "cut",
    order: modes,
    warmupPerGroup: warmup,
    samplesPerGroup: perGroup,
    summary,
    cold,
    samples,
    errors: browserErrors,
    final: { pending: null, layers: 0, lease: null },
    out,
    ...(trace ? { requestTrace: trace.trace() } : {}),
  };
  await writeFile(`${out}/result.json`, JSON.stringify(evidence, null, 2));
  console.info(JSON.stringify({ out, summary, final: evidence.final }));
} finally {
  await browser?.close();
  if (child.exitCode === null) child.kill("SIGTERM");
  const [code] = await exited;
  await fixture.close();
  assert.equal(code, 0, processErrors);
}
