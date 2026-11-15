import { randomUUID } from "node:crypto";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { WebCgApi } from "../../../apps/mcp/src/api-client";
import { createWebCgMcp } from "../../../apps/mcp/src/server";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({
  htmlValidator: fixtureHtmlValidator,
  pool,
  authenticate: fixtureAuthentication,
});
beforeAll(() => migrate(pool));
afterAll(async () => {
  await app.close();
  await pool.end();
});

it("reads actual API data and immediately enforces private resources and membership revocation", async () => {
  const { workspaceId, base } = await seedWorkspace(pool);
  const grid = {
    kind: "grid",
    title: "MCP 실제 그리드",
    description: "",
    width: 1920,
    height: 1080,
    columns: 2,
    rows: 1,
    safePercent: 5,
  };
  for (const [id, scope] of [
    ["public-grid", "workspace"],
    ["private-grid", "private"],
  ]) {
    const response = await app.inject({
      method: "POST",
      url: `${base}/catalog/grid`,
      headers: {
        authorization: "Bearer fixture-editor",
        "idempotency-key": randomUUID(),
      },
      payload: { id, scope, value: grid },
    });
    expect(response.statusCode).toBe(201);
  }
  const methods: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    methods.push(init?.method ?? "GET");
    const url = new URL(String(input));
    const response = await app.inject({
      method: "GET",
      url: url.pathname + url.search,
      headers: Object.fromEntries(new Headers(init?.headers)),
    });
    return new Response(response.body, {
      status: response.statusCode,
      headers: { "content-type": "application/json" },
    });
  };
  const api = new WebCgApi(
    {
      apiOrigin: "https://fixture.test",
      credentialFile: "/unused",
      workspaceIds: [workspaceId],
      allowLocalHttp: false,
    },
    fetcher,
    async () => ({
      version: 1,
      apiOrigin: "https://fixture.test",
      actorId: "viewer",
      accessToken: "fixture-viewer",
      expiresAt: Date.now() + 3600000,
    }),
  );
  const server = createWebCgMcp(api),
    client = new Client({ name: "mcp-api-test", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await client.connect(ct);
  const call = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: { workspaceId, ...args } });
  try {
    const listed = await call("webcg_list_grids");
    expect(listed.isError).toBeUndefined();
    expect(JSON.stringify(listed)).toContain("public-grid");
    expect(JSON.stringify(listed)).not.toContain("private-grid");
    const context = await call("webcg_get_grid_context", {
      gridId: "public-grid",
      expectedRevision: 1,
    });
    expect(context.isError).toBeUndefined();
    expect(
      (await call("webcg_get_grid_context", { gridId: "private-grid" }))
        .isError,
    ).toBe(true);
    expect(
      (
        await call("webcg_get_grid_context", {
          gridId: "public-grid",
          expectedRevision: 2,
        })
      ).isError,
    ).toBe(true);
    for (const kind of ["native", "html"])
      expect(
        (await call("webcg_list_graphics", { kind })).isError,
      ).toBeUndefined();
    await pool.query(
      "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id='viewer'",
      [workspaceId],
    );
    const revoked = await call("webcg_get_grid_context", {
      gridId: "public-grid",
    });
    expect(revoked.isError).toBe(true);
    expect(JSON.stringify(revoked)).toContain("forbidden");
    expect(methods.every((method) => method === "GET")).toBe(true);
  } finally {
    await client.close();
    await server.close();
  }
});
