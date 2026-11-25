import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import {
  buildPlayoutOutputCandidate,
  canonicalJson,
  createPlayoutSequence,
  decodePreparedRendererSync,
  findElement,
  type GraphicUsage,
  type PlayoutExecutionCommand,
  type PlayoutExecutionHistoryPage,
  type PlayoutExecutionSession,
  type PlayoutOutputAsset,
  type PlayoutOutputPreparation,
  type PlayoutProject,
  playoutExecutionCommandSchema,
  playoutExecutionHistoryPageSchema,
  playoutLayoutSchema,
  playoutOutputBlock,
  playoutOutputPreparationPayload,
  playoutOutputSnapshotKey,
  playoutRenderInputKey,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import {
  type AssetFiles,
  LocalAssetFiles,
  sha256,
} from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { JSON_PAGE_BYTES } from "../../../apps/api/src/json-page-budget";
import { PlayoutSessionStore } from "../../../apps/api/src/playout-sessions";
import { readJson } from "../../../apps/mcp/src/api-client";
import { authoringFixture } from "../fixtures/authoring";
import {
  checkPlayoutSessionWire,
  writePlayoutSessionWireCoverage,
} from "../fixtures/playout-session-wire-contract";
import {
  nativePlayoutInput,
  nativePlayoutUsage,
} from "../helpers/native-playout";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("UPDATE fixture missing");
  return value;
}
const pool = createPool(fixtureDatabaseUrl());
const bytes = Buffer.from("fixed synthetic fixture bytes");
let corrupt = false;
let wrongLength = false;
let fileReadGate: { enter: () => void; wait: Promise<void> } | null = null;
function holdFileRead() {
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  fileReadGate = { enter, wait };
  return {
    entered,
    release() {
      fileReadGate = null;
      release();
    },
  };
}
async function whileReadWaits<T>(task: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(Error("Control operation waited for held asset I/O.")),
          2_000,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
const files: AssetFiles = {
  async put(value) {
    return sha256(value);
  },
  async read(_digest, length) {
    const gate = fileReadGate;
    if (gate) {
      gate.enter();
      await gate.wait;
    }
    if (wrongLength) return Buffer.from(bytes.subarray(0, length - 1));
    return corrupt ? Buffer.alloc(length) : Buffer.from(bytes);
  },
};
const app = createApi({
  pool,
  authenticate: fixtureAuthentication,
  assetFiles: files,
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let project: PlayoutProject;
let preparation: PlayoutOutputPreparation;
let session: PlayoutExecutionSession;
let rendererToken: string;
let bootId: string;
let generation: number;
const path = () => `/playout-projects/${project.id}/sessions`;
const sessionPath = () => `${path()}/${session.identity.sessionId}`;
const request = async (
  method: "GET" | "POST",
  url: string,
  payload?: object,
  actor = "editor",
  key = randomUUID(),
) => {
  const response = await app.inject({
    method,
    url: fixture.base + url,
    headers: {
      authorization: `Bearer fixture-${actor}`,
      "idempotency-key": key,
    },
    ...(payload === undefined ? {} : { payload }),
  });
  checkPlayoutSessionWire(method, fixture.base + url, response);
  return response;
};
const renderer = async (
  method: "GET" | "POST",
  route: string,
  payload?: object,
  token = rendererToken,
) => {
  const response = await app.inject({
    method,
    url: `/api/v2/playout-renderer/${route}`,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    ...(payload === undefined ? {} : { payload }),
  });
  checkPlayoutSessionWire(
    method,
    `/api/v2/playout-renderer/${route}`,
    response,
  );
  return response;
};
const firstController = "controller-main";
const lease = (
  kind: string,
  controllerId = firstController,
  extra: object = {},
  actor = "editor",
  key = randomUUID(),
) =>
  request(
    "POST",
    `${sessionPath()}/lease`,
    { kind, controllerId, ...extra },
    actor,
    key,
  );
const commandBody = (
  action: object = {
    kind: "take",
    preparationId: preparation.id,
    digest: preparation.digest,
  },
) => ({
  controllerId: firstController,
  epoch: session.lease.epoch,
  expectedProgress: session.progress,
  expectedObservedHash: session.observed.hash,
  expiresAtMs: Date.now() + 20_000,
  command: action,
});
const execute = (action?: object, key = randomUUID()) =>
  request(
    "POST",
    `${sessionPath()}/commands`,
    commandBody(action),
    "editor",
    key,
  );
const report = (command: PlayoutExecutionCommand) => ({
  bootId,
  generation,
  commandId: command.id,
  sequence: command.sequence,
  snapshotHash: command.snapshotHash,
});

async function positionAction(blank = false) {
  const original = structuredClone(preparation);
  const gu = required(
    original.candidate.layers.find(
      (layer) => layer.block.id === original.candidate.targetBlockId,
    ),
  ).block.startGu;
  const position = async (blank = false) => {
    const candidate = {
      ...original.candidate,
      targetBlockId: null,
      positionGu: blank ? 100000 : gu,
      ...(blank ? { layers: [], paintOrder: [] } : {}),
    };
    const payload = { candidate, assets: blank ? [] : original.assets };
    const next = {
      ...original,
      ...payload,
      id: randomUUID(),
      digest: sha256(Buffer.from(playoutOutputPreparationPayload(payload))),
    };
    await pool.query(
      "INSERT INTO v2_authoring.playout_output_preparations(workspace_id,project_id,id,document,created_at) VALUES($1,$2,$3,$4::jsonb,$5)",
      [
        fixture.workspaceId,
        project.id,
        next.id,
        JSON.stringify(next),
        next.createdAt,
      ],
    );
    return { kind: "position", preparationId: next.id, digest: next.digest };
  };

  return position(blank);
}

async function establish() {
  const created = await request("POST", path(), {
    profile: "hd",
    expectedRevision: 1,
  });
  expect(created.statusCode, created.body).toBe(201);
  session = created.json().session;
  const joined = await lease("join");
  expect(joined.statusCode, joined.body).toBe(200);
  session = joined.json().session;
}
async function connect() {
  const bootstrap = await request(
    "POST",
    `${sessionPath()}/renderer-bootstrap`,
    { controllerId: firstController, epoch: session.lease.epoch },
  );
  expect(bootstrap.statusCode, bootstrap.body).toBe(200);
  bootId = randomUUID();
  const redeemed = await renderer(
    "POST",
    "redeem",
    { bootstrapToken: bootstrap.json().bootstrapToken, bootId },
    "",
  );
  expect(redeemed.statusCode, redeemed.body).toBe(200);
  rendererToken = redeemed.json().rendererToken;
  session = redeemed.json().session;
  generation = session.renderer?.generation ?? 0;
  const synced = await renderer("GET", "sync");
  expect(synced.statusCode, synced.body).toBe(200);
  expect(synced.json().directive.kind).toBe("restore");
  const restored = await renderer("POST", "applied", {
    kind: "restore",
    bootId,
    generation,
    sequence: session.progress,
    snapshotHash: session.observed.hash,
  });
  expect(restored.statusCode, restored.body).toBe(200);
  session = restored.json().session;
  return bootstrap.json().bootstrapToken as string;
}
async function apply(command: PlayoutExecutionCommand) {
  const ready = await renderer("POST", "ready", report(command));
  expect(ready.statusCode, ready.body).toBe(200);
  expect(ready.json().validUntilMs).toBeGreaterThan(ready.json().serverNowMs);
  const applied = await renderer("POST", "applied", {
    kind: "command",
    ...report(command),
  });
  expect(applied.statusCode, applied.body).toBe(200);
  session = applied.json().session;
  return applied;
}
const getCommand = (command: PlayoutExecutionCommand) =>
  request("GET", `${sessionPath()}/commands/${command.id}`);
const getHistory = (query = "", actor = "viewer") =>
  request("GET", `${sessionPath()}/commands${query}`, undefined, actor);

async function executionRecords() {
  const state: Record<string, unknown> = {};
  for (const table of [
    "playout_sessions",
    "playout_controllers",
    "playout_execution_commands",
    "playout_renderer_credentials",
    "playout_renderer_bootstraps",
    "operations",
    "audit",
  ])
    state[table] = (
      await pool.query(
        `SELECT to_jsonb(row) AS value FROM v2_authoring.${table} row WHERE workspace_id=$1 ORDER BY to_jsonb(row)::text`,
        [fixture.workspaceId],
      )
    ).rows;
  return state;
}

function historyReader(
  intercept: (
    sql: string,
    run: (
      sql: string,
      parameters?: unknown[],
    ) => Promise<{
      rows: Record<string, unknown>[];
    }>,
    parameters?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[] }>,
) {
  const proxy = new Proxy(pool, {
    get(target, name) {
      if (name === "connect")
        return async () => {
          const client = await target.connect();
          return new Proxy(client, {
            get(connection, property) {
              if (property === "query")
                return (sql: string, parameters?: unknown[]) =>
                  intercept(sql, connection.query.bind(connection), parameters);
              const value = Reflect.get(connection, property, connection);
              return typeof value === "function"
                ? value.bind(connection)
                : value;
            },
          });
        };
      const value = Reflect.get(target, name, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return createApi({ pool: proxy, authenticate: fixtureAuthentication });
}

beforeAll(() => migrate(pool));
beforeEach(async () => {
  corrupt = false;
  wrongLength = false;
  fileReadGate = null;
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.rehearse') WHERE workspace_id=$1 AND actor_id IN ('editor','other-editor')",
    [fixture.workspaceId],
  );
  const materials = authoringFixture();
  materials.publication.workspaceId = fixture.workspaceId;
  for (const document of [
    materials.publication.definition.base,
    ...materials.publication.definition.variants.map(
      (variant) => variant.document,
    ),
  ])
    for (const family of document.assetFamilies)
      for (const variant of family.variants) variant.sha256 = sha256(bytes);
  const item = (id: string, parentId: string | null): GraphicUsage => ({
    ...structuredClone(materials.usage),
    workspaceId: fixture.workspaceId,
    id,
    parentId,
    instance: {
      ...structuredClone(nativePlayoutUsage(materials.usage).instance),
      id,
    },
    data: { revision: 1, values: { "title-field": id } },
  });
  const items = [
    item("hold", null),
    item("child", "hold"),
    item("next", "hold"),
    item("persistent", null),
  ];
  let id = 0;
  const sequence = createPlayoutSequence(
    items,
    playoutLayoutSchema.parse({}),
    () => `id-${++id}`,
    undefined,
    "리허설",
    1,
  );
  project = {
    schemaVersion: 2,
    workspaceId: fixture.workspaceId,
    id: randomUUID(),
    programId: null,
    title: "리허설",
    revision: 1,
    status: "preparing",
    outlet: "1TV",
    airDate: null,
    createdAt: "2026-10-03T00:00:00.000Z",
    updatedAt: "2026-10-03T00:00:00.000Z",
    source: {
      cuesheetId: materials.usage.cuesheetId,
      title: "큐시트",
      revision: 1,
      capturedAt: "2026-10-03T00:00:00.000Z",
      items,
    },
    sequences: [sequence],
  };
  await pool.query(
    "INSERT INTO v2_authoring.playout_preparations(workspace_id,id,revision,document) VALUES($1,$2,1,$3::jsonb)",
    [fixture.workspaceId, project.id, JSON.stringify(project)],
  );
  const block = sequence.blocks.find((value) => value.sourceItemId === "child");
  if (!block) throw Error("fixture child missing");
  const candidate = buildPlayoutOutputCandidate(
    project,
    {
      expectedRevision: 1,
      sequenceId: sequence.id,
      blockId: block.id,
      profile: "hd",
    },
    {
      publications: [materials.publication],
      dataAssets: {
        schemaVersion: 1,
        workspaceId: fixture.workspaceId,
        assets: [],
        assetFamilies: [],
      },
    },
  );
  const assets: PlayoutOutputAsset[] = [];
  for (const { input } of candidate.layers) {
    for (const descriptor of nativePlayoutInput(input).document.fonts)
      if (!assets.some((value) => value.id === descriptor.id))
        assets.push({
          id: descriptor.id,
          revision: descriptor.revision,
          kind: "font",
          descriptor,
          sha256: sha256(bytes),
          byteLength: bytes.length,
        });
    for (const descriptor of nativePlayoutInput(input).document.assets)
      if (!assets.some((value) => value.id === descriptor.id))
        assets.push({
          id: descriptor.id,
          revision: descriptor.revision,
          kind: "image",
          descriptor,
          sha256: sha256(bytes),
          byteLength: bytes.length,
        });
  }
  preparation = {
    id: randomUUID(),
    createdAt: "2026-10-03T00:00:00.000Z",
    status: "candidate",
    candidate,
    assets,
    digest: sha256(
      Buffer.from(playoutOutputPreparationPayload({ candidate, assets })),
    ),
  };
  await pool.query(
    "INSERT INTO v2_authoring.playout_output_preparations(workspace_id,project_id,id,document,created_at) VALUES($1,$2,$3,$4::jsonb,$5)",
    [
      fixture.workspaceId,
      project.id,
      preparation.id,
      JSON.stringify(preparation),
      preparation.createdAt,
    ],
  );
  await establish();
});
afterAll(async () => {
  writePlayoutSessionWireCoverage("sessions");
  await app.close();
  await pool.end();
});

describe("durable web rehearsal session API", () => {
  it("archives a stopped project despite retained output history, while a new active lease still blocks archive", async () => {
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    await connect();
    await apply((await execute()).json().command);
    const observed = structuredClone(session.observed);
    const stoppedId = session.identity.sessionId;
    const lifecycle = `/resources/project/${project.id}`;
    const inspect = async () => {
      const response = await request("GET", `${lifecycle}/lifecycle`);
      expect(response.statusCode, response.body).toBe(200);
      return response;
    };
    expect((await inspect()).json().blockedReason).toBeTruthy();
    const stopped = await request("POST", `${sessionPath()}/force-stop`, {
      controllerId: firstController,
      expectedEpoch: session.lease.epoch,
    });
    expect(stopped.statusCode, stopped.body).toBe(200);
    expect(stopped.json().session.observed).toEqual(observed);
    expect((await inspect()).json().blockedReason).toBeNull();
    await establish();
    expect(session.identity.sessionId).not.toBe(stoppedId);
    expect((await inspect()).json().blockedReason).toBeTruthy();
    const released = await request("POST", `${sessionPath()}/lease`, {
      kind: "release",
      controllerId: firstController,
      expectedEpoch: session.lease.epoch,
    });
    expect(released.statusCode, released.body).toBe(200);
    const status = (await inspect()).json();
    expect(status.blockedReason).toBeNull();
    const archived = await request("POST", `${lifecycle}/archive`, {
      expectedRevision: status.revision,
      lifecycleRevision: status.lifecycleRevision,
    });
    expect(archived.statusCode, archived.body).toBe(200);
    const history = await pool.query(
      "SELECT retired,document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, stoppedId],
    );
    expect(history.rows[0].retired).toBe(true);
    expect(history.rows[0].document.observed).toEqual(observed);
  });

  it("force-ends offline output without fabricating an ACK and removes it from active monitoring", async () => {
    await establish();
    await connect();
    const taken = (await execute()).json().command as PlayoutExecutionCommand;
    await apply(taken);
    const observation = structuredClone(session.observed);
    const visible = await request(
      "GET",
      `/playout-observations?outlet=${project.outlet}`,
    );
    expect(visible.statusCode, visible.body).toBe(200);
    expect(visible.json().items).toHaveLength(1);
    const bootstrap = await request(
      "POST",
      `${sessionPath()}/renderer-bootstrap`,
      { controllerId: firstController, epoch: session.lease.epoch },
    );
    const cut = (await execute({ kind: "cut" })).json()
      .command as PlayoutExecutionCommand;
    const response = await request("POST", `${sessionPath()}/force-stop`, {
      controllerId: firstController,
      expectedEpoch: session.lease.epoch,
    });
    expect(response.statusCode, response.body).toBe(200);
    session = response.json().session;
    expect(session.forcedStop).toMatchObject({ actorId: "editor" });
    expect(session.observed).toEqual(observation);
    expect(session.desired.snapshot.layers).toHaveLength(0);
    expect(session.pendingCommandId).toBeNull();
    expect(session.lease.holder).toBeNull();
    expect((await getCommand(cut)).json().command).toMatchObject({
      status: "unconfirmed",
      reason: "force_stopped",
    });
    expect((await request("GET", path())).json().sessions).toHaveLength(0);
    expect(
      (
        await request("GET", `/playout-observations?outlet=${project.outlet}`)
      ).json().items,
    ).toHaveLength(0);
    expect((await renderer("GET", "sync")).statusCode).toBe(401);
    expect(
      (
        await renderer(
          "POST",
          "redeem",
          {
            bootstrapToken: bootstrap.json().bootstrapToken,
            bootId: randomUUID(),
          },
          "",
        )
      ).statusCode,
    ).toBe(404);
    const stopped = structuredClone(session);
    await new PlayoutSessionStore(pool, files).stopOutputsAfterRestart(
      fixture.workspaceId,
    );
    expect((await request("GET", sessionPath())).json().session).toEqual(
      stopped,
    );
  });
  it("allows a qualified emergency operator without registration/main lease and rejects viewers/stale epochs", async () => {
    await establish();
    expect(
      (
        await request(
          "POST",
          `${sessionPath()}/force-stop`,
          { controllerId: firstController, expectedEpoch: session.lease.epoch },
          "viewer",
        )
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await request("POST", `${sessionPath()}/force-stop`, {
          controllerId: firstController,
          expectedEpoch: session.lease.epoch + 1,
        })
      ).statusCode,
    ).toBe(409);
    const ended = await request(
      "POST",
      `${sessionPath()}/force-stop`,
      { controllerId: "emergency", expectedEpoch: session.lease.epoch },
      "other-editor",
    );
    expect(ended.statusCode, ended.body).toBe(200);
    expect(ended.json().session.forcedStop.actorId).toBe("other-editor");
  });
  it("replays a force-stop receipt after a new session without stopping the new execution", async () => {
    await establish();
    const oldPath = sessionPath();
    const body = {
      controllerId: firstController,
      expectedEpoch: session.lease.epoch,
    };
    const key = randomUUID();
    const first = await request(
      "POST",
      `${oldPath}/force-stop`,
      body,
      "editor",
      key,
    );
    expect(first.statusCode, first.body).toBe(200);
    const endedId = session.identity.sessionId;
    await establish();
    expect(session.identity.sessionId).not.toBe(endedId);
    expect(
      (await request("POST", `${oldPath}/force-stop`, body, "editor", key))
        .statusCode,
    ).toBe(200);
    expect(
      (await request("POST", `${oldPath}/force-stop`, body)).statusCode,
    ).toBe(409);
    const listed = (await request("GET", path())).json().sessions;
    expect(listed).toHaveLength(1);
    expect(listed[0].identity.sessionId).toBe(session.identity.sessionId);
    expect(
      (
        await request(
          "GET",
          `/playout-session-operations/playout.session.force-stop/${key}`,
        )
      ).json(),
    ).toMatchObject({
      status: "committed",
      action: "playout.session.force-stop",
      result: { sessionId: endedId },
    });
  });
  it("lets the same owner force-stop an immediately preceding mode epoch", async () => {
    await establish();
    const priorEpoch = session.lease.epoch;
    const switched = await request("POST", `${sessionPath()}/mode`, {
      controllerId: firstController,
      epoch: priorEpoch,
      expectedMode: "rehearsal",
      kind: "live",
      expectedProgress: session.progress,
      expectedObservedHash: session.observed.hash,
    });
    expect(switched.statusCode, switched.body).toBe(200);
    const ended = await request("POST", `${sessionPath()}/force-stop`, {
      controllerId: firstController,
      expectedEpoch: priorEpoch,
    });
    expect(ended.statusCode, ended.body).toBe(200);
    expect(ended.json().session.forcedStop).toBeDefined();
  });
  it("persists a rehearsal boundary only with the applied reset and retains all receipts across retries", async () => {
    await connect();
    const first = (await execute()).json().command as PlayoutExecutionCommand;
    await apply(first);
    const key = randomUUID();
    const body = commandBody({ kind: "cut", resetRehearsal: true });
    const reset = (
      await request("POST", `${sessionPath()}/commands`, body, "editor", key)
    ).json().command as PlayoutExecutionCommand;
    expect((await currentSession()).rehearsalStartSequence).toBeUndefined();
    await apply(reset);
    expect((await currentSession()).rehearsalStartSequence).toBe(
      reset.sequence,
    );
    const replay = await request(
      "POST",
      `${sessionPath()}/commands`,
      body,
      "editor",
      key,
    );
    expect(replay.statusCode, replay.body).toBe(202);
    expect(replay.json().command.id).toBe(reset.id);
    const airedAgain = (await execute()).json()
      .command as PlayoutExecutionCommand;
    await apply(airedAgain);
    const plainCut = (await execute({ kind: "cut" })).json()
      .command as PlayoutExecutionCommand;
    await apply(plainCut);
    expect((await currentSession()).rehearsalStartSequence).toBe(
      reset.sequence,
    );
    const secondReset = (
      await execute({ kind: "cut", resetRehearsal: true })
    ).json().command as PlayoutExecutionCommand;
    await apply(secondReset);
    expect((await currentSession()).rehearsalStartSequence).toBe(
      secondReset.sequence,
    );
    const oldAck = await renderer("POST", "applied", {
      kind: "command",
      ...report(reset),
    });
    expect(oldAck.statusCode, oldAck.body).toBe(200);
    expect((await currentSession()).rehearsalStartSequence).toBe(
      secondReset.sequence,
    );
    const history = (await getHistory()).json() as PlayoutExecutionHistoryPage;
    expect(history.commands.find((c) => c.id === first.id)?.status).toBe(
      "applied",
    );
    expect(history.commands.find((c) => c.id === airedAgain.id)?.status).toBe(
      "applied",
    );
    expect(history.commands).toHaveLength(5);
  });
  it("does not clear rehearsal history when the reset fails", async () => {
    await connect();
    await apply((await execute()).json().command);
    const reset = (await execute({ kind: "cut", resetRehearsal: true })).json()
      .command as PlayoutExecutionCommand;
    const failed = await renderer("POST", "failed", {
      ...report(reset),
      reason: "render_failed",
    });
    expect(failed.statusCode, failed.body).toBe(200);
    expect((await currentSession()).rehearsalStartSequence).toBeUndefined();
    expect(
      (await currentSession()).observed.snapshot.layers.length,
    ).toBeGreaterThan(0);
  });
  it("refuses rehearsal-reset commands on live output without changing the shared history", async () => {
    const switched = await request("POST", `${sessionPath()}/mode`, {
      controllerId: firstController,
      epoch: session.lease.epoch,
      expectedMode: "rehearsal",
      expectedProgress: session.progress,
      expectedObservedHash: session.observed.hash,
      kind: "live",
    });
    expect(switched.statusCode, switched.body).toBe(200);
    session = switched.json().session;
    const reset = await execute({ kind: "cut", resetRehearsal: true });
    expect(reset.statusCode, reset.body).toBe(400);
    expect((await currentSession()).rehearsalStartSequence).toBeUndefined();
    expect((await execute({ kind: "cut" })).statusCode).toBe(202);
  });
  it("records compositor start once without advancing observed output or granting a permit", async () => {
    await connect();
    const accepted = await execute();
    const command = accepted.json().command as PlayoutExecutionCommand;
    expect(
      (await renderer("POST", "started", report(command))).statusCode,
    ).toBe(409);
    expect((await renderer("POST", "ready", report(command))).statusCode).toBe(
      200,
    );
    expect(
      (
        await renderer("POST", "started", {
          ...report(command),
          snapshotHash: "0".repeat(64),
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await renderer("POST", "started", {
          ...report(command),
          generation: generation + 1,
        })
      ).statusCode,
    ).toBe(409);
    const started = await renderer("POST", "started", report(command));
    expect(started.statusCode, started.body).toBe(200);
    const value = (await getCommand(command)).json();
    expect(started.json()).toEqual({ startedAtMs: value.command.startedAtMs });
    expect(value.command.startedAtMs).toBeGreaterThanOrEqual(
      value.command.readyAtMs,
    );
    expect(value.command.status).toBe("preparing");
    expect(value.command.appliedAtMs).toBeNull();
    expect(value.session.progress).toBe(0);
    expect(value.session.pendingCommandId).toBe(command.id);
    expect(value.session.observed.hash).toBe(session.observed.hash);
    const repeated = (
      await renderer("POST", "started", report(command))
    ).json();
    expect(repeated.startedAtMs).toBe(value.command.startedAtMs);
    const monitor = await request(
      "GET",
      `/playout-observations/${session.identity.sessionId}`,
    );
    expect(monitor.statusCode, monitor.body).toBe(200);
    expect(monitor.json().observation.pending.startedAtMs).toBe(
      value.command.startedAtMs,
    );
    expect(monitor.json().snapshot.layers).toHaveLength(0);
    const applied = await renderer("POST", "applied", {
      kind: "command",
      ...report(command),
    });
    expect(applied.statusCode, applied.body).toBe(200);
    expect(applied.json().session.progress).toBe(command.sequence);
    expect(
      (await renderer("POST", "started", report(command))).json().startedAtMs,
    ).toBe(value.command.startedAtMs);
  });

  it("does not backfill start when the first receipt arrives after final application", async () => {
    await connect();
    const command = (await execute()).json().command as PlayoutExecutionCommand;
    await apply(command);
    const late = await renderer("POST", "started", report(command));
    expect(late.statusCode, late.body).toBe(200);
    expect(late.json()).toEqual({ startedAtMs: null });
    const current = (await getCommand(command)).json();
    expect(current.command.startedAtMs).toBeUndefined();
    expect(current.session.progress).toBe(command.sequence);
  });
  it("rejects start observation for handed-off execution authority", async () => {
    await connect();
    expect((await lease("join", "backup", {}, "other-editor")).statusCode).toBe(
      200,
    );
    const command = (await execute()).json().command as PlayoutExecutionCommand;
    await renderer("POST", "ready", report(command));
    const transferred = await lease("transfer", firstController, {
      expectedEpoch: session.lease.epoch,
      targetControllerId: "backup",
    });
    expect(transferred.statusCode, transferred.body).toBe(200);
    expect(
      (await renderer("POST", "started", report(command))).statusCode,
    ).toBe(409);
    expect(
      (await getCommand(command)).json().command.startedAtMs,
    ).toBeUndefined();
  });

  it("rejects an expired start permit and a revoked renderer without advancing the frame", async () => {
    await connect();
    const command = (await execute()).json().command as PlayoutExecutionCommand;
    await renderer("POST", "ready", report(command));
    await pool.query(
      "UPDATE v2_authoring.playout_execution_commands SET document=jsonb_set(document,'{applyUntilMs}',to_jsonb($3::bigint)) WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, command.id, Date.now() - 1000],
    );
    expect(
      (await renderer("POST", "started", report(command))).statusCode,
    ).toBe(409);
    await pool.query(
      "UPDATE v2_authoring.playout_renderer_credentials SET revoked=true WHERE workspace_id=$1 AND session_id=$2",
      [fixture.workspaceId, session.identity.sessionId],
    );
    expect(
      (await renderer("POST", "started", report(command))).statusCode,
    ).toBe(401);
    const current = await getCommand(command);
    expect(current.json().session.progress).toBe(0);
    expect(current.json().command.startedAtMs).toBeUndefined();
  });
  it("authenticates an event wait without contending with the TAKE session lock", async () => {
    await connect();
    const writer = await pool.connect();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await writer.query("BEGIN");
      await writer.query(
        "SELECT id FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
        [fixture.workspaceId, session.identity.sessionId],
      );
      const response = await Promise.race([
        renderer("GET", "events"),
        new Promise<never>((_, reject) => {
          deadline = setTimeout(
            () => reject(new Error("event auth waited for execution lock")),
            2000,
          );
        }),
      ]);
      expect(response.statusCode, response.body).toBe(200);
    } finally {
      clearTimeout(deadline);
      await writer.query("ROLLBACK");
      writer.release();
    }
  });
  // PostgreSQL NOTIFY delivery can trail the transaction response under load.
  // Drain setup notifications before asserting that a later heartbeat is quiet.
  async function settledRendererEvents() {
    let current = await renderer("GET", "events");
    expect(current.statusCode, current.body).toBe(200);
    for (let attempt = 0; attempt < 10; attempt++) {
      const next = await renderer(
        "GET",
        `events?after=${current.json().cursor}&waitMs=100`,
      );
      expect(next.statusCode, next.body).toBe(200);
      if (next.json().cursor === current.json().cursor) return next;
      current = next;
    }
    throw Error("renderer setup events did not settle");
  }

  it("wakes operator/renderer watches on commands without heartbeat feedback loops", async () => {
    await connect();
    const user = await request("GET", "/playout-events");
    const output = await settledRendererEvents();
    expect(user.statusCode, user.body).toBe(200);
    expect(output.statusCode, output.body).toBe(200);
    await renderer("GET", "sync");
    const idle = await renderer(
      "GET",
      `events?after=${output.json().cursor}&waitMs=100`,
    );
    expect(idle.json()).toEqual(output.json());
    const waitingUser = request(
      "GET",
      `/playout-events?after=${user.json().cursor}`,
    );
    const waitingOutput = renderer(
      "GET",
      `events?after=${output.json().cursor}`,
    );
    expect((await execute()).statusCode).toBe(202);
    expect((await waitingUser).json().cursor).not.toBe(user.json().cursor);
    expect((await waitingOutput).json().cursor).not.toBe(output.json().cursor);
  });

  it("delivers the command in the waiting sync response and rechecks revoked credentials", async () => {
    await connect();
    const first = await renderer("GET", "sync?waitMs=100");
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().directive.kind).toBe("idle");
    const cursor = first.json().cursor as string;
    const idle = await renderer("GET", `sync?waitMs=100&after=${cursor}`);
    expect(idle.json().cursor).toBe(cursor);
    expect(idle.json().waitedMs).toBeGreaterThanOrEqual(90);
    const waiting = renderer("GET", `sync?waitMs=5000&after=${cursor}`);
    const accepted = await execute();
    expect(accepted.statusCode).toBe(202);
    const next = await waiting;
    expect(next.statusCode, next.body).toBe(200);
    expect(next.json().directive.command.id).toBe(accepted.json().command.id);
    expect(next.json().cursor).not.toBe(cursor);
    await apply(next.json().directive.command);
    const current = (await renderer("GET", "sync?waitMs=100")).json();
    const revoked = renderer("GET", `sync?waitMs=5000&after=${current.cursor}`);
    await pool.query(
      "UPDATE v2_authoring.playout_renderer_credentials SET revoked=true WHERE workspace_id=$1 AND session_id=$2",
      [fixture.workspaceId, session.identity.sessionId],
    );
    expect((await revoked).statusCode).toBe(401);
  });

  it("routes staging, command progress and controller heartbeats to the required readers", async () => {
    await connect();
    const studio = async (after?: string) =>
      (
        await request(
          "GET",
          `/playout-events?topics=v1&waitMs=100${after ? `&after=${after}` : ""}`,
        )
      ).json();
    const output = async (after?: string) =>
      (
        await renderer(
          "GET",
          `events?waitMs=100${after ? `&after=${after}` : ""}`,
        )
      ).json();
    const initialOutput = (await settledRendererEvents()).json();
    // LISTEN setup/reconnect invalidates every topic; capture the Studio cursor
    // after that setup has settled, before measuring the stage notification.
    const initial = await studio();
    expect((await request("GET", "/playout-events")).json()).toEqual({
      cursor: expect.any(String),
    });
    const action = await positionAction();
    expect(
      (
        await request("POST", `${sessionPath()}/stage`, {
          controllerId: firstController,
          epoch: session.lease.epoch,
          selection: 1,
          expectedProgress: session.progress,
          expectedObservedHash: session.observed.hash,
          preparationId: action.preparationId,
          digest: action.digest,
        })
      ).statusCode,
    ).toBe(200);
    expect((await output(initialOutput.cursor)).cursor).not.toBe(
      initialOutput.cursor,
    );
    expect(await studio(initial.cursor)).toEqual(initial);
    const command = (await execute(action)).json()
      .command as PlayoutExecutionCommand;
    const accepted = await studio(initial.cursor);
    expect(accepted.topics.execution).not.toBe(initial.topics.execution);
    expect(accepted.topics.observation).not.toBe(initial.topics.observation);
    expect(accepted.topics.controllers).toBe(initial.topics.controllers);
    const acceptedOutput = (await settledRendererEvents()).json();
    expect((await renderer("GET", "sync")).statusCode).toBe(200);
    expect(await output(acceptedOutput.cursor)).toEqual(acceptedOutput);
    const preparing = await studio(accepted.cursor);
    expect(preparing.topics.execution).not.toBe(accepted.topics.execution);
    expect(preparing.topics.controllers).toBe(accepted.topics.controllers);
    await pool.query(
      "UPDATE v2_authoring.playout_controllers SET last_seen_at_ms=last_seen_at_ms+1 WHERE workspace_id=$1 AND session_id=$2",
      [fixture.workspaceId, session.identity.sessionId],
    );
    const heartbeat = await studio(preparing.cursor);
    expect(heartbeat.topics.execution).toBe(preparing.topics.execution);
    expect(heartbeat.topics.observation).toBe(preparing.topics.observation);
    expect(heartbeat.topics.controllers).not.toBe(preparing.topics.controllers);
    expect(await output(acceptedOutput.cursor)).toEqual(acceptedOutput);
    await apply(command);
    const applied = await studio(heartbeat.cursor);
    expect(applied.topics.observation).not.toBe(heartbeat.topics.observation);
    expect((await output(acceptedOutput.cursor)).cursor).not.toBe(
      acceptedOutput.cursor,
    );
    await pool.query(
      "UPDATE v2_authoring.memberships SET authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    const revoked = await studio(applied.cursor);
    for (const topic of ["execution", "observation", "controllers"])
      expect(revoked.topics[topic]).not.toBe(applied.topics[topic]);
    expect((await renderer("GET", "events")).statusCode).toBe(401);
  });

  it("persists sync/ready liveness without changing the validated output snapshot", async () => {
    await connect();
    const stored = async () =>
      (
        await pool.query<{ document: PlayoutExecutionSession }>(
          "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2",
          [fixture.workspaceId, session.identity.sessionId],
        )
      ).rows[0]?.document;
    const before = required(await stored());
    const synced = await renderer("GET", "sync");
    expect(synced.statusCode, synced.body).toBe(200);
    const after = required(await stored());
    expect(after).toEqual(synced.json().session);
    expect(after.revision).toBe(before.revision + 1);
    expect(after.renderer?.lastSeenAtMs).toBeGreaterThanOrEqual(
      before.renderer?.lastSeenAtMs ?? 0,
    );
    expect({
      ...after,
      revision: before.revision,
      renderer: before.renderer,
    }).toEqual(before);
    const command = (await execute()).json().command as PlayoutExecutionCommand;
    const accepted = required(await stored());
    const ready = await renderer("POST", "ready", report(command));
    expect(ready.statusCode, ready.body).toBe(200);
    const permitted = required(await stored());
    expect(permitted).toEqual(ready.json().session);
    expect(permitted.revision).toBe(accepted.revision + 1);
    expect({
      ...permitted,
      revision: accepted.revision,
      renderer: accepted.renderer,
    }).toEqual(accepted);
  });

  it("still validates persisted snapshot hashes before updating renderer liveness", async () => {
    await connect();
    await pool.query(
      "UPDATE v2_authoring.playout_sessions SET document=jsonb_set(document,'{desired,hash}',to_jsonb($3::text)) WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, session.identity.sessionId, "0".repeat(64)],
    );
    const stored = async () =>
      (
        await pool.query(
          "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2",
          [fixture.workspaceId, session.identity.sessionId],
        )
      ).rows[0]?.document;
    const before = await stored();
    expect((await renderer("GET", "sync")).statusCode).toBe(503);
    expect(await stored()).toEqual(before);
  });

  it("checks expiry with database time after waiting for a credential lock", async () => {
    await connect();
    await pool.query(
      "UPDATE v2_authoring.playout_renderer_credentials SET expires_at_ms=floor(extract(epoch FROM clock_timestamp())*1000)::bigint+1000 WHERE workspace_id=$1 AND session_id=$2",
      [fixture.workspaceId, session.identity.sessionId],
    );
    const writer = await pool.connect();
    try {
      await writer.query("BEGIN");
      await writer.query(
        "SELECT token_hash FROM v2_authoring.playout_renderer_credentials WHERE workspace_id=$1 AND session_id=$2 FOR UPDATE",
        [fixture.workspaceId, session.identity.sessionId],
      );
      const waiting = renderer("GET", "sync");
      // Do not change the credential after it expires: this distinguishes a
      // clock read before the lock wait from one evaluated after the lock.
      await pool.query("SELECT pg_sleep(1.2)");
      await writer.query("COMMIT");
      expect((await waiting).statusCode).toBe(401);
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
    }
  });

  it("rejects invalid watch queries and rechecks authority before delivering a wake-up", async () => {
    await connect();
    expect((await request("GET", "/playout-events?after=bad")).statusCode).toBe(
      400,
    );
    expect((await renderer("GET", "events?waitMs=999999")).statusCode).toBe(
      400,
    );
    expect(
      (await renderer("GET", "events", undefined, "fixture-editor")).statusCode,
    ).toBe(401);
    const current = await request(
      "GET",
      "/playout-events",
      undefined,
      "viewer",
    );
    const waiting = request(
      "GET",
      `/playout-events?after=${current.json().cursor}`,
      undefined,
      "viewer",
    );
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities='{}' WHERE workspace_id=$1 AND actor_id='viewer'",
      [fixture.workspaceId],
    );
    expect((await waiting).statusCode).toBe(403);
    const output = await renderer("GET", "events");
    const waitingOutput = renderer(
      "GET",
      `events?after=${output.json().cursor}`,
    );
    await pool.query(
      "UPDATE v2_authoring.playout_renderer_credentials SET revoked=true WHERE workspace_id=$1 AND session_id=$2",
      [fixture.workspaceId, session.identity.sessionId],
    );
    expect((await waitingOutput).statusCode).toBe(401);
  });
  it("registers without claiming and serializes competing one-click claims", async () => {
    session = (
      await lease("release", firstController, {
        expectedEpoch: session.lease.epoch,
      })
    ).json().session;
    const emptyEpoch = session.lease.epoch;
    const registered = await lease("register");
    expect(registered.statusCode, registered.body).toBe(200);
    expect(registered.json().session.lease.holder).toBeNull();
    const results = await Promise.all([
      lease("claim", firstController, { expectedEpoch: emptyEpoch }),
      lease(
        "claim",
        "competitor",
        { expectedEpoch: emptyEpoch },
        "other-editor",
      ),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    session = (await request("GET", sessionPath())).json().session;
    expect(session.lease.epoch).toBe(emptyEpoch + 1);
    expect(session.observed.snapshot.layers).toHaveLength(0);
  });
  it("lets designers and operators claim without grants, while serializing competitors and preserving handoff", async () => {
    await pool.query(
      `UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'playout.rehearse'),
       job_role=CASE actor_id WHEN 'editor' THEN 'designer' ELSE 'operator' END
       WHERE workspace_id=$1 AND actor_id IN ('editor','other-editor')`,
      [fixture.workspaceId],
    );
    // Recreate via the same request used by the one-click UI, now without stored grants.
    await establish();
    await connect();
    await apply((await execute()).json().command);
    expect((await renderer("GET", "events")).statusCode).toBe(200);
    expect(
      (await request("GET", `${sessionPath()}/controllers`)).json()
        .controllers[0].qualified,
    ).toBe(true);
    session = (
      await lease("release", firstController, {
        expectedEpoch: session.lease.epoch,
      })
    ).json().session;
    const epoch = session.lease.epoch;
    const results = await Promise.all([
      lease("claim", firstController, { expectedEpoch: epoch }),
      lease("claim", "competitor", { expectedEpoch: epoch }, "other-editor"),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    session = (await request("GET", sessionPath())).json().session;
    const main = session.lease.holder;
    expect(main).not.toBeNull();
    const backupActor = main?.actorId === "editor" ? "other-editor" : "editor";
    const backupController =
      backupActor === "editor" ? firstController : "competitor";
    const joined = await lease("register", backupController, {}, backupActor);
    expect(joined.statusCode, joined.body).toBe(200);
    const transferred = await lease(
      "transfer",
      main?.controllerId,
      {
        expectedEpoch: session.lease.epoch,
        targetControllerId: backupController,
      },
      main?.actorId,
    );
    expect(transferred.statusCode, transferred.body).toBe(200);
    expect(transferred.json().session.lease.holder.actorId).toBe(backupActor);
    expect(
      (
        await lease(
          "claim",
          "viewer",
          { expectedEpoch: transferred.json().session.lease.epoch },
          "viewer",
        )
      ).statusCode,
    ).toBe(403);
  });
  it("fences old controllers and renderer credentials after leaving and reentering an automatic job", async () => {
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'playout.rehearse'),job_role='designer' WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    await establish();
    await connect();
    const job = (jobRole: string, expectedRevision: number) =>
      request("POST", "/my-job", { jobRole, expectedRevision });
    expect((await job("reporter", 0)).statusCode).toBe(200);
    expect((await execute()).statusCode).toBe(403);
    expect((await renderer("GET", "events")).statusCode).toBe(403);
    expect((await job("operator", 1)).statusCode).toBe(200);
    expect((await renderer("GET", "events")).statusCode).toBe(401);
    expect(
      (await request("GET", `${sessionPath()}/controllers`))
        .json()
        .controllers.find(
          (c: { controllerId: string }) => c.controllerId === firstController,
        ).qualified,
    ).toBe(false);
  });
  it("switches one project output in place, retains the renderer and fences old controls", async () => {
    await establish();
    await connect();
    await apply((await execute()).json().command);
    const previous = structuredClone(session);
    const body = {
      controllerId: firstController,
      epoch: session.lease.epoch,
      expectedMode: "rehearsal",
      expectedProgress: session.progress,
      expectedObservedHash: session.observed.hash,
      kind: "live",
    };
    const key = randomUUID();
    const switched = await request(
      "POST",
      `${sessionPath()}/mode`,
      body,
      "editor",
      key,
    );
    expect(switched.statusCode, switched.body).toBe(200);
    session = switched.json().session;
    expect(session.identity).toEqual({ ...previous.identity, kind: "live" });
    expect(session.observed).toEqual(previous.observed);
    expect(session.renderer).toEqual(previous.renderer);
    expect(session.lease.epoch).toBe(previous.lease.epoch + 1);
    expect((await renderer("GET", "sync")).json().session.identity.kind).toBe(
      "live",
    );
    const replay = await request(
      "POST",
      `${sessionPath()}/mode`,
      body,
      "editor",
      key,
    );
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json().session.lease.epoch).toBe(session.lease.epoch);
    const staleTake = await request("POST", `${sessionPath()}/commands`, {
      ...commandBody(),
      epoch: previous.lease.epoch,
    });
    expect(staleTake.statusCode, staleTake.body).toBe(409);
    const stale = await request("POST", `${sessionPath()}/commands`, {
      ...commandBody({ kind: "cut" }),
      epoch: previous.lease.epoch,
    });
    expect(stale.statusCode, stale.body).toBe(202);
    await apply(stale.json().command);
    expect(
      (
        await lease("renew", firstController, {
          expectedEpoch: previous.lease.epoch,
        })
      ).statusCode,
    ).toBe(409);
    const joined = await request("POST", path(), {
      profile: "hd",
      kind: "rehearsal",
      expectedRevision: 1,
    });
    expect(joined.statusCode, joined.body).toBe(201);
    expect(joined.json().session.identity.sessionId).toBe(
      session.identity.sessionId,
    );
    expect(joined.json().session.identity.kind).toBe("live");
    expect((await request("GET", path())).json().sessions).toHaveLength(1);
    const back = await request("POST", `${sessionPath()}/mode`, {
      ...body,
      expectedMode: "live",
      kind: "rehearsal",
      epoch: session.lease.epoch,
      expectedProgress: session.progress,
      expectedObservedHash: session.observed.hash,
    });
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json().session.rehearsalStartSequence).toBe(session.progress);
  });
  it("rejects mode changes from viewers, stale operators or while a command is pending", async () => {
    await establish();
    await connect();
    const body = {
      controllerId: firstController,
      epoch: session.lease.epoch,
      expectedMode: "rehearsal",
      expectedProgress: session.progress,
      expectedObservedHash: session.observed.hash,
      kind: "live",
    };
    expect(
      (await request("POST", `${sessionPath()}/mode`, body, "viewer"))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await request("POST", `${sessionPath()}/mode`, {
          ...body,
          epoch: body.epoch + 1,
        })
      ).statusCode,
    ).toBe(409);
    await execute();
    expect(
      (await request("POST", `${sessionPath()}/mode`, body)).statusCode,
    ).toBe(409);
  });
  it("persists a restart CUT, keeps observation honest, and clears on the existing renderer after reconnect", async () => {
    await establish();
    await connect();
    await apply((await execute()).json().command);
    const previous = structuredClone(session);
    const store = new PlayoutSessionStore(pool);
    expect(await store.stopOutputsAfterRestart(fixture.workspaceId)).toEqual({
      stopped: 1,
      quarantined: 0,
    });
    session = (await request("GET", sessionPath())).json().session;
    expect(session.observed).toEqual(previous.observed);
    expect(session.desired.snapshot.layers).toEqual([]);
    expect(session.lease.holder).toBeNull();
    expect(session.renderer?.restored).toBe(false);
    const pendingId = session.pendingCommandId;
    await store.stopOutputsAfterRestart(fixture.workspaceId);
    session = (await request("GET", sessionPath())).json().session;
    expect(session.pendingCommandId).toBe(pendingId);
    // CUT must survive its original deadline and the missing controller lease.
    await pool.query(
      "UPDATE v2_authoring.playout_execution_commands SET document=jsonb_set(document,'{expiresAtMs}','0') WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, pendingId],
    );
    const sync = await renderer("GET", "sync");
    expect(sync.statusCode, sync.body).toBe(200);
    const command = sync.json().directive.command;
    expect(command.action).toEqual({ kind: "cut" });
    expect(command.controllerId).toBe("api-restart");
    await apply(command);
    expect(session.observed.snapshot.layers).toEqual([]);
    expect(session.pendingCommandId).toBeNull();
    expect(session.renderer?.restored).toBe(true);
  });
  it("supersedes an uncertain TAKE at restart and delivers CUT first after renderer reboot", async () => {
    await establish();
    await connect();
    const taken = (await execute()).json().command;
    await renderer("POST", "ready", report(taken));
    await new PlayoutSessionStore(pool).stopOutputsAfterRestart(
      fixture.workspaceId,
    );
    const late = await renderer("POST", "applied", {
      kind: "command",
      ...report(taken),
    });
    expect(late.statusCode, late.body).toBe(409);
    const reboot = await renderer("POST", "reboot", { bootId: randomUUID() });
    expect(reboot.statusCode, reboot.body).toBe(200);
    rendererToken = reboot.json().rendererToken;
    session = reboot.json().session;
    if (!session.renderer) throw Error("renderer missing");
    bootId = session.renderer.bootId;
    generation = session.renderer.generation;
    const sync = await renderer("GET", "sync");
    expect(sync.json().directive.kind).toBe("command");
    expect(sync.json().directive.command.action).toEqual({ kind: "cut" });
    await apply(sync.json().directive.command);
    expect(session.observed.snapshot.layers).toEqual([]);
  });
  it("stops retired duplicate outputs while denying new control or bootstrap on them", async () => {
    await establish();
    await connect();
    await apply((await execute()).json().command);
    await pool.query(
      "UPDATE v2_authoring.playout_sessions SET retired=true WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, session.identity.sessionId],
    );
    expect((await execute({ kind: "cut" })).statusCode).toBe(404);
    expect(
      (
        await request("POST", `${sessionPath()}/renderer-bootstrap`, {
          controllerId: firstController,
          epoch: session.lease.epoch,
        })
      ).statusCode,
    ).toBe(404);
    expect((await request("GET", path())).json().sessions).toHaveLength(0);
    await new PlayoutSessionStore(pool).stopOutputsAfterRestart(
      fixture.workspaceId,
    );
    const sync = await renderer("GET", "sync");
    expect(sync.statusCode, sync.body).toBe(200);
    await apply(sync.json().directive.command);
    expect(session.observed.snapshot.layers).toEqual([]);
  });
  it.each(["schema", "hash"])(
    "quarantines a %s-invalid legacy output without rewriting history or blocking a fresh session",
    async (kind) => {
      await establish();
      await connect();
      await apply((await execute()).json().command);
      const oldId = session.identity.sessionId;
      const original = structuredClone(session);
      if (kind === "schema")
        Reflect.set(original.observed.snapshot.layers[0] ?? {}, "input", {});
      else original.observed.hash = "0".repeat(64);
      await pool.query(
        "UPDATE v2_authoring.playout_sessions SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
        [fixture.workspaceId, oldId, JSON.stringify(original)],
      );
      expect(
        await new PlayoutSessionStore(pool).stopOutputsAfterRestart(
          fixture.workspaceId,
        ),
      ).toEqual({ stopped: 0, quarantined: 1 });
      const stored = (
        await pool.query(
          "SELECT document,retired FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2",
          [fixture.workspaceId, oldId],
        )
      ).rows[0];
      expect(stored).toEqual({ document: original, retired: true });
      expect((await renderer("GET", "sync")).statusCode).toBe(401);
      expect((await renderer("GET", "events")).statusCode).toBe(401);
      expect((await request("GET", path())).json().sessions).toHaveLength(0);
      const fresh = await request("POST", path(), {
        profile: "hd",
        kind: "rehearsal",
        expectedRevision: project.revision,
      });
      expect(fresh.statusCode, fresh.body).toBe(201);
      expect(fresh.json().session.identity.sessionId).not.toBe(oldId);
      expect(fresh.json().session.observed.snapshot.layers).toEqual([]);
    },
  );
  it.each(["schema", "hash", "missing"])(
    "quarantines an output with a %s-invalid pending command and preserves its history",
    async (kind) => {
      await establish();
      await connect();
      const command = (await execute()).json().command;
      const oldId = session.identity.sessionId;
      if (kind === "missing")
        await pool.query(
          "DELETE FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1 AND id=$2",
          [fixture.workspaceId, command.id],
        );
      else {
        if (kind === "schema") command.action = { kind: "invalid" };
        else command.snapshotHash = "0".repeat(64);
        await pool.query(
          "UPDATE v2_authoring.playout_execution_commands SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
          [fixture.workspaceId, command.id, JSON.stringify(command)],
        );
      }
      const before = (
        await pool.query(
          "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2",
          [fixture.workspaceId, oldId],
        )
      ).rows[0].document;
      expect(
        await new PlayoutSessionStore(pool).stopOutputsAfterRestart(
          fixture.workspaceId,
        ),
      ).toEqual({ stopped: 0, quarantined: 1 });
      expect(
        (
          await pool.query(
            "SELECT document,retired FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2",
            [fixture.workspaceId, oldId],
          )
        ).rows[0],
      ).toEqual({ document: before, retired: true });
      const stored = await pool.query(
        "SELECT document FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1 AND id=$2",
        [fixture.workspaceId, command.id],
      );
      expect(stored.rows).toEqual(
        kind === "missing" ? [] : [{ document: command }],
      );
      expect((await renderer("GET", "sync")).statusCode).toBe(401);
      expect((await request("GET", path())).json().sessions).toHaveLength(0);
      const fresh = await request("POST", path(), {
        profile: "hd",
        kind: "rehearsal",
        expectedRevision: project.revision,
      });
      expect(fresh.statusCode, fresh.body).toBe(201);
      expect(fresh.json().session.identity.sessionId).not.toBe(oldId);
      expect(fresh.json().session.observed.snapshot.layers).toEqual([]);
    },
  );
  it("rolls startup recovery back on command-read database failures without quarantining the output", async () => {
    await establish();
    await connect();
    await execute();
    const before = await executionRecords();
    const brokenPool = new Proxy(pool, {
      get(target, key) {
        if (key !== "connect") return Reflect.get(target, key);
        return async () => {
          const client = await pool.connect();
          return new Proxy(client, {
            get(target, key) {
              const value = Reflect.get(target, key);
              if (key === "query")
                return (...args: unknown[]) => {
                  if (
                    String(args[0]).startsWith(
                      "SELECT document FROM v2_authoring.playout_execution_commands",
                    )
                  )
                    throw new Error("fixture_database_unavailable");
                  return Reflect.apply(value, target, args);
                };
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
        };
      },
    });
    await expect(
      new PlayoutSessionStore(brokenPool).stopOutputsAfterRestart(
        fixture.workspaceId,
      ),
    ).rejects.toThrow("fixture_database_unavailable");
    expect(await executionRecords()).toEqual(before);
  });
  it("moves the same account to another window and permits one-click claim after release", async () => {
    await establish();
    const oldEpoch = session.lease.epoch;
    const moved = await lease("claim", "new-window", {
      expectedEpoch: oldEpoch,
    });
    expect(moved.statusCode, moved.body).toBe(200);
    session = moved.json().session;
    expect(session.lease.holder?.controllerId).toBe("new-window");
    expect(
      (await lease("renew", firstController, { expectedEpoch: oldEpoch }))
        .statusCode,
    ).toBe(409);
    const released = await lease("release", "new-window", {
      expectedEpoch: session.lease.epoch,
    });
    session = released.json().session;
    const claimed = await lease(
      "claim",
      "next-user",
      { expectedEpoch: session.lease.epoch },
      "other-editor",
    );
    expect(claimed.statusCode, claimed.body).toBe(200);
    expect(claimed.json().session.lease.holder.actorId).toBe("other-editor");
    expect(
      (
        await lease(
          "claim",
          "viewer",
          { expectedEpoch: claimed.json().session.lease.epoch },
          "viewer",
        )
      ).statusCode,
    ).toBe(403);
  });

  for (const mode of ["unchanged", "replaced", "project-edited"] as const) {
    const replace = mode === "replaced";
    it(`issues inline permission only for the exact accepted frame (${mode})`, async () => {
      await connect();
      const action = await positionAction();
      const body = {
        controllerId: firstController,
        epoch: session.lease.epoch,
        selection: 1,
        expectedProgress: session.progress,
        expectedObservedHash: session.observed.hash,
        preparationId: action.preparationId,
        digest: action.digest,
      };
      expect(
        (await request("POST", `${sessionPath()}/stage`, body)).statusCode,
      ).toBe(200);
      const stage = (await renderer("GET", "sync")).json().stage;
      const receipt = {
        bootId,
        generation,
        preparationId: action.preparationId,
        digest: action.digest,
        snapshotHash: stage.snapshotHash,
      };
      expect(
        (
          await renderer("POST", "stage-ready", {
            ...receipt,
            generation: generation + 1,
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await renderer("POST", "stage-ready", {
            ...receipt,
            snapshotHash: "0".repeat(64),
          })
        ).statusCode,
      ).toBe(409);
      expect((await renderer("POST", "stage-ready", receipt)).statusCode).toBe(
        200,
      );
      expect((await renderer("POST", "stage-ready", receipt)).statusCode).toBe(
        200,
      );
      const prepared = (await renderer("GET", "sync")).json();
      expect(prepared.directive.kind).toBe("idle");
      expect(prepared.session.progress).toBe(0);
      expect(prepared.stage.readyAtMs).toBeGreaterThan(0);
      if (replace)
        expect(
          (
            await request("POST", `${sessionPath()}/stage`, {
              ...body,
              selection: 2,
            })
          ).statusCode,
        ).toBe(200);
      const accepted = await execute(action);
      expect(accepted.statusCode, accepted.body).toBe(202);
      if (mode === "project-edited")
        await pool.query(
          "UPDATE v2_authoring.playout_preparations SET revision=2,document=jsonb_set(document,'{revision}','2') WHERE workspace_id=$1 AND id=$2",
          [fixture.workspaceId, project.id],
        );
      const sync = (await renderer("GET", "sync")).json();
      const command = sync.directive.command as PlayoutExecutionCommand;
      if (replace) {
        expect(sync.directive.permit).toBeUndefined();
        expect(command.readyAtMs).toBeNull();
        expect(
          (await renderer("POST", "stage-ready", receipt)).statusCode,
        ).toBe(409);
        await apply(command);
      } else {
        expect(sync.directive.permit.validUntilMs).toBeGreaterThan(
          sync.directive.permit.serverNowMs,
        );
        expect(command.rendererBootId).toBe(bootId);
        expect(command.rendererGeneration).toBe(generation);
        const referenced = await renderer(
          "GET",
          `sync?wire=prepared-v1&known=${[...new Set([sync.session.desired.hash, sync.session.observed.hash])].join(",")}`,
        );
        expect(referenced.statusCode, referenced.body).toBe(200);
        expect(referenced.json().format).toBe("prepared-v1");
        const decoded = decodePreparedRendererSync(referenced.json(), [
          sync.session.desired,
          sync.session.observed,
        ]);
        expect(decoded.directive.kind).toBe("command");
        if (decoded.directive.kind === "command")
          expect(decoded.directive.command.id).toBe(command.id);
        const repeat = (await renderer("GET", "sync")).json();
        expect(repeat.directive.command.readyAtMs).toBe(command.readyAtMs);
        // No POST /ready: the sync transaction issued the same fenced permit.
        const applied = await renderer("POST", "applied", {
          kind: "command",
          ...report(command),
        });
        expect(applied.statusCode, applied.body).toBe(200);
        expect(applied.json().session.progress).toBe(command.sequence);
      }
    });
  }
  it("rechecks the requested digest and changed preparation content after speculative validation", async () => {
    await connect();
    const action = await positionAction();
    const staged = await request("POST", `${sessionPath()}/stage`, {
      controllerId: firstController,
      epoch: session.lease.epoch,
      selection: 1,
      expectedProgress: session.progress,
      expectedObservedHash: session.observed.hash,
      preparationId: action.preparationId,
      digest: action.digest,
    });
    expect(staged.statusCode, staged.body).toBe(200);
    expect(
      (await execute({ ...action, digest: "0".repeat(64) })).statusCode,
    ).toBe(409);
    await pool.query(
      "UPDATE v2_authoring.playout_output_preparations SET document=jsonb_set(document,'{digest}',to_jsonb($3::text)) WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, action.preparationId, "0".repeat(64)],
    );
    const corrupted = await execute(action);
    expect(corrupted.statusCode, corrupted.body).toBe(503);
    expect(
      (await request("GET", sessionPath())).json().session.pendingCommandId,
    ).toBeNull();
  });
  for (const kind of ["out", "update", "different-action"] as const) {
    it(`warms ${kind} without advancing output and binds inline permission to the exact action`, async () => {
      await connect();
      const first = await execute();
      expect(first.statusCode, first.body).toBe(202);
      await apply(first.json().command);
      const targetBlockId = required(preparation.candidate.targetBlockId);
      const action =
        kind === "out"
          ? { kind: "out", blockId: targetBlockId }
          : {
              kind: "update",
              targetBlockId,
              preparationId: preparation.id,
              digest: preparation.digest,
            };
      const before = structuredClone(session.observed);
      const staged = await request("POST", `${sessionPath()}/stage`, {
        controllerId: firstController,
        epoch: session.lease.epoch,
        selection: 1,
        expectedProgress: session.progress,
        expectedObservedHash: session.observed.hash,
        preparationId: preparation.id,
        digest: preparation.digest,
        action:
          kind === "different-action"
            ? { ...action, applyHtmlStep: true }
            : action,
      });
      expect(staged.statusCode, staged.body).toBe(200);
      const sync = (await renderer("GET", "sync")).json();
      expect(sync.directive.kind).toBe("idle");
      expect(sync.session.observed).toEqual(before);
      expect(sync.stage.action.kind).toBe(action.kind);
      if (kind === "different-action")
        expect(
          (
            await renderer("POST", "stage-ready", {
              bootId,
              generation,
              preparationId: preparation.id,
              digest: preparation.digest,
              snapshotHash: sync.stage.snapshotHash,
              action,
            })
          ).statusCode,
        ).toBe(409);
      expect(
        (
          await renderer("POST", "stage-ready", {
            bootId,
            generation,
            preparationId: preparation.id,
            digest: preparation.digest,
            snapshotHash: sync.stage.snapshotHash,
            action: sync.stage.action,
          })
        ).statusCode,
      ).toBe(200);
      const accepted = await execute(action);
      expect(accepted.statusCode, accepted.body).toBe(202);
      const delivered = (await renderer("GET", "sync")).json();
      if (kind === "different-action") {
        expect(delivered.directive.permit).toBeUndefined();
        await apply(delivered.directive.command);
      } else {
        expect(delivered.directive.permit.validUntilMs).toBeGreaterThan(
          delivered.directive.permit.serverNowMs,
        );
        expect(
          (
            await renderer("POST", "applied", {
              kind: "command",
              ...report(delivered.directive.command),
            })
          ).statusCode,
        ).toBe(200);
      }
    });
  }
  it("fences speculative stage assets on project change, handoff and renderer restart", async () => {
    await connect();
    const action = await positionAction();
    const body = {
      controllerId: firstController,
      epoch: session.lease.epoch,
      selection: 1,
      expectedProgress: session.progress,
      expectedObservedHash: session.observed.hash,
      preparationId: action.preparationId,
      digest: action.digest,
    };
    expect(
      (await request("POST", `${sessionPath()}/stage`, body)).statusCode,
    ).toBe(200);
    const asset = required(preparation.assets[0]);
    const assetUrl = `assets/${asset.id}/${asset.revision}`;
    expect((await renderer("GET", assetUrl)).statusCode).toBe(200);
    await pool.query(
      "UPDATE v2_authoring.playout_preparations SET revision=2,document=jsonb_set(document,'{revision}','2') WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, project.id],
    );
    expect((await renderer("GET", "sync")).json().stage).toBeNull();
    expect((await renderer("GET", assetUrl)).statusCode).toBe(404);
    // Restore only this isolated fixture to test independent fencing causes.
    await pool.query(
      "UPDATE v2_authoring.playout_preparations SET revision=1,document=jsonb_set(document,'{revision}','1') WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, project.id],
    );
    const restarted = await renderer("POST", "reboot", {
      bootId: "warm-restart",
    });
    expect(restarted.statusCode, restarted.body).toBe(200);
    rendererToken = restarted.json().rendererToken;
    bootId = "warm-restart";
    generation = restarted.json().session.renderer.generation;
    await renderer("POST", "applied", {
      kind: "restore",
      bootId,
      generation,
      sequence: session.progress,
      snapshotHash: session.observed.hash,
    });
    expect((await renderer("GET", "sync")).json().stage).toBeNull();
    expect((await renderer("GET", assetUrl)).statusCode).toBe(404);
    expect(
      (
        await request("POST", `${sessionPath()}/stage`, {
          ...body,
          selection: 2,
        })
      ).statusCode,
    ).toBe(200);
    expect((await renderer("GET", "sync")).json().stage).not.toBeNull();
    await lease("join", "backup", {}, "other-editor");
    await lease("transfer", firstController, {
      expectedEpoch: session.lease.epoch,
      targetControllerId: "backup",
    });
    expect((await renderer("GET", "sync")).json().stage).toBeNull();
    expect((await renderer("GET", assetUrl)).statusCode).toBe(404);
  });
  it("applies a frozen playhead composition, repeats without restarting, and retires all through position OUT", async () => {
    await connect();
    const original = structuredClone(preparation);
    const position = positionAction;
    const action = await position();
    const stageBody = {
      controllerId: firstController,
      epoch: session.lease.epoch,
      selection: 2,
      expectedProgress: session.progress,
      expectedObservedHash: session.observed.hash,
      preparationId: action.preparationId,
      digest: action.digest,
    };
    const staged = await request("POST", `${sessionPath()}/stage`, stageBody);
    expect(staged.statusCode, staged.body).toBe(200);
    expect(staged.json()).toEqual({ staged: true });
    const warmSync = (await renderer("GET", "sync")).json();
    expect(warmSync.directive.kind).toBe("idle");
    expect(warmSync.session.pendingCommandId).toBeNull();
    expect(warmSync.session.observed.hash).toBe(session.observed.hash);
    expect(warmSync.stage.preparationId).toBe(action.preparationId);
    const warmHash = warmSync.stage.snapshotHash;
    const asset = required(original.assets[0]);
    expect(
      (await renderer("GET", `assets/${asset.id}/${asset.revision}`))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await request("POST", `${sessionPath()}/stage`, {
          ...stageBody,
          selection: 1,
        })
      ).json(),
    ).toEqual({ staged: false });
    expect(
      (
        await request("POST", `${sessionPath()}/stage`, {
          ...stageBody,
          selection: 3,
          epoch: session.lease.epoch + 1,
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await request(
          "POST",
          `${sessionPath()}/stage`,
          { ...stageBody, selection: 3 },
          "other-editor",
        )
      ).statusCode,
    ).toBe(403);

    const key = randomUUID();
    const body = commandBody(action);
    const accepted = await request(
      "POST",
      `${sessionPath()}/commands`,
      body,
      "editor",
      key,
    );
    expect(accepted.statusCode, accepted.body).toBe(202);
    expect(accepted.json().command.snapshotHash).toBe(warmHash);
    expect((await renderer("GET", "sync")).json().stage).toBeNull();
    const command = accepted.json().command as PlayoutExecutionCommand;
    expect(command.snapshot.layers).toHaveLength(
      original.candidate.layers.length,
    );
    expect(
      (
        await request("POST", `${sessionPath()}/commands`, body, "editor", key)
      ).json().command.id,
    ).toBe(command.id);
    await apply(command);
    const repeated = await execute(await position());
    expect(repeated.statusCode, repeated.body).toBe(202);
    expect(repeated.json().command.snapshot).toEqual(session.observed.snapshot);
    await apply(repeated.json().command);
    const blank = await execute(await position(true));
    expect(blank.statusCode, blank.body).toBe(202);
    expect(blank.json().command.action.kind).toBe("position");
    expect(blank.json().command.snapshot.layers).toEqual([]);
    await apply(blank.json().command);
    expect(session.observed.snapshot.layers).toEqual([]);
    expect(
      (await execute({ ...action, digest: "0".repeat(64) })).statusCode,
    ).toBe(409);
    expect(
      (
        await request(
          "POST",
          `${sessionPath()}/commands`,
          commandBody(action),
          "viewer",
        )
      ).statusCode,
    ).toBe(403);
    await pool.query(
      "UPDATE v2_authoring.playout_preparations SET revision=2, document=jsonb_set(document,'{revision}','2') WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, project.id],
    );
    expect((await execute(action)).statusCode).toBe(409);
  });
  it("shares the main cursor with revision/epoch fencing and no output or progress mutation", async () => {
    const body = {
      controllerId: firstController,
      epoch: session.lease.epoch,
      expectedCursorRevision: 0,
      expectedRevision: project.revision,
      sequenceId: required(project.sequences[0]).id,
      gu: 5,
    };
    const before = structuredClone(session),
      key = randomUUID();
    const shared = await request(
      "POST",
      `${sessionPath()}/cursor`,
      body,
      "editor",
      key,
    );
    expect(shared.statusCode, shared.body).toBe(200);
    expect(shared.json().session.sharedCursor).toMatchObject({
      revision: 1,
      gu: 5,
      sequenceId: body.sequenceId,
      epoch: body.epoch,
    });
    expect(shared.json().session.desired).toEqual(before.desired);
    expect(shared.json().session.observed).toEqual(before.observed);
    expect(shared.json().session.progress).toBe(before.progress);
    expect(shared.json().session.sequence).toBe(before.sequence);
    expect(
      (
        await request("POST", `${sessionPath()}/cursor`, body, "editor", key)
      ).json().session.sharedCursor,
    ).toEqual(shared.json().session.sharedCursor);
    expect(
      (await request("POST", `${sessionPath()}/cursor`, body)).statusCode,
    ).toBe(409);
    expect(
      (
        await request("POST", `${sessionPath()}/cursor`, {
          ...body,
          expectedCursorRevision: 1,
          epoch: body.epoch + 1,
        })
      ).statusCode,
    ).toBe(409);
    const other = await lease("join", "backup", {}, "other-editor");
    expect(other.statusCode).toBe(200);
    expect(
      (
        await request(
          "POST",
          `${sessionPath()}/cursor`,
          { ...body, expectedCursorRevision: 1, controllerId: "backup" },
          "other-editor",
        )
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await request("POST", `${sessionPath()}/cursor`, {
          ...body,
          expectedCursorRevision: 1,
          expectedRevision: 999,
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (await request("GET", sessionPath())).json().session.sharedCursor
        .revision,
    ).toBe(1);
  });
  it("UPDATE is guarded/idempotent and preserves the confirmed parent until actual receipt", async () => {
    await connect();
    const initial = await execute();
    expect(initial.statusCode, initial.body).toBe(202);
    await apply(initial.json().command);
    const old = structuredClone(session);
    const targetId = preparation.candidate.targetBlockId;
    const target = required(
      required(project.sequences[0]).blocks.find((b) => b.id === targetId),
    );
    const usage = nativePlayoutUsage(target.usage);
    usage.data.values["title-field"] = "현재 출력 갱신";
    usage.data.revision++;
    target.revision++;
    project.revision++;
    required(project.sequences[0]).revision++;
    const changed = structuredClone(preparation);
    changed.id = randomUUID();
    changed.candidate.project.revision = project.revision;
    changed.candidate.sequence.revision = required(
      project.sequences[0],
    ).revision;
    const targetLayer = required(
      changed.candidate.layers.find((l) => l.block.id === targetId),
    );
    targetLayer.block = playoutOutputBlock(target);
    nativePlayoutInput(targetLayer.input).data = structuredClone(usage.data);
    changed.digest = sha256(
      Buffer.from(playoutOutputPreparationPayload(changed)),
    );
    await pool.query(
      "UPDATE v2_authoring.playout_preparations SET revision=$3,document=$4::jsonb WHERE workspace_id=$1 AND id=$2",
      [
        fixture.workspaceId,
        project.id,
        project.revision,
        JSON.stringify(project),
      ],
    );
    await pool.query(
      "INSERT INTO v2_authoring.playout_output_preparations(workspace_id,project_id,id,document,created_at) VALUES($1,$2,$3,$4::jsonb,$5)",
      [
        fixture.workspaceId,
        project.id,
        changed.id,
        JSON.stringify(changed),
        changed.createdAt,
      ],
    );
    const body = commandBody({
      kind: "update",
      preparationId: changed.id,
      targetBlockId: targetId,
      digest: changed.digest,
    });
    expect(
      (await request("POST", `${sessionPath()}/commands`, body, "viewer"))
        .statusCode,
    ).toBe(403);
    const key = randomUUID();
    const accepted = await request(
      "POST",
      `${sessionPath()}/commands`,
      body,
      "editor",
      key,
    );
    expect(accepted.statusCode, accepted.body).toBe(202);
    const command: PlayoutExecutionCommand = accepted.json().command;
    expect(command.action.kind).toBe("update");
    expect(accepted.json().session.observed).toEqual(old.observed);
    expect(command.snapshot.layers.find((l) => l.blockId !== targetId)).toEqual(
      old.observed.snapshot.layers.find((l) => l.blockId !== targetId),
    );
    expect(command.snapshot.paintOrder).toEqual(
      old.observed.snapshot.paintOrder,
    );
    await apply(command);
    expect(session.progress).toBe(old.progress + 1);
    expect(
      nativePlayoutInput(
        session.observed.snapshot.layers.find((l) => l.blockId === targetId)
          ?.input,
      ).data.values["title-field"],
    ).toBe("현재 출력 갱신");
    const replay = await request(
      "POST",
      `${sessionPath()}/commands`,
      body,
      "editor",
      key,
    );
    expect(replay.statusCode, replay.body).toBe(202);
    expect(replay.json().command.id).toBe(command.id);
    expect(
      (await request("POST", `${sessionPath()}/commands`, body)).statusCode,
    ).toBe(409);
    const history = await getHistory();
    expect(history.statusCode, history.body).toBe(200);
    expect(
      playoutExecutionHistoryPageSchema.parse(history.json()).commands[0]
        ?.action.kind,
    ).toBe("update");
  });

  it("authorizes qualified users without playout.edit and keeps one project session across concurrent starts", async () => {
    const responses = await Promise.all([
      request("POST", path(), { profile: "hd", expectedRevision: 1 }),
      request(
        "POST",
        path(),
        { profile: "hd", expectedRevision: 1 },
        "other-editor",
      ),
    ]);
    expect(responses.map((value) => value.statusCode)).toEqual([201, 201]);
    expect(
      responses.map((value) => value.json().session.identity.sessionId),
    ).toEqual([session.identity.sessionId, session.identity.sessionId]);
    expect(
      (await request("POST", path(), { profile: "uhd", expectedRevision: 1 }))
        .statusCode,
    ).toBe(409);
    expect(
      (
        await request(
          "POST",
          path(),
          { profile: "hd", expectedRevision: 1 },
          "viewer",
        )
      ).statusCode,
    ).toBe(403);
    const list = await request("GET", path(), undefined, "viewer");
    expect(list.json().sessions).toHaveLength(1);
    expect(canonicalJson(list.json())).not.toContain("rendererToken");
  });
  it("keeps duplicate tabs and other qualified users as backup and fences the old main after explicit transfer", async () => {
    const sameActor = await lease("join", "second-tab");
    const other = await lease("join", "backup", {}, "other-editor");
    expect(sameActor.json().session.lease.holder.controllerId).toBe(
      firstController,
    );
    expect(other.json().session.lease.holder.controllerId).toBe(
      firstController,
    );
    const controllers = await request("GET", `${sessionPath()}/controllers`);
    expect(controllers.json().controllers).toHaveLength(3);
    const transfer = await lease("transfer", firstController, {
      expectedEpoch: session.lease.epoch,
      targetControllerId: "backup",
    });
    expect(transfer.statusCode, transfer.body).toBe(200);
    expect(transfer.json().session.lease.epoch).toBe(2);
    expect(
      (await lease("renew", firstController, { expectedEpoch: 1 })).statusCode,
    ).toBe(409);
    expect((await execute({ kind: "cut" })).statusCode).toBe(409);
  });
  it("allows only the current main to issue a one-use bootstrap and rejects JWT renderer reports", async () => {
    await lease("join", "backup", {}, "other-editor");
    const rejected = await request(
      "POST",
      `${sessionPath()}/renderer-bootstrap`,
      { controllerId: "backup", epoch: 1 },
      "other-editor",
    );
    expect(rejected.statusCode).toBe(409);
    const consumed = await connect();
    expect(
      (
        await renderer(
          "POST",
          "redeem",
          { bootstrapToken: consumed, bootId: "replay" },
          "",
        )
      ).statusCode,
    ).toBe(401);
    expect(
      (await renderer("GET", "sync", undefined, "fixture-editor")).statusCode,
    ).toBe(401);
    expect(
      (
        await renderer(
          "POST",
          "applied",
          {
            kind: "restore",
            bootId,
            generation,
            sequence: 0,
            snapshotHash: session.observed.hash,
          },
          "fixture-editor",
        )
      ).statusCode,
    ).toBe(401);
  });
  it("keeps accepted TAKE separate from applied state, survives an ACK retry and returns current ledger state on idempotent retry", async () => {
    await connect();
    const body = commandBody();
    const key = randomUUID();
    const accepted = await request(
      "POST",
      `${sessionPath()}/commands`,
      body,
      "editor",
      key,
    );
    expect(accepted.statusCode, accepted.body).toBe(202);
    const command: PlayoutExecutionCommand = accepted.json().command;
    expect(command.status).toBe("accepted");
    expect(accepted.json().session.observed.snapshot.layers).toHaveLength(0);
    expect(accepted.json().session.desired.snapshot.layers).toHaveLength(2);
    expect(project.sequences[0]?.blocks[0]?.sourceCheckpoint).toBeDefined();
    expect(
      accepted
        .json()
        .session.desired.snapshot.layers.every(
          (layer: { block: object }) => !("sourceCheckpoint" in layer.block),
        ),
    ).toBe(true);
    const sync = await renderer("GET", "sync");
    expect(sync.json().directive.command.id).toBe(command.id);
    await apply(command);
    const duplicateAck = await renderer("POST", "applied", {
      kind: "command",
      ...report(command),
    });
    expect(duplicateAck.statusCode).toBe(200);
    expect(duplicateAck.json().session.progress).toBe(command.sequence);
    const retried = await request(
      "POST",
      `${sessionPath()}/commands`,
      body,
      "editor",
      key,
    );
    expect(retried.json().command.status).toBe("applied");
    const count = await pool.query(
      "SELECT count(*)::int AS count FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
      [fixture.workspaceId],
    );
    expect(count.rows[0]?.count).toBe(1);
    const conflict = await request(
      "POST",
      `${sessionPath()}/commands`,
      { ...body, command: { kind: "cut" } },
      "editor",
      key,
    );
    expect(conflict.statusCode).toBe(409);
  });
  for (const failCommit of [false, true]) {
    it(`publishes an accepted receipt only after a successful commit (failure=${failCommit})`, async () => {
      await connect();
      let reached!: () => void;
      let release!: () => void;
      const atCommit = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const gatedPool = new Proxy(pool, {
        get(target, property) {
          if (property === "connect")
            return async () => {
              const connection = await target.connect();
              return new Proxy(connection, {
                get(client, name) {
                  if (name === "query")
                    return async (...args: unknown[]) => {
                      if (args[0] === "COMMIT") {
                        reached();
                        await gate;
                        if (failCommit)
                          throw new Error("fixture commit failed");
                      }
                      return Reflect.apply(client.query, client, args);
                    };
                  const value = Reflect.get(client, name, client);
                  return typeof value === "function"
                    ? value.bind(client)
                    : value;
                },
              });
            };
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const key = randomUUID();
      const body = commandBody();
      let settled = false;
      const pending = new PlayoutSessionStore(gatedPool, files)
        .execute(
          { workspaceId: fixture.workspaceId, actorId: "editor" },
          project.id,
          session.identity.sessionId,
          key,
          body,
        )
        .then(
          (value) => {
            settled = true;
            return { value };
          },
          (error: unknown) => {
            settled = true;
            return { error };
          },
        );
      try {
        await atCommit;
        expect(settled).toBe(false);
        // A separate DB connection cannot see the accepted command yet.
        const stored = await pool.query(
          "SELECT id FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
          [fixture.workspaceId],
        );
        expect(stored.rowCount).toBe(0);
      } finally {
        release();
      }
      const result = await pending;
      if (failCommit) {
        expect(result).toMatchObject({
          error: { message: "fixture commit failed" },
        });
        expect(
          (await request("GET", sessionPath())).json().session.pendingCommandId,
        ).toBeNull();
      } else {
        expect(result).toMatchObject({
          value: { command: { status: "accepted" } },
        });
      }
      // Both a committed retry and a retry after rollback produce one command.
      const retry = await request(
        "POST",
        `${sessionPath()}/commands`,
        body,
        "editor",
        key,
      );
      expect(retry.statusCode, retry.body).toBe(202);
      if ("value" in result)
        expect(retry.json().command.id).toBe(result.value.command.id);
      const stored = await pool.query(
        "SELECT id FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
        [fixture.workspaceId],
      );
      expect(stored.rowCount).toBe(1);
    });
  }
  it("rejects a wrong boot/hash or applied report that never received ready authorization", async () => {
    await connect();
    const accepted = await execute();
    const command: PlayoutExecutionCommand = accepted.json().command;
    expect(
      (
        await renderer("POST", "applied", {
          kind: "command",
          ...report(command),
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (await renderer("POST", "ready", { ...report(command), bootId: "old" }))
        .statusCode,
    ).toBe(409);
    expect(
      (
        await renderer("POST", "ready", {
          ...report(command),
          snapshotHash: "0".repeat(64),
        })
      ).statusCode,
    ).toBe(409);
    expect((await getCommand(command)).json().command.status).toBe("accepted");
  });
  it("blocks stale progress, changed project preparations and expired requests before creating a command", async () => {
    await connect();
    expect(
      (
        await request("POST", `${sessionPath()}/commands`, {
          ...commandBody(),
          expectedProgress: 1,
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await request("POST", `${sessionPath()}/commands`, {
          ...commandBody(),
          expiresAtMs: Date.now() - 1,
        })
      ).statusCode,
    ).toBe(409);
    const changed = { ...project, revision: 2 };
    await pool.query(
      "UPDATE v2_authoring.playout_preparations SET revision=2,document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, project.id, JSON.stringify(changed)],
    );
    expect((await execute()).statusCode).toBe(409);
    for (const command of [
      { kind: "out", blockId: "missing" },
      { kind: "next", blockId: "missing", expectedStep: "missing" },
    ]) {
      const response = await request("POST", `${sessionPath()}/commands`, {
        ...commandBody(),
        expectedProjectRevision: 1,
        command,
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe("revision_conflict");
    }
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
          [fixture.workspaceId],
        )
      ).rows[0]?.count,
    ).toBe(0);
  });
  it("CUT supersedes a pending TAKE and old readiness cannot restore its pixels", async () => {
    await connect();
    const take = (await execute()).json().command as PlayoutExecutionCommand;
    expect((await execute()).statusCode).toBe(409);
    const cutResponse = await execute({ kind: "cut" });
    expect(cutResponse.statusCode, cutResponse.body).toBe(202);
    const cut: PlayoutExecutionCommand = cutResponse.json().command;
    expect((await getCommand(take)).json().command.status).toBe("unconfirmed");
    expect((await renderer("POST", "ready", report(take))).statusCode).toBe(
      409,
    );
    expect((await renderer("GET", "sync")).json().directive.command.id).toBe(
      cut.id,
    );
    await apply(cut);
    expect(session.observed.snapshot.layers).toHaveLength(0);
    expect(session.progress).toBe(cut.sequence);
  });
  it("accepts a priority CUT from the current main even with stale progress/hash and fences the superseded TAKE receipt", async () => {
    await connect();
    const staleCutView = commandBody({ kind: "cut" });
    const first = (await execute()).json().command as PlayoutExecutionCommand;
    await apply(first);
    expect(session.progress).not.toBe(staleCutView.expectedProgress);
    expect(session.observed.hash).not.toBe(staleCutView.expectedObservedHash);
    const pending = (await execute()).json().command as PlayoutExecutionCommand;
    expect((await renderer("POST", "ready", report(pending))).statusCode).toBe(
      200,
    );
    expect(
      (
        await request("POST", `${sessionPath()}/commands`, {
          ...staleCutView,
          epoch: session.lease.epoch + 1,
          expiresAtMs: Date.now() + 20_000,
        })
      ).statusCode,
    ).toBe(409);
    const stopped = await request("POST", `${sessionPath()}/commands`, {
      ...staleCutView,
      expiresAtMs: Date.now() + 20_000,
    });
    expect(stopped.statusCode, stopped.body).toBe(202);
    const cut = stopped.json().command as PlayoutExecutionCommand;
    expect(cut.action.kind).toBe("cut");
    expect(cut.snapshot.layers).toHaveLength(0);
    expect(
      (
        await renderer("POST", "applied", {
          kind: "command",
          ...report(pending),
        })
      ).statusCode,
    ).toBe(409);
    expect((await getCommand(pending)).json().command.status).toBe(
      "unconfirmed",
    );
    await apply(cut);
    expect(session.observed.snapshot.layers).toHaveLength(0);
  });
  it("reconciles a same-boot committed frame after ready expiry without replaying or restoring an old snapshot", async () => {
    await connect();
    const accepted = (await execute()).json()
      .command as PlayoutExecutionCommand;
    const ready = await renderer("POST", "ready", report(accepted));
    expect(ready.statusCode).toBe(200);
    const command = ready.json().command as PlayoutExecutionCommand;
    // Fixture-only elapsed deadline. The ready receipt remains the exact record
    // for a frame that may already have committed while its ACK was lost.
    command.expiresAtMs = Date.now() - 1;
    await pool.query(
      "UPDATE v2_authoring.playout_execution_commands SET document=$4::jsonb WHERE workspace_id=$1 AND session_id=$2 AND id=$3",
      [
        fixture.workspaceId,
        session.identity.sessionId,
        command.id,
        JSON.stringify(command),
      ],
    );
    const sync = await renderer("GET", "sync");
    expect(sync.json().directive.kind).toBe("command");
    expect(sync.json().directive.command.status).toBe("unconfirmed");
    expect(sync.json().session.pendingCommandId).toBe(command.id);
    expect((await renderer("POST", "ready", report(command))).statusCode).toBe(
      409,
    );
    const recovered = await renderer("POST", "applied", {
      kind: "command",
      ...report(command),
    });
    expect(recovered.statusCode, recovered.body).toBe(200);
    expect(recovered.json().session.observed.hash).toBe(command.snapshotHash);
    expect(recovered.json().session.progress).toBe(command.sequence);
    expect((await getCommand(command)).json().command.status).toBe("applied");
  });
  it("resolves an unconfirmed same-boot candidate as not applied when the actual old frame is still present", async () => {
    await connect();
    const command = (await execute()).json().command as PlayoutExecutionCommand;
    expect((await renderer("POST", "ready", report(command))).statusCode).toBe(
      200,
    );
    await lease("join", "backup", {}, "other-editor");
    const transferred = await lease("transfer", firstController, {
      expectedEpoch: session.lease.epoch,
      targetControllerId: "backup",
    });
    expect(transferred.statusCode).toBe(200);
    const sync = await renderer("GET", "sync");
    expect(sync.json().directive.command.status).toBe("unconfirmed");
    const stillOld = await renderer("POST", "applied", {
      kind: "restore",
      bootId,
      generation,
      sequence: session.progress,
      snapshotHash: session.observed.hash,
    });
    expect(stillOld.statusCode, stillOld.body).toBe(200);
    expect(stillOld.json().session.pendingCommandId).toBeNull();
    expect(stillOld.json().session.progress).toBe(0);
    expect((await getCommand(command)).json().command.reason).toBe(
      "not_applied",
    );
  });
  // The sweep scans the whole fixture database, so these assert only their own session.
  const backdate = async (
    command: PlayoutExecutionCommand,
    expiresAtMs = Date.now() - 1,
  ) =>
    pool.query(
      "UPDATE v2_authoring.playout_execution_commands SET document=$4::jsonb WHERE workspace_id=$1 AND session_id=$2 AND id=$3",
      [
        fixture.workspaceId,
        session.identity.sessionId,
        command.id,
        JSON.stringify({ ...command, expiresAtMs }),
      ],
    );
  const currentSession = async () =>
    (await request("GET", sessionPath())).json()
      .session as PlayoutExecutionSession;
  it("expires a lapsed TAKE without any renderer sync and restores only confirmed state", async () => {
    await connect();
    const sweep = new PlayoutSessionStore(pool);
    const command = (await execute()).json().command as PlayoutExecutionCommand;
    await sweep.expireLapsedCommands();
    expect((await currentSession()).pendingCommandId).toBe(command.id);
    // Fixture-only elapsed deadline: the output window never syncs again.
    await backdate(command);
    await sweep.expireLapsedCommands();
    const lapsed = (await getCommand(command)).json()
      .command as PlayoutExecutionCommand;
    expect(lapsed).toMatchObject({
      status: "unconfirmed",
      reason: "expired_or_fenced",
      readyAtMs: null,
    });
    const after = await currentSession();
    expect(after.pendingCommandId).toBeNull();
    expect(after.reconciliationRequired).toBe(true);
    expect(after.progress).toBe(0);
    await sweep.expireLapsedCommands();
    expect((await getCommand(command)).json().command).toEqual(lapsed);
    expect((await renderer("POST", "ready", report(command))).statusCode).toBe(
      409,
    );
    const sync = await renderer("GET", "sync");
    expect(sync.json().directive.kind).toBe("restore");
    const restored = await renderer("POST", "applied", {
      kind: "restore",
      bootId,
      generation,
      sequence: after.progress,
      snapshotHash: after.observed.hash,
    });
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restored.json().session.reconciliationRequired).toBe(false);
  });
  it("expires a pending TAKE once the main's lease lapses", async () => {
    await connect();
    const take = (await execute()).json().command as PlayoutExecutionCommand;
    const stored = await currentSession();
    await pool.query(
      "UPDATE v2_authoring.playout_sessions SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
      [
        fixture.workspaceId,
        stored.identity.sessionId,
        JSON.stringify({
          ...stored,
          lease: { ...stored.lease, expiresAtMs: Date.now() - 1 },
        }),
      ],
    );
    await new PlayoutSessionStore(pool).expireLapsedCommands();
    expect((await getCommand(take)).json().command.status).toBe("unconfirmed");
    expect((await currentSession()).pendingCommandId).toBeNull();
  });
  it("keeps a lapsed CUT pending so the next renderer still stops the output", async () => {
    await connect();
    await execute();
    const cut = (await execute({ kind: "cut" })).json()
      .command as PlayoutExecutionCommand;
    await backdate(cut);
    await new PlayoutSessionStore(pool).expireLapsedCommands();
    expect((await getCommand(cut)).json().command.status).toBe("accepted");
    expect((await currentSession()).pendingCommandId).toBe(cut.id);
  });
  it("keeps a lapsed readied TAKE as reconciliation evidence instead of clearing it", async () => {
    await connect();
    const command = (await execute()).json().command as PlayoutExecutionCommand;
    const ready = await renderer("POST", "ready", report(command));
    expect(ready.statusCode, ready.body).toBe(200);
    await backdate(ready.json().command);
    await new PlayoutSessionStore(pool).expireLapsedCommands();
    expect((await getCommand(command)).json().command.status).toBe(
      "unconfirmed",
    );
    const after = await currentSession();
    expect(after.pendingCommandId).toBe(command.id);
    expect(after.reconciliationRequired).toBe(true);
  });
  it("stores the renderer's preparation diagnostic on a failed TAKE", async () => {
    await connect();
    const command = (await execute()).json().command as PlayoutExecutionCommand;
    const detail = {
      code: "image_resolution_insufficient",
      message: "요구 1144×148, crop 928×120 pixels",
    };
    const invalid = await renderer("POST", "failed", {
      ...report(command),
      reason: "render_failed",
      detail: { code: "Image Resolution" },
    });
    expect(invalid.statusCode, invalid.body).toBe(400);
    const failed = await renderer("POST", "failed", {
      ...report(command),
      reason: "render_failed",
      detail,
    });
    expect(failed.statusCode, failed.body).toBe(200);
    expect(failed.json().command).toMatchObject({
      status: "failed",
      reason: "render_failed",
      detail,
    });
    expect((await getCommand(command)).json().command.detail).toEqual(detail);
    expect((await currentSession()).pendingCommandId).toBeNull();
  });
  it("allows the fixed renderer to fetch and report a new main's pending command after handoff", async () => {
    await connect();
    await lease("join", "backup", {}, "other-editor");
    const transferred = await lease("transfer", firstController, {
      expectedEpoch: session.lease.epoch,
      targetControllerId: "backup",
    });
    session = transferred.json().session;
    const accepted = await request(
      "POST",
      `${sessionPath()}/commands`,
      { ...commandBody(), controllerId: "backup" },
      "other-editor",
    );
    expect(accepted.statusCode, accepted.body).toBe(202);
    const command = accepted.json().command as PlayoutExecutionCommand;
    const asset = preparation.assets[0];
    if (!asset) throw Error("fixture asset missing");
    expect(
      (await renderer("GET", `assets/${asset.id}/${asset.revision}`))
        .statusCode,
    ).toBe(200);
    const failed = await renderer("POST", "failed", {
      ...report(command),
      reason: "render_failed",
    });
    expect(failed.statusCode, failed.body).toBe(200);
    expect(failed.json().command.status).toBe("failed");
    expect(
      (await renderer("POST", "reboot", { bootId: "new-boot" })).statusCode,
    ).toBe(200);
  });
  it("invalidates observed readiness after a canvas failure and discards an unconfirmed candidate before restoring only confirmed state", async () => {
    await connect();
    const confirmed = (await execute()).json()
      .command as PlayoutExecutionCommand;
    await apply(confirmed);
    const child = confirmed.snapshot.layers.find(
      (layer) => layer.parentBlockId !== null,
    );
    if (!child) throw Error("fixture child missing");
    const pending = (
      await execute({ kind: "out", blockId: child.blockId })
    ).json().command as PlayoutExecutionCommand;
    expect((await renderer("POST", "ready", report(pending))).statusCode).toBe(
      200,
    );
    const invalid = await renderer("POST", "invalid", { bootId, generation });
    expect(invalid.statusCode, invalid.body).toBe(200);
    expect(invalid.json().session.renderer.restored).toBe(false);
    expect(invalid.json().session.observed.confirmedAtMs).toBeNull();
    expect(invalid.json().session.pendingCommandId).toBeNull();
    const oldToken = rendererToken;
    const oldGeneration = generation;
    rendererToken = invalid.json().rendererToken;
    generation = invalid.json().session.renderer.generation;
    expect(generation).toBe(oldGeneration + 1);
    expect(
      (
        await renderer(
          "POST",
          "applied",
          {
            kind: "restore",
            bootId,
            generation: oldGeneration,
            sequence: session.progress,
            snapshotHash: session.observed.hash,
          },
          oldToken,
        )
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await renderer("POST", "applied", {
          kind: "restore",
          bootId,
          generation: oldGeneration,
          sequence: session.progress,
          snapshotHash: session.observed.hash,
        })
      ).statusCode,
    ).toBe(409);
    expect((await getCommand(pending)).json().command.status).toBe(
      "unconfirmed",
    );
    const sync = await renderer("GET", "sync");
    expect(sync.json().directive.kind).toBe("restore");
    expect(sync.json().directive.snapshotHash).toBe(confirmed.snapshotHash);
    expect(
      (
        await renderer("POST", "applied", {
          kind: "command",
          ...report(pending),
        })
      ).statusCode,
    ).toBe(409);
  });
  it("restores only confirmed state after a renderer reboot and fences every old boot credential", async () => {
    await connect();
    const applied = (await execute()).json().command as PlayoutExecutionCommand;
    await apply(applied);
    const pending = (
      await execute({
        kind: "out",
        blockId: applied.snapshot.layers[1]?.blockId,
      })
    ).json().command as PlayoutExecutionCommand;
    const oldToken = rendererToken;
    const restarted = await renderer("POST", "reboot", { bootId: "new-boot" });
    expect(restarted.statusCode, restarted.body).toBe(200);
    rendererToken = restarted.json().rendererToken;
    expect(restarted.json().session.renderer.generation).toBe(generation + 1);
    expect(
      (await renderer("GET", "sync", undefined, oldToken)).statusCode,
    ).toBe(401);
    const restored = await renderer("GET", "sync");
    expect(restored.json().directive.kind).toBe("restore");
    expect(restored.json().directive.snapshotHash).toBe(applied.snapshotHash);
    expect(restored.json().directive.snapshot.layers).toHaveLength(2);
    expect((await getCommand(pending)).json().command.status).toBe(
      "unconfirmed",
    );
  });
  it("renews an active credential without rotating its binding or replaying confirmed output", async () => {
    await connect();
    const confirmed = (await execute()).json()
      .command as PlayoutExecutionCommand;
    await apply(confirmed);
    const shortExpiry = Date.now() + 30_000;
    await pool.query(
      "UPDATE v2_authoring.playout_renderer_credentials SET expires_at_ms=$2 WHERE workspace_id=$1 AND NOT revoked",
      [fixture.workspaceId, shortExpiry],
    );
    const synced = await renderer("GET", "sync");
    expect(synced.statusCode, synced.body).toBe(200);
    expect(synced.json().credentialExpiresAtMs).toBeGreaterThan(
      Date.now() + 7 * 60 * 60 * 1000,
    );
    expect(synced.json().session.renderer.bootId).toBe(bootId);
    expect(synced.json().session.renderer.generation).toBe(generation);
    expect(synced.json().session.observed.hash).toBe(confirmed.snapshotHash);
    expect(synced.json().directive.kind).toBe("idle");
    const again = await renderer("GET", "sync");
    expect(again.json().credentialExpiresAtMs).toBe(
      synced.json().credentialExpiresAtMs,
    );
    await pool.query(
      "UPDATE v2_authoring.playout_renderer_credentials SET expires_at_ms=0 WHERE workspace_id=$1 AND NOT revoked",
      [fixture.workspaceId],
    );
    expect((await renderer("GET", "sync")).statusCode).toBe(401);
  });
  it("recovers committed redeem, reboot and invalid responses with preselected secrets, without replaying bindings", async () => {
    const bootstrap = await request(
      "POST",
      `${sessionPath()}/renderer-bootstrap`,
      {
        controllerId: firstController,
        epoch: session.lease.epoch,
      },
    );
    let token = randomBytes(32).toString("hex");
    const boot = randomUUID();
    const redeemed = await renderer(
      "POST",
      "redeem",
      {
        bootstrapToken: bootstrap.json().bootstrapToken,
        bootId: boot,
        nextRendererToken: token,
      },
      "",
    );
    expect(redeemed.statusCode, redeemed.body).toBe(200);
    expect(redeemed.json().rendererToken).toBe(token);
    let boundGeneration = redeemed.json().session.renderer.generation;
    for (const endpoint of ["reboot", "invalid"] as const) {
      const nextToken = randomBytes(32).toString("hex");
      const rotated = await renderer(
        "POST",
        endpoint,
        {
          bootId: boot,
          ...(endpoint === "invalid" ? { generation: boundGeneration } : {}),
          nextRendererToken: nextToken,
        },
        token,
      );
      expect(rotated.statusCode, rotated.body).toBe(200);
      expect(rotated.json().rendererToken).toBe(nextToken);
      expect((await renderer("GET", "sync", undefined, token)).statusCode).toBe(
        401,
      );
      token = nextToken;
      const recovered = await renderer("GET", "sync", undefined, token);
      expect(recovered.statusCode, recovered.body).toBe(200);
      expect(recovered.json().session.renderer.generation).toBe(
        ++boundGeneration,
      );
      expect(recovered.json().credentialExpiresAtMs).toBeGreaterThan(
        Date.now(),
      );
      expect(recovered.json().directive.kind).toBe("restore");
    }
    const reused = await renderer(
      "POST",
      "reboot",
      {
        bootId: boot,
        nextRendererToken: token,
      },
      token,
    );
    expect(reused.statusCode, reused.body).toBe(409);
    const unchanged = await renderer("GET", "sync", undefined, token);
    expect(unchanged.statusCode).toBe(200);
    expect(unchanged.json().session.renderer.generation).toBe(boundGeneration);
  });
  it("revocation and regrant do not resurrect old controllers or renderer credentials", async () => {
    await connect();
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'playout.rehearse'),authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect((await renderer("GET", "sync")).statusCode).toBe(403);
    expect((await execute({ kind: "cut" })).statusCode).toBe(403);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.rehearse'),authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect((await renderer("GET", "sync")).statusCode).toBe(401);
    expect(
      (await lease("renew", firstController, { expectedEpoch: 1 })).statusCode,
    ).toBe(403);
  });
  it("serves only the frozen pending/observed manifest and verifies file bytes", async () => {
    await connect();
    const asset = preparation.assets[0];
    if (!asset) throw Error("fixture asset missing");
    expect(
      (await renderer("GET", `assets/${asset.id}/${asset.revision}`))
        .statusCode,
    ).toBe(404);
    expect((await execute()).statusCode).toBe(202);
    const accessible = await renderer(
      "GET",
      `assets/${asset.id}/${asset.revision}`,
    );
    expect(accessible.statusCode, accessible.body).toBe(200);
    expect(accessible.rawPayload).toEqual(bytes);
    expect((await renderer("GET", "assets/unrelated/1")).statusCode).toBe(404);
    corrupt = true;
    expect(
      (await renderer("GET", `assets/${asset.id}/${asset.revision}`))
        .statusCode,
    ).toBe(503);
    corrupt = false;
    wrongLength = true;
    expect(
      (await renderer("GET", `assets/${asset.id}/${asset.revision}`))
        .statusCode,
    ).toBe(503);
  });
  it("serves renderer assets through the real verified local stream and closes its file", async () => {
    await connect();
    expect((await execute()).statusCode).toBe(202);
    const asset = preparation.assets[0];
    if (!asset) throw Error("fixture asset missing");
    const root = await mkdtemp(join(tmpdir(), "webcg-renderer-stream-"));
    const local = new LocalAssetFiles(root);
    const opened: Readable[] = [];
    try {
      expect(await local.put(bytes)).toBe(asset.sha256);
      files.stream = async (digest, length, signal) => {
        const stream = await local.stream(digest, length, signal);
        opened.push(stream);
        return stream;
      };
      const response = await renderer(
        "GET",
        `assets/${asset.id}/${asset.revision}`,
      );
      expect(response.statusCode).toBe(200);
      expect(Number(response.headers["content-length"])).toBe(asset.byteLength);
      expect(sha256(response.rawPayload)).toBe(asset.sha256);
      const stream = opened[0];
      if (!stream) throw Error("missing stream");
      if (!stream.closed) await once(stream, "close");
      expect(stream.closed).toBe(true);
      await writeFile(join(root, asset.sha256), Buffer.alloc(asset.byteLength));
      expect(
        (await renderer("GET", `assets/${asset.id}/${asset.revision}`))
          .statusCode,
      ).toBe(503);
    } finally {
      delete files.stream;
      await rm(root, { recursive: true, force: true });
    }
  });
  it("accepts CUT while an asset file read is held and refuses the late superseded candidate download", async () => {
    await connect();
    expect((await execute()).statusCode).toBe(202);
    const asset = preparation.assets[0];
    if (!asset) throw Error("fixture asset missing");
    const gate = holdFileRead();
    const downloading = renderer("GET", `assets/${asset.id}/${asset.revision}`);
    try {
      await whileReadWaits(gate.entered);
      const cut = await whileReadWaits(execute({ kind: "cut" }));
      expect(cut.statusCode, cut.body).toBe(202);
      expect(cut.json().command.snapshot.layers).toHaveLength(0);
    } finally {
      gate.release();
    }
    const result = await downloading;
    expect(result.statusCode, result.body).toBe(404);
  });
  it("rotates a renderer credential while a file read is held and rejects completion under the old credential", async () => {
    await connect();
    expect((await execute()).statusCode).toBe(202);
    const asset = preparation.assets[0];
    if (!asset) throw Error("fixture asset missing");
    const gate = holdFileRead();
    const downloading = renderer("GET", `assets/${asset.id}/${asset.revision}`);
    try {
      await whileReadWaits(gate.entered);
      const rebound = await whileReadWaits(
        renderer("POST", "reboot", { bootId: "new-boot-during-download" }),
      );
      expect(rebound.statusCode, rebound.body).toBe(200);
      expect(rebound.json().session.renderer.generation).toBe(generation + 1);
    } finally {
      gate.release();
    }
    expect((await downloading).statusCode).toBe(401);
  });
  it("allows qualification revocation/regrant during a held file read and rejects its obsolete authority revision", async () => {
    await connect();
    expect((await execute()).statusCode).toBe(202);
    const asset = preparation.assets[0];
    if (!asset) throw Error("fixture asset missing");
    const gate = holdFileRead();
    const downloading = renderer("GET", `assets/${asset.id}/${asset.revision}`);
    try {
      await whileReadWaits(gate.entered);
      await whileReadWaits(
        pool.query(
          "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'playout.rehearse'),authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id='editor'",
          [fixture.workspaceId],
        ),
      );
      await whileReadWaits(
        pool.query(
          "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.rehearse'),authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id='editor'",
          [fixture.workspaceId],
        ),
      );
    } finally {
      gate.release();
    }
    expect((await downloading).statusCode).toBe(401);
  });
});

describe("read-only rehearsal command history API", () => {
  it("returns an empty exact session ledger to draft.read alone without any writes", async () => {
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='viewer'",
      [fixture.workspaceId],
    );
    const before = await executionRecords();
    const response = await getHistory();
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    const page = playoutExecutionHistoryPageSchema.parse(response.json());
    expect(page).toMatchObject({
      identity: session.identity,
      sessionRevision: session.revision,
      latestCommandSequence: 0,
      lastConfirmedCommandSequence: 0,
      throughSequence: 0,
      commands: [],
      nextBeforeSequence: null,
    });
    expect(page.serverNowMs).toBeGreaterThan(0);
    expect(await executionRecords()).toEqual(before);
  });

  it("reports an expired accepted command without expiring it or changing any execution state", async () => {
    const command = (await execute({ kind: "cut" })).json()
      .command as PlayoutExecutionCommand;
    const expired = { ...command, expiresAtMs: Date.now() - 1 };
    await pool.query(
      "UPDATE v2_authoring.playout_execution_commands SET document=$4::jsonb WHERE workspace_id=$1 AND session_id=$2 AND id=$3",
      [
        fixture.workspaceId,
        session.identity.sessionId,
        command.id,
        JSON.stringify(expired),
      ],
    );
    const before = await executionRecords();
    const response = await getHistory();
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().commands).toEqual([expired]);
    expect(response.json().lastConfirmedCommandSequence).toBe(0);
    expect(response.json().serverNowMs).toBeGreaterThan(expired.expiresAtMs);
    expect(await executionRecords()).toEqual(before);
    expect((await getCommand(command)).json().command).toEqual(expired);
  });

  it("bounds the default page to 25 and traverses every distinct command in descending sequence", async () => {
    for (let index = 0; index < 30; index++) {
      const response = await execute({ kind: "cut" });
      expect(response.statusCode, response.body).toBe(202);
    }
    const first = await getHistory();
    expect(first.statusCode, first.body).toBe(200);
    const page: PlayoutExecutionHistoryPage = first.json();
    expect(page.commands.map((command) => command.sequence)).toEqual(
      Array.from({ length: 25 }, (_, index) => 30 - index),
    );
    expect(page.throughSequence).toBe(30);
    expect(page.nextBeforeSequence).toBe(6);
    expect(page.lastConfirmedCommandSequence).toBe(0);
    expect(page.commands[0]?.status).toBe("accepted");
    expect(
      page.commands.slice(1).every((c) => c.status === "unconfirmed"),
    ).toBe(true);
    const second = await getHistory("?throughSequence=30&beforeSequence=6");
    expect(second.statusCode, second.body).toBe(200);
    expect(
      second.json().commands.map((c: PlayoutExecutionCommand) => c.sequence),
    ).toEqual([5, 4, 3, 2, 1]);
    expect(second.json().nextBeforeSequence).toBeNull();
    expect(
      new Set(
        [...page.commands, ...second.json().commands].map(
          (c: PlayoutExecutionCommand) => c.id,
        ),
      ).size,
    ).toBe(30);
  });

  it("retains the high-water boundary across new commands and allows a before cursor above that boundary", async () => {
    for (let index = 0; index < 5; index++)
      expect((await execute({ kind: "cut" })).statusCode).toBe(202);
    const first = await getHistory("?limit=2");
    expect(first.statusCode, first.body).toBe(200);
    expect(
      first.json().commands.map((c: PlayoutExecutionCommand) => c.sequence),
    ).toEqual([5, 4]);
    expect(first.json().throughSequence).toBe(5);
    expect(first.json().nextBeforeSequence).toBe(4);
    expect((await execute({ kind: "cut" })).statusCode).toBe(202);
    const second = await getHistory(
      "?limit=2&throughSequence=5&beforeSequence=4",
    );
    expect(second.statusCode, second.body).toBe(200);
    expect(second.json()).toMatchObject({
      latestCommandSequence: 6,
      throughSequence: 5,
      nextBeforeSequence: 2,
    });
    expect(
      second.json().commands.map((c: PlayoutExecutionCommand) => c.sequence),
    ).toEqual([3, 2]);
    const last = await getHistory(
      "?limit=2&throughSequence=5&beforeSequence=2",
    );
    expect(last.statusCode, last.body).toBe(200);
    expect(
      last.json().commands.map((c: PlayoutExecutionCommand) => c.sequence),
    ).toEqual([1]);
    expect(last.json().nextBeforeSequence).toBeNull();
    const above = await getHistory(
      "?limit=2&throughSequence=2&beforeSequence=9007199254740991",
    );
    expect(above.statusCode, above.body).toBe(200);
    expect(
      above.json().commands.map((c: PlayoutExecutionCommand) => c.sequence),
    ).toEqual([2, 1]);
    const zero = await getHistory("?throughSequence=0");
    expect(zero.statusCode, zero.body).toBe(200);
    expect(zero.json().commands).toEqual([]);
  });

  it("pages large immutable command snapshots below the MCP budget and retains the high-water cursor", async () => {
    await connect();
    const accepted = await execute();
    expect(accepted.statusCode, accepted.body).toBe(202);
    const first = accepted.json().command as PlayoutExecutionCommand;
    const snapshot = structuredClone(first.snapshot);
    const layer = required(snapshot.layers[0]);
    const input = nativePlayoutInput(layer.input);
    const text = findElement(input.document.elements, "title");
    if (text?.type !== "text") throw Error("fixture text missing");
    for (let i = 0; i < 100; i++)
      input.document.elements.push({
        ...structuredClone(text),
        id: `large-${i}`,
        fieldId: null,
        text: "가".repeat(18000),
      });
    layer.inputKey = playoutRenderInputKey(layer.input);
    const snapshotHash = sha256(
      Buffer.from(playoutOutputSnapshotKey(snapshot)),
    );
    const commands = [first];
    for (let i = 0; i < 3; i++) {
      await apply(required(commands.at(-1)));
      const accepted = await execute();
      expect(accepted.statusCode, accepted.body).toBe(202);
      commands.push(accepted.json().command);
    }
    // Historical fixture rows keep valid identities/hashes; no append-only publication or production data is modified.
    for (const command of commands) {
      const large = playoutExecutionCommandSchema.parse({
        ...command,
        status: "unconfirmed",
        snapshot,
        snapshotHash,
      });
      await pool.query(
        "UPDATE v2_authoring.playout_execution_commands SET document=$4::jsonb WHERE workspace_id=$1 AND session_id=$2 AND id=$3",
        [
          fixture.workspaceId,
          session.identity.sessionId,
          command.id,
          JSON.stringify(large),
        ],
      );
    }
    const rawSize = await pool.query(
      "SELECT sum(octet_length(document::text))::text AS bytes FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1 AND session_id=$2",
      [fixture.workspaceId, session.identity.sessionId],
    );
    expect(Number(rawSize.rows[0].bytes)).toBeGreaterThan(32 * 1024 * 1024);
    const seen: number[] = [];
    let before: number | null = null;
    do {
      const response = await getHistory(
        `?limit=25&throughSequence=4${before === null ? "" : `&beforeSequence=${before}`}`,
      );
      expect(response.statusCode, response.body.slice(0, 200)).toBe(200);
      expect(Buffer.byteLength(response.body)).toBeLessThanOrEqual(
        JSON_PAGE_BYTES,
      );
      const page = (await readJson(
        new Response(response.body),
      )) as PlayoutExecutionHistoryPage;
      expect(page.commands.length).toBeGreaterThan(0);
      seen.push(...page.commands.map((c) => c.sequence));
      before = page.nextBeforeSequence;
      expect(seen.length).toBeLessThanOrEqual(4);
    } while (before !== null);
    expect(seen).toEqual([4, 3, 2, 1]);
    expect(
      (await getHistory("?throughSequence=4&beforeSequence=1")).json().commands,
    ).toEqual([]);
  }, 60000);

  it("rejects ambiguous counters, extra query fields and a future high-water without writing", async () => {
    const before = await executionRecords();
    for (const query of [
      "limit=0",
      "limit=26",
      "limit=1.5",
      "limit=1e1",
      "limit=01",
      "limit=NaN",
      "limit=+1",
      "limit=1&limit=2",
      "beforeSequence=0",
      "beforeSequence=-1",
      "beforeSequence=1.1",
      "beforeSequence=9007199254740992",
      "throughSequence=-1",
      "throughSequence=01",
      "throughSequence=1",
      "unknown=true",
    ]) {
      const response = await getHistory(`?${query}`);
      expect(response.statusCode, query + response.body).toBe(400);
      expect(response.json()).toEqual({ error: { code: "invalid_request" } });
    }
    expect(await executionRecords()).toEqual(before);
  });

  it("checks current membership and exact workspace/project/session scope without requiring a lease", async () => {
    await lease("release", firstController, {
      expectedEpoch: session.lease.epoch,
    });
    expect((await getHistory()).statusCode).toBe(200);
    const wrongProject = await request(
      "GET",
      `/playout-projects/${randomUUID()}/sessions/${session.identity.sessionId}/commands`,
      undefined,
      "viewer",
    );
    expect(wrongProject.statusCode, wrongProject.body).toBe(404);
    expect(
      (
        await request(
          "GET",
          `${path()}/${randomUUID()}/commands`,
          undefined,
          "viewer",
        )
      ).statusCode,
    ).toBe(404);
    const other = await seedWorkspace(pool);
    const crossed = await app.inject({
      method: "GET",
      url: `${other.base}${sessionPath()}/commands`,
      headers: { authorization: "Bearer fixture-viewer" },
    });
    expect(crossed.statusCode, crossed.body).toBe(404);
    const absent = await app.inject({
      method: "GET",
      url: `/api/v2/workspaces/${randomUUID()}${sessionPath()}/commands`,
      headers: { authorization: "Bearer fixture-viewer" },
    });
    expect(absent.statusCode, absent.body).toBe(403);
    expect((await getHistory("", "unrecognized")).statusCode).toBe(401);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY[]::text[] WHERE workspace_id=$1 AND actor_id='viewer'",
      [fixture.workspaceId],
    );
    expect((await getHistory()).statusCode).toBe(403);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='viewer'",
      [fixture.workspaceId],
    );
    expect((await getHistory()).statusCode).toBe(200);
  });

  it("preserves repeated TAKE receipts, ready/applied/failed/unconfirmed distinctions and explicit OUT/CUT actions", async () => {
    await connect();
    const first = (await execute()).json().command as PlayoutExecutionCommand;
    let history = await getHistory();
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json()).toMatchObject({
      latestCommandSequence: 1,
      lastConfirmedCommandSequence: 0,
    });
    expect(history.json().commands[0]).toEqual(first);
    const ready = await renderer("POST", "ready", report(first));
    expect(ready.statusCode, ready.body).toBe(200);
    history = await getHistory();
    expect(history.json().commands[0]).toMatchObject({
      status: "preparing",
      appliedAtMs: null,
    });
    expect(history.json().commands[0].readyAtMs).toBeGreaterThan(0);
    await apply(first);
    const repeated = (await execute()).json()
      .command as PlayoutExecutionCommand;
    await apply(repeated);
    expect(repeated.snapshotHash).toBe(first.snapshotHash);
    const childId = preparation.candidate.targetBlockId;
    const out = (await execute({ kind: "out", blockId: childId })).json()
      .command as PlayoutExecutionCommand;
    await apply(out);
    const failed = (await execute()).json().command as PlayoutExecutionCommand;
    expect((await renderer("POST", "ready", report(failed))).statusCode).toBe(
      200,
    );
    const failure = await renderer("POST", "failed", {
      ...report(failed),
      reason: "asset_failed",
    });
    expect(failure.statusCode, failure.body).toBe(200);
    session = failure.json().session;
    const confirmedCut = (await execute({ kind: "cut" })).json()
      .command as PlayoutExecutionCommand;
    await apply(confirmedCut);
    const superseded = (await execute()).json()
      .command as PlayoutExecutionCommand;
    const pendingCut = (await execute({ kind: "cut" })).json()
      .command as PlayoutExecutionCommand;
    history = await getHistory();
    expect(history.statusCode, history.body).toBe(200);
    const page = playoutExecutionHistoryPageSchema.parse(history.json());
    expect(
      page.commands.map((command) => [
        command.sequence,
        command.action.kind,
        command.status,
      ]),
    ).toEqual([
      [pendingCut.sequence, "cut", "accepted"],
      [superseded.sequence, "take", "unconfirmed"],
      [confirmedCut.sequence, "cut", "applied"],
      [failed.sequence, "take", "failed"],
      [out.sequence, "out", "applied"],
      [repeated.sequence, "take", "applied"],
      [first.sequence, "take", "applied"],
    ]);
    expect(page.lastConfirmedCommandSequence).toBe(confirmedCut.sequence);
    expect(page.commands.find((c) => c.id === failed.id)).toMatchObject({
      reason: "asset_failed",
    });
    expect(
      page.commands.find((c) => c.id === failed.id)?.failedAtMs,
    ).toBeGreaterThan(0);
    for (const command of page.commands)
      expect(command).toEqual((await getCommand(command)).json().command);
    expect(
      page.commands.filter((c) => c.id === first.id || c.id === repeated.id),
    ).toHaveLength(2);
    expect(
      page.commands.find((c) => c.id === out.id)?.snapshot.layers,
    ).toHaveLength(1);
  });

  it("reads membership/session/ledger in one nonblocking readonly RR snapshot while ACK and new command arrive", async () => {
    await connect();
    const accepted = (await execute()).json()
      .command as PlayoutExecutionCommand;
    let settings: Record<string, unknown> | undefined;
    let intercepted = false;
    const reader = historyReader(async (sql, run, parameters) => {
      if (
        !intercepted &&
        sql.includes(
          "SELECT id,sequence,document FROM v2_authoring.playout_execution_commands",
        )
      ) {
        intercepted = true;
        settings = (
          await run(
            "SELECT current_setting('transaction_read_only') AS readonly,current_setting('transaction_isolation') AS isolation",
          )
        ).rows[0];
        await whileReadWaits(apply(accepted));
        expect(
          (await whileReadWaits(execute({ kind: "cut" }))).statusCode,
        ).toBe(202);
      }
      return run(sql, parameters);
    });
    try {
      const response = await reader.inject({
        method: "GET",
        url: `${fixture.base}${sessionPath()}/commands`,
        headers: { authorization: "Bearer fixture-viewer" },
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(settings).toEqual({
        readonly: "on",
        isolation: "repeatable read",
      });
      expect(response.json()).toMatchObject({
        latestCommandSequence: 1,
        lastConfirmedCommandSequence: 0,
        throughSequence: 1,
      });
      expect(response.json().commands).toEqual([accepted]);
      const fresh = await getHistory();
      expect(fresh.statusCode, fresh.body).toBe(200);
      expect(fresh.json()).toMatchObject({
        latestCommandSequence: 2,
        lastConfirmedCommandSequence: 1,
      });
      expect(fresh.json().commands[1]).toMatchObject({
        id: accepted.id,
        status: "applied",
      });
    } finally {
      await reader.close();
    }
  });

  it("fails closed on a corrupt look-ahead snapshot hash rather than returning a partial page or cursor", async () => {
    const first = (await execute({ kind: "cut" })).json()
      .command as PlayoutExecutionCommand;
    expect((await execute({ kind: "cut" })).statusCode).toBe(202);
    await pool.query(
      "UPDATE v2_authoring.playout_execution_commands SET document=jsonb_set(document,'{snapshotHash}',to_jsonb($4::text)) WHERE workspace_id=$1 AND session_id=$2 AND id=$3",
      [
        fixture.workspaceId,
        session.identity.sessionId,
        first.id,
        "0".repeat(64),
      ],
    );
    const before = await executionRecords();
    const response = await getHistory("?limit=1");
    expect(response.statusCode, response.body).toBe(503);
    expect(response.json()).toEqual({
      error: { code: "temporarily_unavailable" },
    });
    expect(await executionRecords()).toEqual(before);
  });

  it("treats corrupt persisted command schemas and impossible applied receipts as 503", async () => {
    const command = (await execute({ kind: "cut" })).json()
      .command as PlayoutExecutionCommand;
    for (const broken of [
      { ...command, status: "unrecognized" },
      { ...command, status: "applied", appliedAtMs: null },
      { ...command, status: "applied", appliedAtMs: Date.now() },
    ]) {
      await pool.query(
        "UPDATE v2_authoring.playout_execution_commands SET document=$4::jsonb WHERE workspace_id=$1 AND session_id=$2 AND id=$3",
        [
          fixture.workspaceId,
          session.identity.sessionId,
          command.id,
          JSON.stringify(broken),
        ],
      );
      const response = await getHistory();
      expect(response.statusCode, response.body).toBe(503);
      expect(response.json()).toEqual({
        error: { code: "temporarily_unavailable" },
      });
    }
  });

  it("checks physical command id/sequence including the look-ahead row independently of its valid DTO", async () => {
    expect((await execute({ kind: "cut" })).statusCode).toBe(202);
    expect((await execute({ kind: "cut" })).statusCode).toBe(202);
    for (const field of ["id", "sequence"] as const) {
      const reader = historyReader(async (sql, run, parameters) => {
        const result = await run(sql, parameters);
        if (
          sql.includes(
            "SELECT id,sequence,document FROM v2_authoring.playout_execution_commands",
          ) &&
          result.rows[1]
        )
          result.rows[1][field] =
            field === "id" ? "different-physical-id" : "2";
        return result;
      });
      try {
        const response = await reader.inject({
          method: "GET",
          url: `${fixture.base}${sessionPath()}/commands?limit=1`,
          headers: { authorization: "Bearer fixture-viewer" },
        });
        expect(response.statusCode, response.body).toBe(503);
      } finally {
        await reader.close();
      }
    }
  });

  it("checks physical session keys, project and profile independently of a valid document", async () => {
    for (const field of [
      "workspace_id",
      "id",
      "project_id",
      "profile",
    ] as const) {
      const reader = historyReader(async (sql, run, parameters) => {
        const result = await run(sql, parameters);
        if (
          sql.includes(
            "SELECT document,workspace_id,id,project_id,profile FROM v2_authoring.playout_sessions",
          ) &&
          result.rows[0]
        )
          result.rows[0][field] =
            field === "profile" ? "uhd" : "other-physical-value";
        return result;
      });
      try {
        const response = await reader.inject({
          method: "GET",
          url: `${fixture.base}${sessionPath()}/commands`,
          headers: { authorization: "Bearer fixture-viewer" },
        });
        expect(response.statusCode, response.body).toBe(503);
      } finally {
        await reader.close();
      }
    }
  });

  it("rejects a correctly hashed command snapshot from another workspace, project or profile", async () => {
    const command = (await execute({ kind: "cut" })).json()
      .command as PlayoutExecutionCommand;
    for (const scope of [
      { workspaceId: `other-${fixture.workspaceId}` },
      { projectId: randomUUID() },
      { profile: "uhd" as const },
    ]) {
      const snapshot = { ...command.snapshot, ...scope };
      await pool.query(
        "UPDATE v2_authoring.playout_execution_commands SET document=$4::jsonb WHERE workspace_id=$1 AND session_id=$2 AND id=$3",
        [
          fixture.workspaceId,
          session.identity.sessionId,
          command.id,
          JSON.stringify({
            ...command,
            snapshot,
            snapshotHash: sha256(
              Buffer.from(playoutOutputSnapshotKey(snapshot)),
            ),
          }),
        ],
      );
      const response = await getHistory();
      expect(response.statusCode, response.body).toBe(503);
    }
  });
});

it("recovers actor-owned session identities and command acceptance without replaying output", async () => {
  const key = randomUUID();
  const created = await request(
    "POST",
    path(),
    { expectedRevision: project.revision, profile: "hd" },
    "editor",
    key,
  );
  expect(created.statusCode).toBe(201);
  const receiptPath = (action: string, receiptKey: string) =>
    `/playout-session-operations/${action}/${receiptKey}`;
  expect(
    (await request("GET", receiptPath("playout.session.create", key))).json(),
  ).toEqual({
    status: "committed",
    action: "playout.session.create",
    key,
    result: { sessionId: session.identity.sessionId },
  });
  expect(
    (
      await request(
        "GET",
        receiptPath("playout.session.create", key),
        undefined,
        "other-editor",
      )
    ).json(),
  ).toEqual({ status: "unknown" });
  expect(
    (
      await request(
        "GET",
        receiptPath("playout.session.create", key),
        undefined,
        "viewer",
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request("POST", `${sessionPath()}/arm`, {
        controllerId: firstController,
        epoch: session.lease.epoch,
        expectedProgress: session.progress,
        expectedRevision: project.revision,
        sequenceId: required(project.sequences[0]).id,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request("POST", `${sessionPath()}/cursor`, {
        controllerId: firstController,
        epoch: session.lease.epoch,
        expectedCursorRevision: 0,
        expectedRevision: project.revision,
        sequenceId: required(project.sequences[0]).id,
        gu: 0,
      })
    ).statusCode,
  ).toBe(200);
  const commandKey = randomUUID();
  const response = await execute({ kind: "cut" }, commandKey);
  expect(response.statusCode).toBe(202);
  const commandId = response.json().command.id;
  expect(
    (
      await request("GET", receiptPath("playout.session.execute", commandKey))
    ).json(),
  ).toEqual({
    status: "committed",
    action: "playout.session.execute",
    key: commandKey,
    result: { commandId },
  });
  expect(
    (await request("GET", `${sessionPath()}/commands/${commandId}`)).json()
      .command.status,
  ).toBe("accepted");
  for (const action of ["lease", "arm", "cursor"]) {
    const row = (
      await pool.query<{ key: string }>(
        "SELECT key FROM v2_authoring.operations WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 LIMIT 1",
        [fixture.workspaceId, "editor", `playout.session.${action}`],
      )
    ).rows[0];
    const receipt = await request(
      "GET",
      receiptPath(`playout.session.${action}`, row?.key ?? randomUUID()),
    );
    expect(receipt.statusCode).toBe(200);
    expect(receipt.json().status).toBe(row ? "committed" : "unknown");
  }
});

it("fails closed on corrupt stored session receipts and rejects unrelated action names", async () => {
  const key = randomUUID();
  await request(
    "POST",
    path(),
    { expectedRevision: project.revision, profile: "hd" },
    "editor",
    key,
  );
  await pool.query(
    "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2 AND action='playout.session.create'",
    [
      fixture.workspaceId,
      key,
      JSON.stringify({ rendererToken: "must-never-escape" }),
    ],
  );
  const receipt = await request(
    "GET",
    `/playout-session-operations/playout.session.create/${key}`,
  );
  expect(receipt.statusCode).toBe(503);
  expect(receipt.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
  expect(
    (await request("GET", `/playout-session-operations/playout.create/${key}`))
      .statusCode,
  ).toBe(400);
});

describe("project presence and handoff eligibility", () => {
  const presence = (controllerId: string, actor = "editor", present = true) =>
    request(
      "POST",
      `/playout-projects/${project.id}/presence`,
      { controllerId, present },
      actor,
    );

  it("includes viewers without changing output, leases or their shared cursor", async () => {
    const before = await executionRecords();
    const response = await presence("viewer-window", "viewer");
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().participants).toEqual([
      expect.objectContaining({
        actorId: "viewer",
        role: "viewer",
        qualified: false,
      }),
    ]);
    expect(await executionRecords()).toEqual(before);
    const main = await presence(firstController);
    expect(main.json().participants).toContainEqual(
      expect.objectContaining({
        actorId: "editor",
        role: "main",
        qualified: true,
      }),
    );
  });

  it("registers an online backup in both modes and fences the old main after explicit transfer", async () => {
    const live = await request("POST", path(), {
      profile: "hd",
      expectedRevision: 1,
      kind: "live",
    });
    expect(live.statusCode, live.body).toBe(201);
    const response = await presence("backup-window", "other-editor");
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().participants).toContainEqual(
      expect.objectContaining({
        controllerId: "backup-window",
        qualified: true,
        role: "backup",
      }),
    );
    const unchanged = (await request("GET", sessionPath())).json().session;
    expect(unchanged.lease.holder.controllerId).toBe(firstController);
    const transferred = await lease("transfer", firstController, {
      expectedEpoch: session.lease.epoch,
      targetControllerId: "backup-window",
    });
    expect(transferred.statusCode, transferred.body).toBe(200);
    for (const state of (await request("GET", path())).json().sessions)
      expect(state.lease.holder.controllerId).toBe("backup-window");
    expect(
      (
        await lease("renew", firstController, {
          expectedEpoch: session.lease.epoch,
        })
      ).statusCode,
    ).toBe(409);
  });

  it("expires inactive windows and rejects a stale transfer target", async () => {
    await presence("backup-window", "other-editor");
    await pool.query(
      "UPDATE v2_authoring.playout_presence SET last_seen_at_ms=0 WHERE workspace_id=$1",
      [fixture.workspaceId],
    );
    await pool.query(
      "UPDATE v2_authoring.playout_controllers SET last_seen_at_ms=0 WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, "backup-window"],
    );
    const response = await presence(firstController);
    expect(
      response.json().participants.map((p: { actorId: string }) => p.actorId),
    ).toEqual(["editor"]);
    expect(
      (
        await lease("transfer", firstController, {
          expectedEpoch: session.lease.epoch,
          targetControllerId: "backup-window",
        })
      ).statusCode,
    ).toBe(422);
  });

  it("removes departed windows and rechecks permission changes before handoff", async () => {
    await presence("backup-window", "other-editor");
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'playout.rehearse'),authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id='other-editor'",
      [fixture.workspaceId],
    );
    const response = await presence(firstController);
    expect(response.json().participants).toContainEqual(
      expect.objectContaining({
        actorId: "other-editor",
        qualified: false,
        role: "viewer",
      }),
    );
    expect(
      (
        await lease("transfer", firstController, {
          expectedEpoch: session.lease.epoch,
          targetControllerId: "backup-window",
        })
      ).statusCode,
    ).toBe(403);
    await presence("backup-window", "other-editor", false);
    expect((await presence(firstController)).json().participants).toHaveLength(
      1,
    );
  });

  it("binds window IDs to authenticated actors and scopes presence to the project/workspace", async () => {
    await presence("viewer-window", "viewer");
    expect((await presence("viewer-window", "other-editor")).statusCode).toBe(
      403,
    );
    expect(
      (await presence("viewer-window", "other-editor", false)).statusCode,
    ).toBe(403);
    expect(
      (
        await request(
          "POST",
          `/playout-projects/missing/presence`,
          { controllerId: "another", present: true },
          "viewer",
        )
      ).statusCode,
    ).toBe(404);
    const isolated = await seedWorkspace(pool);
    const response = await app.inject({
      method: "POST",
      url: `${isolated.base}/playout-projects/${project.id}/presence`,
      headers: { authorization: "Bearer fixture-viewer" },
      payload: { controllerId: "another", present: true },
    });
    expect(response.statusCode).toBe(404);
    expect(
      (
        await request(
          "POST",
          `/playout-projects/${project.id}/presence`,
          { controllerId: "another", present: true, qualified: true },
          "viewer",
        )
      ).statusCode,
    ).toBe(400);
  });
});

describe("persistent program output URLs", () => {
  const linkPath = () => `/playout-projects/${project.id}/program-output`;
  const settledProgramEvents = async () => {
    let current = await renderer("GET", "events");
    for (let attempt = 0; attempt < 10; attempt++) {
      const next = await renderer(
        "GET",
        `events?after=${current.json().cursor}&waitMs=100`,
      );
      expect(next.statusCode, next.body).toBe(200);
      if (next.json().cursor === current.json().cursor) return next;
      current = next;
    }
    throw Error("program setup events did not settle");
  };
  const programLink = async (profile: "hd" | "uhd" = "hd") => {
    const response = await request("POST", linkPath(), { profile });
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as { key: string };
  };
  const attach = async (
    key: string,
    connectionId = randomUUID(),
    profile = "hd",
    projectId = project.id,
  ) => {
    const response = await app.inject({
      method: "POST",
      url: "/api/v2/program-output/connect",
      headers: { authorization: `Bearer ${key}` },
      payload: { projectId, profile, connectionId },
    });
    checkPlayoutSessionWire("POST", "/api/v2/program-output/connect", response);
    return response;
  };
  it("keeps valid HD and UHD links separate and rejects UHD attachment to an active HD output", async () => {
    const hd = await programLink("hd");
    const uhd = await programLink("uhd");
    expect(uhd.key).not.toBe(hd.key);
    const incompatible = await attach(uhd.key, randomUUID(), "uhd");
    expect(incompatible.statusCode, incompatible.body).toBe(409);
    expect(incompatible.json().error.code).toBe("output_binding_mismatch");
    const compatible = await attach(hd.key);
    expect(compatible.statusCode, compatible.body).toBe(200);
    expect(compatible.json().credential.session.identity.profile).toBe("hd");
    const active = await pool.query(
      "SELECT profile FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND NOT retired",
      [fixture.workspaceId],
    );
    expect(active.rows).toEqual([{ profile: "hd" }]);
  });
  it("binds a UHD program URL after the previous HD output has been stopped", async () => {
    const hd = await programLink("hd");
    const uhd = await programLink("uhd");
    const stopped = await request("POST", `${sessionPath()}/force-stop`, {
      controllerId: firstController,
      expectedEpoch: session.lease.epoch,
    });
    expect(stopped.statusCode, stopped.body).toBe(200);
    const created = await request("POST", path(), {
      profile: "uhd",
      expectedRevision: project.revision,
    });
    expect(created.statusCode, created.body).toBe(201);
    const linked = await attach(uhd.key, randomUUID(), "uhd");
    expect(linked.statusCode, linked.body).toBe(200);
    expect(linked.json().credential.session.identity.profile).toBe("uhd");
    expect(linked.json().credential.session.identity.sessionId).toBe(
      created.json().session.identity.sessionId,
    );
    const incompatible = await attach(hd.key);
    expect(incompatible.statusCode).toBe(409);
    expect(incompatible.json().error.code).toBe("output_binding_mismatch");
  });
  const programConnect = async (key: string) => {
    const connected = await attach(key);
    expect(connected.statusCode, connected.body).toBe(200);
    const credential = connected.json().credential;
    rendererToken = credential.rendererToken;
    session = credential.session;
    if (!session.renderer) throw Error("program_output_binding_missing");
    bootId = session.renderer.bootId;
    generation = session.renderer.generation;
    const sync = await renderer("GET", "sync");
    expect(sync.statusCode, sync.body).toBe(200);
    expect(sync.json().directive.kind).toBe("restore");
    const restored = await renderer("POST", "applied", {
      kind: "restore",
      bootId,
      generation,
      sequence: session.progress,
      snapshotHash: session.observed.hash,
    });
    expect(restored.statusCode, restored.body).toBe(200);
    session = restored.json().session;
    return rendererToken;
  };
  it("includes TAKE acceptance and confirmed application across retired sessions in compact project history", async () => {
    const key = (await programLink()).key;
    session = (await lease("claim")).json().session;
    await programConnect(key);
    const command = (await execute()).json().command as PlayoutExecutionCommand;
    const history = async () => {
      const r = await request("GET", `/playout-projects/${project.id}/history`);
      expect(r.statusCode, r.body).toBe(200);
      return r.json();
    };
    const accepted = (await history()).executions[0];
    expect(accepted).toMatchObject({
      id: command.id,
      sessionId: session.identity.sessionId,
      kind: "take",
      status: "accepted",
      acceptedAtMs: command.acceptedAtMs,
      appliedAtMs: null,
    });
    expect(accepted.titles).toEqual(
      command.snapshot.layers.map((layer) => layer.block.usage.title),
    );
    expect(accepted).not.toHaveProperty("snapshot");
    expect(accepted).not.toHaveProperty("rendererToken");
    await apply(command);
    const confirmed = (await history()).executions[0];
    expect(confirmed.status).toBe("applied");
    expect(confirmed.appliedAtMs).toBeGreaterThanOrEqual(
      confirmed.acceptedAtMs,
    );
    expect(
      (
        await request("POST", `${sessionPath()}/force-stop`, {
          controllerId: firstController,
          expectedEpoch: session.lease.epoch,
        })
      ).statusCode,
    ).toBe(200);
    expect((await history()).executions[0]).toEqual(confirmed);
  });
  it("authenticates program event waits without taking execution, credential or link locks or writing liveness", async () => {
    const key = (await programLink()).key;
    await programConnect(key);
    const before = await executionRecords();
    const writer = await pool.connect();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await writer.query("BEGIN");
      for (const table of [
        "playout_sessions",
        "playout_renderer_credentials",
        "program_output_links",
      ])
        await writer.query(
          `SELECT 1 FROM v2_authoring.${table} WHERE workspace_id=$1 FOR UPDATE`,
          [fixture.workspaceId],
        );
      const response = await Promise.race([
        renderer("GET", "events"),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(Error("program event auth waited for a writer")),
            2000,
          );
        }),
      ]);
      expect(response.statusCode, response.body).toBe(200);
      expect(await executionRecords()).toEqual(before);
    } finally {
      clearTimeout(timer);
      await writer.query("ROLLBACK");
      writer.release();
    }
  });
  it.each([
    "revoked key",
    "expired credential",
    "archived project",
    "renderer generation",
    "link profile",
  ])("rechecks program event authority after waiting: %s", async (change) => {
    const key = (await programLink()).key;
    await programConnect(key);
    const initial = await settledProgramEvents();
    const waiting = renderer(
      "GET",
      `events?after=${initial.json().cursor}&waitMs=500`,
    );
    // Observe the subscription's first authority read before changing its scope.
    await new Promise((resolve) => setTimeout(resolve, 75));
    if (change === "revoked key")
      await pool.query(
        "UPDATE v2_authoring.program_output_links SET revoked=true WHERE workspace_id=$1",
        [fixture.workspaceId],
      );
    else if (change === "expired credential")
      await pool.query(
        "UPDATE v2_authoring.playout_renderer_credentials SET expires_at_ms=0 WHERE workspace_id=$1",
        [fixture.workspaceId],
      );
    else if (change === "archived project")
      await pool.query(
        "INSERT INTO v2_authoring.resource_lifecycle(workspace_id,kind,resource_id,revision,archived_at,actor_id) VALUES($1,'project',$2,1,now(),'editor')",
        [fixture.workspaceId, project.id],
      );
    else if (change === "renderer generation")
      await pool.query(
        "UPDATE v2_authoring.playout_renderer_credentials SET generation=generation+1 WHERE workspace_id=$1",
        [fixture.workspaceId],
      );
    else
      await pool.query(
        "UPDATE v2_authoring.program_output_links SET profile='uhd' WHERE workspace_id=$1",
        [fixture.workspaceId],
      );
    const response = await waiting;
    expect(response.statusCode, response.body).toBe(
      change === "archived project"
        ? 404
        : change === "renderer generation"
          ? 409
          : 401,
    );
  });
  it("coalesces connection heartbeat and credential renewal and keeps event reads from renewing either", async () => {
    const key = (await programLink()).key;
    await programConnect(key);
    await pool.query(
      "UPDATE v2_authoring.playout_renderer_credentials SET last_seen_at_ms=0,expires_at_ms=floor(extract(epoch FROM clock_timestamp())*1000)::bigint+60000 WHERE workspace_id=$1",
      [fixture.workspaceId],
    );
    const writes: string[] = [];
    const instrumented = historyReader(async (sql, run, parameters) => {
      if (/UPDATE v2_authoring\.playout_renderer_credentials/.test(sql))
        writes.push(sql);
      return run(sql, parameters);
    });
    try {
      const sync = await instrumented.inject({
        method: "GET",
        url: "/api/v2/playout-renderer/sync",
        headers: { authorization: `Bearer ${rendererToken}` },
      });
      expect(sync.statusCode, sync.body).toBe(200);
      expect(writes).toHaveLength(1);
      expect(writes[0]).toContain("last_seen_at_ms");
      const readCredential = async () =>
        (
          await pool.query(
            "SELECT last_seen_at_ms,expires_at_ms FROM v2_authoring.playout_renderer_credentials WHERE workspace_id=$1",
            [fixture.workspaceId],
          )
        ).rows;
      const before = await readCredential();
      expect(Number(before[0]?.last_seen_at_ms)).toBeGreaterThan(0);
      expect(Number(before[0]?.expires_at_ms)).toBeGreaterThan(
        Date.now() + 60_000,
      );
      expect((await renderer("GET", "events")).statusCode).toBe(200);
      expect(await readCredential()).toEqual(before);
    } finally {
      await instrumented.close();
    }
  });
  it("connects without login and preserves the same URL through force stop and a new session", async () => {
    const key = (await programLink()).key;
    expect((await programLink()).key).toBe(key);
    session = (await lease("claim")).json().session;
    const old = await programConnect(key);
    await apply((await execute()).json().command);
    const stopped = await request("POST", `${sessionPath()}/force-stop`, {
      controllerId: firstController,
      expectedEpoch: session.lease.epoch,
    });
    expect(stopped.statusCode, stopped.body).toBe(200);
    expect((await renderer("GET", "sync", undefined, old)).statusCode).toBe(
      401,
    );
    expect((await attach(key)).json().credential).toBeNull();
    await establish();
    session = (await lease("claim")).json().session;
    await programConnect(key);
    expect(session.observed.snapshot.layers).toHaveLength(0);
    await apply((await execute()).json().command);
    expect(session.observed.snapshot.layers.length).toBeGreaterThan(0);
    expect((await programLink()).key).toBe(key);
  });
  it("keeps two browsers independent, restores a reloaded browser and reports each receipt", async () => {
    const key = (await programLink()).key;
    session = (await lease("claim")).json().session;
    const first = await programConnect(key);
    const second = await programConnect(key);
    expect(first).not.toBe(second);
    expect((await renderer("GET", "sync", undefined, first)).statusCode).toBe(
      200,
    );
    await apply((await execute()).json().command);
    const sync = await renderer("GET", "sync", undefined, first);
    expect(sync.statusCode, sync.body).toBe(200);
    expect(sync.json().directive.kind).toBe("restore");
    const status = await request("GET", linkPath());
    expect(status.json().connections).toHaveLength(2);
    expect(
      status
        .json()
        .connections.filter(
          (c: { sequence: number }) => c.sequence === session.progress,
        ),
    ).toHaveLength(1);
    await renderer(
      "POST",
      "applied",
      {
        kind: "restore",
        bootId,
        generation,
        sequence: session.progress,
        snapshotHash: session.observed.hash,
      },
      first,
    );
    expect(
      (await request("GET", linkPath()))
        .json()
        .connections.filter(
          (c: { sequence: number }) => c.sequence === session.progress,
        ),
    ).toHaveLength(2);
    // An unrelated account's logout/revision change cannot revoke the output link.
    await pool.query(
      "UPDATE v2_authoring.memberships SET authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect((await renderer("GET", "sync", undefined, first)).statusCode).toBe(
      200,
    );
  });
  it("allows handoff without rotating output credentials or stopping the current screen", async () => {
    const key = (await programLink()).key;
    session = (await lease("claim")).json().session;
    const token = await programConnect(key);
    await apply((await execute()).json().command);
    const previous = session.observed.hash;
    await lease("join", "second", {}, "other-editor");
    const transfer = await lease("transfer", firstController, {
      targetControllerId: "second",
      expectedEpoch: session.lease.epoch,
    });
    expect(transfer.statusCode, transfer.body).toBe(200);
    const sync = await renderer("GET", "sync", undefined, token);
    expect(sync.statusCode, sync.body).toBe(200);
    expect(sync.json().session.observed.hash).toBe(previous);
    expect((await programLink()).key).toBe(key);
  });
  it("rejects wrong scope, user management via output keys, and explicitly revoked URLs", async () => {
    const key = (await programLink()).key;
    expect(
      (await request("POST", linkPath(), { profile: "hd" }, "viewer"))
        .statusCode,
    ).toBe(403);
    expect((await attach("x".repeat(43))).statusCode).toBe(401);
    expect((await attach(key, randomUUID(), "uhd")).statusCode).toBe(401);
    expect(
      (await attach(key, randomUUID(), "hd", "wrong-project")).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url: fixture.base + path(),
          headers: { authorization: `Bearer ${key}` },
        })
      ).statusCode,
    ).toBe(401);
    session = (await lease("claim")).json().session;
    const token = await programConnect(key);
    const revoked = await app.inject({
      method: "DELETE",
      url: `${fixture.base}${linkPath()}?profile=hd`,
      headers: { authorization: "Bearer fixture-editor" },
    });
    checkPlayoutSessionWire("DELETE", `${fixture.base}${linkPath()}`, revoked);
    expect(revoked.statusCode, revoked.body).toBe(200);
    expect((await attach(key)).statusCode).toBe(401);
    expect((await renderer("GET", "sync", undefined, token)).statusCode).toBe(
      401,
    );
    const fresh = (await programLink()).key;
    expect(fresh).not.toBe(key);
    await programConnect(fresh);
  });
  it("keeps a failing extra browser from cancelling a healthy output and disallows global reboot", async () => {
    const key = (await programLink()).key;
    session = (await lease("claim")).json().session;
    const first = await programConnect(key);
    await programConnect(key);
    const command = (await execute()).json().command as PlayoutExecutionCommand;
    expect(
      (
        await renderer(
          "POST",
          "failed",
          { ...report(command), reason: "render_failed" },
          first,
        )
      ).statusCode,
    ).toBe(200);
    expect(
      (await request("GET", sessionPath())).json().session.pendingCommandId,
    ).toBe(command.id);
    await apply(command);
    expect(session.observed.snapshot.layers.length).toBeGreaterThan(0);
    expect(
      (await renderer("POST", "reboot", { bootId: randomUUID() }, first))
        .statusCode,
    ).toBe(409);
    expect((await renderer("GET", "sync")).statusCode).toBe(200);
  });
  it("restores blank after API startup cleanup using the existing output connection", async () => {
    const key = (await programLink()).key;
    session = (await lease("claim")).json().session;
    await programConnect(key);
    await apply((await execute()).json().command);
    await new PlayoutSessionStore(pool, files).stopOutputsAfterRestart(
      fixture.workspaceId,
    );
    const sync = await renderer("GET", "sync");
    expect(sync.statusCode, sync.body).toBe(200);
    expect(sync.json().directive.command.action.kind).toBe("cut");
    await apply(sync.json().directive.command);
    expect(session.observed.snapshot.layers).toHaveLength(0);
    expect((await programLink()).key).toBe(key);
  });
  it("supersedes pending TAKE/position under Option 3 causal checks, rejects late receipts, and keeps CUT protected", async () => {
    await connect();
    const first = await positionAction();
    const second = await positionAction(true);
    const firstAccepted = await execute(first);
    expect(firstAccepted.statusCode, firstAccepted.body).toBe(202);
    const cmd1 = firstAccepted.json().command as PlayoutExecutionCommand;

    // Default request without supersedePending still returns 409 playout_session_busy.
    const defaultSecond = await execute(second);
    expect(defaultSecond.statusCode).toBe(409);
    expect(defaultSecond.json().error.code).toBe("playout_session_busy");

    // Malformed supersedeCommandId without supersedePending fails 400.
    const bad = await request("POST", `${sessionPath()}/commands`, {
      ...commandBody(second),
      supersedeCommandId: cmd1.id,
    });
    expect(bad.statusCode).toBe(400);

    // Mismatched supersedeCommandId fails 409 conflict.
    const wrongId = await request("POST", `${sessionPath()}/commands`, {
      ...commandBody(second),
      supersedePending: true,
      supersedeCommandId: randomUUID(),
    });
    expect(wrongId.statusCode).toBe(409);
    expect(wrongId.json().error.code).toBe("playout_progress_conflict");

    // Option 3 interrupt succeeds with matching pending causal basis.
    const interrupted = await request("POST", `${sessionPath()}/commands`, {
      ...commandBody(second),
      supersedePending: true,
      supersedeCommandId: cmd1.id,
    });
    expect(interrupted.statusCode, interrupted.body).toBe(202);
    const cmd2 = interrupted.json().command as PlayoutExecutionCommand;
    expect(cmd2.sequence).toBe(cmd1.sequence + 1);
    expect(interrupted.json().session.pendingCommandId).toBe(cmd2.id);
    expect(interrupted.json().session.reconciliationRequired).toBe(false);
    expect(interrupted.json().session.renderer?.restored).toBe(true);
    expect((await getCommand(cmd1)).json().command).toMatchObject({
      status: "unconfirmed",
      reason: "superseded_by_command",
    });

    // Late ready/applied from superseded cmd1 is fenced (409).
    expect((await renderer("POST", "ready", report(cmd1))).statusCode).toBe(
      409,
    );
    expect(
      (
        await renderer("POST", "applied", {
          kind: "command",
          ...report(cmd1),
        })
      ).statusCode,
    ).toBe(409);

    // Apply cmd2 and verify late cmd3 referencing applied cmd2 causal basis also succeeds.
    await apply(cmd2);
    expect(session.progress).toBe(cmd2.sequence);
    const thirdRes = await request("POST", `${sessionPath()}/commands`, {
      controllerId: firstController,
      epoch: session.lease.epoch,
      expectedProgress: cmd1.sequence - 1,
      expectedObservedHash: cmd1.snapshotHash.replace(
        /.$/,
        cmd1.snapshotHash.endsWith("0") ? "1" : "0",
      ),
      expiresAtMs: Date.now() + 20_000,
      supersedePending: true,
      supersedeCommandId: cmd2.id,
      command: first,
    });
    expect(thirdRes.statusCode, thirdRes.body).toBe(202);
    const cmd3 = thirdRes.json().command as PlayoutExecutionCommand;
    await apply(cmd3);

    // Pending CUT can never be superseded (409 playout_session_busy).
    const cutRes = await execute({ kind: "cut" });
    expect(cutRes.statusCode).toBe(202);
    const pendingCut = cutRes.json().command as PlayoutExecutionCommand;
    const blockedByCut = await request("POST", `${sessionPath()}/commands`, {
      ...commandBody(first),
      supersedePending: true,
      supersedeCommandId: pendingCut.id,
    });
    expect(blockedByCut.statusCode).toBe(409);
    expect(blockedByCut.json().error.code).toBe("playout_session_busy");
  });
  it("supports take action in stage and grants inline permit on sync", async () => {
    await connect();
    const takeAction = {
      kind: "take" as const,
      preparationId: preparation.id,
      digest: preparation.digest,
      ...(preparation.candidate.targetBlockId
        ? { targetBlockId: preparation.candidate.targetBlockId }
        : {}),
    };
    const staged = await request("POST", `${sessionPath()}/stage`, {
      controllerId: firstController,
      epoch: session.lease.epoch,
      selection: 1,
      expectedProgress: session.progress,
      expectedObservedHash: session.observed.hash,
      preparationId: preparation.id,
      digest: preparation.digest,
      action: takeAction,
    });
    expect(staged.statusCode, staged.body).toBe(200);
    expect(staged.json().staged).toBe(true);
    const syncWarm = await renderer("GET", "sync");
    expect(syncWarm.statusCode).toBe(200);
    expect(syncWarm.json().stage?.preparationId).toBe(preparation.id);
    const stageReady = await renderer("POST", "stage-ready", {
      bootId,
      generation,
      preparationId: preparation.id,
      digest: preparation.digest,
      snapshotHash: syncWarm.json().stage.snapshotHash,
      action: syncWarm.json().stage.action,
    });
    expect(stageReady.statusCode, stageReady.body).toBe(200);
    const taken = await execute(takeAction);
    expect(taken.statusCode, taken.body).toBe(202);
    const syncCmd = await renderer("GET", "sync");
    expect(syncCmd.statusCode).toBe(200);
    expect(syncCmd.json().directive.kind).toBe("command");
    expect(syncCmd.json().directive.permit).toBeDefined();
  });
});
