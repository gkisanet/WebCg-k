import { randomUUID } from "node:crypto";
import {
  createPlayoutSequence,
  type OutputClient,
  type OutputDiscoveryPage,
  type PlayoutExecutionSession,
  playoutLayoutSchema,
  playoutProjectSchema,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { authoringFixture } from "../fixtures/authoring";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw Error("output fixture missing");
  return value;
}
const pool = createPool(fixtureDatabaseUrl());
const app = createApi({
  pool,
  authenticate: fixtureAuthentication,
  publicRendererUrl: "http://127.0.0.1:4277/",
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const user = (
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: object,
  actor = "editor",
) =>
  app.inject({
    method,
    url: fixture.base + path,
    headers: { authorization: `Bearer fixture-${actor}` },
    ...(body === undefined ? {} : { payload: body }),
  });
const external = (
  method: "GET" | "POST" | "PUT",
  path: string,
  token: string,
  body?: object,
) =>
  app.inject({
    method,
    url: `/api/v2/output-client${path}`,
    headers: { authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { payload: body }),
  });
const renderer = (
  method: "GET" | "POST",
  path: string,
  token: string,
  body?: object,
) =>
  app.inject({
    method,
    url: `/api/v2/playout-renderer${path}`,
    headers: { authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { payload: body }),
  });
async function register(outlets: Array<"1TV" | "2TV"> = ["1TV"]) {
  const body = { id: randomUUID(), label: "메인 출력 클라이언트", outlets };
  const result = await user("POST", "/output-clients", body);
  expect(result.statusCode, result.body).toBe(200);
  return {
    ...result.json<{ client: OutputClient; credential: string }>(),
    body,
  };
}
async function project(
  id: string,
  outlet: "1TV" | "2TV" = "1TV",
  withSession = true,
  workspaceId = fixture.workspaceId,
) {
  const materials = authoringFixture();
  const usage = { ...materials.usage, workspaceId };
  const sequence = createPlayoutSequence(
    [usage],
    playoutLayoutSchema.parse({}),
    randomUUID,
    undefined,
    "뉴스",
    1,
  );
  const record = playoutProjectSchema.parse({
    schemaVersion: 2,
    workspaceId,
    id,
    title: `뉴스 ${id}`,
    revision: 1,
    status: "preparing",
    outlet,
    programId: null,
    airDate: null,
    createdAt: "2026-10-06T00:00:00.000Z",
    updatedAt: "2026-10-06T00:00:00.000Z",
    source: {
      cuesheetId: usage.cuesheetId,
      title: "큐시트",
      revision: 1,
      capturedAt: "2026-10-06T00:00:00.000Z",
      items: [usage],
    },
    sequences: [sequence],
  });
  await pool.query(
    "INSERT INTO v2_authoring.playout_preparations(workspace_id,id,revision,document) VALUES($1,$2,1,$3::jsonb)",
    [workspaceId, id, JSON.stringify(record)],
  );
  let session: PlayoutExecutionSession | null = null;
  if (withSession) {
    const result = await app.inject({
      method: "POST",
      url: `/api/v2/workspaces/${workspaceId}/playout-projects/${id}/sessions`,
      headers: {
        authorization: "Bearer fixture-editor",
        "idempotency-key": randomUUID(),
      },
      payload: { profile: "hd", expectedRevision: 1 },
    });
    expect(result.statusCode, result.body).toBe(201);
    session = result.json().session;
  }
  return { record, session };
}
const binding = (record: Awaited<ReturnType<typeof project>>) => ({
  projectId: record.record.id,
  sessionId: required(record.session).identity.sessionId,
  outlet: record.record.outlet,
  profile: "hd",
});
async function connected() {
  const registration = await register();
  const p = await project("project-one");
  const response = await external("PUT", "/binding", registration.credential, {
    expectedRevision: 1,
    binding: binding(p),
  });
  expect(response.statusCode, response.body).toBe(200);
  return { ...registration, p, client: response.json<OutputClient>() };
}
async function launch(token: string, revision = 2, generation = 0) {
  const response = await external("POST", "/renderer-bootstrap", token, {
    expectedRevision: revision,
    expectedRendererGeneration: generation,
  });
  expect(response.statusCode, response.body).toBe(200);
  const descriptor = response.json();
  const url = new URL(descriptor.rendererUrl);
  expect(url.searchParams.get("output")).toBe("program");
  expect(url.searchParams.has("mode")).toBe(false);
  return {
    descriptor,
    bootstrapToken: required(
      new URLSearchParams(url.hash.slice(1)).get("bootstrap"),
    ),
  };
}
async function redeem(bootstrapToken: string) {
  const response = await renderer("POST", "/redeem", "", {
    bootstrapToken,
    bootId: randomUUID(),
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json<{
    rendererToken: string;
    session: PlayoutExecutionSession;
  }>();
}
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.rehearse') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("external output discovery and logical binding", () => {
  it("requires explicit execution and asset grants; registration replay never returns a raw key", async () => {
    const denied = await user(
      "POST",
      "/output-clients",
      { id: randomUUID(), label: "시청자", outlets: ["1TV"] },
      "viewer",
    );
    expect(denied.statusCode).toBe(403);
    const value = await register();
    expect(value.credential).toHaveLength(43);
    const replay = await user("POST", "/output-clients", value.body);
    expect(replay.statusCode).toBe(200);
    expect(replay.json().credential).toBeNull();
    const row = (
      await pool.query(
        "SELECT token_hash,document FROM v2_authoring.output_clients WHERE workspace_id=$1 AND id=$2",
        [fixture.workspaceId, value.client.id],
      )
    ).rows[0];
    expect(row.token_hash).toHaveLength(64);
    expect(JSON.stringify(row)).not.toContain(value.credential);
    const listing = await user("GET", "/output-clients", undefined, "viewer");
    expect(listing.statusCode).toBe(200);
    expect(listing.body).not.toContain(value.credential);
  });
  it("returns only explicitly allowed workspace and outlet; includes unstarted projects and independent sessions", async () => {
    const grant = await register();
    await project("a");
    await project("b", "1TV", false);
    await project("c", "2TV");
    const other = await seedWorkspace(pool);
    await project("other", "1TV", false, other.workspaceId);
    const access = await external("GET", "/access", grant.credential);
    expect(access.statusCode).toBe(200);
    expect(access.json().workspace.id).toBe(fixture.workspaceId);
    expect(access.json().rendererGeneration).toBe(0);
    const first = await external(
      "GET",
      "/projects?outlet=1TV&limit=1",
      grant.credential,
    );
    expect(first.statusCode, first.body).toBe(200);
    const page = first.json<OutputDiscoveryPage>();
    expect(page.items.map((item) => item.project.id)).toEqual(["a"]);
    expect(page.items[0]?.execution?.identity.projectId).toBe("a");
    expect(page.items[0]?.execution?.confirmation.state).not.toBe("confirmed");
    expect(page.nextCursor).toBe("a");
    const second = await external(
      "GET",
      `/projects?outlet=1TV&after=${page.nextCursor}`,
      grant.credential,
    );
    expect(
      second
        .json()
        .items.map((item: { project: { id: string } }) => item.project.id),
    ).toEqual(["b"]);
    expect(second.json().items[0].execution).toBeNull();
    expect(
      (await external("GET", "/projects?outlet=2TV", grant.credential))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await external(
          "GET",
          "/projects?outlet=1TV&workspaceId=other",
          grant.credential,
        )
      ).statusCode,
    ).toBe(400);
    expect(
      (await external("GET", "/projects?outlet=bogus", grant.credential))
        .statusCode,
    ).toBe(400);
  });
  it("discovery does not acquire a lease, mutate output, or create a command", async () => {
    const grant = await register();
    await project("one");
    await project("two");
    const before = (
      await pool.query(
        "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 ORDER BY id",
        [fixture.workspaceId],
      )
    ).rows;
    await external("GET", "/projects?outlet=1TV", grant.credential);
    const after = (
      await pool.query(
        "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 ORDER BY id",
        [fixture.workspaceId],
      )
    ).rows;
    expect(after).toEqual(before);
    expect(
      (
        await pool.query(
          "SELECT * FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
          [fixture.workspaceId],
        )
      ).rows,
    ).toEqual([]);
  });
  it("persists an exact project/session/profile choice without an IP; rejects stale, wrong outlet/profile and foreign IDs", async () => {
    const grant = await register();
    const p = await project("one");
    const second = await project("two", "2TV");
    const before = { expectedRevision: 1, binding: binding(p) };
    expect(
      (
        await external("PUT", "/binding", grant.credential, {
          ...before,
          binding: binding(second),
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await external("PUT", "/binding", grant.credential, {
          ...before,
          binding: { ...before.binding, profile: "uhd" },
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await external("PUT", "/binding", grant.credential, {
          ...before,
          binding: { ...before.binding, projectId: "foreign" },
        })
      ).statusCode,
    ).toBe(404);
    const assigned = await external(
      "PUT",
      "/binding",
      grant.credential,
      before,
    );
    expect(assigned.statusCode).toBe(200);
    const saved = await external("GET", "/binding", grant.credential);
    expect(saved.json().binding).toEqual({
      ...before.binding,
      projectRevision: 1,
    });
    expect(saved.body).not.toContain("ip");
    expect(
      (await external("PUT", "/binding", grant.credential, before)).statusCode,
    ).toBe(409);
  });
  it("serializes concurrent edits and prevents two clients from claiming one session", async () => {
    const grant = await register(),
      other = await register();
    const one = await project("one"),
      two = await project("two");
    const responses = await Promise.all(
      [one, two].map((p) =>
        external("PUT", "/binding", grant.credential, {
          expectedRevision: 1,
          binding: binding(p),
        }),
      ),
    );
    expect(responses.map((response) => response.statusCode).sort()).toEqual([
      200, 409,
    ]);
    const chosen = (
      await external("GET", "/binding", grant.credential)
    ).json<OutputClient>();
    const claim = await external("PUT", "/binding", other.credential, {
      expectedRevision: 1,
      binding: { ...chosen.binding, projectRevision: undefined },
    });
    expect(claim.statusCode, claim.body).toBe(409);
  });
  it("blocks replacing an uncertain output and does not silently recover to the first project", async () => {
    const state = await connected(),
      other = await project("two");
    await pool.query(
      "UPDATE v2_authoring.playout_sessions SET document=jsonb_set(document,'{reconciliationRequired}','true') WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, required(state.p.session).identity.sessionId],
    );
    const result = await external("PUT", "/binding", state.credential, {
      expectedRevision: 2,
      binding: binding(other),
    });
    expect(result.statusCode).toBe(409);
    expect(result.json().error.code).toBe("output_client_busy");
    expect(
      (await external("GET", "/binding", state.credential)).json().binding
        .projectId,
    ).toBe("project-one");
  });
  it("a client key cannot edit graphics or send TAKE; a renderer key cannot discover projects", async () => {
    const state = await connected();
    const authoring = await app.inject({
      method: "GET",
      url: `${fixture.base}/drafts`,
      headers: { authorization: `Bearer ${state.credential}` },
    });
    expect(authoring.statusCode).toBe(401);
    const command = await app.inject({
      method: "POST",
      url:
        fixture.base +
        `/playout-projects/project-one/sessions/${required(state.p.session).identity.sessionId}/commands`,
      headers: { authorization: `Bearer ${state.credential}` },
      payload: { command: { kind: "take" } },
    });
    expect(command.statusCode).toBe(401);
    const boot = await launch(state.credential);
    const render = await redeem(boot.bootstrapToken);
    expect(
      (await external("GET", "/projects?outlet=1TV", render.rendererToken))
        .statusCode,
    ).toBe(401);
    expect((await renderer("GET", "/sync", state.credential)).statusCode).toBe(
      401,
    );
  });
  it("one-use output bootstrap requires the exact renderer generation and does not grant a controller lease", async () => {
    const state = await connected();
    const first = await launch(state.credential);
    const render = await redeem(first.bootstrapToken);
    expect(render.session.lease.holder).toBeNull();
    expect(render.session.sequence).toBe(0);
    expect(render.session.observed.snapshot.layers).toEqual([]);
    expect(
      (
        await renderer("POST", "/redeem", "", {
          bootstrapToken: first.bootstrapToken,
          bootId: randomUUID(),
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await external("POST", "/renderer-bootstrap", state.credential, {
          expectedRevision: 2,
          expectedRendererGeneration: 0,
        })
      ).statusCode,
    ).toBe(409);
    const second = await launch(state.credential, 2, 1);
    const third = await launch(state.credential, 2, 1);
    expect(
      (
        await renderer("POST", "/redeem", "", {
          bootstrapToken: second.bootstrapToken,
          bootId: randomUUID(),
        })
      ).statusCode,
    ).toBe(401);
    await redeem(third.bootstrapToken);
    expect(
      (await renderer("GET", "/sync", render.rendererToken)).statusCode,
    ).toBe(401);
  });
  it("preserves grant fencing on reboot and invalidation; revoke immediately rejects reports and clears monitor confidence", async () => {
    const state = await connected();
    const boot = await launch(state.credential);
    let render = await redeem(boot.bootstrapToken);
    const restarted = await renderer("POST", "/reboot", render.rendererToken, {
      bootId: randomUUID(),
    });
    expect(restarted.statusCode, restarted.body).toBe(200);
    render = restarted.json();
    const invalid = await renderer("POST", "/invalid", render.rendererToken, {
      bootId: required(render.session.renderer).bootId,
      generation: required(render.session.renderer).generation,
    });
    expect(invalid.statusCode, invalid.body).toBe(200);
    render = invalid.json();
    const restored = await renderer("POST", "/applied", render.rendererToken, {
      kind: "restore",
      bootId: required(render.session.renderer).bootId,
      generation: required(render.session.renderer).generation,
      sequence: render.session.progress,
      snapshotHash: render.session.observed.hash,
    });
    expect(restored.statusCode, restored.body).toBe(200);
    expect(
      (await renderer("GET", "/events", render.rendererToken)).statusCode,
    ).toBe(200);
    expect(
      (await external("GET", "/projects?outlet=1TV", state.credential)).json()
        .items[0].execution.confirmation.state,
    ).toBe("confirmed");
    const revoked = await user(
      "POST",
      `/output-clients/${state.client.id}/revoke`,
      { expectedRevision: 2 },
    );
    expect(revoked.statusCode).toBe(200);
    expect(
      (await renderer("GET", "/events", render.rendererToken)).statusCode,
    ).toBe(401);
    expect(
      (await external("GET", "/access", state.credential)).statusCode,
    ).toBe(401);
    expect(
      (await renderer("GET", "/sync", render.rendererToken)).statusCode,
    ).toBe(401);
    expect(
      (await user("GET", "/output-projects?outlet=1TV")).json().items[0]
        .execution.confirmation.state,
    ).not.toBe("confirmed");
  });
  it("rejects a renderer grant when its project moves outside the bound outlet", async () => {
    const state = await connected();
    const boot = await launch(state.credential);
    const render = await redeem(boot.bootstrapToken);
    const restored = await renderer("POST", "/applied", render.rendererToken, {
      kind: "restore",
      bootId: required(render.session.renderer).bootId,
      generation: required(render.session.renderer).generation,
      sequence: render.session.progress,
      snapshotHash: render.session.observed.hash,
    });
    expect(restored.statusCode, restored.body).toBe(200);
    await pool.query(
      "UPDATE v2_authoring.playout_preparations SET document=jsonb_set(document,'{outlet}','\"2TV\"') WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, state.p.record.id],
    );
    expect(
      (await renderer("GET", "/events", render.rendererToken)).statusCode,
    ).toBe(401);
    expect(
      (await renderer("GET", "/sync", render.rendererToken)).statusCode,
    ).toBe(401);
    expect(
      (await user("GET", "/output-projects?outlet=2TV")).json().items[0]
        .execution.confirmation.state,
    ).not.toBe("confirmed");
  });
  it("rejects expired grants and changes to the issuer's authority revision", async () => {
    const state = await connected();
    const boot = await launch(state.credential);
    const render = await redeem(boot.bootstrapToken);
    await pool.query(
      "UPDATE v2_authoring.memberships SET authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect(
      (await renderer("GET", "/events", render.rendererToken)).statusCode,
    ).toBe(401);
    expect(
      (await external("GET", "/access", state.credential)).statusCode,
    ).toBe(401);
    expect(
      (await renderer("GET", "/sync", render.rendererToken)).statusCode,
    ).toBe(401);
    const second = await register();
    await pool.query(
      "UPDATE v2_authoring.output_clients SET document=jsonb_set(document,'{expiresAtMs}',to_jsonb($3::bigint)) WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, second.client.id, Date.now() - 1],
    );
    expect(
      (await external("GET", "/access", second.credential)).statusCode,
    ).toBe(401);
  });
  it("rotates a lost registration key before binding and rejects the old key", async () => {
    const state = await register();
    const response = await user(
      "POST",
      `/output-clients/${state.client.id}/rotate`,
      { expectedRevision: 1 },
    );
    expect(response.statusCode).toBe(200);
    expect(response.json().credential).not.toBe(state.credential);
    expect(
      (await external("GET", "/access", state.credential)).statusCode,
    ).toBe(401);
    expect(
      (await external("GET", "/access", response.json().credential)).statusCode,
    ).toBe(200);
  });
});
