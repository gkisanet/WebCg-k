import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, type GraphicUsage } from "@webcg/contracts";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { cuesheetOperationResult } from "../../../apps/api/src/cuesheet-operation-result";
import { createPool, migrate } from "../../../apps/api/src/db";
import { WebCgApi } from "../../../apps/mcp/src/api-client";
import { parseConfig } from "../../../apps/mcp/src/config";
import { downloadOperationResult } from "../../../apps/mcp/src/operation-download";
import { newUsage } from "../../../apps/studio/src/services/usage";
import { emptyAuthoringDraft } from "../fixtures/authoring";
import { checkWorkspaceOperationWire } from "../fixtures/operation-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let corruptPart = false,
  cancelAfterIndex = false;
let trace: string[] | undefined,
  cancel: AbortController | undefined,
  oversizedPart = false;
pool.on("connect", (client) => {
  const query = client.query.bind(client);
  client.query = ((...args: unknown[]) => {
    const sql = String(args[0]);
    trace?.push(sql);
    const pending = Reflect.apply(query, client, args);
    if (corruptPart && sql.startsWith("SELECT result->'items'"))
      return pending.then((r: { rows: { item: object }[] }) => ({
        ...r,
        rows: r.rows.map((row) => ({
          item: { ...row.item, title: "damaged" },
        })),
      }));
    // Force the remaining unsupported metadata branch, independently of size.
    if (oversizedPart && sql.includes("cuesheet_segment_head"))
      return pending.then((r: { rows: object[] }) => ({
        ...r,
        rows: r.rows.map((row) => ({ ...row, meta: null })),
      }));
    if (oversizedPart && sql.includes("AS item_sizes"))
      return pending.then((r: { rows: Record<string, unknown>[] }) => ({
        ...r,
        rows: r.rows.map((row) => ({ ...row, item_sizes: [65 * 1024 * 1024] })),
      }));
    if (
      cancel &&
      (cancelAfterIndex
        ? sql.includes("INSERT INTO v2_authoring.operation_result_indexes")
        : sql.startsWith("FETCH FORWARD 1 FROM operation_items"))
    ) {
      const controller = cancel;
      return pending.then((r: unknown) => {
        controller.abort();
        return r;
      });
    }
    return pending;
  }) as typeof client.query;
});
const app = createApi({ pool, authenticate: fixtureAuthentication });
const otherPool = createPool(fixtureDatabaseUrl());
const other = createApi({
  pool: otherPool,
  authenticate: fixtureAuthentication,
});
const headers = { authorization: "Bearer fixture-editor" };
let origin: string;
beforeAll(async () => {
  await migrate(pool);
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
});
afterAll(async () => {
  app.server.closeAllConnections();
  await app.close();
  await other.close();
  await pool.end();
  await otherPool.end();
});
const own =
  "workspace_id=$1 AND actor_id='editor' AND action='cuesheet.create' AND key=$2";
async function fixture(count = 1) {
  trace = undefined;
  cancel = undefined;
  oversizedPart = false;
  corruptPart = false;
  cancelAfterIndex = false;
  const f = await seedWorkspace(pool),
    key = randomUUID(),
    id = randomUUID();
  const draft = emptyAuthoringDraft(f.workspaceId, "큰 영수증 원본");
  for (let i = 0; i < 600; i++) {
    draft.scene.fields.push({
      id: `f-${i}`,
      type: "string",
      label: `문구 ${i}`,
      required: false,
      default: "",
    });
    draft.form.push({ fieldId: `f-${i}`, help: "", semanticId: null });
  }
  const write = async (
    path: string,
    payload: object,
    operationKey = randomUUID(),
  ) => {
    const response = await app.inject({
      method: "POST",
      url: f.base + path,
      headers: { ...headers, "idempotency-key": operationKey },
      payload,
    });
    expect(response.statusCode, response.body.slice(0, 500)).toBe(201);
    return response.json();
  };
  await write("/drafts", { draft });
  const published = await write(`/drafts/${draft.id}/publish`, {
    expectedRevision: 1,
  });
  const items = Array.from({ length: count }, (_, i) =>
    newUsage(
      id,
      f.workspaceId,
      published.publication,
      `item-${i}`,
      "순차 처리",
    ),
  );
  const result = await write(
    "/cuesheets",
    { id, title: "큰 결과", airDate: null, items },
    key,
  );
  // Model a legacy receipt without today's automatic section. The stored
  // cuesheet itself keeps the section; only this recovery fixture is historical.
  result.items = items;
  await pool.query(
    `UPDATE v2_authoring.operations SET result=$3::jsonb WHERE ${own}`,
    [f.workspaceId, key, JSON.stringify(result)],
  );
  return {
    ...f,
    id,
    key,
    result,
    items,
    identity: {
      workspaceId: f.workspaceId,
      action: "cuesheet.create" as const,
      key,
    },
    scope: { workspaceId: f.workspaceId, actorId: "editor" },
    path: `${f.base}/operations/cuesheet.create/${key}/result`,
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function request(f: Fixture, suffix = "", server = app) {
  const url = f.path + suffix;
  const response = await server.inject({ url, headers });
  checkWorkspaceOperationWire("GET", url, response);
  return response;
}
async function replaceValues(f: Fixture, fields: number, text: string) {
  // Construct valid legacy data in PostgreSQL; no aggregate receipt enters Node.
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(result,'{items}',
    (SELECT jsonb_agg(jsonb_set(value,'{data,values}',
      (SELECT jsonb_object_agg('f-'||n,$3::text) FROM generate_series(0,$4::int-1) n)) ORDER BY ordinal)
     FROM jsonb_array_elements(result->'items') WITH ORDINALITY entries(value,ordinal))) WHERE ${own}`,
    [f.workspaceId, f.key, text, fields],
  );
}
function expected(f: Fixture, items: Iterable<GraphicUsage>) {
  const hash = createHash("sha256");
  let length = 0;
  const append = (text: string) => {
    const bytes = Buffer.from(text);
    hash.update(bytes);
    length += bytes.length;
  };
  append(
    `{"action":"cuesheet.create","key":${JSON.stringify(f.key)},"result":{"cuesheet":${canonicalJson(f.result.cuesheet)},"items":[`,
  );
  let n = 0;
  for (const item of items) append(`${n++ ? "," : ""}${canonicalJson(item)}`);
  append(']},"status":"committed"}');
  return { sha256: hash.digest("hex"), byteLength: length };
}
const wholeReads = (sql: string[]) =>
  sql.filter((value) => /^SELECT (?:o\.)?result(?:,| FROM)/.test(value));

it.each([
  { count: 8, fields: 300, minimum: 128 },
  { count: 1, fields: 600, minimum: 32 },
])(
  "downloads $count items with $fields values without aggregate reads or body cache growth",
  async ({ count, fields, minimum }) => {
    const f = await fixture(count),
      text = "한".repeat(20000);
    await replaceValues(f, fields, text);
    const values = Object.fromEntries(
      Array.from({ length: fields }, (_, i) => [`f-${i}`, text]),
    );
    const target = expected(
      f,
      f.items.map((item) => ({ ...item, data: { ...item.data, values } })),
    );
    expect(target.byteLength).toBeGreaterThan(minimum * 1024 * 1024);
    const root = await mkdtemp(join(tmpdir(), "webcg-cue-scan-"));
    try {
      const output = join(root, "receipt.json");
      const api = new WebCgApi(
        parseConfig({
          apiOrigin: origin,
          credentialFile: join(root, "unused.json"),
          workspaceIds: [f.workspaceId],
          allowLocalHttp: true,
        }),
        fetch,
        async () => ({
          version: 1,
          apiOrigin: origin,
          actorId: "editor",
          accessToken: "fixture-editor",
          expiresAt: Date.now() + 3600000,
        }),
      );
      trace = [];
      await downloadOperationResult(api, { ...f.identity, output });
      const sql = trace;
      trace = undefined;
      const hash = createHash("sha256");
      for await (const bytes of createReadStream(output)) hash.update(bytes);
      const info = await stat(output);
      expect(hash.digest("hex")).toBe(target.sha256);
      expect(info.size).toBe(target.byteLength);
      expect(info.mode & 0o777).toBe(0o600);
      expect(wholeReads(sql)).toEqual([]);
      expect(
        sql.filter((value) =>
          value.startsWith("FETCH FORWARD 1 FROM operation_items"),
        ).length,
      ).toBeGreaterThan(count);
      expect(
        sql.some((value) =>
          value.includes("INSERT INTO v2_authoring.operation_result_chunks"),
        ),
      ).toBe(false);
      expect(
        (
          await pool.query(
            `SELECT 1 FROM v2_authoring.operation_result_cache WHERE ${own}`,
            [f.workspaceId, f.key],
          )
        ).rowCount,
      ).toBe(0);
      const stored = (
        await pool.query(
          `SELECT metadata_bytes FROM v2_authoring.operation_result_indexes WHERE ${own}`,
          [f.workspaceId, f.key],
        )
      ).rows[0];
      expect(stored.metadata_bytes).toBeLessThan(128 * 1024);
      trace = [];
      const warm = await request(
        f,
        `/chunks?sha256=${target.sha256}&offset=4194304`,
      );
      expect(warm.statusCode, warm.body.slice(0, 400)).toBe(200);
      expect(
        trace.some(
          (sql) =>
            sql.includes("AS item_sizes") || sql.startsWith("FETCH FORWARD"),
        ),
      ).toBe(false);
      expect(
        trace.filter((sql) => sql.startsWith("SELECT result->'items'")).length,
      ).toBe(1);
      trace = undefined;
    } finally {
      trace = undefined;
      await rm(root, { recursive: true, force: true });
    }
  },
  300000,
);

it("checks later items and hierarchy before releasing even the first requested window", async () => {
  const f = await fixture(2);
  await replaceValues(f, 80, "한".repeat(20000));
  const first = await request(f);
  expect(first.statusCode, first.body).toBe(200);
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(result,'{items,1,parentId}','"missing-parent"') WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  const response = await request(f, `/chunks?sha256=${first.json().sha256}`);
  expect(response.statusCode).toBe(503);
  expect(response.body).not.toContain("data");
});

it("rechecks cross-instance rights, digest changes and invalid offsets", async () => {
  const f = await fixture();
  await replaceValues(f, 80, "한".repeat(20000));
  const first = await request(f);
  expect(first.statusCode, first.body).toBe(200);
  expect(
    (await request(f, `/chunks?sha256=${first.json().sha256}&offset=1`, other))
      .statusCode,
  ).toBe(400);
  expect(
    (
      await request(
        f,
        `/chunks?sha256=${first.json().sha256}&offset=8388608`,
        other,
      )
    ).statusCode,
  ).toBe(400);
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(result,'{cuesheet,title}','"수리"') WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  expect(
    (await request(f, `/chunks?sha256=${first.json().sha256}`, other))
      .statusCode,
  ).toBe(409);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'",
    [f.workspaceId],
  );
  expect((await request(f, "", other)).statusCode).toBe(403);
});

it("stops subsequent cursor reads on cancellation and releases the shared builder lock", async () => {
  const f = await fixture(2);
  await replaceValues(f, 80, "한".repeat(20000));
  cancel = new AbortController();
  trace = [];
  await expect(
    cuesheetOperationResult(
      pool,
      f.scope,
      f.identity,
      undefined,
      cancel.signal,
    ),
  ).rejects.toThrow();
  const sql = trace;
  trace = undefined;
  cancel = undefined;
  expect(
    sql.filter((value) =>
      value.startsWith("FETCH FORWARD 1 FROM operation_items"),
    ),
  ).toHaveLength(1);
  const connection = await otherPool.connect();
  try {
    expect(
      (
        await connection.query(
          "SELECT pg_try_advisory_xact_lock(20261016,54) AS acquired",
        )
      ).rows[0].acquired,
    ).toBe(true);
  } finally {
    connection.release();
  }
  expect((await request(f, "", other)).statusCode).toBe(200);
});

it("retains the original reader when legacy metadata exceeds the segment projection budget", async () => {
  const f = await fixture();
  oversizedPart = true;
  trace = [];
  try {
    const response = await request(f);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject(expected(f, f.items));
    expect(wholeReads(trace).length).toBeGreaterThan(0);
    expect(trace.some((sql) => sql.startsWith("FETCH FORWARD"))).toBe(false);
  } finally {
    trace = undefined;
    oversizedPart = false;
  }
});

it("rejects metadata and selected part corruption, and rebuilds expired indexes across API instances", async () => {
  const f = await fixture();
  await replaceValues(f, 80, "한".repeat(20000));
  const pair = await Promise.all([request(f), request(f, "", other)]);
  expect(pair.map((r) => r.statusCode)).toEqual([200, 200]);
  expect(pair[0]?.json()).toEqual(pair[1]?.json());
  const first = pair[0]?.json();
  const original = (
    await pool.query(
      `SELECT parts FROM v2_authoring.operation_result_indexes WHERE ${own}`,
      [f.workspaceId, f.key],
    )
  ).rows[0];
  await pool.query(
    `UPDATE v2_authoring.operation_result_indexes SET parts=jsonb_set(parts,'{1,sha256}',to_jsonb($3::text)) WHERE ${own}`,
    [f.workspaceId, f.key, "0".repeat(64)],
  );
  expect((await request(f)).statusCode).toBe(503);
  await pool.query(
    `UPDATE v2_authoring.operation_result_indexes SET parts=$3::jsonb WHERE ${own}`,
    [f.workspaceId, f.key, JSON.stringify(original.parts)],
  );
  corruptPart = true;
  try {
    expect(
      (await request(f, `/chunks?sha256=${first.sha256}`)).statusCode,
    ).toBe(503);
  } finally {
    corruptPart = false;
  }
  await pool.query(
    `UPDATE v2_authoring.operation_result_indexes SET expires_at=clock_timestamp()-interval '1 second' WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  expect((await request(f, "", other)).json()).toEqual(first);
  await pool.query(
    `UPDATE v2_authoring.audit SET after_revision=after_revision+1 WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  expect(
    (
      await pool.query(
        `SELECT 1 FROM v2_authoring.operation_result_indexes WHERE ${own}`,
        [f.workspaceId, f.key],
      )
    ).rowCount,
  ).toBe(0);
  expect((await request(f)).statusCode).toBe(503);
  await pool.query(
    `UPDATE v2_authoring.audit SET after_revision=after_revision-1 WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  expect((await request(f)).statusCode).toBe(200);
  await pool.query(`DELETE FROM v2_authoring.audit WHERE ${own}`, [
    f.workspaceId,
    f.key,
  ]);
  expect(
    (
      await pool.query(
        `SELECT 1 FROM v2_authoring.operation_result_indexes WHERE ${own}`,
        [f.workspaceId, f.key],
      )
    ).rowCount,
  ).toBe(0);
  expect((await request(f)).statusCode).toBe(503);
  await pool.query(`DELETE FROM v2_authoring.operations WHERE ${own}`, [
    f.workspaceId,
    f.key,
  ]);
  expect((await request(f)).json().status).toBe("unknown");
  expect((await request(f, `/chunks?sha256=${first.sha256}`)).statusCode).toBe(
    404,
  );
});

it("rolls back an index saved just as the client cancels", async () => {
  const f = await fixture();
  await replaceValues(f, 80, "한".repeat(20000));
  cancel = new AbortController();
  cancelAfterIndex = true;
  try {
    await expect(
      cuesheetOperationResult(
        pool,
        f.scope,
        f.identity,
        undefined,
        cancel.signal,
      ),
    ).rejects.toThrow();
  } finally {
    cancel = undefined;
    cancelAfterIndex = false;
  }
  expect(
    (
      await pool.query(
        `SELECT 1 FROM v2_authoring.operation_result_indexes WHERE ${own}`,
        [f.workspaceId, f.key],
      )
    ).rowCount,
  ).toBe(0);
  expect((await request(f)).statusCode).toBe(200);
});

it("lets an evictor remove an index while a verified reader waits for the shared slot", async () => {
  const f = await fixture();
  await replaceValues(f, 80, "한".repeat(20000));
  const first = await request(f);
  expect(first.statusCode).toBe(200);
  const connection = await otherPool.connect();
  let pending: ReturnType<typeof request> | undefined;
  try {
    await connection.query("BEGIN");
    await connection.query("SET LOCAL lock_timeout='2s'");
    await connection.query("SELECT pg_advisory_xact_lock(20261016,54)");
    trace = [];
    pending = request(f, `/chunks?sha256=${first.json().sha256}`);
    for (
      let n = 0;
      n < 200 &&
      !trace.some((sql) => sql.includes("pg_advisory_xact_lock(20261016, 54)"));
      n++
    )
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(
      trace.some((sql) => sql.includes("pg_advisory_xact_lock(20261016, 54)")),
    ).toBe(true);
    expect(
      (
        await connection.query(
          `DELETE FROM v2_authoring.operation_result_indexes WHERE ${own}`,
          [f.workspaceId, f.key],
        )
      ).rowCount,
    ).toBe(1);
    await connection.query("COMMIT");
    expect((await pending).statusCode).toBe(200);
  } finally {
    await connection.query("ROLLBACK");
    connection.release();
    trace = undefined;
    await pending;
  }
  expect((await request(f)).json()).toEqual(first.json());
});

it("evicts only rebuildable indexes under synthetic metadata capacity pressure", async () => {
  const f = await fixture();
  await replaceValues(f, 80, "한".repeat(20000));
  expect((await request(f)).statusCode).toBe(200);
  try {
    await pool.query(
      `INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result)
      SELECT $1,'editor','cuesheet.create','pressure-'||n,repeat('0',64),$2::jsonb FROM generate_series(1,70) n`,
      [f.workspaceId, JSON.stringify(f.result)],
    );
    await pool.query(
      `INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,after_revision,changed_sections)
      SELECT $1,'editor','cuesheet.create','pressure-'||n,$2,1,ARRAY['fixture'] FROM generate_series(1,70) n`,
      [f.workspaceId, f.id],
    );
    // Synthetic accounting rows exercise eviction; they are never returned as verified receipts.
    await pool.query(
      `INSERT INTO v2_authoring.operation_result_indexes
      (workspace_id,actor_id,action,key,target_id,after_revision,sha256,byte_length,parts,metadata_sha256,metadata_bytes,created_at,expires_at)
      SELECT workspace_id,actor_id,action,'pressure-'||n,target_id,after_revision,sha256,byte_length,parts,metadata_sha256,131072,
        clock_timestamp()-interval '1 hour',clock_timestamp()+interval '30 minutes'
      FROM v2_authoring.operation_result_indexes CROSS JOIN generate_series(1,70) n WHERE ${own}`,
      [f.workspaceId, f.key],
    );
    await pool.query(
      `DELETE FROM v2_authoring.operation_result_indexes WHERE ${own}`,
      [f.workspaceId, f.key],
    );
    expect((await request(f)).statusCode).toBe(200);
    const summary = (
      await pool.query(
        "SELECT sum(metadata_bytes)::float8 AS bytes,count(*)::int AS count FROM v2_authoring.operation_result_indexes",
      )
    ).rows[0];
    expect(summary.bytes).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(summary.count).toBeLessThanOrEqual(256);
    expect(
      (
        await pool.query(
          "SELECT 1 FROM v2_authoring.operations WHERE workspace_id=$1 AND key LIKE 'pressure-%'",
          [f.workspaceId],
        )
      ).rowCount,
    ).toBe(70);
  } finally {
    await pool.query(
      "DELETE FROM v2_authoring.audit WHERE workspace_id=$1 AND key LIKE 'pressure-%'",
      [f.workspaceId],
    );
    await pool.query(
      "DELETE FROM v2_authoring.operations WHERE workspace_id=$1 AND key LIKE 'pressure-%'",
      [f.workspaceId],
    );
  }
});
