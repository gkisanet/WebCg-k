import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  checkContextProjectWire,
  writeContextProjectWireCoverage,
} from "../fixtures/context-project-wire-contract";
import { fixtureDatabaseUrl } from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const actor = `context-${randomUUID()}`;
const other = `other-${randomUUID()}`;
const workspace = `context-${randomUUID()}`;
const app = createApi({
  pool,
  authenticate: async (token) =>
    token === "context"
      ? { id: actor, label: "검증된 사용자" }
      : token === "other"
        ? { id: other }
        : null,
});
async function get(path: string, token = "context") {
  const response = await app.inject({
    url: path,
    headers: { authorization: `Bearer ${token}` },
  });
  checkContextProjectWire("GET", path, response);
  return response;
}
beforeAll(async () => {
  await migrate(pool);
  await pool.query(
    "INSERT INTO v2_authoring.workspaces(id,name,outlet,owner_actor_id) VALUES($1,'계약 검증','1TV',$2)",
    [workspace, actor],
  );
  await pool.query(
    "INSERT INTO v2_authoring.memberships(workspace_id,actor_id,job_role,capabilities) VALUES($1,$2,'designer',ARRAY['draft.read']),($1,$3,'other',ARRAY[]::text[])",
    [workspace, actor, other],
  );
});
afterAll(async () => {
  writeContextProjectWireCoverage("context");
  await app.close();
  await pool.end();
});
it("discovers verified identity and display labels without granting directory access to unreadable memberships", async () => {
  try {
    expect((await get("/api/v2/session", "forged")).statusCode).toBe(401);
    const session = await get("/api/v2/session");
    expect(session.statusCode).toBe(200);
    expect(session.headers["cache-control"]).toBe("no-store");
    expect(session.json().actorId).toBe(actor);
    expect(session.json().workspaces[0]).toMatchObject({
      id: workspace,
      canManage: true,
      capabilities: ["draft.read", "playout.rehearse"],
    });
    const directory = await get(
      `/api/v2/workspaces/${workspace}/members?limit=1`,
    );
    expect(directory.json()).toEqual({
      items: [{ actorId: actor, label: "검증된 사용자", jobRole: "designer" }],
      nextCursor: null,
    });
    expect(
      (await get(`/api/v2/workspaces/${workspace}/members`, "other"))
        .statusCode,
    ).toBe(403);
    expect((await get(`/api/v2/workspaces/missing/members`)).statusCode).toBe(
      403,
    );
    expect(
      (await get(`/api/v2/workspaces/${workspace}/members?limit=101`))
        .statusCode,
    ).toBe(400);
  } finally {
    await pool.query(
      "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
      [workspace, actor],
    );
  }
  expect(
    (await get(`/api/v2/workspaces/${workspace}/members`)).statusCode,
  ).toBe(403);
  expect((await get("/api/v2/session")).json().workspaces).toEqual([]);
});
it("paginates all memberships without silently truncating an MCP allowlisted workspace", async () => {
  const ids = Array.from(
    { length: 51 },
    (_, index) =>
      `context-page-${String(index).padStart(2, "0")}-${randomUUID()}`,
  );
  for (const id of ids) {
    await pool.query("INSERT INTO v2_authoring.workspaces(id) VALUES($1)", [
      id,
    ]);
    await pool.query(
      "INSERT INTO v2_authoring.memberships(workspace_id,actor_id,job_role,capabilities) VALUES($1,$2,'operator',ARRAY['draft.read'])",
      [id, actor],
    );
  }
  const first = (await get("/api/v2/session")).json();
  expect(first.workspaces).toHaveLength(50);
  expect(first.nextCursor).toBe(ids[49]);
  const last = (
    await get(`/api/v2/session?after=${encodeURIComponent(first.nextCursor)}`)
  ).json();
  expect(last.workspaces.map((w: { id: string }) => w.id)).toEqual([ids[50]]);
  expect(last.nextCursor).toBeNull();
  expect((await get("/api/v2/session?limit=1")).statusCode).toBe(400);
});
