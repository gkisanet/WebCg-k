import { randomUUID } from "node:crypto";
import type {
  PlayoutExecutionCommand,
  PlayoutExecutionSession,
  PlayoutOutputPreparation,
  PlayoutProject,
  PlayoutRendererSync,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { htmlTransitionFixture } from "../fixtures/html-transitions";
import { checkPlayoutSessionWire } from "../fixtures/playout-session-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({
  pool,
  authenticate: fixtureAuthentication,
  htmlValidator: fixtureHtmlValidator,
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;

const request = async (
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
  token = "fixture-editor",
  key = randomUUID(),
) => {
  const response = await app.inject({
    method,
    url: fixture.base + path,
    headers: { authorization: `Bearer ${token}`, "idempotency-key": key },
    ...(payload === undefined ? {} : { payload }),
  });
  checkPlayoutSessionWire(method, fixture.base + path, response);
  return response;
};

beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=capabilities || ARRAY['playout.edit','playout.rehearse'] WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

it("issues an inline permit for CUT in /sync and accepts /applied without /ready", async () => {
  const data = htmlTransitionFixture();
  const doc = data.publication.document;
  expect(
    (
      await request("POST", "/catalog/html", {
        id: "cut-html",
        scope: "private",
        value: {
          kind: "html",
          title: "컷 빠른 경로 검증",
          description: "",
          width: 1920,
          height: 1080,
          html: doc.html,
          document: doc,
        },
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (
      await request("POST", "/catalog/html/cut-html/publications", {
        expectedRevision: 1,
        programId: null,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request("POST", "/cuesheets", {
        id: "cut-cue",
        title: "컷 검증 큐시트",
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  const usage = {
    ...data.block.usage,
    workspaceId: fixture.workspaceId,
    cuesheetId: "cut-cue",
    ref: { id: "cut-html", revision: 1 },
  };
  expect(
    (
      await request("PUT", "/cuesheets/cut-cue", {
        expectedRevision: 1,
        title: "컷 검증 큐시트",
        airDate: null,
        items: [usage],
      })
    ).statusCode,
  ).toBe(200);
  const projectRes = await request("POST", "/playout-projects", {
    id: "cut-project",
    title: "컷 검증 프로젝트",
    outlet: "1TV",
    cuesheet: { id: "cut-cue", expectedRevision: 2 },
    layout: {},
  });
  expect(projectRes.statusCode, projectRes.body).toBe(201);
  const project = projectRes.json().project as PlayoutProject;
  const sequence = project.sequences[0];
  const block = sequence?.blocks[0];
  if (!sequence || !block) throw Error("fixture sequence/block missing");

  const projectPath = `/playout-projects/${project.id}`;
  const created = await request("POST", `${projectPath}/sessions`, {
    expectedRevision: project.revision,
    profile: "hd",
  });
  expect(created.statusCode, created.body).toBe(201);
  let session = created.json().session as PlayoutExecutionSession;
  const sessionPath = `${projectPath}/sessions/${session.identity.sessionId}`;
  const joined = await request("POST", `${sessionPath}/lease`, {
    kind: "join",
    controllerId: "cut-controller",
  });
  expect(joined.statusCode, joined.body).toBe(200);
  session = joined.json().session;
  const bootstrap = await request("POST", `${sessionPath}/renderer-bootstrap`, {
    controllerId: "cut-controller",
    epoch: session.lease.epoch,
  });
  expect(bootstrap.statusCode, bootstrap.body).toBe(200);
  const bootId = randomUUID();
  const redeemed = await app.inject({
    method: "POST",
    url: "/api/v2/playout-renderer/redeem",
    payload: {
      bootstrapToken: bootstrap.json().bootstrapToken,
      bootId,
      nativeMotion: true,
    },
  });
  expect(redeemed.statusCode, redeemed.body).toBe(200);
  const rendererToken = redeemed.json().rendererToken as string;
  session = redeemed.json().session;
  const restored = await app.inject({
    method: "POST",
    url: "/api/v2/playout-renderer/applied",
    headers: { authorization: `Bearer ${rendererToken}` },
    payload: {
      kind: "restore",
      bootId,
      generation: session.renderer?.generation,
      sequence: session.progress,
      snapshotHash: session.observed.hash,
    },
  });
  expect(restored.statusCode, restored.body).toBe(200);
  session = restored.json().session;

  const prepRes = await request("POST", `${sessionPath}/output-preparations`, {
    expectedRevision: project.revision,
    sequenceId: sequence.id,
    blockId: block.id,
    profile: "hd",
  });
  expect(prepRes.statusCode, prepRes.body).toBe(201);
  const preparation = prepRes.json().preparation as PlayoutOutputPreparation;

  const takeRes = await request("POST", `${sessionPath}/commands`, {
    controllerId: "cut-controller",
    epoch: session.lease.epoch,
    expectedProgress: session.progress,
    expectedObservedHash: session.observed.hash,
    expiresAtMs: Date.now() + 15000,
    command: {
      kind: "take",
      preparationId: preparation.id,
      digest: preparation.digest,
    },
  });
  expect(takeRes.statusCode, takeRes.body).toBe(202);
  const takeCmd = takeRes.json().command as PlayoutExecutionCommand;
  const readyTake = await app.inject({
    method: "POST",
    url: "/api/v2/playout-renderer/ready",
    headers: { authorization: `Bearer ${rendererToken}` },
    payload: {
      bootId,
      generation: session.renderer?.generation,
      commandId: takeCmd.id,
      sequence: takeCmd.sequence,
      snapshotHash: takeCmd.snapshotHash,
    },
  });
  expect(readyTake.statusCode, readyTake.body).toBe(200);
  const appliedTake = await app.inject({
    method: "POST",
    url: "/api/v2/playout-renderer/applied",
    headers: { authorization: `Bearer ${rendererToken}` },
    payload: {
      kind: "command",
      bootId,
      generation: session.renderer?.generation,
      commandId: takeCmd.id,
      sequence: takeCmd.sequence,
      snapshotHash: takeCmd.snapshotHash,
    },
  });
  expect(appliedTake.statusCode, appliedTake.body).toBe(200);
  session = appliedTake.json().session;
  expect(session.observed.snapshot.layers.length).toBe(1);

  const cutRes = await request("POST", `${sessionPath}/commands`, {
    controllerId: "cut-controller",
    epoch: session.lease.epoch,
    expectedProgress: session.progress,
    expectedObservedHash: session.observed.hash,
    expiresAtMs: Date.now() + 15000,
    command: { kind: "cut" },
  });
  expect(cutRes.statusCode, cutRes.body).toBe(202);
  const cutCmd = cutRes.json().command as PlayoutExecutionCommand;

  // /sync must immediately issue an inline permit for CUT so the renderer skips /ready.
  const syncRes = await app.inject({
    method: "GET",
    url: "/api/v2/playout-renderer/sync",
    headers: { authorization: `Bearer ${rendererToken}` },
  });
  expect(syncRes.statusCode, syncRes.body).toBe(200);
  const sync = syncRes.json() as PlayoutRendererSync;
  expect(sync.directive.kind).toBe("command");
  if (sync.directive.kind !== "command") throw Error("expected command");
  expect(sync.directive.command.id).toBe(cutCmd.id);
  expect(sync.directive.permit).toBeDefined();
  expect(sync.directive.permit?.validUntilMs).toBeGreaterThan(
    sync.directive.permit?.serverNowMs ?? 0,
  );

  // Renderer can report /applied immediately without calling /ready first.
  const appliedCut = await app.inject({
    method: "POST",
    url: "/api/v2/playout-renderer/applied",
    headers: { authorization: `Bearer ${rendererToken}` },
    payload: {
      kind: "command",
      bootId,
      generation: session.renderer?.generation,
      commandId: cutCmd.id,
      sequence: cutCmd.sequence,
      snapshotHash: cutCmd.snapshotHash,
    },
  });
  expect(appliedCut.statusCode, appliedCut.body).toBe(200);
  const finalSession = appliedCut.json().session as PlayoutExecutionSession;
  expect(finalSession.observed.snapshot.layers).toEqual([]);
  expect(finalSession.pendingCommandId).toBeNull();
  expect(finalSession.progress).toBe(cutCmd.sequence);
});
