import { randomBytes, randomUUID } from "node:crypto";
import { authoringCapabilities } from "@webcg/contracts";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  checkOnboardingWire,
  onboardingReceiptAction,
  writeOnboardingWireCoverage,
} from "../fixtures/onboarding-wire-contract";
import { fixtureDatabaseUrl } from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const actors: string[] = [randomUUID(), randomUUID(), randomUUID()];
const app = createApi({
  pool,
  authenticate: async (token) =>
    actors.includes(token) ? { id: token } : null,
});
beforeAll(() => migrate(pool));
afterAll(async () => {
  writeOnboardingWireCoverage("onboarding");
  await app.close();
  await pool.end();
});
const post = async (
  path: string,
  body: unknown,
  actor = actors[0],
  key = randomUUID(),
) => {
  const response = await app.inject({
    method: "POST",
    url: `/api/v2${path}`,
    headers: { authorization: `Bearer ${actor}`, "idempotency-key": key },
    payload: body as object,
  });
  checkOnboardingWire("POST", `/api/v2${path}`, response);
  const action = onboardingReceiptAction("POST", `/api/v2${path}`);
  if (response.statusCode === 200 && action) {
    for (const receiptPath of [
      `/onboarding-operations/${key}`,
      `/workspaces/${response.json().workspaceId}/operations/${action}/${key}`,
    ]) {
      const receipt = await get(receiptPath, actor);
      expect(receipt.statusCode, receipt.body).toBe(200);
      expect(receipt.json().result).toEqual(response.json());
    }
  }
  return response;
};
async function get(path: string, actor = actors[0]) {
  const response = await app.inject({
    url: `/api/v2${path}`,
    headers: { authorization: `Bearer ${actor}` },
  });
  checkOnboardingWire("GET", `/api/v2${path}`, response);
  return response;
}

async function space() {
  const r = await post("/workspaces", {
    name: "뉴스 제작",
    outlet: "방송 채널",
    jobRole: "producer",
  });
  expect(r.statusCode).toBe(200);
  return r.json().workspaceId as string;
}
async function invite(w: string, access = "viewer") {
  const code = randomBytes(32).toString("hex");
  const r = await post(`/workspaces/${w}/invitations`, { code, access });
  expect(r.statusCode).toBe(200);
  return { ...r.json(), code } as {
    code: string;
    invitationId: string;
    expiresAt: string;
  };
}
async function access(actor = actors[0]) {
  return (
    await app.inject({
      url: "/api/v2/session",
      headers: { authorization: `Bearer ${actor}` },
    })
  ).json();
}
it("requires authentication and rejects client-supplied authority", async () => {
  expect((await post("/workspaces", {}, "forged")).statusCode).toBe(401);
  expect(
    (
      await post("/workspaces", {
        name: "x",
        outlet: "x",
        jobRole: "engineer",
        owner: actors[0],
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (await post("/workspaces", { name: " ", outlet: "x", jobRole: "engineer" }))
      .statusCode,
  ).toBe(400);
});
it("creates one owned workspace under concurrent retries and records one audit", async () => {
  const key = randomUUID(),
    body = { name: "중복 방지", outlet: "뉴스", jobRole: "operator" };
  const results = await Promise.all([
    post("/workspaces", body, actors[0], key),
    post("/workspaces", body, actors[0], key),
  ]);
  expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
  expect(results[0]?.json()).toEqual(results[1]?.json());
  const workspaceId = results[0]?.json().workspaceId;
  expect(
    (await access()).workspaces.find(
      (w: { id: string }) => w.id === workspaceId,
    ),
  ).toMatchObject({
    name: body.name,
    outlet: body.outlet,
    jobRole: "operator",
    jobRevision: 0,
    canManage: true,
    capabilities: [...authoringCapabilities, "playout.rehearse"],
  });
  expect(
    (
      await pool.query(
        "SELECT 1 FROM v2_authoring.audit WHERE workspace_id=$1",
        [workspaceId],
      )
    ).rowCount,
  ).toBe(1);
  expect(
    (await post("/workspaces", { ...body, name: "changed" }, actors[0], key))
      .statusCode,
  ).toBe(409);
});
it("viewer selects designer without gaining write or invite privileges; job saves use revisions", async () => {
  const w = await space(),
    i = await invite(w),
    key = randomUUID();
  const body = { code: i.code, jobRole: "designer" };
  expect(
    (await post("/workspace-joins", body, actors[1], key)).statusCode,
  ).toBe(200);
  expect(
    (await post("/workspace-joins", body, actors[1], key)).statusCode,
  ).toBe(200);
  const m = (await access(actors[1])).workspaces.find(
    (x: { id: string }) => x.id === w,
  );
  expect(m).toMatchObject({
    canManage: false,
    jobRole: "designer",
    capabilities: ["draft.read", "asset.use", "playout.rehearse"],
  });
  expect(
    (
      await post(
        `/workspaces/${w}/invitations`,
        { code: randomBytes(32).toString("hex"), access: "contributor" },
        actors[1],
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await post(
        `/workspaces/${w}/my-job`,
        { jobRole: "engineer", expectedRevision: 0 },
        actors[1],
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await post(
        `/workspaces/${w}/my-job`,
        { jobRole: "reporter", expectedRevision: 0 },
        actors[1],
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (await access(actors[1])).workspaces.find(
      (x: { id: string }) => x.id === w,
    ),
  ).toMatchObject({
    jobRole: "engineer",
    jobRevision: 1,
    capabilities: ["draft.read", "asset.use"],
  });
  expect(
    (
      await post(
        `/workspaces/${w}/programs`,
        { id: randomUUID(), title: "unauthorized" },
        actors[1],
      )
    ).statusCode,
  ).toBe(403);
  expect((await post("/workspace-joins", body, actors[2])).statusCode).toBe(
    409,
  );
});
it("only one actor can consume an invitation concurrently", async () => {
  const w = await space(),
    i = await invite(w, "contributor");
  const results = await Promise.all(
    [actors[1], actors[2]].map((a) =>
      post("/workspace-joins", { code: i.code, jobRole: "reporter" }, a),
    ),
  );
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(
    (
      await pool.query(
        "SELECT 1 FROM v2_authoring.memberships WHERE workspace_id=$1",
        [w],
      )
    ).rowCount,
  ).toBe(2);
});
it("revoked, expired, unknown and cross-workspace invitations cannot admit members", async () => {
  const w = await space(),
    other = await space(),
    i = await invite(w);
  expect(
    (
      await post(
        `/workspaces/${other}/invitations/${i.invitationId}/revoke`,
        {},
      )
    ).statusCode,
  ).toBe(404);
  expect(
    (await post(`/workspaces/${w}/invitations/${i.invitationId}/revoke`, {}))
      .statusCode,
  ).toBe(200);
  expect(
    (
      await post(
        "/workspace-joins",
        { code: i.code, jobRole: "other" },
        actors[1],
      )
    ).statusCode,
  ).toBe(409);
  const expired = await invite(w);
  await pool.query(
    "UPDATE v2_authoring.workspace_invitations SET expires_at=now()-interval '1 minute' WHERE id=$1",
    [expired.invitationId],
  );
  for (const code of [expired.code, randomBytes(32).toString("hex")])
    expect(
      (await post("/workspace-joins", { code, jobRole: "other" }, actors[1]))
        .statusCode,
    ).toBe(409);
});
it("joining an existing membership never elevates grants or consumes the invitation", async () => {
  const w = await space(),
    i = await invite(w);
  await post(
    "/workspace-joins",
    { code: i.code, jobRole: "reporter" },
    actors[1],
  );
  const upgrade = await invite(w, "contributor");
  expect(
    (
      await post(
        "/workspace-joins",
        { code: upgrade.code, jobRole: "engineer" },
        actors[1],
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await post(
        "/workspace-joins",
        { code: upgrade.code, jobRole: "engineer" },
        actors[2],
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (await access(actors[1])).workspaces.find((x: { id: string }) => x.id === w)
      .capabilities,
  ).toEqual(["draft.read", "asset.use"]);
});
it("receipt replay never restores revoked membership and invitation codes are stored only as hashes", async () => {
  const w = await space(),
    i = await invite(w),
    key = randomUUID(),
    body = { code: i.code, jobRole: "other" };
  await post("/workspace-joins", body, actors[1], key);
  await pool.query(
    "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
    [w, actors[1]],
  );
  expect(
    (await post("/workspace-joins", body, actors[1], key)).statusCode,
  ).toBe(403);
  const rows = await pool.query(
    "SELECT * FROM v2_authoring.workspace_invitations WHERE id=$1",
    [i.invitationId],
  );
  expect(JSON.stringify(rows.rows)).not.toContain(i.code);
  expect(
    JSON.stringify(
      (
        await pool.query(
          "SELECT * FROM v2_authoring.onboarding_operations WHERE workspace_id=$1",
          [w],
        )
      ).rows,
    ),
  ).not.toContain(i.code);
});
it("revoking an owner membership prevents old invitation admission and management", async () => {
  const w = await space(),
    i = await invite(w);
  await pool.query(
    "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
    [w, actors[0]],
  );
  expect(
    (
      await post(
        "/workspace-joins",
        { code: i.code, jobRole: "other" },
        actors[1],
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await post(`/workspaces/${w}/my-job`, {
        jobRole: "designer",
        expectedRevision: 0,
      })
    ).statusCode,
  ).toBe(403);
});

it("lists only usable invitations as wire timestamps without codes or hashes", async () => {
  const w = await space(),
    a = await invite(w),
    b = await invite(w),
    c = await invite(w);
  await post(`/workspaces/${w}/invitations/${b.invitationId}/revoke`, {});
  await pool.query(
    "UPDATE v2_authoring.workspace_invitations SET expires_at=now()-interval '1 minute' WHERE id=$1",
    [c.invitationId],
  );
  const response = await get(`/workspaces/${w}/invitations`);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toEqual({
    items: [{ id: a.invitationId, access: "viewer", expiresAt: a.expiresAt }],
  });
  expect(response.body).not.toContain(a.code);
  expect(response.body).not.toContain("code_hash");
  expect(
    (await get(`/workspaces/${w}/invitations`, actors[2])).statusCode,
  ).toBe(403);
});
it("recovers by actor/key without a workspace ID and rechecks membership and owner rights", async () => {
  const key = randomUUID(),
    body = { name: "복구 검사", outlet: "뉴스", jobRole: "producer" };
  const created = await post("/workspaces", body, actors[0], key),
    w = created.json().workspaceId;
  expect((await get(`/onboarding-operations/${key}`)).json().result).toEqual(
    created.json(),
  );
  expect(
    (await get(`/onboarding-operations/${key}`, actors[1])).json(),
  ).toEqual({ status: "unknown" });
  expect(
    (
      await post(
        `/workspaces/${w}/my-job`,
        { jobRole: "other", expectedRevision: 0 },
        actors[0],
        key,
      )
    ).statusCode,
  ).toBe(409);
  const inviteKey = randomUUID(),
    code = randomBytes(32).toString("hex");
  await post(
    `/workspaces/${w}/invitations`,
    { code, access: "viewer" },
    actors[0],
    inviteKey,
  );
  await pool.query(
    "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
    [w, actors[0]],
  );
  for (const k of [key, inviteKey])
    expect((await get(`/onboarding-operations/${k}`)).statusCode).toBe(403);
  expect((await post("/workspaces", body, actors[0], key)).statusCode).toBe(
    403,
  );
});
it("validates all five action receipts against workspace mirrors and audited target", async () => {
  const key = randomUUID(),
    body = { name: "무결성", outlet: "뉴스", jobRole: "producer" };
  const created = await post("/workspaces", body, actors[0], key),
    w = created.json().workspaceId;
  const inviteKey = randomUUID(),
    code = randomBytes(32).toString("hex"),
    inviteBody = { code, access: "viewer" };
  const invitation = await post(
    `/workspaces/${w}/invitations`,
    inviteBody,
    actors[0],
    inviteKey,
  );
  const joinKey = randomUUID(),
    joinBody = { code, jobRole: "designer" };
  await post("/workspace-joins", joinBody, actors[1], joinKey);
  const jobKey = randomUUID(),
    jobBody = { jobRole: "engineer", expectedRevision: 0 };
  await post(`/workspaces/${w}/my-job`, jobBody, actors[1], jobKey);
  const revokeKey = randomUUID(),
    revokePath = `/workspaces/${w}/invitations/${invitation.json().invitationId}/revoke`;
  await post(revokePath, {}, actors[0], revokeKey);
  for (const [action, k, actor, path, payload] of [
    ["workspace.create", key, actors[0], "/workspaces", body],
    [
      "workspace.invite",
      inviteKey,
      actors[0],
      `/workspaces/${w}/invitations`,
      inviteBody,
    ],
    ["workspace.join", joinKey, actors[1], "/workspace-joins", joinBody],
    ["membership.job", jobKey, actors[1], `/workspaces/${w}/my-job`, jobBody],
    ["workspace.invite-revoke", revokeKey, actors[0], revokePath, {}],
  ] as const) {
    const original = (await get(`/onboarding-operations/${k}`, actor)).json()
      .result;
    await pool.query(
      "UPDATE v2_authoring.onboarding_operations SET result=$3::jsonb WHERE actor_id=$1 AND key=$2",
      [actor, k, JSON.stringify({ ...original, workspaceId: "wrong" })],
    );
    for (const endpoint of [
      `/onboarding-operations/${k}`,
      `/workspaces/${w}/operations/${action}/${k}`,
    ]) {
      const response = await get(endpoint, actor);
      expect(response.statusCode, response.body).toBe(503);
      expect(response.json()).toEqual({
        error: { code: "temporarily_unavailable" },
      });
    }
    expect((await post(path, payload, actor, k)).statusCode).toBe(503);
    await pool.query(
      "UPDATE v2_authoring.onboarding_operations SET result=$3::jsonb WHERE actor_id=$1 AND key=$2",
      [actor, k, JSON.stringify(original)],
    );
    const target = (
      await pool.query(
        "SELECT target_id FROM v2_authoring.audit WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4",
        [w, actor, action, k],
      )
    ).rows[0].target_id;
    await pool.query(
      "UPDATE v2_authoring.audit SET target_id='wrong' WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4",
      [w, actor, action, k],
    );
    expect((await get(`/onboarding-operations/${k}`, actor)).statusCode).toBe(
      503,
    );
    await pool.query(
      "UPDATE v2_authoring.audit SET target_id=$5 WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4",
      [w, actor, action, k, target],
    );
    expect(
      (await get(`/onboarding-operations/${k}`, actor)).json().result,
    ).toEqual(original);
  }
});
it("does not overflow the physical job revision or record a failed write", async () => {
  const w = await space(),
    key = randomUUID();
  await pool.query(
    "UPDATE v2_authoring.memberships SET job_revision=2147483647 WHERE workspace_id=$1 AND actor_id=$2",
    [w, actors[0]],
  );
  const response = await post(
    `/workspaces/${w}/my-job`,
    { jobRole: "other", expectedRevision: 2147483647 },
    actors[0],
    key,
  );
  expect(response.statusCode, response.body).toBe(409);
  expect((await get(`/onboarding-operations/${key}`)).json()).toEqual({
    status: "unknown",
  });
  expect(
    (await access()).workspaces.find((x: { id: string }) => x.id === w)
      .jobRevision,
  ).toBe(2147483647);
});
