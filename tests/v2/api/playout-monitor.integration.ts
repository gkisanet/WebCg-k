import { randomUUID } from "node:crypto";
import {
  buildPlayoutOutputCandidate,
  canonicalJson,
  createPlayoutLease,
  createPlayoutOutputSnapshot,
  createPlayoutSequence,
  type GraphicPublication,
  type GraphicUsage,
  type PlayoutExecutionCommand,
  type PlayoutExecutionSession,
  type PlayoutMonitorDetail,
  type PlayoutMonitorPage,
  type PlayoutOutputAsset,
  type PlayoutOutputPreparation,
  type PlayoutOutputProfile,
  type PlayoutProject,
  playoutLayoutSchema,
  playoutOutputPreparationPayload,
  playoutOutputSnapshotKey,
  takePlayoutOutputSnapshot,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { sha256 } from "../../../apps/api/src/asset-files";
import { createPool, migrate, transaction } from "../../../apps/api/src/db";
import { authoringFixture } from "../fixtures/authoring";
import {
  checkCueWorkflowWire,
  writeCueWorkflowWireCoverage,
} from "../fixtures/cue-workflow-wire-contract";
import {
  nativePlayoutInput,
  nativePlayoutUsage,
} from "../helpers/native-playout";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({ pool, authenticate: fixtureAuthentication });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let publication: GraphicPublication;
const privateObserved = "확인된 출력의 비공개 문구";
const privateDesired = "아직 출력하지 않은 긴급 문구";
const hash = (snapshot: unknown) =>
  sha256(Buffer.from(playoutOutputSnapshotKey(snapshot)));
const request = async (
  route: string,
  actor = "viewer",
  server = app,
  base = fixture.base,
) => {
  const response = await server.inject({
    method: "GET",
    url: base + route,
    headers: { authorization: `Bearer fixture-${actor}` },
  });
  checkCueWorkflowWire("GET", base + route, response);
  return response;
};

const listing = (query = "?outlet=1TV", actor = "viewer", server = app) =>
  request(`/playout-observations${query}`, actor, server);
const detail = (id: string, actor = "other-editor", server = app) =>
  request(`/playout-observations/${encodeURIComponent(id)}`, actor, server);
function page(response: Awaited<ReturnType<typeof listing>>) {
  expect(response.statusCode, response.body).toBe(200);
  return response.json<PlayoutMonitorPage>();
}
function output(response: Awaited<ReturnType<typeof detail>>) {
  expect(response.statusCode, response.body).toBe(200);
  return response.json<PlayoutMonitorDetail>();
}

function preparation(
  project: PlayoutProject,
  sourceItemId: string,
  profile: PlayoutOutputProfile,
): PlayoutOutputPreparation {
  const sequence = project.sequences[0];
  const block = sequence?.blocks.find(
    (entry) => entry.sourceItemId === sourceItemId,
  );
  if (!sequence || !block) throw Error("monitor fixture block missing");
  const candidate = buildPlayoutOutputCandidate(
    project,
    {
      expectedRevision: project.revision,
      sequenceId: sequence.id,
      blockId: block.id,
      profile,
    },
    {
      publications: [publication],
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
      if (!assets.some((asset) => asset.id === descriptor.id))
        assets.push({
          id: descriptor.id,
          revision: descriptor.revision,
          kind: "font",
          descriptor,
          sha256: "1".repeat(64),
          byteLength: 100,
        });
    for (const descriptor of nativePlayoutInput(input).document.assets)
      if (!assets.some((asset) => asset.id === descriptor.id))
        assets.push({
          id: descriptor.id,
          revision: descriptor.revision,
          kind: "image",
          descriptor,
          sha256:
            nativePlayoutInput(input)
              .document.assetFamilies.flatMap((family) => family.variants)
              .find(
                (variant) =>
                  variant.asset.id === descriptor.id &&
                  variant.asset.revision === descriptor.revision,
              )?.sha256 ?? "2".repeat(64),
          byteLength: 100,
        });
  }
  return {
    id: randomUUID(),
    status: "candidate",
    createdAt: new Date().toISOString(),
    candidate,
    assets,
    digest: sha256(
      Buffer.from(playoutOutputPreparationPayload({ candidate, assets })),
    ),
  };
}
async function seedSession(
  id: string,
  outlet: "1TV" | "2TV" = "1TV",
  profile: PlayoutOutputProfile = "hd",
) {
  const usage = (sourceId: string, text: string): GraphicUsage => ({
    ...authoringFixture().usage,
    workspaceId: fixture.workspaceId,
    cuesheetId: "source-cue",
    id: sourceId,
    title: `원본 ${sourceId}`,
    instance: {
      ...nativePlayoutUsage(authoringFixture().usage).instance,
      id: `source-instance-${sourceId}`,
    },
    data: { revision: 1, values: { "title-field": text } },
  });
  const items = [
    usage("observed", privateObserved),
    usage("pending", privateDesired),
  ];
  let serial = 0;
  const sequence = createPlayoutSequence(
    items,
    playoutLayoutSchema.parse({}),
    () => `${id}-${++serial}`,
    undefined,
    `프로젝트 ${id}`,
  );
  const project: PlayoutProject = {
    schemaVersion: 2,
    workspaceId: fixture.workspaceId,
    id,
    title: `프로젝트 ${id}`,
    programId: "weekend",
    revision: 1,
    outlet,
    airDate: "2026-10-03",
    status: "preparing",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    source: {
      cuesheetId: "source-cue",
      title: "제작 큐시트",
      revision: 2,
      capturedAt: new Date().toISOString(),
      items,
    },
    sequences: [sequence],
  };
  const frozen = takePlayoutOutputSnapshot(
    createPlayoutOutputSnapshot({
      workspaceId: fixture.workspaceId,
      projectId: id,
      profile,
    }),
    preparation(project, "observed", profile),
  );
  const now = Date.now();
  const session: PlayoutExecutionSession = {
    identity: {
      workspaceId: fixture.workspaceId,
      projectId: id,
      sessionId: `session-${id}`,
      runId: `run-${id}`,
      outputId: `output-${id}`,
      profile,
      kind: "rehearsal",
      bindingRevision: 1,
    },
    revision: 1,
    sequence: 1,
    progress: 1,
    lease: {
      ...createPlayoutLease(),
      claimed: true,
      epoch: 1,
      holder: { actorId: "editor", controllerId: "controller" },
      expiresAtMs: now - 100,
    },
    armedSequence: { id: sequence.id, revision: 1, projectRevision: 1 },
    desired: { hash: hash(frozen), snapshot: structuredClone(frozen) },
    observed: {
      hash: hash(frozen),
      snapshot: frozen,
      sequence: 1,
      bootId: `boot-${id}`,
      confirmedAtMs: now,
    },
    pendingCommandId: null,
    reconciliationRequired: false,
    renderer: {
      bootId: `boot-${id}`,
      generation: 1,
      lastSeenAtMs: now,
      restored: true,
    },
    createdAtMs: now,
  };
  await pool.query(
    "INSERT INTO v2_authoring.playout_preparations(workspace_id,id,revision,document) VALUES($1,$2,1,$3::jsonb)",
    [fixture.workspaceId, id, JSON.stringify(project)],
  );
  await pool.query(
    "INSERT INTO v2_authoring.playout_sessions(workspace_id,project_id,id,profile,document) VALUES($1,$2,$3,$4,$5::jsonb)",
    [
      fixture.workspaceId,
      id,
      session.identity.sessionId,
      profile,
      JSON.stringify(session),
    ],
  );
  await pool.query(
    "INSERT INTO v2_authoring.playout_renderer_credentials(token_hash,workspace_id,session_id,issuer_actor_id,authority_revision,boot_id,generation,expires_at_ms) VALUES($1,$2,$3,'editor',0,$4,1,$5)",
    [
      sha256(Buffer.from(`monitor-secret-${fixture.workspaceId}-${id}`)),
      fixture.workspaceId,
      session.identity.sessionId,
      session.renderer?.bootId,
      now + 60_000,
    ],
  );
  return { project, session };
}
const saveSession = (session: PlayoutExecutionSession) =>
  pool.query(
    "UPDATE v2_authoring.playout_sessions SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, session.identity.sessionId, JSON.stringify(session)],
  );
async function pendingTake(record: Awaited<ReturnType<typeof seedSession>>) {
  const { project, session } = record;
  const prepared = preparation(project, "pending", session.identity.profile);
  const snapshot = takePlayoutOutputSnapshot(
    session.observed.snapshot,
    prepared,
  );
  const now = Date.now();
  const command: PlayoutExecutionCommand = {
    id: `pending-${project.id}`,
    sequence: 2,
    actorId: "editor",
    controllerId: "controller",
    epoch: 1,
    authorityRevision: 0,
    action: {
      kind: "take",
      preparationId: prepared.id,
      digest: prepared.digest,
    },
    status: "accepted",
    acceptedAtMs: now,
    expiresAtMs: now + 15_000,
    snapshotHash: hash(snapshot),
    snapshot,
    rendererBootId: null,
    rendererGeneration: null,
    readyAtMs: null,
    applyUntilMs: null,
    appliedAtMs: null,
    failedAtMs: null,
    reason: null,
  };
  await pool.query(
    "INSERT INTO v2_authoring.playout_execution_commands(workspace_id,session_id,id,sequence,document) VALUES($1,$2,$3,2,$4::jsonb)",
    [
      fixture.workspaceId,
      session.identity.sessionId,
      command.id,
      JSON.stringify(command),
    ],
  );
  session.sequence = 2;
  session.pendingCommandId = command.id;
  session.desired = { hash: command.snapshotHash, snapshot };
  await saveSession(session);
  return command;
}
function interceptQueries(
  intercept: (phase: "before" | "after", sql: string) => Promise<void>,
) {
  return new Proxy(pool, {
    get(target, name) {
      if (name === "connect")
        return async () => {
          const client = await target.connect();
          return new Proxy(client, {
            get(connection, property) {
              if (property === "query")
                return async (sql: string, parameters?: unknown[]) => {
                  await intercept("before", sql);
                  const result = await connection.query(sql, parameters);
                  await intercept("after", sql);
                  return result;
                };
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
}
async function executionState() {
  const state: Record<string, unknown> = {};
  for (const table of [
    "playout_preparations",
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
        `SELECT to_jsonb(r) AS value FROM v2_authoring.${table} r WHERE workspace_id=$1 ORDER BY to_jsonb(r)::text COLLATE "C"`,
        [fixture.workspaceId],
      )
    ).rows;
  return state;
}
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.rehearse') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read']::text[] WHERE workspace_id=$1 AND actor_id='viewer'",
    [fixture.workspaceId],
  );
  const headers = {
    authorization: "Bearer fixture-editor",
    "idempotency-key": randomUUID(),
  };
  const created = await app.inject({
    method: "POST",
    url: `${fixture.base}/drafts`,
    headers,
    payload: { draft: fixture.draft },
  });
  expect(created.statusCode, created.body).toBe(201);
  const published = await app.inject({
    method: "POST",
    url: `${fixture.base}/drafts/${fixture.draft.id}/publish`,
    headers: { ...headers, "idempotency-key": randomUUID() },
    payload: { expectedRevision: 1 },
  });
  expect(published.statusCode, published.body).toBe(201);
  publication = published.json().publication;
});
afterAll(async () => {
  writeCueWorkflowWireCoverage("monitor");
  await app.close();
  await pool.end();
});

describe("read-only multi-project PGM observations", () => {
  it("excludes archived projects before pagination and rejects direct observation until restored", async () => {
    const archived = await seedSession("archived");
    await seedSession("active");
    await pool.query(
      "INSERT INTO v2_authoring.resource_lifecycle(workspace_id,kind,resource_id,revision,archived_at,actor_id) VALUES($1,'project',$2,1,now(),'editor')",
      [fixture.workspaceId, archived.project.id],
    );
    expect(page(await listing()).items.map((item) => item.project.id)).toEqual([
      "active",
    ]);
    expect((await detail(archived.session.identity.sessionId)).statusCode).toBe(
      404,
    );
    await pool.query(
      "UPDATE v2_authoring.resource_lifecycle SET archived_at=NULL,revision=revision+1 WHERE workspace_id=$1 AND kind='project' AND resource_id=$2",
      [fixture.workspaceId, archived.project.id],
    );
    expect(
      page(await listing())
        .items.map((item) => item.project.id)
        .sort(),
    ).toEqual(["active", "archived"]);
    expect((await detail(archived.session.identity.sessionId)).statusCode).toBe(
      200,
    );
  });
  it("allows metadata with draft.read alone, requires both read and asset.use for frozen inputs, and never grants execution authority", async () => {
    const { session } = await seedSession("a");
    expect(page(await listing()).items).toHaveLength(1);
    expect(
      (await detail(session.identity.sessionId, "viewer")).statusCode,
    ).toBe(403);
    expect(
      output(await detail(session.identity.sessionId)).snapshot.layers,
    ).toHaveLength(1);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${fixture.base}/playout-projects/a/sessions/${session.identity.sessionId}/lease`,
          headers: {
            authorization: "Bearer fixture-other-editor",
            "idempotency-key": randomUUID(),
          },
          payload: { kind: "join", controllerId: "readonly-observer" },
        })
      ).statusCode,
    ).toBe(403);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY['asset.use']::text[] WHERE workspace_id=$1 AND actor_id='viewer'",
      [fixture.workspaceId],
    );
    expect((await listing()).statusCode).toBe(403);
    expect(
      (await detail(session.identity.sessionId, "viewer")).statusCode,
    ).toBe(403);
  });
  it("returns only minimal metadata, with confirmed output despite an expired main lease", async () => {
    const { session } = await seedSession("a");
    const result = page(await listing());
    expect(result.workspaceId).toBe(fixture.workspaceId);
    expect(result.outlet).toBe("1TV");
    expect(result.nextCursor).toBeNull();
    expect(result.serverNowMs).toBeGreaterThanOrEqual(
      session.observed.confirmedAtMs ?? 0,
    );
    const summary = result.items[0];
    expect(summary?.confirmation.state).toBe("confirmed");
    expect(summary?.observed).toEqual({
      hash: session.observed.hash,
      sequence: 1,
      bootId: session.observed.bootId,
      layerCount: 1,
    });
    expect(summary?.project).toEqual({
      id: "a",
      title: "프로젝트 a",
      outlet: "1TV",
      programId: "weekend",
      airDate: "2026-10-03",
      sourceCuesheetId: "source-cue",
    });
    expect(Object.keys(summary ?? {}).sort()).toEqual([
      "confirmation",
      "identity",
      "issuedSequence",
      "observed",
      "pending",
      "progress",
      "project",
      "sessionRevision",
    ]);
    const body = canonicalJson(result);
    for (const key of [
      privateObserved,
      privateDesired,
      '"snapshot"',
      '"input"',
      '"document"',
      '"assets"',
      '"descriptor"',
      '"lease"',
      '"controllerId"',
      '"actorId"',
      '"token_hash"',
      '"rendererToken"',
      '"renderer_valid_until_ms"',
    ])
      expect(body).not.toContain(key);
  });
  it("keeps pending TAKE and latest project inputs separate from the confirmed frozen snapshot", async () => {
    const record = await seedSession("a");
    const frozen = structuredClone(record.session.observed.snapshot);
    const command = await pendingTake(record);
    record.project.revision = 2;
    record.project.title = "수정된 프로젝트 이름";
    const latest = record.project.sequences[0]?.blocks.find(
      (block) => block.sourceItemId === "observed",
    );
    if (!latest) throw Error("monitor fixture missing latest block");
    nativePlayoutUsage(latest.usage).data.values["title-field"] =
      "최신 프로젝트의 또 다른 문구";
    latest.startGu += 20;
    await pool.query(
      "UPDATE v2_authoring.playout_preparations SET revision=2,document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, record.project.id, JSON.stringify(record.project)],
    );
    const summary = page(await listing()).items[0];
    const actual = output(await detail(record.session.identity.sessionId));
    expect(summary?.project.title).toBe(record.project.title);
    expect(summary?.progress).toBe(1);
    expect(summary?.issuedSequence).toBe(2);
    expect(summary?.pending).toEqual({
      id: command.id,
      sequence: 2,
      status: "accepted",
      kind: "take",
      acceptedAtMs: command.acceptedAtMs,
    });
    expect(actual.observation).toEqual(summary);
    expect(actual.snapshot).toEqual(frozen);
    expect(
      nativePlayoutInput(actual.snapshot.layers[0]?.input).document,
    ).toEqual(nativePlayoutInput(frozen.layers[0]?.input).document);
    expect(actual.snapshot.assets.length).toBeGreaterThan(0);
    expect(canonicalJson(actual)).toContain(privateObserved);
    for (const value of [
      privateDesired,
      "최신 프로젝트의 또 다른 문구",
      '"desired"',
      '"lease"',
      '"controllerId"',
      '"rendererToken"',
      '"token_hash"',
    ])
      expect(canonicalJson(actual)).not.toContain(value);
  });
  it("does not mutate leases, controller heartbeats, commands, renderer grants, project revisions or operation/audit records", async () => {
    const record = await seedSession("a");
    await pendingTake(record);
    await pool.query(
      "INSERT INTO v2_authoring.playout_controllers(workspace_id,session_id,id,actor_id,authority_revision,last_seen_at_ms) VALUES($1,$2,'controller','editor',0,321)",
      [fixture.workspaceId, record.session.identity.sessionId],
    );
    const before = await executionState();
    page(await listing());
    output(await detail(record.session.identity.sessionId));
    expect(await executionState()).toEqual(before);
  });
  it("discovers only sessions in the requested outlet, while preserving distinct runs and fixed HD/UHD profiles", async () => {
    const hd = await seedSession("a");
    const uhd = await seedSession("b", "1TV", "uhd");
    const otherOutlet = await seedSession("c", "2TV");
    const first = page(await listing());
    expect(first.items.map((item) => item.identity.sessionId)).toEqual([
      hd.session.identity.sessionId,
      uhd.session.identity.sessionId,
    ]);
    expect(first.items.map((item) => item.identity.profile)).toEqual([
      "hd",
      "uhd",
    ]);
    expect(new Set(first.items.map((item) => item.identity.runId)).size).toBe(
      2,
    );
    expect(
      page(await listing("?outlet=2TV")).items[0]?.identity.sessionId,
    ).toBe(otherOutlet.session.identity.sessionId);
    const uhdSnapshot = output(await detail(uhd.session.identity.sessionId));
    expect(uhdSnapshot.snapshot.profile).toBe("uhd");
    expect(
      nativePlayoutInput(uhdSnapshot.snapshot.layers[0]?.input).output,
    ).toMatchObject({
      width: 3840,
      height: 2160,
    });
    expect(canonicalJson(first)).not.toContain('"composition"');
  });
  it("isolates identical project/session IDs in a different workspace and refuses unknown or inaccessible details", async () => {
    const record = await seedSession("a");
    const foreign = await seedWorkspace(pool);
    await pool.query(
      "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id='viewer'",
      [foreign.workspaceId],
    );
    const moveWorkspace = <T>(value: T): T =>
      JSON.parse(
        canonicalJson(value).replaceAll(
          fixture.workspaceId,
          foreign.workspaceId,
        ),
      );
    const project = moveWorkspace(record.project);
    const session = moveWorkspace(record.session);
    project.title = "다른 공간의 비공개 프로젝트";
    session.observed.hash = hash(session.observed.snapshot);
    session.desired.hash = hash(session.desired.snapshot);
    await pool.query(
      "INSERT INTO v2_authoring.playout_preparations(workspace_id,id,revision,document) VALUES($1,$2,1,$3::jsonb)",
      [foreign.workspaceId, project.id, JSON.stringify(project)],
    );
    await pool.query(
      "INSERT INTO v2_authoring.playout_sessions(workspace_id,project_id,id,profile,document) VALUES($1,$2,$3,'hd',$4::jsonb)",
      [
        foreign.workspaceId,
        project.id,
        session.identity.sessionId,
        JSON.stringify(session),
      ],
    );
    expect(page(await listing()).items).toHaveLength(1);
    const local = output(await detail(session.identity.sessionId));
    expect(local.snapshot.workspaceId).toBe(fixture.workspaceId);
    expect(canonicalJson(local)).not.toContain(project.title);
    expect((await detail("missing-session")).statusCode).toBe(404);
    expect(
      (
        await request(
          `/playout-observations/${session.identity.sessionId}`,
          "viewer",
          app,
          foreign.base,
        )
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          url: `${fixture.base}/playout-observations?outlet=1TV`,
        })
      ).statusCode,
    ).toBe(401);
  });
  it("does not fabricate a session for a prepared project and distinguishes confirmed empty output", async () => {
    expect(page(await listing()).items).toHaveLength(0);
    const record = await seedSession("a");
    await pool.query(
      "DELETE FROM v2_authoring.playout_renderer_credentials WHERE workspace_id=$1",
      [fixture.workspaceId],
    );
    await pool.query(
      "DELETE FROM v2_authoring.playout_sessions WHERE workspace_id=$1",
      [fixture.workspaceId],
    );
    expect(page(await listing()).items).toHaveLength(0);
    const empty = createPlayoutOutputSnapshot({
      workspaceId: fixture.workspaceId,
      projectId: record.project.id,
      profile: "hd",
    });
    record.session.desired = { hash: hash(empty), snapshot: empty };
    record.session.observed = {
      ...record.session.observed,
      hash: hash(empty),
      snapshot: empty,
    };
    await pool.query(
      "INSERT INTO v2_authoring.playout_sessions(workspace_id,project_id,id,profile,document) VALUES($1,$2,$3,'hd',$4::jsonb)",
      [
        fixture.workspaceId,
        record.project.id,
        record.session.identity.sessionId,
        JSON.stringify(record.session),
      ],
    );
    await pool.query(
      "INSERT INTO v2_authoring.playout_renderer_credentials(token_hash,workspace_id,session_id,issuer_actor_id,authority_revision,boot_id,generation,expires_at_ms) VALUES($1,$2,$3,'editor',0,$4,1,$5)",
      [
        sha256(Buffer.from(`empty-${fixture.workspaceId}`)),
        fixture.workspaceId,
        record.session.identity.sessionId,
        record.session.renderer?.bootId,
        Date.now() + 60_000,
      ],
    );
    expect(page(await listing()).items[0]).toMatchObject({
      confirmation: { state: "confirmed" },
      observed: { layerCount: 0 },
    });
    expect(
      output(await detail(record.session.identity.sessionId)).snapshot,
    ).toEqual(empty);
  });
  it("paginates at 25 binary-sorted session IDs without duplicates or cross-outlet cursor contamination", async () => {
    for (const id of [
      "Z",
      "a",
      ...Array.from(
        { length: 25 },
        (_, i) => `p-${String(i).padStart(2, "0")}`,
      ),
    ])
      await seedSession(id);
    await seedSession("0-other-outlet", "2TV");
    const first = page(await listing());
    expect(first.items).toHaveLength(25);
    expect(first.nextCursor).toBe(first.items.at(-1)?.identity.sessionId);
    const last = page(
      await listing(
        `?outlet=1TV&after=${encodeURIComponent(first.nextCursor ?? "")}`,
      ),
    );
    expect(last.items).toHaveLength(2);
    expect(last.nextCursor).toBeNull();
    const ids = [...first.items, ...last.items].map(
      (item) => item.identity.sessionId,
    );
    expect(new Set(ids).size).toBe(27);
    expect(ids).toEqual([...ids].sort());
    expect(ids).not.toContain("session-0-other-outlet");
    expect(page(await listing("?outlet=1TV&after=zzzz")).items).toHaveLength(0);
  });
  it("rejects missing/invalid outlet, empty cursor, caller approval and unknown selection/profile parameters", async () => {
    const record = await seedSession("a");
    for (const query of [
      "",
      "?outlet=invalid",
      "?outlet=1TV&after=",
      "?outlet=1TV&approved=true",
      "?outlet=1TV&projectId=a",
      "?outlet=1TV&profile=hd",
      "?outlet=1TV&workspaceId=forged",
      "?outlet=1TV&limit=10000",
    ])
      expect((await listing(query)).statusCode, query).toBe(400);
    expect(
      (
        await request(
          `/playout-observations/${record.session.identity.sessionId}?approved=true`,
          "other-editor",
        )
      ).statusCode,
    ).toBe(400);
  });
  it.each([
    "stale",
    "restoring",
    "reconciliation_required",
    "never_confirmed",
    "clock_mismatch",
    "renderer_not_connected",
  ] as const)(
    "preserves the last frozen frame and reports %s instead of asserting output stopped",
    async (reason) => {
      const record = await seedSession("a");
      if (reason === "stale")
        record.session.observed.confirmedAtMs = Date.now() - 20_000;
      else if (reason === "restoring") {
        if (!record.session.renderer) throw Error("fixture renderer missing");
        record.session.renderer.restored = false;
      } else if (reason === "reconciliation_required")
        record.session.reconciliationRequired = true;
      else if (reason === "never_confirmed")
        record.session.observed.confirmedAtMs = null;
      else if (reason === "clock_mismatch")
        record.session.observed.confirmedAtMs = Date.now() + 60_000;
      else record.session.renderer = null;
      await saveSession(record.session);
      const expectedConfirmation = {
        state:
          reason === "renderer_not_connected" ? "unconnected" : "unconfirmed",
        reason,
        lastConfirmedAtMs: record.session.observed.confirmedAtMs,
      };
      expect(page(await listing()).items[0]?.confirmation).toEqual(
        expectedConfirmation,
      );
      const actual = output(await detail(record.session.identity.sessionId));
      expect(actual.observation.confirmation).toEqual(expectedConfirmation);
      expect(actual.snapshot).toEqual(record.session.observed.snapshot);
    },
  );
  it.each([
    "revoked",
    "expired",
    "issuer-revision",
    "issuer-rehearsal-grant",
    "issuer-read-grant",
    "boot",
    "generation",
  ] as const)(
    "reports unavailable renderer authority after %s without leaking or replacing frozen output",
    async (kind) => {
      const record = await seedSession("a");
      if (kind === "revoked")
        await pool.query(
          "UPDATE v2_authoring.playout_renderer_credentials SET revoked=true WHERE workspace_id=$1",
          [fixture.workspaceId],
        );
      else if (kind === "expired")
        await pool.query(
          "UPDATE v2_authoring.playout_renderer_credentials SET expires_at_ms=1 WHERE workspace_id=$1",
          [fixture.workspaceId],
        );
      else if (kind === "issuer-revision")
        await pool.query(
          "UPDATE v2_authoring.memberships SET authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id='editor'",
          [fixture.workspaceId],
        );
      else if (
        kind === "issuer-rehearsal-grant" ||
        kind === "issuer-read-grant"
      )
        await pool.query(
          "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,$2) WHERE workspace_id=$1 AND actor_id='editor'",
          [
            fixture.workspaceId,
            kind === "issuer-read-grant" ? "draft.read" : "playout.rehearse",
          ],
        );
      else if (kind === "boot")
        await pool.query(
          "UPDATE v2_authoring.playout_renderer_credentials SET boot_id='previous-boot' WHERE workspace_id=$1",
          [fixture.workspaceId],
        );
      else
        await pool.query(
          "UPDATE v2_authoring.playout_renderer_credentials SET generation=2 WHERE workspace_id=$1",
          [fixture.workspaceId],
        );
      const confirmation = {
        state: "unconfirmed",
        reason: "renderer_authority_unavailable",
      };
      expect(page(await listing()).items[0]?.confirmation).toMatchObject(
        confirmation,
      );
      const actual = output(await detail(record.session.identity.sessionId));
      expect(actual.observation.confirmation).toMatchObject(confirmation);
      expect(actual.snapshot).toEqual(record.session.observed.snapshot);
    },
  );
  it.each([
    "observed-hash",
    "desired-hash",
    "observed-workspace",
    "project-block-schema",
    "missing-pending",
    "pending-hash",
    "pending-workspace",
  ] as const)(
    "fails closed with 503 for corrupt %s rather than rendering or exposing a partial state",
    async (kind) => {
      const record = await seedSession("a");
      if (kind === "observed-hash")
        record.session.observed.hash = "0".repeat(64);
      else if (kind === "desired-hash")
        record.session.desired.hash = "0".repeat(64);
      else if (kind === "observed-workspace") {
        record.session.observed.snapshot = createPlayoutOutputSnapshot({
          workspaceId: "different-workspace",
          projectId: record.project.id,
          profile: "hd",
        });
        record.session.observed.hash = hash(record.session.observed.snapshot);
      } else if (kind === "project-block-schema") {
        const block = record.project.sequences[0]?.blocks[0];
        if (!block) throw Error("fixture block missing");
        block.widthGu = 1;
        await pool.query(
          "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
          [
            fixture.workspaceId,
            record.project.id,
            JSON.stringify(record.project),
          ],
        );
      } else if (kind === "missing-pending")
        record.session.pendingCommandId = "missing-command";
      else {
        const command = await pendingTake(record);
        if (kind === "pending-hash") command.snapshotHash = "0".repeat(64);
        else {
          command.snapshot = createPlayoutOutputSnapshot({
            workspaceId: "different-workspace",
            projectId: record.project.id,
            profile: "hd",
          });
          command.snapshotHash = hash(command.snapshot);
        }
        await pool.query(
          "UPDATE v2_authoring.playout_execution_commands SET document=$4::jsonb WHERE workspace_id=$1 AND session_id=$2 AND id=$3",
          [
            fixture.workspaceId,
            record.session.identity.sessionId,
            command.id,
            JSON.stringify(command),
          ],
        );
      }
      await saveSession(record.session);
      const summary = await listing();
      expect(summary.statusCode, summary.body).toBe(503);
      expect(summary.json()).not.toHaveProperty("items");
      const snapshot = await detail(record.session.identity.sessionId);
      expect(snapshot.statusCode, snapshot.body).toBe(503);
      expect(snapshot.json()).not.toHaveProperty("snapshot");
      expect(snapshot.body).not.toContain(privateObserved);
    },
  );
  it.each(["observation-ttl", "credential-expiry"] as const)(
    "samples the final response clock after a held detail read for %s",
    async (kind) => {
      const record = await seedSession("a");
      const now = Number(
        (
          await pool.query(
            "SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms",
          )
        ).rows[0]?.ms,
      );
      record.session.observed.confirmedAtMs = now - 9_900;
      await saveSession(record.session);
      if (kind === "credential-expiry")
        await pool.query(
          "UPDATE v2_authoring.playout_renderer_credentials SET expires_at_ms=$2 WHERE workspace_id=$1",
          [fixture.workspaceId, now + 100],
        );
      let gateAtMs = 0;
      const delayedApp = createApi({
        pool: interceptQueries(async (phase, sql) => {
          if (
            phase !== "after" ||
            !sql.startsWith("SELECT p.document AS project")
          )
            return;
          gateAtMs = Number(
            (
              await pool.query(
                "SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms",
              )
            ).rows[0]?.ms,
          );
          await new Promise<void>((resolve) => setTimeout(resolve, 200));
        }),
        authenticate: fixtureAuthentication,
      });
      try {
        const actual = output(
          await detail(
            record.session.identity.sessionId,
            "other-editor",
            delayedApp,
          ),
        );
        expect(gateAtMs).toBeGreaterThan(0);
        expect(actual.serverNowMs).toBeGreaterThanOrEqual(gateAtMs + 150);
        expect(actual.observation.confirmation).toMatchObject({
          state: "unconfirmed",
          reason:
            kind === "credential-expiry"
              ? "renderer_authority_unavailable"
              : "stale",
        });
        expect(actual.snapshot).toEqual(record.session.observed.snapshot);
      } finally {
        await delayedApp.close();
      }
    },
  );
  it("reads metadata, frozen output and renderer authority from one snapshot during a concurrent committed edit", async () => {
    const record = await seedSession("a");
    const original = structuredClone(record.session);
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const concurrentApp = createApi({
      pool: interceptQueries(async (phase, sql) => {
        if (
          phase === "before" &&
          sql.startsWith("SELECT p.document AS project")
        ) {
          enter();
          await wait;
        }
      }),
      authenticate: fixtureAuthentication,
    });
    const reading = detail(
      record.session.identity.sessionId,
      "other-editor",
      concurrentApp,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        entered,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(Error("Monitor read did not enter its MVCC gate.")),
            2_000,
          );
        }),
      ]);
      const blank = createPlayoutOutputSnapshot({
        workspaceId: fixture.workspaceId,
        projectId: record.project.id,
        profile: "hd",
      });
      record.project.revision = 2;
      record.project.title = "같이 커밋된 새 프로젝트 이름";
      record.session.revision = 2;
      record.session.observed = {
        ...record.session.observed,
        hash: hash(blank),
        snapshot: blank,
      };
      record.session.desired = { hash: hash(blank), snapshot: blank };
      await transaction(pool, async (client) => {
        await client.query(
          "UPDATE v2_authoring.playout_preparations SET revision=2,document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
          [
            fixture.workspaceId,
            record.project.id,
            JSON.stringify(record.project),
          ],
        );
        await client.query(
          "UPDATE v2_authoring.playout_sessions SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
          [
            fixture.workspaceId,
            record.session.identity.sessionId,
            JSON.stringify(record.session),
          ],
        );
        await client.query(
          "UPDATE v2_authoring.playout_renderer_credentials SET revoked=true WHERE workspace_id=$1",
          [fixture.workspaceId],
        );
      });
      release();
      const old = output(await reading);
      expect(old.observation.project.title).toBe("프로젝트 a");
      expect(old.observation.sessionRevision).toBe(1);
      expect(old.observation.confirmation.state).toBe("confirmed");
      expect(old.snapshot).toEqual(original.observed.snapshot);
      const fresh = output(await detail(record.session.identity.sessionId));
      expect(fresh.observation.project.title).toBe(record.project.title);
      expect(fresh.observation.sessionRevision).toBe(2);
      expect(fresh.observation.confirmation.reason).toBe(
        "renderer_authority_unavailable",
      );
      expect(fresh.snapshot).toEqual(blank);
    } finally {
      if (timer) clearTimeout(timer);
      release();
      await reading;
      await concurrentApp.close();
    }
  });
});
