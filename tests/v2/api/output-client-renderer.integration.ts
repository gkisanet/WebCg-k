import { randomBytes, randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import {
  outputSyncManifestPayload,
  type PlayoutRendererCredential,
  type PlayoutRendererSync,
} from "@webcg/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SyncAgent } from "../../../apps/output-client/src/agent";
import { LocalCache } from "../../../apps/output-client/src/cache";
import { CentralClient } from "../../../apps/output-client/src/central";
import { configSchema } from "../../../apps/output-client/src/config";
import { digest } from "../../../apps/output-client/src/manifest";
import { RendererRelay } from "../../../apps/output-client/src/renderer-relay";
import { createLocalServer } from "../../../apps/output-client/src/server";
import { localOutputSystem } from "../fixtures/local-output-system";

let fixture: Awaited<ReturnType<typeof localOutputSystem>>;
let cache: LocalCache;
let agent: SyncAgent;
let app: ReturnType<typeof createLocalServer>;
let localKey: string;
let credential: PlayoutRendererCredential;
let loseReboot = false;
const signal = () => new AbortController().signal;
const request = (
  method: "GET" | "POST" | "OPTIONS",
  url: string,
  token: string | null,
  payload?: object,
  headers: Record<string, string> = {},
) =>
  app.inject({
    method,
    url,
    headers: {
      host: "127.0.0.1:4617",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(payload === undefined ? {} : { payload }),
  });
const renderer = (method: "GET" | "POST", path: string, payload?: object) =>
  request(
    method,
    `/api/v2/playout-renderer${path}`,
    credential.rendererToken,
    payload,
  );
async function sync() {
  const response = await renderer("GET", "/sync");
  expect(response.statusCode, response.body).toBe(200);
  return response.json<PlayoutRendererSync>();
}
async function stage() {
  const preparation = await fixture.prepare();
  const session = await fixture.refresh();
  await fixture.api(`${fixture.sessionPath}/stage`, "POST", {
    controllerId: fixture.controllerId,
    epoch: session.lease.epoch,
    selection: 1,
    expectedProgress: session.progress,
    expectedObservedHash: session.observed.hash,
    preparationId: preparation.id,
    digest: preparation.digest,
  });
  const value = await sync();
  expect(value.stage).toBeDefined();
  if (!value.stage) throw Error("missing stage");
  return value.stage;
}
beforeEach(async () => {
  fixture = await localOutputSystem({ builtRenderer: false });
  const config = configSchema.parse({
    apiUrl: `${fixture.origin}/api/v2`,
    registrationKeyFile: fixture.registrationKeyFile,
    dataDir: join(fixture.root, "cache"),
    retentionMs: 0,
    retainBundles: 1,
  });
  cache = await LocalCache.open(config);
  loseReboot = false;
  const central = new CentralClient(
    config.apiUrl,
    fixture.registration,
    async (...args) => {
      const response = await fetch(...args);
      if (loseReboot && String(args[0]).endsWith("/reboot") && response.ok) {
        loseReboot = false;
        await response.body?.cancel();
        throw new TypeError("lost_fixture_response");
      }
      return response;
    },
  );
  agent = new SyncAgent(cache, central, config);
  await agent.syncOnce();
  localKey = await cache.localKey();
  app = createLocalServer(
    agent,
    localKey,
    4617,
    {
      relay: new RendererRelay(agent, central),
      build: new Map([
        [
          "/",
          {
            body: Buffer.from("<!doctype html><title>fixture</title>"),
            mime: "text/html",
          },
        ],
        [
          "/assets/test.js",
          { body: Buffer.from("void 0"), mime: "text/javascript" },
        ],
      ]),
    },
    "http://127.0.0.1:5280",
  );
  const issued = await request("POST", "/v1/renderer-bootstrap", localKey);
  expect(issued.statusCode, issued.body).toBe(200);
  const bootstrapToken = new URLSearchParams(
    new URL(issued.json().rendererUrl).hash.slice(1),
  ).get("bootstrap");
  const redeemed = await request(
    "POST",
    "/api/v2/playout-renderer/redeem",
    null,
    {
      bootstrapToken,
      bootId: randomUUID(),
      nextRendererToken: randomBytes(32).toString("hex"),
      nativeMotion: true,
    },
  );
  expect(redeemed.statusCode, redeemed.body).toBe(200);
  credential = redeemed.json();
  const initial = await sync();
  const restored = await renderer("POST", "/applied", {
    kind: "restore",
    bootId: credential.session.renderer?.bootId,
    generation: credential.session.renderer?.generation,
    sequence: initial.session.progress,
    snapshotHash: initial.session.observed.hash,
  });
  expect(restored.statusCode, restored.body).toBe(200);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await agent?.stop();
  await app?.close();
  await cache?.close();
  await fixture?.close();
});

async function armed(expectedStatus = 200) {
  const value = await stage();
  expect(
    (
      await renderer("POST", "/stage-ready", {
        bootId: credential.session.renderer?.bootId,
        generation: credential.session.renderer?.generation,
        preparationId: value.preparationId,
        digest: value.digest,
        snapshotHash: value.snapshotHash,
      })
    ).statusCode,
  ).toBe(200);
  const state = await fixture.refresh();
  const body = {
    controllerId: fixture.controllerId,
    epoch: state.lease.epoch,
    expectedProgress: state.progress,
    expectedObservedHash: state.observed.hash,
    expiresAtMs: Date.now() + 15000,
    command: {
      kind: "position",
      preparationId: value.preparationId,
      digest: value.digest,
    },
  };
  const denied = await request(
    "POST",
    "/v1/commands/arm",
    "not-an-operator",
    body,
  );
  expect(denied.statusCode).toBe(401);
  const response = await request(
    "POST",
    "/v1/commands/arm",
    "fixture-editor",
    body,
  );
  expect(response.statusCode, response.body).toBe(expectedStatus);
  return response.json<{
    ticket: string;
    commandId: string;
    validForMs: number;
  }>();
}
describe("local renderer relay and snapshot-scoped assets", () => {
  it("delivers CUT when it supersedes an arm before the permit response", async () => {
    const original = CentralClient.prototype.reserveCommand;
    let cutId = "";
    vi.spyOn(CentralClient.prototype, "reserveCommand").mockImplementation(
      async function (this: CentralClient, ...args) {
        const accepted = await original.apply(this, args);
        const state = await fixture.refresh();
        const cut = await fixture.api<{ command: { id: string } }>(
          `${fixture.sessionPath}/commands`,
          "POST",
          {
            controllerId: fixture.controllerId,
            epoch: state.lease.epoch,
            expectedProgress: state.progress,
            expectedObservedHash: state.observed.hash,
            expiresAtMs: Date.now() + 15000,
            command: { kind: "cut" },
          },
        );
        cutId = cut.command.id;
        return accepted;
      },
    );
    await armed(409);
    const value = await sync();
    expect(value.directive.kind).toBe("command");
    if (value.directive.kind !== "command") throw Error("missing CUT");
    expect(value.directive.command.id).toBe(cutId);
  });
  it("keeps receiving central CUT after cancellation loses its response", async () => {
    const grant = await armed();
    const original = CentralClient.prototype.rendererRequest;
    const intercept = vi
      .spyOn(CentralClient.prototype, "rendererRequest")
      .mockImplementation(function (this: CentralClient, ...args) {
        if (args[0] === "/failed")
          return Promise.reject(new TypeError("lost cancellation"));
        return original.apply(this, args);
      });
    expect(
      (await request("POST", "/v1/commands/cancel", grant.ticket)).statusCode,
    ).toBe(503);
    intercept.mockRestore();
    const state = await fixture.refresh();
    const { command } = await fixture.api<{ command: { id: string } }>(
      `${fixture.sessionPath}/commands`,
      "POST",
      {
        controllerId: fixture.controllerId,
        epoch: state.lease.epoch,
        expectedProgress: state.progress,
        expectedObservedHash: state.observed.hash,
        expiresAtMs: Date.now() + 15000,
        command: { kind: "cut" },
      },
    );
    await expect
      .poll(async () => {
        const value = await sync();
        return value.directive.kind === "command"
          ? value.directive.command.id
          : null;
      })
      .toBe(command.id);
    expect(
      (await request("POST", "/v1/commands/trigger", grant.ticket)).statusCode,
    ).toBe(409);
  });
  it("allows only the paired Studio origin and only command preflights", async () => {
    const allowed = await request(
      "OPTIONS",
      "/v1/commands/arm",
      null,
      undefined,
      {
        origin: "http://127.0.0.1:5280",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type",
      },
    );
    expect(allowed.statusCode).toBe(204);
    expect(allowed.headers["access-control-allow-origin"]).toBe(
      "http://127.0.0.1:5280",
    );
    for (const origin of [
      "null",
      "https://evil.example",
      "http://127.0.0.1:5181",
    ]) {
      expect(
        (
          await request("OPTIONS", "/v1/commands/arm", null, undefined, {
            origin,
          })
        ).statusCode,
      ).toBe(403);
    }
    expect(
      (
        await request("GET", "/v1/status", localKey, undefined, {
          origin: "http://127.0.0.1:5280",
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await request(
          "POST",
          "/v1/commands/trigger",
          null,
          {},
          { origin: "http://127.0.0.1:5280" },
        )
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await request(
          "POST",
          "/v1/commands/trigger",
          null,
          {},
          { origin: "http://127.0.0.1:5280", host: "evil.example:4617" },
        )
      ).statusCode,
    ).toBe(403);
  });
  it("keeps a reservation withheld when the renderer reports an idle output heartbeat", async () => {
    const grant = await armed();
    const state = await fixture.refresh();
    const heartbeat = await renderer("POST", "/applied", {
      kind: "restore",
      bootId: state.renderer?.bootId,
      generation: state.renderer?.generation,
      sequence: state.progress,
      snapshotHash: state.observed.hash,
    });
    expect(heartbeat.statusCode, heartbeat.body).toBe(200);
    const status = (await request("GET", "/v1/status", localKey)).json();
    expect(status.renderer.localCommand.phase).toBe("armed");
    expect(status.renderer.prepared).not.toBeNull();
    expect((await sync()).directive.kind).toBe("idle");
    expect((await fixture.refresh()).observed.snapshot.layers).toHaveLength(0);
    expect(
      (await request("POST", "/v1/commands/cancel", grant.ticket)).statusCode,
    ).toBe(200);
  });
  it("extends the original command and renderer authority beyond 30 seconds without playing", async () => {
    const grant = await armed();
    const until = performance.now() + 31_000;
    while (performance.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      const renewed = await request("POST", "/v1/commands/renew", grant.ticket);
      expect(renewed.statusCode, renewed.body).toBe(200);
    }
    expect((await fixture.refresh()).observed.snapshot.layers).toHaveLength(0);
    expect(
      (await request("POST", "/v1/commands/trigger", grant.ticket)).statusCode,
    ).toBe(200);
    expect(
      (await request("POST", "/v1/commands/renew", grant.ticket)).statusCode,
    ).toBe(409);
    expect(
      (await request("POST", "/v1/commands/cancel", grant.ticket)).statusCode,
    ).toBe(409);
  }, 40_000);
  it("resumes central preparation after an operator leaves a reserved session", async () => {
    const grant = await armed();
    fixture.stopHeartbeat();
    const before = await fixture.refresh();
    await fixture.api(`${fixture.sessionPath}/lease`, "POST", {
      kind: "release",
      controllerId: fixture.controllerId,
      expectedEpoch: before.lease.epoch,
    });
    await expect
      .poll(async () => {
        const value = await sync();
        return value.directive.kind === "command"
          ? value.directive.command.status
          : value.directive.kind;
      })
      .toBe("unconfirmed");
    expect(
      (await request("POST", "/v1/commands/trigger", grant.ticket)).statusCode,
    ).toBe(409);
    // The renderer confirms the previous output, never the unreleased TAKE.
    const restored = await renderer("POST", "/applied", {
      kind: "restore",
      bootId: credential.session.renderer?.bootId,
      generation: credential.session.renderer?.generation,
      sequence: before.progress,
      snapshotHash: before.observed.hash,
    });
    expect(restored.statusCode, restored.body).toBe(200);
    await expect
      .poll(
        async () =>
          (await request("GET", "/v1/status", localKey)).json().renderer
            .localCommand,
      )
      .toBeNull();
    expect(
      (await request("POST", "/v1/commands/trigger", grant.ticket)).statusCode,
    ).toBe(401);
    const released = await fixture.refresh();
    expect(released.pendingCommandId).toBeNull();
    await fixture.api(`${fixture.sessionPath}/lease`, "POST", {
      kind: "claim",
      controllerId: fixture.controllerId,
      expectedEpoch: released.lease.epoch,
    });
    const prepared = await stage();
    const next = await sync();
    expect(next.stage?.preparationId).toBe(prepared.preparationId);
    expect(next.session.lease.holder?.controllerId).toBe(fixture.controllerId);
    expect(next.session.pendingCommandId).toBeNull();
  });
  it("blocks renewal and trigger after the source project changes", async () => {
    const grant = await armed();
    await fixture.pool.query(
      "UPDATE v2_authoring.playout_preparations SET revision=revision+1, document=jsonb_set(document,'{revision}',to_jsonb(revision+1)) WHERE workspace_id=$1 AND id=$2",
      [fixture.fixture.workspaceId, fixture.project.id],
    );
    expect(
      (await request("POST", "/v1/commands/renew", grant.ticket)).statusCode,
    ).toBe(409);
    expect(
      (await request("POST", "/v1/commands/trigger", grant.ticket)).statusCode,
    ).toBe(409);
    expect(
      (await request("POST", "/v1/commands/cancel", grant.ticket)).statusCode,
    ).toBe(200);
    expect((await fixture.refresh()).pendingCommandId).toBeNull();
  });
  it("renews an exact reservation beyond the original short window and cancels without TAKE", async () => {
    const grant = await armed();
    for (let i = 0; i < 8; i++) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      const renewed = await request("POST", "/v1/commands/renew", grant.ticket);
      expect(renewed.statusCode, renewed.body).toBe(200);
    }
    expect((await sync()).directive.kind).toBe("idle");
    const cancelled = await request(
      "POST",
      "/v1/commands/cancel",
      grant.ticket,
    );
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect((await fixture.refresh()).pendingCommandId).toBeNull();
    expect(cache.localCommand(grant.commandId)?.state).toBe("cancelled");
    expect(
      (await request("POST", "/v1/commands/trigger", grant.ticket)).statusCode,
    ).toBe(401);
  });
  it("does not renew an expired reservation", async () => {
    const grant = await armed();
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(
      (await request("POST", "/v1/commands/renew", grant.ticket)).statusCode,
    ).toBe(409);
    expect((await sync()).directive.kind).toBe("idle");
  });

  it("withholds playback after a durable trigger write fails", async () => {
    const grant = await armed();
    vi.spyOn(cache, "recordLocalCommand").mockImplementation(() => {
      throw Error("fixture disk full");
    });
    expect(
      (await request("POST", "/v1/commands/trigger", grant.ticket)).statusCode,
    ).toBe(503);
    expect((await sync()).directive.kind).toBe("idle");
    expect(cache.localCommand(grant.commandId)?.state).toBe("armed");
  });
  it("lets a central CUT supersede an armed reservation and accepts its report", async () => {
    const grant = await armed();
    const state = await fixture.refresh();
    const { command } = await fixture.api<{ command: { id: string } }>(
      `${fixture.sessionPath}/commands`,
      "POST",
      {
        controllerId: fixture.controllerId,
        epoch: state.lease.epoch,
        expectedProgress: state.progress,
        expectedObservedHash: state.observed.hash,
        expiresAtMs: Date.now() + 15000,
        command: { kind: "cut" },
      },
    );
    await expect
      .poll(async () => (await sync()).session.pendingCommandId)
      .toBe(command.id);
    const delivery = await sync();
    if (delivery.directive.kind !== "command") throw Error("missing CUT");
    expect(delivery.directive.command.action.kind).toBe("cut");
    expect(
      (await request("POST", "/v1/commands/trigger", grant.ticket)).statusCode,
    ).toBe(409);
    const report = {
      commandId: command.id,
      sequence: delivery.directive.command.sequence,
      snapshotHash: delivery.directive.command.snapshotHash,
      bootId: credential.session.renderer?.bootId,
      generation: credential.session.renderer?.generation,
    };
    const ready = await renderer("POST", "/ready", report);
    expect(ready.statusCode, ready.body).toBe(200);
    const applied = await renderer("POST", "/applied", {
      kind: "command",
      ...report,
    });
    expect(applied.statusCode, applied.body).toBe(200);
    expect((await fixture.refresh()).pendingCommandId).toBeNull();
  });
  it("reserves a prepared command but delivers it only after a durable local trigger, once", async () => {
    const grant = await armed();
    expect(grant.validForMs).toBeGreaterThan(0);
    expect(cache.localCommand(grant.commandId)?.state).toBe("armed");
    const waiting = await sync();
    expect(waiting.directive.kind).toBe("idle");
    expect(waiting.cursor).toEqual(expect.any(String));
    expect(waiting.stage).toBeDefined();
    expect((await fixture.refresh()).observed.snapshot.layers).toHaveLength(0);
    const calls = vi.spyOn(CentralClient.prototype, "reserveCommand");
    const trigger = await request("POST", "/v1/commands/trigger", grant.ticket);
    expect(trigger.statusCode, trigger.body).toBe(200);
    expect(cache.localCommand(grant.commandId)?.state).toBe("triggered");
    expect(
      (await request("POST", "/v1/commands/trigger", grant.ticket)).json()
        .duplicate,
    ).toBe(true);
    expect(calls).not.toHaveBeenCalled();
    const delivered = await sync();
    expect(delivered.directive.kind).toBe("command");
    expect(delivered.cursor).toBe(waiting.cursor);
    if (delivered.directive.kind !== "command") throw Error("missing command");
    expect(delivered.directive.command.id).toBe(grant.commandId);
    expect(delivered.directive.permit).toBeDefined();
    // A later reporting interruption must not erase an already authorized TAKE.
    const outage = vi
      .spyOn(CentralClient.prototype, "rendererRequest")
      .mockRejectedValueOnce(new TypeError("fixture disconnected"));
    await expect
      .poll(
        async () =>
          (await request("GET", "/v1/status", localKey)).json().renderer
            .localCommand.phase,
      )
      .toBe("blocked");
    outage.mockRestore();

    const report = {
      commandId: grant.commandId,
      sequence: delivered.directive.command.sequence,
      snapshotHash: delivered.directive.command.snapshotHash,
      bootId: credential.session.renderer?.bootId,
      generation: credential.session.renderer?.generation,
    };
    expect((await renderer("POST", "/ready", report)).statusCode).toBe(409);
    const started = await renderer("POST", "/started", report);
    expect(started.statusCode, started.body).toBe(200);
    const applied = await renderer("POST", "/applied", {
      kind: "command",
      ...report,
    });
    expect(applied.statusCode, applied.body).toBe(200);
    expect(cache.localCommand(grant.commandId)?.state).toBe("applied");

    expect(
      (
        await request(
          "POST",
          "/v1/commands/trigger",
          randomBytes(32).toString("base64url"),
        )
      ).statusCode,
    ).toBe(401);
  });
  it("never delivers an expired local reservation as an automatic TAKE", async () => {
    const grant = await armed();
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(
      (await request("POST", "/v1/commands/trigger", grant.ticket)).statusCode,
    ).toBe(409);
    expect((await sync()).directive.kind).toBe("idle");
    expect(cache.localCommand(grant.commandId)?.state).toBe("armed");
    expect((await fixture.refresh()).observed.snapshot.layers).toHaveLength(0);
  });
  it("blocks a locally armed command when current central authority is revoked", async () => {
    const grant = await armed();
    await fixture.pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'asset.use') WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.fixture.workspaceId],
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(
      (await request("POST", "/v1/commands/trigger", grant.ticket)).statusCode,
    ).toBe(409);
    expect(cache.localCommand(grant.commandId)?.state).toBe("armed");
  });

  it("rechecks asset permission on each renderer request even after a locked member was reused", async () => {
    await stage();
    await fixture.pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'asset.use') WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.fixture.workspaceId],
    );
    const denied = await renderer("GET", "/sync");
    expect(denied.statusCode, denied.body).toBe(403);
    expect(denied.json().error.code).toBe("forbidden");
    expect(cache.downloaded()).not.toBeNull();
  });
  it("rejects preparation whose lease expires while the stage read waits for a database lock", async () => {
    const value = await stage();
    expect(
      (
        await renderer("POST", "/stage-ready", {
          bootId: credential.session.renderer?.bootId,
          generation: credential.session.renderer?.generation,
          preparationId: value.preparationId,
          digest: value.digest,
          snapshotHash: value.snapshotHash,
        })
      ).statusCode,
    ).toBe(200);
    fixture.stopHeartbeat();
    const session = await fixture.refresh();
    const blocker = await fixture.pool.connect();
    let response: Promise<Response> | undefined;
    try {
      await fixture.pool.query(
        `UPDATE v2_authoring.playout_sessions SET document=jsonb_set(document,'{lease,expiresAtMs}',
         to_jsonb(floor(extract(epoch FROM clock_timestamp())*1000)::bigint+700)) WHERE workspace_id=$1 AND id=$2`,
        [fixture.fixture.workspaceId, session.identity.sessionId],
      );
      await blocker.query("BEGIN");
      await blocker.query(
        "LOCK TABLE v2_authoring.playout_renderer_stages IN ACCESS EXCLUSIVE MODE",
      );
      response = fetch(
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
            epoch: session.lease.epoch,
            expectedProgress: session.progress,
            expectedObservedHash: session.observed.hash,
            expiresAtMs: Date.now() + 15000,
            command: {
              kind: "position",
              preparationId: value.preparationId,
              digest: value.digest,
            },
          }),
          signal: AbortSignal.timeout(5000),
        },
      );
      await expect
        .poll(async () => {
          const waiting = await fixture.pool.query(
            `SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
           AND wait_event_type='Lock' AND query LIKE '%playout_renderer_stages%'
           AND pid<>pg_backend_pid()`,
          );
          return waiting.rowCount;
        })
        .toBeGreaterThan(0);
      await blocker.query("SELECT pg_sleep(0.8)");
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    if (!response) throw Error("missing response");
    const rejected = await response;
    expect(rejected.status).toBe(409);
    expect((await rejected.json()).error.code).toBe(
      "playout_local_not_prepared",
    );
    expect((await fixture.refresh()).pendingCommandId).toBeNull();
  });
  it("expires silent renderer preparation and local reads until central sync confirms its generation again", async () => {
    const value = await stage();
    const asset = value.snapshot.assets[0];
    if (!asset) throw Error("asset");
    const ready = {
      bootId: credential.session.renderer?.bootId,
      generation: credential.session.renderer?.generation,
      preparationId: value.preparationId,
      digest: value.digest,
      snapshotHash: value.snapshotHash,
    };
    expect((await renderer("POST", "/stage-ready", ready)).statusCode).toBe(
      200,
    );
    const before = (await request("GET", "/v1/status", localKey)).json();
    expect(before.renderer.prepared).toBe(value.snapshotHash);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 30_001);
    const expired = (await request("GET", "/v1/status", localKey)).json();
    expect(expired.renderer.authorized).toBe(false);
    expect(expired.renderer.prepared).toBeNull();
    expect(expired.renderer.active).toEqual(before.renderer.active);
    const reads = fixture.fileReads();
    const blocked = await renderer(
      "GET",
      `/assets/${asset.id}/${asset.revision}`,
    );
    expect(blocked.statusCode, blocked.body).toBe(503);
    expect(blocked.json().error.code).toBe("renderer_authority_unconfirmed");
    expect(fixture.fileReads()).toBe(reads);
    expect(cache.downloaded()).not.toBeNull();
    await sync();
    const confirmed = (await request("GET", "/v1/status", localKey)).json();
    expect(confirmed.renderer.authorized).toBe(true);
    expect(confirmed.renderer.prepared).toBeNull();
    expect(
      (await renderer("GET", `/assets/${asset.id}/${asset.revision}`))
        .statusCode,
    ).toBe(200);
    expect((await renderer("POST", "/stage-ready", ready)).statusCode).toBe(
      200,
    );
    expect(
      (await request("GET", "/v1/status", localKey)).json().renderer.prepared,
    ).toBe(value.snapshotHash);
  });
  it("requires the exact warm receipt before central command acceptance", async () => {
    const value = await stage();
    const session = await fixture.refresh();
    expect(session.renderer?.localPrepared).toBe(true);
    const body = {
      controllerId: fixture.controllerId,
      epoch: session.lease.epoch,
      expectedProgress: session.progress,
      expectedObservedHash: session.observed.hash,
      expiresAtMs: Date.now() + 15000,
      command: {
        kind: "position",
        preparationId: value.preparationId,
        digest: value.digest,
      },
    };
    const rejected = await fetch(
      `${fixture.origin}${fixture.fixture.base}${fixture.sessionPath}/commands`,
      {
        method: "POST",
        headers: {
          authorization: "Bearer fixture-editor",
          "content-type": "application/json",
          "idempotency-key": randomUUID(),
        },
        body: JSON.stringify(body),
      },
    );
    expect(rejected.status).toBe(409);
    expect((await rejected.json()).error.code).toBe(
      "playout_local_not_prepared",
    );
    expect((await fixture.refresh()).pendingCommandId).toBeNull();
    const ready = await renderer("POST", "/stage-ready", {
      bootId: credential.session.renderer?.bootId,
      generation: credential.session.renderer?.generation,
      preparationId: value.preparationId,
      digest: value.digest,
      snapshotHash: value.snapshotHash,
    });
    expect(ready.statusCode, ready.body).toBe(200);
    await fixture.api(`${fixture.sessionPath}/commands`, "POST", body);
    const accepted = await sync();
    expect(accepted.directive.kind).toBe("command");
    if (accepted.directive.kind === "command")
      expect(accepted.directive.permit).toBeDefined();
  });
  it("serves only current authorized local descriptors and keeps registration keys out of the renderer protocol", async () => {
    const value = await stage();
    for (const asset of value.snapshot.assets) {
      const before = fixture.fileReads();
      const response = await renderer(
        "GET",
        `/assets/${asset.id}/${asset.revision}`,
      );
      expect(response.statusCode, response.body).toBe(200);
      expect(digest(response.rawPayload)).toBe(asset.sha256);
      expect(fixture.fileReads()).toBe(before);
    }
    expect(
      (
        await request(
          "GET",
          "/api/v2/playout-renderer/sync",
          fixture.registration,
        )
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await request(
          "GET",
          "/api/v2/playout-renderer/sync",
          credential.rendererToken,
          undefined,
          { origin: "https://attacker.example" },
        )
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await request("GET", "/assets/test.js", null, undefined, {
          origin: "http://127.0.0.1:4617",
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await request("GET", "/v1/status", localKey, undefined, {
          origin: "http://127.0.0.1:4617",
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await renderer("GET", "/assets/not-in-snapshot/1")).statusCode,
    ).toBe(503);
    const report = await renderer("POST", "/stage-ready", {
      bootId: credential.session.renderer?.bootId,
      generation: credential.session.renderer?.generation,
      preparationId: value.preparationId,
      digest: value.digest,
      snapshotHash: value.snapshotHash,
    });
    expect(report.statusCode, report.body).toBe(200);
    const status = await request("GET", "/v1/status", localKey);
    expect(status.json().renderer.prepared).toBe(value.snapshotHash);
    expect(status.body).not.toContain(credential.rendererToken);
    expect(status.body).not.toContain(fixture.registration);
    expect(status.body).not.toContain(localKey);
    const commands = await fixture.pool.query(
      "SELECT count(*) AS n FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1 AND session_id=$2",
      [fixture.fixture.workspaceId, credential.session.identity.sessionId],
    );
    expect(Number(commands.rows[0].n)).toBe(0);
  });
  it("fails missing local bytes without a remote download and retries warming after authenticated repair", async () => {
    const value = await stage();
    const asset = value.snapshot.assets[0];
    expect(asset).toBeDefined();
    if (!asset) throw Error("asset");
    await rm(join(cache.config.dataDir, "blobs", asset.sha256));
    const reads = fixture.fileReads();
    expect(
      (await renderer("GET", `/assets/${asset.id}/${asset.revision}`))
        .statusCode,
    ).toBe(503);
    expect(fixture.fileReads()).toBe(reads);
    expect((await sync()).stage).toBeUndefined();
    await agent.syncOnce(signal());
    expect((await sync()).stage?.snapshotHash).toBe(value.snapshotHash);
    expect(
      (await renderer("GET", `/assets/${asset.id}/${asset.revision}`))
        .statusCode,
    ).toBe(200);
  });
  it("recovers a committed reboot whose response was lost and fences the old local credential and ticket", async () => {
    const grant = await armed();
    const previous = credential.rendererToken;
    const candidate = randomBytes(32).toString("hex");
    loseReboot = true;
    const response = await renderer("POST", "/reboot", {
      bootId: randomUUID(),
      nextRendererToken: candidate,
      nativeMotion: true,
    });
    expect(response.statusCode).toBe(503);
    credential = { ...credential, rendererToken: candidate };
    const recovered = await sync();
    expect(
      (await request("POST", "/v1/commands/trigger", grant.ticket)).statusCode,
    ).toBe(401);
    expect(cache.localCommand(grant.commandId)?.state).toBe("armed");
    expect(recovered.directive.kind).toBe("restore");
    expect(recovered.session.renderer?.generation).toBe(2);
    expect(recovered.session.renderer?.localPrepared).toBe(true);
    expect(
      (await request("GET", "/api/v2/playout-renderer/sync", previous))
        .statusCode,
    ).toBe(401);
    expect(
      (await request("GET", "/v1/status", localKey)).json().renderer.prepared,
    ).toBeNull();
  });
  it("delivers CUT without waiting for the background cache writer", async () => {
    await stage();
    const latest = cache.latest();
    if (!latest) throw Error("missing manifest");
    const newer = structuredClone(latest);
    newer.project.revision++;
    newer.bundleId = digest(outputSyncManifestPayload(newer));
    let entered = () => {},
      release = () => {};
    const entering = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const transfer = cache.download(
      newer,
      async () => {
        throw Error("unexpected file transfer");
      },
      async () => {
        entered();
        await wait;
        return newer;
      },
      signal(),
    );
    await entering;
    try {
      const session = await fixture.refresh();
      await fixture.api(`${fixture.sessionPath}/commands`, "POST", {
        controllerId: fixture.controllerId,
        epoch: session.lease.epoch,
        expectedProgress: session.progress,
        expectedObservedHash: session.observed.hash,
        expiresAtMs: Date.now() + 15_000,
        command: { kind: "cut" },
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const received = await Promise.race([
          sync(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(Error("CUT waited for cache writer")),
              1000,
            );
          }),
        ]);
        expect(received.directive.kind).toBe("command");
        if (received.directive.kind === "command")
          expect(received.directive.command.action.kind).toBe("cut");
      } finally {
        clearTimeout(timer);
      }
    } finally {
      release();
      await transfer;
    }
  });
  it("blocks current local assets after central revocation while preserving files", async () => {
    const value = await stage();
    const asset = value.snapshot.assets[0];
    if (!asset) throw Error("asset");
    await fixture.api(`/output-clients/${fixture.clientId}/revoke`, "POST", {
      expectedRevision: 2,
    });
    expect((await renderer("GET", "/sync")).statusCode).toBe(401);
    expect(
      (await renderer("GET", `/assets/${asset.id}/${asset.revision}`))
        .statusCode,
    ).toBe(401);
    expect(cache.downloaded()).not.toBeNull();
  });
});
