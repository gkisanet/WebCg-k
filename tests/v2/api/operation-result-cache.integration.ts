import { createHash, randomUUID } from "node:crypto";
import { canonicalJson } from "@webcg/contracts";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { cuesheetOperationResult } from "../../../apps/api/src/cuesheet-operation-result";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({ pool, authenticate: fixtureAuthentication });
const headers = { authorization: "Bearer fixture-editor" };
beforeAll(async () => {
  await migrate(pool);
});
afterAll(async () => {
  await app.close();
  await pool.end();
});
async function fixture() {
  const f = await seedWorkspace(pool),
    key = randomUUID(),
    id = randomUUID();
  const saved = await app.inject({
    method: "POST",
    url: `${f.base}/cuesheets`,
    headers: { ...headers, "idempotency-key": key },
    payload: { id, title: "복구", airDate: null },
  });
  expect(saved.statusCode, saved.body).toBe(201);
  return {
    ...f,
    key,
    id,
    path: `${f.base}/operations/cuesheet.create/${key}/result`,
    identity: {
      workspaceId: f.workspaceId,
      action: "cuesheet.create" as const,
      key,
    },
    scope: { workspaceId: f.workspaceId, actorId: "editor" },
    receipt: {
      status: "committed",
      action: "cuesheet.create",
      key,
      result: saved.json(),
    },
  };
}
const own =
  "workspace_id=$1 AND actor_id='editor' AND action='cuesheet.create' AND key=$2";
it("reuses a verified canonical result across API instances and keeps current rights", async () => {
  const f = await fixture();
  const otherPool = createPool(fixtureDatabaseUrl());
  const other = createApi({
    pool: otherPool,
    authenticate: fixtureAuthentication,
  });
  try {
    const manifests = await Promise.all(
      [app, other].map((server) => server.inject({ url: f.path, headers })),
    );
    for (const result of manifests)
      expect(result.statusCode, result.body).toBe(200);
    const expected = createHash("sha256")
      .update(canonicalJson(f.receipt))
      .digest("hex");
    const [first, second] = manifests;
    if (!first || !second) throw Error("missing_manifest");
    expect(first.json().sha256).toBe(expected);
    expect(second.json()).toEqual(first.json());
    const rows = await pool.query(
      `SELECT count(*)::int AS count FROM v2_authoring.operation_result_cache WHERE ${own}`,
      [f.workspaceId, f.key],
    );
    expect(rows.rows[0].count).toBe(1);
    const chunk = await other.inject({
      url: `${f.path}/chunks?sha256=${expected}`,
      headers,
    });
    expect(chunk.statusCode, chunk.body).toBe(200);
    expect(Buffer.from(chunk.json().data, "base64").toString()).toBe(
      canonicalJson(f.receipt),
    );
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'",
      [f.workspaceId],
    );
    expect((await other.inject({ url: f.path, headers })).statusCode).toBe(403);
  } finally {
    await other.close();
    await otherPool.end();
  }
});
it("invalidates on source/audit repair and never serves stale or malformed results", async () => {
  const f = await fixture();
  const first = await app.inject({ url: f.path, headers });
  expect(first.statusCode, first.body).toBe(200);
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(result,'{cuesheet,title}','"수정"') WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  expect(
    (
      await pool.query(
        `SELECT count(*)::int AS count FROM v2_authoring.operation_result_cache WHERE ${own}`,
        [f.workspaceId, f.key],
      )
    ).rows[0].count,
  ).toBe(0);
  expect(
    (
      await app.inject({
        url: `${f.path}/chunks?sha256=${first.json().sha256}`,
        headers,
      })
    ).statusCode,
  ).toBe(409);
  // A successful manifest request persists the repaired representation.
  expect((await app.inject({ url: f.path, headers })).statusCode).toBe(200);
  await pool.query(
    `UPDATE v2_authoring.audit SET after_revision=after_revision+1 WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  const invalid = await app.inject({ url: f.path, headers });
  expect(invalid.statusCode).toBe(503);
  expect(invalid.body).not.toContain("수정");
  expect(
    (
      await pool.query(
        `SELECT count(*)::int AS count FROM v2_authoring.operation_result_cache WHERE ${own}`,
        [f.workspaceId, f.key],
      )
    ).rows[0].count,
  ).toBe(0);
  await pool.query(`DELETE FROM v2_authoring.audit WHERE ${own}`, [
    f.workspaceId,
    f.key,
  ]);
  expect((await app.inject({ url: f.path, headers })).statusCode).toBe(503);
});
it("rejects corrupt/missing chunks and rebuilds expired caches without changing the receipt", async () => {
  const f = await fixture();
  const first = await app.inject({ url: f.path, headers });
  const sha = first.json().sha256;
  const part = (
    await pool.query(
      `SELECT data FROM v2_authoring.operation_result_chunks WHERE ${own}`,
      [f.workspaceId, f.key],
    )
  ).rows[0];
  const damaged = Buffer.from(part.data);
  damaged[0] = (damaged[0] ?? 0) ^ 1;
  await pool.query(
    `UPDATE v2_authoring.operation_result_chunks SET data=$3 WHERE ${own}`,
    [f.workspaceId, f.key, damaged],
  );
  expect(
    (await app.inject({ url: `${f.path}/chunks?sha256=${sha}`, headers }))
      .statusCode,
  ).toBe(503);
  await pool.query(
    `DELETE FROM v2_authoring.operation_result_chunks WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  expect((await app.inject({ url: f.path, headers })).statusCode).toBe(503);
  await pool.query(
    `UPDATE v2_authoring.operation_result_cache SET expires_at=clock_timestamp()-interval '1 second' WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  const rebuilt = await app.inject({ url: f.path, headers });
  expect(rebuilt.statusCode, rebuilt.body).toBe(200);
  expect(rebuilt.json().sha256).toBe(sha);
  await pool.query(`DELETE FROM v2_authoring.audit WHERE ${own}`, [
    f.workspaceId,
    f.key,
  ]);
  await pool.query(`DELETE FROM v2_authoring.operations WHERE ${own}`, [
    f.workspaceId,
    f.key,
  ]);
  expect(
    (
      await pool.query(
        `SELECT count(*)::int AS count FROM v2_authoring.operation_result_chunks WHERE ${own}`,
        [f.workspaceId, f.key],
      )
    ).rows[0].count,
  ).toBe(0);
  expect((await app.inject({ url: f.path, headers })).json().status).toBe(
    "unknown",
  );
});
it("rolls back partial cache creation on cancellation and preserves the original operation", async () => {
  const f = await fixture(),
    abort = new AbortController();
  const connect = pool.connect.bind(pool);
  const traced = new Proxy(pool, {
    get(target, name) {
      if (name !== "connect") return Reflect.get(target, name);
      return async () => {
        const client = await connect(),
          query = client.query.bind(client),
          release = client.release.bind(client);
        client.query = ((...args: unknown[]) => {
          const pending = Reflect.apply(query, client, args);
          if (
            typeof args[0] === "string" &&
            args[0].includes("INSERT INTO v2_authoring.operation_result_chunks")
          )
            return pending.then((result: unknown) => {
              abort.abort();
              return result;
            });
          return pending;
        }) as typeof client.query;
        client.release = ((...args: unknown[]) => {
          client.query = query;
          Reflect.apply(release, client, args);
        }) as typeof client.release;
        return client;
      };
    },
  });
  await expect(
    cuesheetOperationResult(
      traced,
      f.scope,
      f.identity,
      undefined,
      abort.signal,
    ),
  ).rejects.toThrow();
  expect(
    (
      await pool.query(
        `SELECT count(*)::int AS count FROM v2_authoring.operation_result_cache WHERE ${own}`,
        [f.workspaceId, f.key],
      )
    ).rows[0].count,
  ).toBe(0);
  expect(
    (
      await pool.query(
        `SELECT count(*)::int AS count FROM v2_authoring.operations WHERE ${own}`,
        [f.workspaceId, f.key],
      )
    ).rows[0].count,
  ).toBe(1);
  expect((await app.inject({ url: f.path, headers })).statusCode).toBe(200);
});
it("recovers valid oversized legacy headers without consuming the cache", async () => {
  const f = await fixture();
  const result = {
    ...f.receipt.result,
    cuesheet: {
      ...f.receipt.result.cuesheet,
      designExcludedItemIds: Array.from(
        { length: 5000 },
        (_, i) => `${i}-${"a".repeat(120)}`,
      ),
    },
  };
  await pool.query(
    `UPDATE v2_authoring.operations SET result=$3::jsonb WHERE ${own}`,
    [f.workspaceId, f.key, JSON.stringify(result)],
  );
  const manifest = await app.inject({ url: f.path, headers });
  expect(manifest.statusCode, manifest.body).toBe(200);
  expect(manifest.json().sha256).toBe(
    createHash("sha256")
      .update(canonicalJson({ ...f.receipt, result }))
      .digest("hex"),
  );
  expect(
    (
      await pool.query(
        `SELECT count(*)::int AS count FROM v2_authoring.operation_result_cache WHERE ${own}`,
        [f.workspaceId, f.key],
      )
    ).rows[0].count,
  ).toBe(0);
});
it("rejects duplicate IDs, cycles, foreign items and unexpected envelope keys before cache commit", async () => {
  const f = await fixture();
  const section = {
    schemaVersion: 1,
    kind: "section",
    workspaceId: f.workspaceId,
    cuesheetId: f.id,
    id: "section",
    revision: 1,
    title: "부분",
    parentId: null,
  };
  for (const result of [
    { ...f.receipt.result, items: [section, section] },
    { ...f.receipt.result, items: [{ ...section, parentId: "section" }] },
    { ...f.receipt.result, items: [{ ...section, workspaceId: "other" }] },
    { ...f.receipt.result, unexpected: true },
  ]) {
    await pool.query(
      `UPDATE v2_authoring.operations SET result=$3::jsonb WHERE ${own}`,
      [f.workspaceId, f.key, JSON.stringify(result)],
    );
    expect((await app.inject({ url: f.path, headers })).statusCode).toBe(503);
    expect(
      (
        await pool.query(
          `SELECT count(*)::int AS count FROM v2_authoring.operation_result_cache WHERE ${own}`,
          [f.workspaceId, f.key],
        )
      ).rows[0].count,
    ).toBe(0);
  }
});
it("evicts under the shared byte and entry budgets without deleting original operations", async () => {
  const f = await fixture();
  // Synthetic cache accounting pressure, scoped to a disposable workspace. No business data is removed.
  await pool.query(
    `INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result)
    SELECT $1,'editor','cuesheet.create','capacity-'||n,'fixture',$2::jsonb FROM generate_series(1,257) n`,
    [f.workspaceId, JSON.stringify(f.receipt.result)],
  );
  await pool.query(
    `INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,after_revision,changed_sections)
    SELECT workspace_id,actor_id,action,key,$2,1,ARRAY['fixture'] FROM v2_authoring.operations
    WHERE workspace_id=$1 AND key LIKE 'capacity-%'`,
    [f.workspaceId, f.id],
  );
  await pool.query(
    `INSERT INTO v2_authoring.operation_result_cache(workspace_id,actor_id,action,key,target_id,after_revision,sha256,byte_length,created_at,expires_at)
    SELECT workspace_id,actor_id,action,key,$2,1,repeat('0',64),
      CASE WHEN key IN ('capacity-1','capacity-2') THEN 134217728 ELSE 1 END,
      clock_timestamp()-interval '1 day',clock_timestamp()+interval '30 minutes'
    FROM v2_authoring.operations WHERE workspace_id=$1 AND key LIKE 'capacity-%'`,
    [f.workspaceId, f.id],
  );
  try {
    const manifest = await app.inject({ url: f.path, headers });
    expect(manifest.statusCode, manifest.body).toBe(200);
    const summary = (
      await pool.query(
        "SELECT count(*)::int AS count,sum(byte_length)::float8 AS bytes FROM v2_authoring.operation_result_cache",
      )
    ).rows[0];
    expect(summary.count).toBeLessThanOrEqual(256);
    expect(summary.bytes).toBeLessThanOrEqual(256 * 1024 * 1024);
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM v2_authoring.operations WHERE workspace_id=$1",
          [f.workspaceId],
        )
      ).rows[0].count,
    ).toBe(258);
  } finally {
    await pool.query(
      "DELETE FROM v2_authoring.audit WHERE workspace_id=$1 AND key LIKE 'capacity-%'",
      [f.workspaceId],
    );
    await pool.query(
      "DELETE FROM v2_authoring.operations WHERE workspace_id=$1 AND key LIKE 'capacity-%'",
      [f.workspaceId],
    );
  }
});
