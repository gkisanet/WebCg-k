import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import {
  bootstrapSchema,
  bootstrapWorkspace,
} from "../../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../../apps/api/src/db";
import { fixtureDatabaseUrl } from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const actorId = randomUUID();
const app = createApi({
  pool,
  authenticate: async (token) =>
    token === "session-fixture" ? { id: actorId } : null,
});
const headers = { authorization: "Bearer session-fixture" };
beforeAll(() => migrate(pool));
afterAll(async () => {
  await app.close();
  await pool.end();
});

it("session discovery requires verified authentication", async () => {
  expect((await app.inject({ url: "/api/v2/session" })).statusCode).toBe(401);
  expect(
    (
      await app.inject({
        url: "/api/v2/session",
        headers: { authorization: "Bearer forged" },
      })
    ).statusCode,
  ).toBe(401);
});
it("authentication alone creates no membership", async () => {
  const result = await app.inject({ url: "/api/v2/session", headers });
  expect(result.statusCode).toBe(200);
  expect(result.json()).toEqual({ actorId, workspaces: [], nextCursor: null });
  expect(result.headers["cache-control"]).toBe("no-store");
});
it("bootstrap creates only an explicit new workspace, records operator provenance, never overwrites", async () => {
  const input = {
    actorId,
    workspaceId: `session-${randomUUID()}`,
    capabilities: ["draft.read", "asset.use"],
    jobRole: "designer",
  };
  await bootstrapWorkspace(pool, input);
  try {
    await expect(
      bootstrapWorkspace(pool, {
        ...input,
        capabilities: ["draft.read", "draft.edit"],
      }),
    ).rejects.toThrow();
    const result = await app.inject({ url: "/api/v2/session", headers });
    expect(result.json().workspaces).toEqual([
      {
        id: input.workspaceId,
        capabilities: [...input.capabilities, "playout.rehearse"],
        jobRole: "designer",
      },
    ]);
    const audit = await pool.query(
      "SELECT actor_id, action FROM v2_authoring.audit WHERE workspace_id = $1",
      [input.workspaceId],
    );
    expect(audit.rows).toEqual([
      { actor_id: "system:bootstrap", action: "workspace.bootstrap" },
    ]);
    const denied = await app.inject({
      method: "POST",
      url: `/api/v2/workspaces/${input.workspaceId}/assets/images?name=test`,
      headers: {
        ...headers,
        "content-type": "image/png",
        "idempotency-key": randomUUID(),
      },
      payload: Buffer.from([]),
    });
    expect(denied.statusCode).not.toBe(201);
  } finally {
    await pool.query(
      "DELETE FROM v2_authoring.memberships WHERE workspace_id = $1 AND actor_id = $2",
      [input.workspaceId, actorId],
    );
  }
  expect(
    (await app.inject({ url: "/api/v2/session", headers })).json().workspaces,
  ).toEqual([]);
});
it("capabilities are explicit and must include prerequisite reads", () => {
  for (const capabilities of [
    ["admin"],
    ["draft.edit"],
    ["asset.upload"],
    ["font.register"],
    ["asset.use", "asset.use"],
  ])
    expect(() =>
      bootstrapSchema.parse({ actorId, workspaceId: "test", capabilities }),
    ).toThrow();
});
it("all initial members are created atomically and cross-workspace initialization is rejected", async () => {
  const workspaceId = `multi-${randomUUID()}`;
  const editor = {
    workspaceId,
    actorId: randomUUID(),
    capabilities: ["draft.read", "draft.edit"],
  };
  const viewer = {
    workspaceId,
    actorId: randomUUID(),
    capabilities: ["draft.read"],
  };
  await expect(
    bootstrapWorkspace(pool, editor, [{ ...viewer, workspaceId: "foreign" }]),
  ).rejects.toThrow();
  expect(
    (
      await pool.query("SELECT 1 FROM v2_authoring.workspaces WHERE id=$1", [
        workspaceId,
      ])
    ).rowCount,
  ).toBe(0);
  await bootstrapWorkspace(pool, editor, [viewer]);
  expect(
    (
      await pool.query(
        "SELECT 1 FROM v2_authoring.memberships WHERE workspace_id=$1",
        [workspaceId],
      )
    ).rowCount,
  ).toBe(2);
});
it("reports verified workspace management independently of optional workspace labels", async () => {
  const workspaceId = `owned-unnamed-${randomUUID()}`;
  await bootstrapWorkspace(pool, {
    workspaceId,
    actorId,
    capabilities: ["draft.read"],
  });
  await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id=$2 WHERE id=$1",
    [workspaceId, actorId],
  );
  const page = (await app.inject({ url: "/api/v2/session", headers })).json();
  expect(
    page.workspaces.find((w: { id: string }) => w.id === workspaceId),
  ).toMatchObject({ canManage: true });
  await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id=$2 WHERE id=$1",
    [workspaceId, randomUUID()],
  );
  const other = (await app.inject({ url: "/api/v2/session", headers })).json();
  expect(
    other.workspaces.find((w: { id: string }) => w.id === workspaceId),
  ).toMatchObject({ canManage: false });
  await pool.query(
    "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
    [workspaceId, actorId],
  );
});
it("session pages contain only owned memberships, filter unknown grants and reject invalid queries", async () => {
  const prefix = `page-${randomUUID()}`;
  for (let i = 0; i < 51; i++)
    await bootstrapWorkspace(pool, {
      actorId,
      workspaceId: `${prefix}-${String(i).padStart(2, "0")}`,
      capabilities: ["draft.read"],
    });
  await bootstrapWorkspace(pool, {
    actorId: randomUUID(),
    workspaceId: `${prefix}-foreign`,
    capabilities: ["draft.read"],
  });
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities = ARRAY['draft.read','future.admin'] WHERE workspace_id=$1",
    [`${prefix}-00`],
  );
  const first = (await app.inject({ url: "/api/v2/session", headers })).json();
  expect(first.workspaces).toHaveLength(50);
  expect(first.workspaces[0].capabilities).toEqual(["draft.read"]);
  const last = (
    await app.inject({
      url: `/api/v2/session?after=${encodeURIComponent(first.nextCursor)}`,
      headers,
    })
  ).json();
  expect(last.workspaces).toEqual([
    { id: `${prefix}-50`, capabilities: ["draft.read"], jobRole: "other" },
  ]);
  expect(last.nextCursor).toBeNull();
  expect(
    (await app.inject({ url: "/api/v2/session?actorId=forged", headers }))
      .statusCode,
  ).toBe(400);
});
