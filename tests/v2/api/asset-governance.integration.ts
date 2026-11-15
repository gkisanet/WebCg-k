import { randomUUID } from "node:crypto";
import { canonicalJson } from "@webcg/contracts";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { ResourceLifecycle } from "../../../apps/api/src/resource-lifecycle";
import { authoringRect, emptyAuthoringDraft } from "../fixtures/authoring";
import { fixtureDatabaseUrl, seedWorkspace } from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({ pool, authenticate: async (token) => ({ id: token }) });
beforeAll(() => migrate(pool));
afterAll(async () => {
  await app.close();
  await pool.end();
});
const grid = {
  kind: "grid",
  title: "원본 가이드",
  description: "안전 영역 5% 기준",
  width: 1920,
  height: 1080,
  columns: 12,
  rows: 8,
  safePercent: 5,
};
async function request(
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: object,
  actor = "editor",
  key = randomUUID(),
) {
  return app.inject({
    method,
    url: `/api/v2${path}`,
    headers: { authorization: `Bearer ${actor}`, "idempotency-key": key },
    ...(body ? { payload: body } : {}),
  });
}
async function setup() {
  const fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id='editor' WHERE id=$1",
    [fixture.workspaceId],
  );
  await pool.query(
    "UPDATE v2_authoring.memberships SET actor_label='처음 제작자',job_role='designer',capabilities=array_append(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  const base = `/workspaces/${fixture.workspaceId}`;
  const createGrid = async (scope = "private", actor = "editor") => {
    const id = randomUUID();
    const result = await request(
      "POST",
      `${base}/catalog/grid`,
      { id, scope, value: grid },
      actor,
    );
    expect(result.statusCode, result.body).toBe(201);
    return id;
  };
  const lifecycle = async (
    id: string,
    action: string,
    actor = "editor",
    kind = "grid",
  ) => {
    const current = await request(
      "GET",
      `${base}/resources/${kind}/${id}/lifecycle`,
      undefined,
      actor,
    );
    expect(current.statusCode, current.body).toBe(200);
    return request(
      "POST",
      `${base}/resources/${kind}/${id}/${action}`,
      {
        expectedRevision: current.json().revision,
        lifecycleRevision: current.json().lifecycleRevision,
      },
      actor,
    );
  };
  const manage = async (
    action: string,
    extra: object = {},
    actor = "editor",
    expectedRevision?: number,
    key = randomUUID(),
  ) => {
    const state = await request(
      "GET",
      `${base}/workspace-management`,
      undefined,
      actor,
    );
    return request(
      "POST",
      `${base}/workspace-management/${action}`,
      {
        expectedRevision: expectedRevision ?? state.json().revision,
        confirmation: fixture.workspaceId,
        ...extra,
      },
      actor,
      key,
    );
  };
  return { ...fixture, base, createGrid, lifecycle, manage };
}

it("snapshots attribution for shared grid copies without exposing the private source, and retains it after source purge", async () => {
  const s = await setup(),
    id = await s.createGrid();
  const own = (
    await request("GET", `${s.base}/resource-provenance/grid/${id}`)
  ).json();
  expect(own.creator.label).toBe("처음 제작자");
  const sharedId = randomUUID();
  expect(
    (
      await request("POST", `${s.base}/catalog/grid/${id}/shares`, {
        id: sharedId,
        expectedRevision: 1,
      })
    ).statusCode,
  ).toBe(200);
  const read = () =>
    request(
      "GET",
      `${s.base}/resource-provenance/grid/${sharedId}`,
      undefined,
      "other-editor",
    );
  const snapshot = (await read()).json();
  expect(snapshot.source).toMatchObject({
    id,
    title: grid.title,
    description: grid.description,
    revision: 1,
    creator: { id: "editor", label: "처음 제작자" },
    createdAt: own.createdAt,
  });
  expect(
    (
      await request(
        "GET",
        `${s.base}/resource-provenance/grid/${id}`,
        undefined,
        "other-editor",
      )
    ).statusCode,
  ).toBe(404);
  await pool.query(
    "UPDATE v2_authoring.memberships SET actor_label='변경된 이름' WHERE workspace_id=$1 AND actor_id='editor'",
    [s.workspaceId],
  );
  expect(
    (
      await request("PUT", `${s.base}/catalog/grid/${id}`, {
        expectedRevision: 1,
        value: { ...grid, title: "수정된 원본", description: "바뀐 설명" },
      })
    ).statusCode,
  ).toBe(200);
  expect((await read()).json()).toEqual(snapshot);
  expect((await s.lifecycle(id, "trash")).statusCode).toBe(200);
  expect((await s.lifecycle(id, "purge")).statusCode).toBe(200);
  expect((await read()).json()).toEqual(snapshot);
  expect(
    (await request("GET", `${s.base}/resource-provenance/font/${id}`))
      .statusCode,
  ).toBe(400);
});

it("records Save As sources on the server, rejects inaccessible, stale and forged attribution", async () => {
  const s = await setup(),
    source = await s.createGrid();
  const copy = async (actor: string, revision: number, extra: object = {}) =>
    request(
      "POST",
      `${s.base}/catalog/grid`,
      {
        id: randomUUID(),
        scope: "private",
        value: { ...grid, title: "내 사본" },
        source: { id: source, revision },
        ...extra,
      },
      actor,
    );
  expect((await copy("other-editor", 1)).statusCode).toBe(404);
  expect((await copy("editor", 2)).statusCode).toBe(409);
  expect(
    (await copy("editor", 1, { creator: { id: "someone-else" } })).statusCode,
  ).toBe(400);
  const created = await copy("editor", 1);
  expect(created.statusCode, created.body).toBe(201);
  expect(
    (
      await request(
        "GET",
        `${s.base}/resource-provenance/grid/${created.json().id}`,
      )
    ).json().source.title,
  ).toBe(grid.title);
});

it("retains native graphic copy attribution across original archival and publishes only attribution from a private source", async () => {
  const s = await setup();
  const draft = emptyAuthoringDraft(s.workspaceId, "원본 방송 그래픽");
  draft.scene.elements.push(authoringRect());
  expect(
    (
      await request("POST", `${s.base}/drafts`, {
        draft,
        access: { scope: "private" },
      })
    ).statusCode,
  ).toBe(201);
  const prepared = await request(
    "POST",
    `${s.base}/drafts/${draft.id}/publish/prepare`,
    { expectedRevision: 1 },
  );
  const published = await request(
    "POST",
    `${s.base}/drafts/${draft.id}/publish`,
    {
      expectedRevision: 1,
      disclosure: { candidateDigest: prepared.json().candidateDigest },
    },
  );
  expect(published.statusCode, published.body).toBe(201);
  const publicInfo = await request(
    "GET",
    `${s.base}/resource-provenance/graphic/${draft.graphicId}?publicationRevision=1`,
    undefined,
    "viewer",
  );
  expect(publicInfo.statusCode, publicInfo.body).toBe(200);
  expect(publicInfo.json().creator.label).toBe("처음 제작자");
  const copied = await request(
    "POST",
    `${s.base}/publications/${draft.graphicId}/revisions/1/copies`,
    { title: "내 방송 그래픽", scope: "private", programId: null },
  );
  expect(copied.statusCode, copied.body).toBe(201);
  const info = await request(
    "GET",
    `${s.base}/resource-provenance/graphic/${copied.json().draft.id}`,
  );
  expect(info.json().source).toMatchObject({
    title: draft.metadata.title,
    id: draft.id,
    revision: 1,
  });
  expect(
    (
      await request(
        "GET",
        `${s.base}/resource-provenance/graphic/${draft.id}`,
        undefined,
        "viewer",
      )
    ).statusCode,
  ).toBe(404);
});

it("keeps long-term archives indefinitely and restricts deletion scheduling and manual purge of shared resources to the owner", async () => {
  const s = await setup(),
    id = await s.createGrid("workspace");
  expect((await s.lifecycle(id, "archive", "other-editor")).statusCode).toBe(
    200,
  );
  await pool.query(
    "UPDATE v2_authoring.resource_lifecycle SET archived_at=now()-interval '90 days' WHERE workspace_id=$1 AND resource_id=$2",
    [s.workspaceId, id],
  );
  expect(
    (await new ResourceLifecycle(pool).sweep(100, s.workspaceId)).purged,
  ).toBe(0);
  const state = (
    await request("GET", `${s.base}/resources/grid/${id}/lifecycle`)
  ).json();
  expect(state.purgeAfter).toBeNull();
  expect((await s.lifecycle(id, "trash", "other-editor")).statusCode).toBe(403);
  expect((await s.lifecycle(id, "purge")).statusCode).toBe(409);
  const pending = await s.lifecycle(id, "trash");
  expect(pending.statusCode, pending.body).toBe(200);
  expect(
    Date.parse(pending.json().purgeAfter) -
      Date.parse(pending.json().deletionRequestedAt),
  ).toBe(30 * 86400000);
  expect((await s.lifecycle(id, "archive")).json().purgeAfter).toBeNull();
  expect((await s.lifecycle(id, "trash")).statusCode).toBe(200);
  await pool.query(
    "UPDATE v2_authoring.resource_lifecycle SET deletion_requested_at=now()-interval '31 days' WHERE workspace_id=$1 AND resource_id=$2",
    [s.workspaceId, id],
  );
  expect(
    (await new ResourceLifecycle(pool).sweep(100, s.workspaceId)).purged,
  ).toBe(1);
});

it("revokes a member with an output-client FK, retains their identity/materials and never revives the old output credential", async () => {
  const s = await setup();
  await pool.query(
    "UPDATE v2_authoring.memberships SET job_role='designer' WHERE workspace_id=$1 AND actor_id='other-editor'",
    [s.workspaceId],
  );
  const client = await request(
    "POST",
    `${s.base}/output-clients`,
    { id: randomUUID(), label: "시험 출력", outlets: ["1TV"] },
    "other-editor",
  );
  expect(client.statusCode, client.body).toBe(200);
  const id = await s.createGrid("workspace", "other-editor");
  const member = (await request("GET", `${s.base}/member-management`))
    .json()
    .items.find((m: { actorId: string }) => m.actorId === "other-editor");
  const removed = await request(
    "POST",
    `${s.base}/member-management/other-editor/revoke`,
    {
      expectedRevision: member.revision,
      expectedAuthorityRevision: member.authorityRevision,
    },
  );
  expect(removed.statusCode, removed.body).toBe(200);
  expect(
    (await request("GET", `${s.base}/catalog/grid`, undefined, "other-editor"))
      .statusCode,
  ).toBe(403);
  expect(
    (await request("GET", `${s.base}/catalog/grid/${id}`)).statusCode,
  ).toBe(200);
  const retained = (
    await pool.query(
      "SELECT revoked_at,capabilities FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id='other-editor'",
      [s.workspaceId],
    )
  ).rows[0];
  expect(retained.revoked_at).toBeTruthy();
  expect(retained.capabilities).toEqual([]);
  const credential = client.json().credential;
  expect(
    (
      await app.inject({
        method: "GET",
        url: "/api/v2/output-client/projects",
        headers: { authorization: `Bearer ${credential}` },
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await pool.query(
        "SELECT document->>'revoked' AS revoked FROM v2_authoring.output_clients WHERE workspace_id=$1 AND owner_actor_id='other-editor'",
        [s.workspaceId],
      )
    ).rows[0].revoked,
  ).toBe("true");
});

it("transfers workspace ownership with replayable receipts while private ownership remains unchanged", async () => {
  const s = await setup(),
    id = await s.createGrid(),
    key = randomUUID();
  const transfer = await s.manage(
    "transfer",
    { successorActorId: "other-editor" },
    "editor",
    0,
    key,
  );
  expect(transfer.statusCode, transfer.body).toBe(200);
  expect(
    (
      await request(
        "GET",
        `${s.base}/workspace-management`,
        undefined,
        "editor",
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request("GET", `${s.base}/workspace-management/operations/${key}`)
    ).json(),
  ).toEqual({ status: "committed", result: transfer.json() });
  expect(
    (
      await s.manage(
        "transfer",
        { successorActorId: "other-editor" },
        "editor",
        0,
        key,
      )
    ).json(),
  ).toEqual(transfer.json());
  expect(
    (
      await request(
        "GET",
        `${s.base}/catalog/grid/${id}`,
        undefined,
        "other-editor",
      )
    ).statusCode,
  ).toBe(404);
});

it("closes and restores a workspace without losing assets, waits 30 days and requires a backup record for irreversible closure", async () => {
  const s = await setup(),
    id = await s.createGrid("workspace");
  const close = await s.manage("close");
  expect(close.statusCode, close.body).toBe(200);
  expect(
    (await request("GET", `${s.base}/catalog/grid/${id}`)).statusCode,
  ).toBe(403);
  const ownerSession = (
    await request("GET", `/session?after=${s.workspaceId.slice(0, -1)}`)
  )
    .json()
    .workspaces.find((w: { id: string }) => w.id === s.workspaceId);
  expect(ownerSession).toMatchObject({
    state: "closed",
    capabilities: [],
    canManage: true,
  });
  expect((await s.manage("restore")).statusCode).toBe(200);
  expect(
    (await request("GET", `${s.base}/catalog/grid/${id}`)).statusCode,
  ).toBe(200);
  expect((await s.manage("close")).statusCode).toBe(200);
  expect((await s.manage("schedule-deletion")).statusCode).toBe(200);
  expect(
    (await s.manage("purge", { backupReference: "fixture backup verified" }))
      .statusCode,
  ).toBe(409);
  await pool.query(
    "UPDATE v2_authoring.workspaces SET deletion_requested_at=now()-interval '31 days' WHERE id=$1",
    [s.workspaceId],
  );
  expect((await s.manage("purge")).statusCode).toBe(409);
  const purged = await s.manage("purge", {
    backupReference: "fixture backup verified",
  });
  expect(purged.statusCode, purged.body).toBe(200);
  expect(purged.json().state).toBe("purged");
  expect(
    (await request("GET", `${s.base}/catalog/grid/${id}`)).statusCode,
  ).toBe(403);
  expect(
    (
      await pool.query(
        "SELECT 1 FROM v2_authoring.catalog_resources WHERE workspace_id=$1 AND id=$2",
        [s.workspaceId, id],
      )
    ).rowCount,
  ).toBe(1);
});

it("requires ownership handoff before deactivating an account, blocks new writes, and preserves shared materials", async () => {
  const actor = randomUUID(),
    successor = randomUUID();
  const created = await request(
    "POST",
    "/workspaces",
    { name: "계정 정리 시험", outlet: "시험", jobRole: "designer" },
    actor,
  );
  expect(created.statusCode, created.body).toBe(200);
  const workspaceId = created.json().workspaceId,
    base = `/workspaces/${workspaceId}`;
  await pool.query(
    "INSERT INTO v2_authoring.memberships(workspace_id,actor_id,capabilities,job_role) VALUES($1,$2,ARRAY['draft.read','draft.edit'],'designer')",
    [workspaceId, successor],
  );
  const id = randomUUID();
  expect(
    (
      await request(
        "POST",
        `${base}/catalog/grid`,
        { id, scope: "workspace", value: grid },
        actor,
      )
    ).statusCode,
  ).toBe(201);
  expect(
    (
      await request(
        "POST",
        "/account-offboarding/deactivate",
        { confirmation: actor },
        actor,
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await request(
        "POST",
        `${base}/workspace-management/transfer`,
        {
          expectedRevision: 0,
          confirmation: workspaceId,
          successorActorId: successor,
        },
        actor,
      )
    ).statusCode,
  ).toBe(200);
  const key = randomUUID();
  const stopped = await request(
    "POST",
    "/account-offboarding/deactivate",
    { confirmation: actor },
    actor,
    key,
  );
  expect(stopped.statusCode, stopped.body).toBe(200);
  expect(
    (
      await request(
        "POST",
        "/account-offboarding/deactivate",
        { confirmation: actor },
        actor,
        key,
      )
    ).json(),
  ).toEqual(stopped.json());
  expect(
    (await request("GET", "/session", undefined, actor)).json(),
  ).toMatchObject({ suspended: true, workspaces: [] });
  expect(
    (
      await request(
        "POST",
        "/workspaces",
        { name: "새 공간", outlet: "시험", jobRole: "designer" },
        actor,
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (await request("GET", `${base}/catalog/grid/${id}`, undefined, successor))
      .statusCode,
  ).toBe(200);
});

it("blocks workspace closure and member revocation while the member holds a real rehearsal lease", async () => {
  const s = await setup(),
    cue = randomUUID(),
    project = randomUUID();
  await pool.query(
    "UPDATE v2_authoring.memberships SET job_role='designer' WHERE workspace_id=$1 AND actor_id='other-editor'",
    [s.workspaceId],
  );
  expect(
    (
      await request("POST", `${s.base}/cuesheets`, {
        id: cue,
        title: "정리 전 송출",
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  const made = await request("POST", `${s.base}/playout-projects`, {
    id: project,
    title: "정리 전 송출",
    outlet: "1TV",
    cuesheet: { id: cue, expectedRevision: 1 },
    layout: {},
  });
  expect(made.statusCode, made.body).toBe(201);
  const sessions = `${s.base}/playout-projects/${project}/sessions`;
  const created = await request("POST", sessions, {
    profile: "hd",
    expectedRevision: 1,
  });
  expect(created.statusCode, created.body).toBe(201);
  const path = `${sessions}/${created.json().session.identity.sessionId}/lease`;
  const lease = await request(
    "POST",
    path,
    { kind: "join", controllerId: "governance-controller" },
    "other-editor",
  );
  expect(lease.statusCode, lease.body).toBe(200);
  expect((await s.manage("close")).statusCode).toBe(409);
  const member = (await request("GET", `${s.base}/member-management`))
    .json()
    .items.find((m: { actorId: string }) => m.actorId === "other-editor");
  const revoke = () =>
    request("POST", `${s.base}/member-management/other-editor/revoke`, {
      expectedRevision: member.revision,
      expectedAuthorityRevision: member.authorityRevision,
    });
  expect((await revoke()).statusCode).toBe(409);
  const release = await request(
    "POST",
    path,
    {
      kind: "release",
      controllerId: "governance-controller",
      expectedEpoch: lease.json().session.lease.epoch,
    },
    "other-editor",
  );
  expect(release.statusCode, release.body).toBe(200);
  expect((await revoke()).statusCode).toBe(200);
  expect((await s.manage("close")).statusCode).toBe(200);
});

it("serializes account deactivation against concurrent workspace creation", async () => {
  const actor = randomUUID();
  const [created, stopped] = await Promise.all([
    request(
      "POST",
      "/workspaces",
      { name: "동시 생성", outlet: "시험", jobRole: "designer" },
      actor,
    ),
    request(
      "POST",
      "/account-offboarding/deactivate",
      { confirmation: actor },
      actor,
    ),
  ]);
  if (stopped.statusCode === 200) {
    expect(created.statusCode, created.body).toBe(403);
    expect(
      (
        await pool.query(
          "SELECT 1 FROM v2_authoring.workspaces WHERE owner_actor_id=$1",
          [actor],
        )
      ).rowCount,
    ).toBe(0);
  } else {
    expect(stopped.statusCode, stopped.body).toBe(409);
    expect(created.statusCode, created.body).toBe(200);
    expect(
      (
        await pool.query(
          "SELECT 1 FROM v2_authoring.account_suspensions WHERE actor_id=$1",
          [actor],
        )
      ).rowCount,
    ).toBe(0);
  }
});

it("orders output-client authentication after a concurrent workspace closure instead of accepting an old workspace snapshot", async () => {
  const s = await setup();
  const registered = await request("POST", `${s.base}/output-clients`, {
    id: randomUUID(),
    label: "폐쇄 경합 검증",
    outlets: ["1TV"],
  });
  expect(registered.statusCode, registered.body).toBe(200);
  const holder = await pool.connect();
  let pending: ReturnType<typeof request> | null = null;
  try {
    await holder.query("BEGIN");
    const blocker = Number(
      (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0].pid,
    );
    await holder.query(
      "UPDATE v2_authoring.workspaces SET lifecycle_state='closed',closed_at=now() WHERE id=$1",
      [s.workspaceId],
    );
    pending = Promise.resolve(
      app.inject({
        method: "GET",
        url: "/api/v2/output-client/projects",
        headers: { authorization: `Bearer ${registered.json().credential}` },
      }),
    );
    await expect
      .poll(
        async () =>
          Number(
            (
              await pool.query(
                "SELECT count(*)::int AS count FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))",
                [blocker],
              )
            ).rows[0].count,
          ),
        { timeout: 5000 },
      )
      .toBeGreaterThan(0);
    await holder.query("COMMIT");
    const response = await pending;
    expect(response.statusCode, response.body).toBe(403);
  } finally {
    await holder.query("ROLLBACK");
    holder.release();
    if (pending) await pending;
  }
});

it("orders invitation joins behind workspace management without holding an invitation lock across that wait", async () => {
  const s = await setup(),
    code = randomUUID().replaceAll("-", "").repeat(2);
  expect(
    (
      await request("POST", `${s.base}/invitations`, {
        code,
        access: "contributor",
      })
    ).statusCode,
  ).toBe(200);
  const holder = await pool.connect();
  let pending: ReturnType<typeof request> | null = null;
  try {
    await holder.query("BEGIN");
    const blocker = Number(
      (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0].pid,
    );
    await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      canonicalJson(["membership-management", s.workspaceId]),
    ]);
    pending = request(
      "POST",
      "/workspace-joins",
      { code, jobRole: "designer" },
      randomUUID(),
    );
    await expect
      .poll(
        async () =>
          Number(
            (
              await pool.query(
                "SELECT count(*)::int AS count FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))",
                [blocker],
              )
            ).rows[0].count,
          ),
        { timeout: 5000 },
      )
      .toBeGreaterThan(0);
    // This fails immediately with the old invitation-first ordering.
    await holder.query(
      "SELECT id FROM v2_authoring.workspace_invitations WHERE workspace_id=$1 FOR UPDATE NOWAIT",
      [s.workspaceId],
    );
    await holder.query(
      "UPDATE v2_authoring.workspace_invitations SET revoked_at=now() WHERE workspace_id=$1",
      [s.workspaceId],
    );
    await holder.query("COMMIT");
    expect((await pending).statusCode).toBe(409);
  } finally {
    await holder.query("ROLLBACK");
    holder.release();
    if (pending) await pending;
  }
});
