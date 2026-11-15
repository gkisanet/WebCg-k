import { randomUUID } from "node:crypto";
import {
  buildPlayoutOutputCandidate,
  type CuesheetItem,
  type CuesheetPlayoutStatus,
  canonicalJson,
  copyPlayoutSequence,
  createPlayoutLease,
  createPlayoutOutputSnapshot,
  createPlayoutSequence,
  type GraphicPublication,
  type GraphicUsage,
  type PlayoutExecutionCommand,
  type PlayoutExecutionSession,
  type PlayoutOutputAsset,
  type PlayoutOutputPreparation,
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
import { newSection } from "../../../apps/studio/src/services/usage";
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
let items: CuesheetItem[];
const cueId = "cue";
const hash = (snapshot: unknown) =>
  sha256(Buffer.from(playoutOutputSnapshotKey(snapshot)));
const request = async (
  method: "GET" | "POST" | "PUT",
  route: string,
  payload?: object,
  actor = "editor",
  server = app,
) => {
  const response = await server.inject({
    method,
    url: fixture.base + route,
    headers: {
      authorization: `Bearer fixture-${actor}`,
      "idempotency-key": randomUUID(),
    },
    ...(payload ? { payload } : {}),
  });
  checkCueWorkflowWire(method, fixture.base + route, response);
  return response;
};

const status = (query = "", actor = "viewer", server = app) =>
  request(
    "GET",
    `/cuesheets/${cueId}/playout-status${query}`,
    undefined,
    actor,
    server,
  );
const expected = (response: Awaited<ReturnType<typeof status>>) => {
  expect(response.statusCode, response.body).toBe(200);
  return response.json<CuesheetPlayoutStatus>();
};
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

function fixedPreparation(
  project: PlayoutProject,
  sourceItemId = "child",
  sequence = project.sequences[0],
): PlayoutOutputPreparation {
  if (!sequence) throw Error("fixture sequence missing");
  const selected = sequence.blocks.find(
    (block) => block.sourceItemId === sourceItemId,
  );
  if (!selected) throw Error("fixture block missing");
  const candidate = buildPlayoutOutputCandidate(
    project,
    {
      expectedRevision: project.revision,
      sequenceId: sequence.id,
      blockId: selected.id,
      profile: "hd",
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
async function seedSession(id: string, copied = false) {
  let no = 0;
  const nextId = () => `${id}-${++no}`;
  const sequence = createPlayoutSequence(
    items,
    playoutLayoutSchema.parse({}),
    nextId,
    undefined,
    `프로젝트 ${id}`,
  );
  const project: PlayoutProject = {
    schemaVersion: 2,
    workspaceId: fixture.workspaceId,
    id,
    title: `프로젝트 ${id}`,
    programId: null,
    revision: 1,
    outlet: "1TV",
    airDate: null,
    status: "preparing",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    source: {
      cuesheetId: cueId,
      title: "제작 큐시트",
      revision: 2,
      capturedAt: new Date().toISOString(),
      items: structuredClone(items),
    },
    sequences: copied
      ? [sequence, copyPlayoutSequence(sequence, "사용자 복제", nextId)]
      : [sequence],
  };
  const chosen = copied ? project.sequences[1] : sequence;
  const prepared = fixedPreparation(project, "child", chosen);
  const snapshot = takePlayoutOutputSnapshot(
    createPlayoutOutputSnapshot({
      workspaceId: fixture.workspaceId,
      projectId: id,
      profile: "hd",
    }),
    prepared,
  );
  const now = Date.now();
  const session: PlayoutExecutionSession = {
    identity: {
      workspaceId: fixture.workspaceId,
      projectId: id,
      sessionId: `session-${id}`,
      runId: `run-${id}`,
      outputId: `output-${id}`,
      profile: "hd",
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
    armedSequence: {
      id: chosen?.id ?? sequence.id,
      revision: 1,
      projectRevision: 1,
    },
    desired: { hash: hash(snapshot), snapshot: structuredClone(snapshot) },
    observed: {
      hash: hash(snapshot),
      snapshot,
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
    "INSERT INTO v2_authoring.playout_sessions(workspace_id,project_id,id,profile,document) VALUES($1,$2,$3,'hd',$4::jsonb)",
    [
      fixture.workspaceId,
      id,
      session.identity.sessionId,
      JSON.stringify(session),
    ],
  );
  await pool.query(
    "INSERT INTO v2_authoring.playout_renderer_credentials(token_hash,workspace_id,session_id,issuer_actor_id,authority_revision,boot_id,generation,expires_at_ms) VALUES($1,$2,$3,'editor',0,$4,1,$5)",
    [
      sha256(Buffer.from(`secret-credential-${fixture.workspaceId}-${id}`)),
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
  const prepared = fixedPreparation(project, "persistent");
  const snapshot = takePlayoutOutputSnapshot(
    session.observed.snapshot,
    prepared,
  );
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
    acceptedAtMs: Date.now(),
    expiresAtMs: Date.now() + 15_000,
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
  const created = await request("POST", "/drafts", { draft: fixture.draft });
  expect(created.statusCode, created.body).toBe(201);
  const published = await request(
    "POST",
    `/drafts/${fixture.draft.id}/publish`,
    { expectedRevision: 1 },
  );
  expect(published.statusCode, published.body).toBe(201);
  publication = published.json().publication;
  const item = (id: string, parentId: string | null): GraphicUsage => ({
    ...authoringFixture().usage,
    workspaceId: fixture.workspaceId,
    cuesheetId: cueId,
    id,
    title: `원본 ${id}`,
    parentId,
    instance: {
      ...nativePlayoutUsage(authoringFixture().usage).instance,
      id: `source-instance-${id}`,
    },
    data: { revision: 1, values: { "title-field": "문구전체비노출검사" } },
  });
  items = [
    newSection(cueId, fixture.workspaceId, "section", "꼭지"),
    item("hold", null),
    item("child", "hold"),
    item("persistent", null),
  ];
  expect(
    (
      await request("POST", "/cuesheets", {
        id: cueId,
        title: "제작 큐시트",
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  const saved = await request("PUT", `/cuesheets/${cueId}`, {
    expectedRevision: 1,
    title: "제작 큐시트",
    airDate: null,
    items,
  });
  expect(saved.statusCode, saved.body).toBe(200);
});
afterAll(async () => {
  writeCueWorkflowWireCoverage("status");
  await app.close();
  await pool.end();
});

describe("cuesheet applied-output status", () => {
  it("allows read-only members, returns source mapping with an expired main lease and never exposes output contents/secrets", async () => {
    const record = await seedSession("a");
    const result = expected(await status());
    expect(result.cuesheetRevision).toBe(2);
    expect(result.serverNowMs).toBeGreaterThanOrEqual(
      record.session.observed.confirmedAtMs ?? 0,
    );
    expect(result.sessions).toHaveLength(1);
    const current = result.sessions[0];
    expect(current?.confirmation.state).toBe("confirmed");
    expect(
      current?.observed.layers.map((layer) => layer.sourceItemId).sort(),
    ).toEqual(["child", "hold"]);
    expect(
      current?.observed.layers.every(
        (layer) =>
          layer.blockId !== layer.sourceItemId &&
          layer.instanceId !== layer.sourceItemId,
      ),
    ).toBe(true);
    const response = canonicalJson(result);
    for (const privateValue of [
      "문구전체비노출검사",
      "token_hash",
      "rendererToken",
      '"input"',
      '"assets"',
      '"document"',
      '"data"',
      '"descriptor"',
      "secret-credential-a",
    ])
      expect(response).not.toContain(privateValue);
    expect(result.nextCursor).toBeNull();
  });
  it("keeps multiple projects and a copied sequence distinct for the same source row", async () => {
    await seedSession("a");
    const copied = await seedSession("b", true);
    const result = expected(await status());
    expect(result.sessions).toHaveLength(2);
    const children = result.sessions.map((output) =>
      output.observed.layers.find((layer) => layer.sourceItemId === "child"),
    );
    expect(children.every((layer) => !!layer)).toBe(true);
    expect(new Set(children.map((layer) => layer?.blockId)).size).toBe(2);
    expect(new Set(children.map((layer) => layer?.instanceId)).size).toBe(2);
    expect(children[1]?.sequenceRef.id).toBe(copied.project.sequences[1]?.id);
    expect(children[1]?.sourceItemId).toBe("child");
  });
  it("returns only this cuesheet's observed layers even when the output includes another source", async () => {
    const record = await seedSession("a");
    const snapshot = takePlayoutOutputSnapshot(
      record.session.observed.snapshot,
      fixedPreparation(record.project, "persistent"),
    );
    const other = snapshot.layers.find(
      (layer) => layer.block.sourceItemId === "persistent",
    );
    if (!other) throw Error("other source output missing");
    other.block.usage.cuesheetId = "another-cue";
    if (other.block.sourceOrigin?.kind === "cue")
      other.block.sourceOrigin.cuesheetId = "another-cue";
    record.session.observed = {
      ...record.session.observed,
      snapshot,
      hash: hash(snapshot),
    };
    record.session.desired = { snapshot, hash: hash(snapshot) };
    await saveSession(record.session);
    const result = expected(await status()).sessions[0];
    expect(result?.observed.totalOutputCount).toBe(3);
    expect(
      result?.observed.layers.map((layer) => layer.sourceItemId).sort(),
    ).toEqual(["child", "hold"]);
  });
  it("isolates identical project, session and source IDs in another workspace", async () => {
    const record = await seedSession("a");
    const foreign = await seedWorkspace(pool);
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
    const result = expected(await status());
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.identity.workspaceId).toBe(fixture.workspaceId);
    expect(canonicalJson(result)).not.toContain(project.title);
    expect(result.sessions[0]?.confirmation.state).toBe("confirmed");
  });
  it("preserves active frozen origin after source deletion and updates current title/revision without changing the observed layer", async () => {
    const record = await seedSession("a");
    const child = items.find((item) => item.id === "child");
    if (!child) throw Error("source child missing");
    const nextChild = { ...child, revision: 2, title: "긴급 수정된 이름" };
    await pool.query(
      "UPDATE v2_authoring.cuesheet_items SET document=$4::jsonb WHERE workspace_id=$1 AND cuesheet_id=$2 AND id=$3",
      [fixture.workspaceId, cueId, "child", JSON.stringify(nextChild)],
    );
    await pool.query(
      "DELETE FROM v2_authoring.cuesheet_items WHERE workspace_id=$1 AND cuesheet_id=$2 AND id='section'",
      [fixture.workspaceId, cueId],
    );
    const renamed = expected(await status()).sessions[0]?.observed.layers.find(
      (layer) => layer.sourceItemId === "child",
    );
    expect(renamed?.title).toBe("원본 child");
    expect(renamed?.currentTitle).toBe("긴급 수정된 이름");
    expect(renamed?.sourceItemRevision).toBe(1);
    expect(renamed?.sourceChanged).toBe(true);
    expect(renamed?.sourceSectionPresent).toBe(false);
    await pool.query(
      "DELETE FROM v2_authoring.cuesheet_items WHERE workspace_id=$1 AND cuesheet_id=$2 AND id='child'",
      [fixture.workspaceId, cueId],
    );
    const deleted = expected(await status()).sessions[0]?.observed.layers.find(
      (layer) => layer.sourceItemId === "child",
    );
    expect(deleted?.sourcePresent).toBe(false);
    expect(deleted?.currentTitle).toBeNull();
    expect(deleted?.blockId).toBe(
      record.session.observed.snapshot.layers.find(
        (layer) => layer.block.sourceItemId === "child",
      )?.blockId,
    );
  });
  it("ignores original row reordering and latest project edits when locating the actual frozen output", async () => {
    const record = await seedSession("a");
    await transaction(pool, async (client) => {
      await client.query(
        "UPDATE v2_authoring.cuesheet_items SET position=position+100 WHERE workspace_id=$1 AND cuesheet_id=$2",
        [fixture.workspaceId, cueId],
      );
      await client.query(
        "UPDATE v2_authoring.cuesheet_items SET position=103-position WHERE workspace_id=$1 AND cuesheet_id=$2",
        [fixture.workspaceId, cueId],
      );
    });
    record.project.revision = 2;
    const latest = record.project.sequences[0]?.blocks.find(
      (block) => block.sourceItemId === "child",
    );
    if (!latest) throw Error("fixture block missing");
    latest.startGu += 10;
    latest.usage.title = "프로젝트에서 바꾼 이름";
    await pool.query(
      "UPDATE v2_authoring.playout_preparations SET revision=2,document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, record.project.id, JSON.stringify(record.project)],
    );
    const result = expected(await status());
    const observed = result.sessions[0]?.observed.layers.find(
      (layer) => layer.sourceItemId === "child",
    );
    expect(observed?.startGu).not.toBe(latest.startGu);
    expect(observed?.title).toBe("원본 child");
    expect(observed?.sourceChanged).toBe(false);
    expect(observed?.projectRevision).toBe(1);
  });
  it("reports pending TAKE separately and never marks desired-only rows as applied", async () => {
    const record = await seedSession("a");
    await pendingTake(record);
    const result = expected(await status()).sessions[0];
    expect(result?.progress).toBe(1);
    expect(result?.issuedSequence).toBe(2);
    expect(result?.pending).toMatchObject({
      kind: "take",
      status: "accepted",
      sequence: 2,
    });
    expect(
      result?.observed.layers.some(
        (layer) => layer.sourceItemId === "persistent",
      ),
    ).toBe(false);
    expect(result?.observed.totalOutputCount).toBe(2);
  });
  it("fails closed when the pending execution ledger is missing instead of claiming an idle output", async () => {
    const record = await seedSession("a");
    record.session.pendingCommandId = "missing-ledger-command";
    await saveSession(record.session);
    const result = await status();
    expect(result.statusCode, result.body).toBe(503);
    expect(result.json()).not.toHaveProperty("sessions");
  });
  it("discovers an observed source even when the current project's captured source points elsewhere", async () => {
    const record = await seedSession("a");
    record.project.source.cuesheetId = "another-cue";
    await pool.query(
      "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, record.project.id, JSON.stringify(record.project)],
    );
    const result = expected(await status());
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.project.sourceCuesheetId).toBe("another-cue");
    expect(result.sessions[0]?.project.importedCuesheetRevision).toBeNull();
    expect(result.sessions[0]?.observed.layers).toHaveLength(2);
  });
  it("keeps stale/restoring/unconnected observations rather than declaring output stopped", async () => {
    const record = await seedSession("a");
    record.session.observed.confirmedAtMs = Date.now() - 20_000;
    await saveSession(record.session);
    expect(expected(await status()).sessions[0]?.confirmation.reason).toBe(
      "stale",
    );
    record.session.renderer = null;
    await saveSession(record.session);
    const unconnected = expected(await status()).sessions[0];
    expect(unconnected?.confirmation.state).toBe("unconnected");
    expect(unconnected?.observed.layers).toHaveLength(2);
    record.session.renderer = {
      bootId: "new-boot",
      generation: 2,
      lastSeenAtMs: Date.now(),
      restored: false,
    };
    await saveSession(record.session);
    await pool.query(
      "UPDATE v2_authoring.playout_renderer_credentials SET boot_id='new-boot',generation=2 WHERE workspace_id=$1",
      [fixture.workspaceId],
    );
    expect(expected(await status()).sessions[0]?.confirmation).toMatchObject({
      state: "unconfirmed",
      reason: "restoring",
    });
  });
  it.each([
    "revoked",
    "expired",
    "issuer-revision",
    "issuer-grant",
    "boot",
    "generation",
  ] as const)(
    "marks %s renderer authority unconfirmed immediately while preserving provenance",
    async (kind) => {
      await seedSession("a");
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
          "UPDATE v2_authoring.memberships SET authority_revision=authority_revision+2 WHERE workspace_id=$1 AND actor_id='editor'",
          [fixture.workspaceId],
        );
      else if (kind === "issuer-grant")
        await pool.query(
          "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'playout.rehearse') WHERE workspace_id=$1 AND actor_id='editor'",
          [fixture.workspaceId],
        );
      else if (kind === "boot")
        await pool.query(
          "UPDATE v2_authoring.playout_renderer_credentials SET boot_id='old-boot' WHERE workspace_id=$1",
          [fixture.workspaceId],
        );
      else
        await pool.query(
          "UPDATE v2_authoring.playout_renderer_credentials SET generation=2 WHERE workspace_id=$1",
          [fixture.workspaceId],
        );
      const result = expected(await status()).sessions[0];
      expect(result?.confirmation).toMatchObject({
        state: "unconfirmed",
        reason: "renderer_authority_unavailable",
      });
      expect(result?.observed.layers).toHaveLength(2);
    },
  );
  it("rejects unauthenticated/cross-workspace reads, unknown cuesheets and caller selection/approval fields", async () => {
    expect(
      (
        await app.inject({
          url: `${fixture.base}/cuesheets/${cueId}/playout-status`,
        })
      ).statusCode,
    ).toBe(401);
    expect((await status("?approved=true")).statusCode).toBe(400);
    expect((await status("?projectId=forged")).statusCode).toBe(400);
    expect(
      (
        await request(
          "GET",
          "/cuesheets/missing/playout-status",
          undefined,
          "viewer",
        )
      ).statusCode,
    ).toBe(404);
    const unknownWorkspace = `unknown-${randomUUID()}`;
    expect(
      (
        await app.inject({
          url: `/api/v2/workspaces/${unknownWorkspace}/cuesheets/${cueId}/playout-status`,
          headers: { authorization: "Bearer fixture-editor" },
        })
      ).statusCode,
    ).toBe(403);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities='{}' WHERE workspace_id=$1 AND actor_id='viewer'",
      [fixture.workspaceId],
    );
    expect((await status()).statusCode).toBe(403);
  });
  it("paginates at 25 stable session IDs without duplicate rows or exposing desired/source contents", async () => {
    for (let i = 0; i < 27; i++)
      await seedSession(`project-${String(i).padStart(2, "0")}`);
    const first = expected(await status());
    expect(first.sessions).toHaveLength(25);
    expect(first.nextCursor).toBe(first.sessions.at(-1)?.identity.sessionId);
    const last = expected(
      await status(`?after=${encodeURIComponent(first.nextCursor ?? "")}`),
    );
    expect(last.sessions).toHaveLength(2);
    expect(last.nextCursor).toBeNull();
    expect(
      new Set(
        [...first.sessions, ...last.sessions].map(
          (row) => row.identity.sessionId,
        ),
      ).size,
    ).toBe(27);
  });
  it.each(["observation-ttl", "credential-expiry"] as const)(
    "uses the final response clock for %s after a delayed observation query",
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
        const result = expected(await status("", "viewer", delayedApp));
        expect(result.serverNowMs).toBeGreaterThanOrEqual(gateAtMs + 150);
        expect(result.sessions[0]?.confirmation).toMatchObject({
          state: "unconfirmed",
          reason:
            kind === "credential-expiry"
              ? "renderer_authority_unavailable"
              : "stale",
        });
        expect(result.sessions[0]?.observed.layers).toHaveLength(2);
      } finally {
        await delayedApp.close();
      }
    },
  );
  it("returns source and observations from one repeatable-read snapshot during a concurrent committed edit", async () => {
    const record = await seedSession("a");
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gatedPool = interceptQueries(async (phase, sql) => {
      if (
        phase === "before" &&
        sql.startsWith("SELECT id,document FROM v2_authoring.cuesheet_items")
      ) {
        enter();
        await wait;
      }
    });
    const concurrentApp = createApi({
      pool: gatedPool,
      authenticate: fixtureAuthentication,
    });
    const reading = status("", "viewer", concurrentApp);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        entered,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () =>
              reject(
                Error("Status read did not enter its source snapshot gate."),
              ),
            2_000,
          );
        }),
      ]);
      await transaction(pool, async (client) => {
        const child = items.find((item) => item.id === "child");
        if (!child) throw Error("source child missing");
        await client.query(
          "UPDATE v2_authoring.cuesheets SET revision=3,document=jsonb_set(document,'{revision}','3'::jsonb) WHERE workspace_id=$1 AND id=$2",
          [fixture.workspaceId, cueId],
        );
        await client.query(
          "UPDATE v2_authoring.cuesheet_items SET document=$4::jsonb WHERE workspace_id=$1 AND cuesheet_id=$2 AND id=$3",
          [
            fixture.workspaceId,
            cueId,
            "child",
            JSON.stringify({ ...child, revision: 2, title: "새 제목" }),
          ],
        );
        const blank = createPlayoutOutputSnapshot({
          workspaceId: fixture.workspaceId,
          projectId: record.project.id,
          profile: "hd",
        });
        record.session.observed.snapshot = blank;
        record.session.observed.hash = hash(blank);
        record.session.desired = { hash: hash(blank), snapshot: blank };
        await client.query(
          "UPDATE v2_authoring.playout_sessions SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
          [
            fixture.workspaceId,
            record.session.identity.sessionId,
            JSON.stringify(record.session),
          ],
        );
      });
      release();
      const old = expected(await reading);
      expect(old.cuesheetRevision).toBe(2);
      expect(old.sessions[0]?.observed.layers).toHaveLength(2);
      expect(
        old.sessions[0]?.observed.layers.find(
          (layer) => layer.sourceItemId === "child",
        )?.currentTitle,
      ).toBe("원본 child");
      expect(expected(await status()).cuesheetRevision).toBe(3);
      expect(
        expected(await status()).sessions[0]?.observed.layers,
      ).toHaveLength(0);
    } finally {
      if (timer) clearTimeout(timer);
      release();
      await reading;
      await concurrentApp.close();
    }
  });
});

it("rejects wrong physical session identity and malformed source rows as redacted integrity failures", async () => {
  await seedSession("integrity");
  let mode = "session";
  const proxy = new Proxy(pool, {
    get(target, name) {
      if (name === "connect")
        return async () => {
          const client = await target.connect();
          return new Proxy(client, {
            get(connection, key) {
              if (key === "query")
                return async (sql: string, parameters?: unknown[]) => {
                  const result = await connection.query(sql, parameters);
                  if (
                    mode === "session" &&
                    sql.startsWith("SELECT p.document AS project")
                  )
                    for (const row of result.rows)
                      row.session = {
                        ...row.session,
                        identity: {
                          ...row.session.identity,
                          sessionId: "wrong",
                        },
                      };
                  if (
                    mode === "source" &&
                    sql.startsWith(
                      "SELECT id,document FROM v2_authoring.cuesheet_items",
                    )
                  )
                    for (const row of result.rows)
                      row.document = { ...row.document, id: "wrong" };
                  return result;
                };
              const value = Reflect.get(connection, key, connection);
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
  const reader = createApi({
    pool: proxy,
    authenticate: fixtureAuthentication,
  });
  try {
    for (const value of ["session", "source"]) {
      mode = value;
      const response = await status("", "viewer", reader);
      expect(response.statusCode, response.body).toBe(503);
      expect(response.json()).toEqual({
        error: { code: "temporarily_unavailable" },
      });
    }
  } finally {
    await reader.close();
  }
  expect((await status()).statusCode).toBe(200);
});
