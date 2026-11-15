import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { PlayoutSessionStore } from "../../../apps/api/src/playout-sessions";
import type { ApiServiceRole } from "../../../packages/contracts/src/playout-routing";
import { htmlTransitionFixture } from "../fixtures/html-transitions";
import { fixtureDatabaseUrl, seedWorkspace } from "./fixture-db";

const cleanup: Array<() => Promise<unknown>> = [];
afterAll(async () => {
  for (const close of cleanup.reverse()) await close();
});
function fixture(role: ApiServiceRole) {
  const pool = createPool("postgresql://unused:unused@127.0.0.1:1/unused");
  const query = vi
    .spyOn(pool, "query")
    .mockResolvedValue({ rows: [], rowCount: 0 } as never);
  const app = createApi({
    pool,
    serviceRole: role,
    authenticate: async (token) =>
      token === "fixture" ? { id: "actor" } : null,
  });
  cleanup.push(
    () => pool.end(),
    () => app.close(),
  );
  return { app, query };
}
it("isolates authoring and control endpoints before any business database access", async () => {
  for (const [role, path] of [
    ["playout", "/api/v2/workspaces/w/programs"],
    ["authoring", "/api/v2/playout-renderer/sync"],
    ["authoring", "/api/v2/workspaces/w/playout-projects/p/sessions"],
  ] as const) {
    const { app, query } = fixture(role);
    const response = await app.inject({
      url: path,
      headers: { authorization: "Bearer fixture" },
    });
    expect(response.statusCode, response.body).toBe(404);
    expect(query).not.toHaveBeenCalled();
  }
});
it("keeps real authentication and workspace discovery on both roles", async () => {
  for (const role of ["authoring", "playout"] as const) {
    const { app } = fixture(role);
    expect((await app.inject({ url: "/api/v2/session" })).statusCode).toBe(401);
    const response = await app.inject({
      url: "/api/v2/session",
      headers: { authorization: "Bearer fixture" },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().workspaces).toEqual([]);
  }
});
it("starting the authoring process preserves a currently claimed output session", async () => {
  const pool = createPool(fixtureDatabaseUrl());
  await migrate(pool);
  const f = await seedWorkspace(pool);
  const material = htmlTransitionFixture();
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.rehearse') WHERE workspace_id=$1 AND actor_id='editor'",
    [f.workspaceId],
  );
  const document = JSON.stringify(material.project).replaceAll(
    material.project.workspaceId,
    f.workspaceId,
  );
  await pool.query(
    "INSERT INTO v2_authoring.playout_preparations(workspace_id,id,revision,document) VALUES($1,$2,1,$3::jsonb)",
    [f.workspaceId, material.project.id, document],
  );
  const store = new PlayoutSessionStore(pool);
  const scope = { workspaceId: f.workspaceId, actorId: "editor" };
  const created = await store.create(scope, material.project.id, randomUUID(), {
    profile: "hd",
    expectedRevision: 1,
  });
  const id = created.session.identity.sessionId;
  await store.lease(scope, material.project.id, id, randomUUID(), {
    kind: "join",
    controllerId: "window",
  });
  const read = async () =>
    (
      await pool.query(
        "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2",
        [f.workspaceId, id],
      )
    ).rows[0].document;
  const before = await read();
  const temporary = await mkdtemp(join(tmpdir(), "webcg-authoring-role-"));
  await mkdir(join(temporary, "assets"));
  const socket = createServer();
  await new Promise<void>((resolve) => socket.listen(0, "127.0.0.1", resolve));
  const address = socket.address();
  if (!address || typeof address === "string") throw Error("port");
  const port = address.port;
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: join(process.cwd(), "apps/api"),
    env: {
      ...process.env,
      WEBCG_V2_DATABASE_URL: fixtureDatabaseUrl(),
      WEBCG_V2_API_ROLE: "authoring",
      WEBCG_V2_API_PORT: String(port),
      WEBCG_V2_ASSET_ROOT: join(temporary, "assets"),
      WEBCG_V2_AI_KEY_FILE: join(temporary, "ai.key"),
      WEBCG_V2_AUTH_URL: "http://127.0.0.1:56441",
      WEBCG_V2_AUTH_PUBLIC_KEY: "fixture-public",
      WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
    },
    stdio: "ignore",
  });
  try {
    await expect
      .poll(
        async () => {
          try {
            return (
              await fetch(`http://127.0.0.1:${port}/api/v2/session`, {
                signal: AbortSignal.timeout(500),
              })
            ).status;
          } catch {
            return 0;
          }
        },
        { timeout: 10000 },
      )
      .toBe(401);
    expect(await read()).toEqual(before);
  } finally {
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", () => resolve());
    });
    await pool.end();
    await rm(temporary, { recursive: true, force: true });
  }
});
