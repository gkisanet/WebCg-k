import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capabilities, workspaceOperationActions } from "@webcg/contracts";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { checkWorkspaceOperationWire } from "../fixtures/operation-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let app: ReturnType<typeof createApi>, root: string;
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
beforeAll(async () => {
  await migrate(pool);
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id='editor' WHERE id=$1",
    [fixture.workspaceId],
  );
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=$2 WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId, capabilities],
  );
  root = await mkdtemp(join(tmpdir(), "webcg-operation-contract-"));
  app = createApi({
    pool,
    assetFiles: new LocalAssetFiles(root),
    authenticate: fixtureAuthentication,
  });
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await rm(root, { recursive: true, force: true });
});
it.each(workspaceOperationActions)(
  "dispatches %s without writing and rejects a workspace without membership",
  async (action) => {
    const url = `${fixture.base}/operations/${action}/${randomUUID()}`;
    const response = await app.inject({
      url,
      headers: { authorization: "Bearer fixture-editor" },
    });
    checkWorkspaceOperationWire("GET", url, response);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ status: "unknown" });
    const manifestUrl = `${url}/result`;
    const manifest = await app.inject({
      url: manifestUrl,
      headers: { authorization: "Bearer fixture-editor" },
    });
    checkWorkspaceOperationWire("GET", manifestUrl, manifest);
    expect(manifest.statusCode).toBe(200);
    expect(manifest.json()).toMatchObject({
      status: "unknown",
      workspaceId: fixture.workspaceId,
      action,
    });
    const chunkUrl = `${url}/result/chunks?sha256=${"0".repeat(64)}`;
    const chunk = await app.inject({
      url: chunkUrl,
      headers: { authorization: "Bearer fixture-editor" },
    });
    checkWorkspaceOperationWire("GET", chunkUrl, chunk);
    expect(chunk.statusCode).toBe(404);

    const denied = await app.inject({
      url: url.replace(fixture.workspaceId, `missing-${randomUUID()}`),
      headers: { authorization: "Bearer fixture-editor" },
    });
    checkWorkspaceOperationWire("GET", url, denied);
    expect([403, 404]).toContain(denied.statusCode);
  },
);
it("does not create receipts or audit entries during unknown lookups", async () => {
  for (const table of ["operations", "audit"]) {
    const count = await pool.query(
      `SELECT count(*)::int AS count FROM v2_authoring.${table} WHERE workspace_id=$1`,
      [fixture.workspaceId],
    );
    expect(count.rows[0].count).toBe(0);
  }
});
it("rechecks membership after it is removed for all 53 actions", async () => {
  await pool.query(
    "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  for (const action of workspaceOperationActions) {
    const url = `${fixture.base}/operations/${action}/${randomUUID()}`;
    const response = await app.inject({
      url,
      headers: { authorization: "Bearer fixture-editor" },
    });
    checkWorkspaceOperationWire("GET", url, response);
    expect(response.statusCode, `${action}: ${response.body}`).toBe(403);
    for (const suffix of [
      "/result",
      `/result/chunks?sha256=${"0".repeat(64)}`,
    ]) {
      const denied = await app.inject({
        url: url + suffix,
        headers: { authorization: "Bearer fixture-editor" },
      });
      checkWorkspaceOperationWire("GET", url + suffix, denied);
      expect(denied.statusCode).toBe(403);
    }
  }
});
