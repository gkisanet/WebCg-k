/** Actual HTTP + production renderer + isolated DB. Authentication uses a fixture user.
 * ABBA compares API dispatch to first rAF style/lifecycle observation, not keyboard/pixels. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import {
  isHtmlPlayoutInput,
  type PlayoutExecutionCommand,
  type PlayoutExecutionSession,
  type PlayoutOutputPreparation,
  type PlayoutProject,
  type PlayoutWarmAction,
} from "@webcg/contracts";
import { createServer } from "vite";
import { createApi } from "../../apps/api/src/app";
import { createPool, migrate } from "../../apps/api/src/db";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
  seedWorkspace,
} from "./api/fixture-db";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/playout-remaining/stage-5";
await mkdir(out, { recursive: true });
const pool = createPool(fixtureDatabaseUrl());
await migrate(pool);
const fixture = await seedWorkspace(pool);
await pool.query(
  "UPDATE v2_authoring.memberships SET job_role='designer',capabilities=capabilities || ARRAY['playout.edit','program.manage','asset.use'] WHERE workspace_id=$1 AND actor_id='editor'",
  [fixture.workspaceId],
);
const app = createApi({
  pool,
  authenticate: fixtureAuthentication,
  htmlValidator: fixtureHtmlValidator,
});
const address = await app.listen({ host: "127.0.0.1", port: 0 });
const renderer = await createServer({
  root: "apps/renderer",
  configFile: "apps/renderer/vite.config.ts",
  server: {
    host: "127.0.0.1",
    port: 0,
    proxy: { "/api/v2": { target: address } },
  },
});
await renderer.listen();
const origin = renderer.resolvedUrls?.local[0];
assert(origin);
const browser = await chromium.launch();
const page = await browser.newPage();
await page.addInitScript("globalThis.__name = value => value");
const errors: string[] = [];
page.on("pageerror", (error) => errors.push(error.message));
let readyRequests = 0;
page.on("request", (request) => {
  if (new URL(request.url()).pathname.endsWith("/ready")) readyRequests++;
});
await page.addInitScript(() => {
  Reflect.set(window, "warmProbe", { kind: "", firstAt: 0, events: [] });
  window.addEventListener("message", (event) => {
    const probe = Reflect.get(window, "warmProbe");
    if (event.data?.fixture === "warm-action-frame") {
      probe.events.push(event.data);
      if (event.data.operation === probe.kind && !probe.firstAt)
        probe.firstAt = event.data.at;
    }
  });
});
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch(address + fixture.base + path, {
    method,
    headers: {
      authorization: "Bearer fixture-editor",
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000),
  });
  const value = await response.json();
  assert(
    response.ok,
    `${method} ${path}: ${response.status} ${value.error?.code}`,
  );
  return value as T;
}
const samples: Array<{
  warm: boolean;
  kind: string;
  ms: number;
  readyRequests: number;
  httpMs: number;
}> = [];
const ledger: PlayoutExecutionCommand[] = [];
let session: PlayoutExecutionSession;
let sessionPath = "";
const controllerId = "action-warm-main";
let heartbeat: ReturnType<typeof setInterval> | undefined;
try {
  const data = htmlTransitionFixture({
    in: { kind: "fade", durationMs: 120 },
    out: { kind: "fade", durationMs: 120 },
  });
  const graphicDocument = data.publication.document;
  graphicDocument.js = `export default graphic => {
    const mark=(operation,ctx)=>requestAnimationFrame(()=>parent.postMessage({fixture:"warm-action-frame",operation,step:ctx.step,at:Date.now()},"*"));
    return {settle(){},show(){},out(){},goto(ctx){mark("next",ctx)},update(ctx){mark("update",ctx)}};
  }`;
  await api("/catalog/html", "POST", {
    id: "action-html",
    scope: "private",
    value: {
      kind: "html",
      title: "동작 준비 시험",
      description: "",
      width: 1920,
      height: 1080,
      html: graphicDocument.html,
      document: graphicDocument,
    },
  });
  await api("/catalog/html/action-html/publications", "POST", {
    expectedRevision: 1,
    programId: null,
  });
  await api("/cuesheets", "POST", {
    id: "action-cue",
    title: "동작 준비 시험",
    airDate: null,
  });
  const usage = {
    ...data.block.usage,
    workspaceId: fixture.workspaceId,
    cuesheetId: "action-cue",
    ref: { id: "action-html", revision: 1 },
  };
  await api("/cuesheets/action-cue", "PUT", {
    expectedRevision: 1,
    title: "동작 준비 시험",
    airDate: null,
    items: [usage],
  });
  let project = (
    await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
      id: "action-project",
      title: "동작 준비 시험",
      outlet: "1TV",
      cuesheet: { id: "action-cue", expectedRevision: 2 },
      layout: {},
    })
  ).project;
  const sequence = project.sequences[0],
    block = sequence?.blocks[0];
  assert(sequence && block);
  project = (
    await api<{ project: PlayoutProject }>(
      `/playout-projects/${project.id}/commands`,
      "POST",
      {
        expectedRevision: project.revision,
        edit: {
          kind: "block.transitions",
          sequenceId: sequence.id,
          blockId: block.id,
          transitions: {
            in: { kind: "fade", durationMs: 120 },
            out: { kind: "fade", durationMs: 120 },
          },
        },
      },
    )
  ).project;
  const base = `/playout-projects/${project.id}/sessions`;
  session = (
    await api<{ session: PlayoutExecutionSession }>(base, "POST", {
      profile: "hd",
      kind: "rehearsal",
      expectedRevision: project.revision,
    })
  ).session;
  sessionPath = `${base}/${session.identity.sessionId}`;
  session = (
    await api<{ session: PlayoutExecutionSession }>(
      `${sessionPath}/lease`,
      "POST",
      { kind: "join", controllerId },
    )
  ).session;
  heartbeat = setInterval(() => {
    void api(`${sessionPath}/lease`, "POST", {
      kind: "renew",
      controllerId,
      expectedEpoch: session.lease.epoch,
    }).catch(() => {});
  }, 4000);
  const bootstrap = await api<{ bootstrapToken: string }>(
    `${sessionPath}/renderer-bootstrap`,
    "POST",
    { controllerId, epoch: session.lease.epoch },
  );
  await page.goto(
    `${origin}?output=program#bootstrap=${bootstrap.bootstrapToken}`,
  );
  const refresh = async () => {
    session = (await api<{ session: PlayoutExecutionSession }>(sessionPath))
      .session;
    return session;
  };
  await expect
    .poll(async () => (await refresh()).renderer?.restored)
    .toBe(true);
  let selection = 0;
  const execute = async (action: PlayoutWarmAction, observe = false) => {
    await refresh();
    if (observe)
      await page.evaluate((kind) => {
        const probe = Reflect.get(window, "warmProbe");
        probe.kind = kind;
        probe.firstAt = 0;
        if (kind === "out") {
          const tick = () => {
            if (probe.kind !== kind || probe.firstAt) return;
            const layers = [
              ...document.querySelectorAll<HTMLElement>("[data-output-layer]"),
            ];
            if (
              !layers.length ||
              layers.some(
                (layer) => Number(getComputedStyle(layer).opacity) < 1,
              )
            )
              probe.firstAt = Date.now();
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }
      }, action.kind);
    readyRequests = 0;
    const at = Date.now();
    const accepted = await api<{ command: PlayoutExecutionCommand }>(
      `${sessionPath}/commands`,
      "POST",
      {
        controllerId,
        epoch: session.lease.epoch,
        expectedProgress: session.progress,
        expectedObservedHash: session.observed.hash,
        expiresAtMs: Date.now() + 15000,
        command: action,
      },
    );
    const httpMs = Date.now() - at;
    await expect
      .poll(async () => (await refresh()).progress)
      .toBe(accepted.command.sequence);
    const rows = await pool.query<{ document: PlayoutExecutionCommand }>(
      "SELECT document FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1 AND session_id=$2 AND id=$3",
      [fixture.workspaceId, session.identity.sessionId, accepted.command.id],
    );
    const command = rows.rows[0]?.document;
    assert(command && command.status === "applied");
    assert(
      command.readyAtMs != null &&
        command.startedAtMs != null &&
        command.appliedAtMs != null &&
        command.readyAtMs <= command.startedAtMs &&
        command.startedAtMs <= command.appliedAtMs,
    );
    ledger.push(command);
    if (!observe) return { ms: 0, readyRequests, httpMs };
    await page.waitForFunction(
      () => Reflect.get(window, "warmProbe").firstAt > 0,
    );
    const firstAt = (await page.evaluate(
      () => Reflect.get(window, "warmProbe").firstAt,
    )) as number;
    assert(firstAt >= at);
    return { ms: firstAt - at, readyRequests, httpMs };
  };
  const stage = async (action: PlayoutWarmAction) => {
    await refresh();
    const observed = structuredClone(session.observed);
    const beforeEvents = await page.evaluate(
      () => Reflect.get(window, "warmProbe").events.length,
    );
    const ready = page.waitForResponse(
      (response) =>
        response.url().endsWith("/stage-ready") && response.status() === 200,
      { timeout: 15000 },
    );
    await api(`${sessionPath}/stage`, "POST", {
      controllerId,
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
    assert.equal((await refresh()).progress, observed.sequence);
    assert.deepEqual(session.observed.snapshot, observed.snapshot);
    assert.equal(
      await page.evaluate(() => Reflect.get(window, "warmProbe").events.length),
      beforeEvents,
      "Warmup executed HTML lifecycle",
    );
  };
  const preparationPath = `/playout-projects/${project.id}/output-preparations`;
  for (const [round, warm] of [false, true, true, false].entries()) {
    for (let i = 0; i < 8; i++) {
      const entering = (
        await api<{ preparation: PlayoutOutputPreparation }>(
          preparationPath,
          "POST",
          {
            expectedRevision: project.revision,
            sequenceId: sequence.id,
            positionGu: block.startGu,
            profile: "hd",
          },
        )
      ).preparation;
      await execute({
        kind: "position",
        preparationId: entering.id,
        digest: entering.digest,
      });
      const next: PlayoutWarmAction = {
        kind: "next",
        blockId: block.id,
        expectedStep: "first",
      };
      if (warm) await stage(next);
      const result = await execute(next, true);
      samples.push({ warm, kind: "next", ...result });
      const advanced = session.observed.snapshot.layers[0]?.input;
      assert(advanced && isHtmlPlayoutInput(advanced));
      const preparation = (
        await api<{ preparation: PlayoutOutputPreparation }>(
          preparationPath,
          "POST",
          {
            expectedRevision: project.revision,
            sequenceId: sequence.id,
            blockId: block.id,
            profile: "hd",
            htmlPreview: {
              inputs: { headline: `UPDATE-${round}-${i}` },
              step: "first",
            },
          },
        )
      ).preparation;
      const update: PlayoutWarmAction = {
        kind: "update",
        preparationId: preparation.id,
        digest: preparation.digest,
        targetBlockId: block.id,
      };
      if (warm) await stage(update);
      samples.push({ warm, kind: "update", ...(await execute(update, true)) });
      const input = session.observed.snapshot.layers[0]?.input;
      assert(
        input &&
          isHtmlPlayoutInput(input) &&
          input.step === "second" &&
          input.data.headline === `UPDATE-${round}-${i}`,
      );
      const outAction: PlayoutWarmAction = { kind: "out", blockId: block.id };
      if (warm) await stage(outAction);
      samples.push({ warm, kind: "out", ...(await execute(outAction, true)) });
      assert.equal(session.observed.snapshot.layers.length, 0);
      if (warm)
        assert(
          samples.slice(-3).every((sample) => sample.readyRequests === 0),
          JSON.stringify(samples.slice(-3)),
        );
      else
        assert(samples.slice(-3).every((sample) => sample.readyRequests === 1));
    }
    console.info(JSON.stringify({ round, warm, completed: samples.length }));
  }
  clearInterval(heartbeat);
  heartbeat = undefined;
  await api(`${sessionPath}/lease`, "POST", {
    kind: "release",
    controllerId,
    expectedEpoch: session.lease.epoch,
  });
  await refresh();
  assert.equal(session.lease.holder, null);
  assert.equal(session.pendingCommandId, null);
  assert.equal(session.observed.snapshot.layers.length, 0);
  assert.deepEqual(errors, []);
  const summary = Object.fromEntries(
    [false, true].map((warm) => [
      warm ? "after" : "before",
      Object.fromEntries(
        ["next", "update", "out"].map((kind) => {
          const rows = samples.filter(
              (sample) => sample.warm === warm && sample.kind === kind,
            ),
            v = rows.map((row) => row.ms).sort((a, b) => a - b);
          return [
            kind,
            {
              n: v.length,
              p50: ((v[v.length / 2 - 1] ?? 0) + (v[v.length / 2] ?? 0)) / 2,
              p95: v[Math.ceil(v.length * 0.95) - 1],
              max: v.at(-1),
              readyRequests: rows.reduce((n, row) => n + row.readyRequests, 0),
            },
          ];
        }),
      ),
    ]),
  );
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      {
        scope:
          "real HTTP + independent Chromium; fixture authentication; dispatch to rAF; not keyboard or physical pixels",
        samples,
        summary,
        final: {
          pending: session.pendingCommandId,
          holder: session.lease.holder,
          layers: session.observed.snapshot.layers.length,
        },
      },
      null,
      2,
    ),
  );
  await writeFile(`${out}/ledger.json`, JSON.stringify(ledger, null, 2));
  console.info(JSON.stringify({ summary, commands: ledger.length }));
} finally {
  clearInterval(heartbeat);
  await browser.close();
  await renderer.close();
  await app.close();
  await pool.end();
}
