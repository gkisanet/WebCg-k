import { randomUUID } from "node:crypto";
import {
  buildPlayoutOutputCandidate,
  isHtmlPlayoutInput,
  type PlayoutExecutionCommand,
  type PlayoutExecutionSession,
  type PlayoutOutputPreparation,
  playoutOutputPreparationPayload,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { sha256 } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { htmlTransitionFixture } from "../fixtures/html-transitions";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({ pool, authenticate: fixtureAuthentication });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let data: ReturnType<typeof htmlTransitionFixture>;
let preparation: PlayoutOutputPreparation;
let position: PlayoutOutputPreparation;
let session: PlayoutExecutionSession;
let rendererToken: string;
const controller = (actor: string) => `html-operator-${actor}`;
const base = () => `/playout-projects/${data.project.id}/sessions`;
const path = () => `${base()}/${session.identity.sessionId}`;
async function request(route: string, payload?: object, actor = "editor") {
  return app.inject({
    method: payload === undefined ? "GET" : "POST",
    url: fixture.base + route,
    headers: {
      authorization: `Bearer fixture-${actor}`,
      "idempotency-key": randomUUID(),
    },
    ...(payload === undefined ? {} : { payload }),
  });
}
async function renderer(route: string, payload?: object) {
  return app.inject({
    method: payload === undefined ? "GET" : "POST",
    url: `/api/v2/playout-renderer/${route}`,
    headers: { authorization: `Bearer ${rendererToken}` },
    ...(payload === undefined ? {} : { payload }),
  });
}
async function lease(kind: string, actor = "editor") {
  const response = await request(
    `${path()}/lease`,
    {
      kind,
      controllerId: controller(actor),
      expectedEpoch: session.lease.epoch,
    },
    actor,
  );
  expect(response.statusCode, response.body).toBe(200);
  session = response.json().session;
}
function body(action: object, actor = "other-editor") {
  return {
    controllerId: controller(actor),
    epoch: session.lease.epoch,
    expectedProgress: session.progress,
    expectedObservedHash: session.observed.hash,
    expiresAtMs: Date.now() + 20_000,
    command: action,
  };
}
const take = () => ({
  kind: "take",
  preparationId: preparation.id,
  digest: preparation.digest,
  targetBlockId: data.block.id,
});
async function apply(command: PlayoutExecutionCommand) {
  const report = {
    bootId: session.renderer?.bootId,
    generation: session.renderer?.generation,
    commandId: command.id,
    sequence: command.sequence,
    snapshotHash: command.snapshotHash,
  };
  const ready = await renderer("ready", report);
  expect(ready.statusCode, ready.body).toBe(200);
  expect(ready.json().validUntilMs).toBeGreaterThan(ready.json().serverNowMs);
  const applied = await renderer("applied", { kind: "command", ...report });
  expect(applied.statusCode, applied.body).toBe(200);
  session = applied.json().session;
}
async function execute(action: object, actor = "other-editor") {
  const response = await request(
    `${path()}/commands`,
    body(action, actor),
    actor,
  );
  expect(response.statusCode, response.body).toBe(202);
  const command = response.json().command as PlayoutExecutionCommand;
  expect(command.controlScope).toBe("html");
  return command;
}

beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.rehearse') WHERE workspace_id=$1 AND actor_id IN ('editor','other-editor')",
    [fixture.workspaceId],
  );
  const original = htmlTransitionFixture();
  data = JSON.parse(
    JSON.stringify(original).replaceAll(
      original.project.workspaceId,
      fixture.workspaceId,
    ),
  );
  data.project.id = randomUUID();
  const block = data.project.sequences[0]?.blocks[0];
  if (!block) throw Error("HTML fixture missing");
  block.schedulingMode = "manual";
  block.trackId = "manual-html";
  block.startGu = 0;
  data.block = block;
  await pool.query(
    "INSERT INTO v2_authoring.playout_preparations(workspace_id,id,revision,document) VALUES($1,$2,1,$3::jsonb)",
    [fixture.workspaceId, data.project.id, JSON.stringify(data.project)],
  );
  const candidate = buildPlayoutOutputCandidate(
    data.project,
    data.request,
    data.materials,
  );
  preparation = { ...data.preparation, id: randomUUID(), candidate };
  preparation.digest = sha256(
    Buffer.from(playoutOutputPreparationPayload(preparation)),
  );
  position = {
    ...preparation,
    id: randomUUID(),
    candidate: {
      ...candidate,
      targetBlockId: null,
      positionGu: 0,
      layers: [],
      paintOrder: [],
    },
  };
  position.digest = sha256(
    Buffer.from(playoutOutputPreparationPayload(position)),
  );
  for (const prepared of [preparation, position])
    await pool.query(
      "INSERT INTO v2_authoring.playout_output_preparations(workspace_id,project_id,id,document,created_at) VALUES($1,$2,$3,$4::jsonb,$5)",
      [
        fixture.workspaceId,
        data.project.id,
        prepared.id,
        JSON.stringify(prepared),
        prepared.createdAt,
      ],
    );
  const created = await request(base(), { expectedRevision: 1, profile: "hd" });
  expect(created.statusCode, created.body).toBe(201);
  session = created.json().session;
  await lease("register");
  await lease("register", "other-editor");
  expect(session.lease.epoch).toBe(0);
  const link = await request(
    `/playout-projects/${data.project.id}/program-output`,
    { profile: "hd" },
  );
  expect(link.statusCode, link.body).toBe(200);
  const connected = await app.inject({
    method: "POST",
    url: "/api/v2/program-output/connect",
    headers: { authorization: `Bearer ${link.json().key}` },
    payload: {
      projectId: data.project.id,
      profile: "hd",
      connectionId: randomUUID(),
    },
  });
  expect(connected.statusCode, connected.body).toBe(200);
  const credential = connected.json().credential;
  rendererToken = credential.rendererToken;
  session = credential.session;
  const restored = await renderer("applied", {
    kind: "restore",
    bootId: session.renderer?.bootId,
    generation: session.renderer?.generation,
    sequence: 0,
    snapshotHash: session.observed.hash,
  });
  expect(restored.statusCode, restored.body).toBe(200);
  session = restored.json().session;
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

it("lets two output users TAKE, NEXT and OUT HTML with no timeline lease or edit permission", async () => {
  const cursor = session.sharedCursor;
  await apply(await execute(take()));
  const executionId = session.observed.snapshot.layers[0]?.executionId;
  expect(executionId).toBeTruthy();
  await apply(
    await execute(
      {
        kind: "html-control",
        blockId: data.block.id,
        executionId,
        operation: {
          kind: "field",
          fieldId: "headline",
          value: "독립 HTML 갱신",
        },
      },
      "editor",
    ),
  );
  const input = session.observed.snapshot.layers[0]?.input;
  if (!input || !isHtmlPlayoutInput(input)) throw Error("HTML layer missing");
  expect(input.data.headline).toBe("독립 HTML 갱신");
  await apply(
    await execute({
      kind: "update",
      preparationId: preparation.id,
      digest: preparation.digest,
      targetBlockId: data.block.id,
      applyHtmlStep: true,
    }),
  );
  await apply(
    await execute(
      { kind: "next", blockId: data.block.id, expectedStep: "first" },
      "editor",
    ),
  );
  await apply(await execute({ kind: "out", blockId: data.block.id }));
  expect(session.observed.snapshot.layers).toHaveLength(0);
  expect(session.lease.holder).toBeNull();
  expect(session.lease.epoch).toBe(0);
  expect(session.sharedCursor).toEqual(cursor);
});

it("preserves an accepted HTML command across the timeline owner's lease change", async () => {
  await lease("claim");
  const command = await execute(take());
  await lease("release");
  expect(session.pendingCommandId).toBe(command.id);
  expect(session.lease.epoch).not.toBe(command.epoch);
  await apply(command);
  expect(session.observed.snapshot.layers[0]?.blockId).toBe(data.block.id);
});

it("fences stale output bases and serializes concurrent HTML users", async () => {
  const stale = body(take(), "editor");
  const command = await execute(take());
  expect((await request(`${path()}/commands`, stale)).statusCode).toBe(409);
  await apply(command);
  expect((await request(`${path()}/commands`, stale)).statusCode).toBe(409);
});

it("keeps timeline position, global CUT and controller identity behind their existing guards", async () => {
  for (const action of [
    { kind: "position", preparationId: position.id, digest: position.digest },
    { kind: "cut" },
  ]) {
    const response = await request(
      `${path()}/commands`,
      body(action),
      "other-editor",
    );
    expect(response.statusCode, response.body).toBe(409);
  }
  const stolen = body(take());
  stolen.controllerId = controller("editor");
  expect(
    (await request(`${path()}/commands`, stolen, "other-editor")).statusCode,
  ).toBe(403);
  expect(
    (await request(`${path()}/commands`, body(take(), "viewer"), "viewer"))
      .statusCode,
  ).toBe(403);
});

it("rechecks the HTML sender's output permission before giving a render permit", async () => {
  const command = await execute(take());
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'playout.rehearse'),authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id='other-editor'",
    [fixture.workspaceId],
  );
  const response = await renderer("ready", {
    bootId: session.renderer?.bootId,
    generation: session.renderer?.generation,
    commandId: command.id,
    sequence: command.sequence,
    snapshotHash: command.snapshotHash,
  });
  expect(response.statusCode, response.body).toBe(409);
});
