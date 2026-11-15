import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson } from "@webcg/contracts";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { executeResultPreparation } from "../../../apps/api/src/operation-result-preparation-worker";
import { OperationResultPreparations } from "../../../apps/api/src/operation-result-preparations";
import { WebCgApi } from "../../../apps/mcp/src/api-client";
import { parseConfig } from "../../../apps/mcp/src/config";
import { downloadOperationResult } from "../../../apps/mcp/src/operation-download";
import { newUsage } from "../../../apps/studio/src/services/usage";
import {
  checkWorkspaceOperationWire,
  operationWireSchema,
} from "../fixtures/operation-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let pause: (() => Promise<void>) | undefined;
let oversize = false;
let pauseRead: (() => Promise<void>) | undefined;
let trace: string[] | undefined;
pool.on("connect", (client) => {
  const query = client.query.bind(client);
  client.query = ((...args: unknown[]) => {
    const sql = String(args[0]);
    trace?.push(sql);
    const pending = Reflect.apply(query, client, args);
    if (
      pauseRead &&
      sql.startsWith("SELECT * FROM v2_authoring.operation_result_preparations")
    ) {
      const gate = pauseRead;
      pauseRead = undefined;
      return pending.then(async (r: unknown) => {
        await gate();
        return r;
      });
    }
    if (pause && sql.startsWith("FETCH FORWARD 1 FROM operation_items")) {
      const gate = pause;
      pause = undefined;
      return pending.then(async (r: unknown) => {
        await gate();
        return r;
      });
    }
    // Force the remaining unsupported metadata branch, independently of size.
    if (oversize && sql.includes("cuesheet_segment_head"))
      return pending.then((r: { rows: object[] }) => ({
        ...r,
        rows: r.rows.map((row) => ({ ...row, meta: null })),
      }));
    if (oversize && sql.includes("AS item_sizes"))
      return pending.then((r: { rows: object[] }) => ({
        ...r,
        rows: r.rows.map((row) => ({ ...row, item_sizes: [65 * 1024 * 1024] })),
      }));
    return pending;
  }) as typeof client.query;
});
const app = createApi({ pool, authenticate: fixtureAuthentication });
const store = new OperationResultPreparations(pool);
const scopes: string[] = [];
const headers = { authorization: "Bearer fixture-editor" };
let origin: string;
beforeAll(async () => {
  await migrate(pool);
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
});
afterEach(async () => {
  pause = undefined;
  pauseRead = undefined;
  oversize = false;
  trace = undefined;
  await pool.query(
    "DELETE FROM v2_authoring.operation_result_preparations WHERE workspace_id=ANY($1::text[])",
    [scopes],
  );
});
afterAll(async () => {
  app.server.closeAllConnections();
  await app.close();
  await pool.end();
});
async function fixture(items = false) {
  const f = await seedWorkspace(pool);
  scopes.push(f.workspaceId);
  const key = randomUUID(),
    cueId = randomUUID(),
    id = randomUUID();
  let usages: ReturnType<typeof newUsage>[] = [];
  if (items) {
    const created = await app.inject({
      method: "POST",
      url: `${f.base}/drafts`,
      headers: { ...headers, "idempotency-key": randomUUID() },
      payload: { draft: f.draft },
    });
    expect(created.statusCode, created.body).toBe(201);
    const published = await app.inject({
      method: "POST",
      url: `${f.base}/drafts/${f.draft.id}/publish`,
      headers: { ...headers, "idempotency-key": randomUUID() },
      payload: { expectedRevision: 1 },
    });
    expect(published.statusCode, published.body).toBe(201);
    usages = [
      newUsage(
        cueId,
        f.workspaceId,
        published.json().publication,
        "item-1",
        "준비",
      ),
    ];
  }
  const saved = await app.inject({
    method: "POST",
    url: `${f.base}/cuesheets`,
    headers: { ...headers, "idempotency-key": key },
    payload: { id: cueId, title: "비동기 회수", airDate: null, items: usages },
  });
  expect(saved.statusCode, saved.body).toBe(201);
  // Prepare historical receipts without the default section introduced later.
  // Do not remove it from the actual cuesheet or weaken the creation invariant.
  const result = saved.json();
  result.items = usages;
  await pool.query(
    `UPDATE v2_authoring.operations SET result=$3::jsonb
     WHERE workspace_id=$1 AND actor_id='editor' AND action='cuesheet.create' AND key=$2`,
    [f.workspaceId, key, JSON.stringify(result)],
  );
  const identity = {
    workspaceId: f.workspaceId,
    action: "cuesheet.create" as const,
    key,
    id,
  };
  return {
    ...f,
    identity,
    scope: { workspaceId: f.workspaceId, actorId: "editor" },
    path: `${f.base}/operations/cuesheet.create/${key}/result/preparations/${id}`,
    receipt: {
      action: "cuesheet.create",
      key,
      status: "committed",
      result,
    },
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function request(
  f: Fixture,
  mode: "start" | "get" | "cancel" = "get",
  token = "fixture-editor",
) {
  const response = await app.inject({
    method: mode === "get" ? "GET" : "POST",
    url: f.path + (mode === "cancel" ? "/cancel" : ""),
    headers: { authorization: `Bearer ${token}` },
    ...(mode === "get" ? {} : { payload: {} }),
  });
  checkWorkspaceOperationWire(
    mode === "get" ? "GET" : "POST",
    f.path + (mode === "cancel" ? "/cancel" : ""),
    response,
  );
  const validate = operationWireSchema(
    response.statusCode >= 400 ? "ApiError" : "Preparation",
  );
  expect(validate(response.json()), JSON.stringify(validate.errors)).toBe(true);
  return response;
}
async function start(f: Fixture) {
  const response = await request(f, "start");
  expect(response.statusCode, response.body).toBe(202);
  return response.json();
}
async function claim() {
  const row = await store.claim();
  if (!row) throw Error("missing_claim");
  return row;
}
const own =
  "workspace_id=$1 AND actor_id='editor' AND action='cuesheet.create' AND key=$2";

it("enqueues without reading the body, replays UUIDs, shares claims and returns the exact verified file manifest", async () => {
  const f = await fixture(true);
  trace = [];
  const first = await start(f);
  expect(first.status).toBe("queued");
  expect((await start(f)).id).toBe(first.id);
  expect(
    trace.some((sql) =>
      /SELECT (?:o\.)?result|AS item_sizes|FETCH FORWARD/.test(sql),
    ),
  ).toBe(false);
  trace = undefined;
  const another = new OperationResultPreparations(pool);
  const claims = await Promise.all([store.claim(), another.claim()]);
  expect(claims.filter(Boolean)).toHaveLength(1);
  const row = claims.find(Boolean);
  if (!row) throw Error("claim");
  expect(await executeResultPreparation(store, row)).toBe(true);
  trace = [];
  const ready = await request(f);
  expect(ready.statusCode, ready.body).toBe(200);
  expect(ready.json()).toMatchObject({
    status: "ready",
    validatedItems: 1,
    attempts: 1,
    manifest: {
      sha256: createHash("sha256")
        .update(canonicalJson(f.receipt))
        .digest("hex"),
    },
  });
  expect(
    trace.some((sql) =>
      /SELECT (?:o\.)?result|AS item_sizes|FETCH FORWARD/.test(sql),
    ),
  ).toBe(false);
  trace = undefined;
  expect((await request(f, "cancel")).json().status).toBe("ready");
});
it("keeps current authority and actor/UUID identity on start, poll, cancel and worker execution", async () => {
  const f = await fixture();
  await start(f);
  expect((await request(f, "get", "fixture-other-editor")).statusCode).toBe(
    404,
  );
  expect((await request(f, "start", "fixture-viewer")).statusCode).toBe(403);
  const wrong = await app.inject({
    method: "GET",
    url: f.path.replace(f.identity.key, "other-key"),
    headers,
  });
  expect(wrong.statusCode).toBe(409);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'",
    [f.workspaceId],
  );
  for (const mode of ["start", "get", "cancel"] as const)
    expect((await request(f, mode)).statusCode).toBe(403);
  const row = await claim();
  await executeResultPreparation(store, row);
  expect(
    (
      await pool.query(
        "SELECT status,error FROM v2_authoring.operation_result_preparations WHERE id=$1",
        [f.identity.id],
      )
    ).rows[0],
  ).toEqual({ status: "failed", error: "forbidden" });
});
it("cancels queued and mid-validation work, rolls back partial cache and fences late completion", async () => {
  const queued = await fixture();
  await start(queued);
  expect((await request(queued, "cancel")).json().status).toBe("cancelled");
  expect(await store.claim()).toBeNull();
  const f = await fixture(true);
  await start(f);
  const row = await claim();
  let entered!: () => void, release!: () => void;
  const entering = new Promise<void>((r) => {
    entered = r;
  });
  const gate = new Promise<void>((r) => {
    release = r;
  });
  pause = async () => {
    entered();
    await gate;
  };
  const pending = executeResultPreparation(store, row);
  try {
    await entering;
    expect((await request(f, "cancel")).json().status).toBe("cancelled");
  } finally {
    release();
    await pending;
  }
  expect((await request(f)).json().status).toBe("cancelled");
  expect(
    (
      await pool.query(
        `SELECT 1 FROM v2_authoring.operation_result_cache WHERE ${own}`,
        [f.workspaceId, f.identity.key],
      )
    ).rowCount,
  ).toBe(0);
  expect(await store.finish(row, null, "integrity")).toBe(false);
});
it("reclaims abandoned attempts with fresh fencing and terminates exhausted retries", async () => {
  const f = await fixture();
  await start(f);
  const old = await claim();
  await pool.query(
    "UPDATE v2_authoring.operation_result_preparations SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",
    [f.identity.id],
  );
  const next = await claim();
  expect(next.attempt).not.toBe(old.attempt);
  expect(next.attempts).toBe(2);
  await expect(store.renew(old)).rejects.toThrow("preparation_fenced");
  expect(await store.finish(old, null, "integrity")).toBe(false);
  await pool.query(
    "UPDATE v2_authoring.operation_result_preparations SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",
    [f.identity.id],
  );
  expect((await claim()).attempts).toBe(3);
  await pool.query(
    "UPDATE v2_authoring.operation_result_preparations SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",
    [f.identity.id],
  );
  expect(await store.claim()).toBeNull();
  expect((await request(f)).json()).toMatchObject({
    status: "failed",
    error: "attempts_exhausted",
  });
});
it("invalidates queued/ready jobs after source or audit repair and cascades deletion", async () => {
  const f = await fixture();
  await start(f);
  await pool.query(
    `UPDATE v2_authoring.operations SET result=result WHERE ${own}`,
    [f.workspaceId, f.identity.key],
  );
  expect((await request(f)).json().status).toBe("stale");
  const id = randomUUID();
  const second = {
    ...f,
    identity: { ...f.identity, id },
    path: f.path.replace(f.identity.id, id),
  };
  await start(second);
  await executeResultPreparation(store, await claim());
  await pool.query(
    `UPDATE v2_authoring.audit SET after_revision=after_revision WHERE ${own}`,
    [f.workspaceId, f.identity.key],
  );
  expect((await request(second)).json()).toMatchObject({
    status: "stale",
    manifest: null,
  });
  await pool.query(`DELETE FROM v2_authoring.audit WHERE ${own}`, [
    f.workspaceId,
    f.identity.key,
  ]);
  expect((await request(second)).statusCode).toBe(404);
});
it("reports evicted or expired ready state without rebuilding and allows an explicit new UUID", async () => {
  const f = await fixture();
  await start(f);
  await executeResultPreparation(store, await claim());
  await pool.query(
    `DELETE FROM v2_authoring.operation_result_cache WHERE ${own}`,
    [f.workspaceId, f.identity.key],
  );
  trace = [];
  expect((await request(f)).json().status).toBe("stale");
  expect(trace.some((sql) => sql.includes("AS item_sizes"))).toBe(false);
  trace = undefined;
  const id = randomUUID();
  const next = {
    ...f,
    identity: { ...f.identity, id },
    path: f.path.replace(f.identity.id, id),
  };
  await start(next);
  await executeResultPreparation(store, await claim());
  expect((await request(next)).json().status).toBe("ready");
  await pool.query(
    "UPDATE v2_authoring.operation_result_preparations SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
    [id],
  );
  expect((await request(next)).json()).toMatchObject({
    status: "expired",
    manifest: null,
  });
});
it("fails corrupt and unsupported legacy parts without full-reader fallback or exception detail", async () => {
  const bad = await fixture();
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(result,'{cuesheet,revision}','999') WHERE ${own}`,
    [bad.workspaceId, bad.identity.key],
  );
  await start(bad);
  await executeResultPreparation(store, await claim());
  expect((await request(bad)).json()).toMatchObject({
    status: "failed",
    error: "integrity",
    manifest: null,
  });
  const big = await fixture();
  await start(big);
  oversize = true;
  trace = [];
  try {
    await executeResultPreparation(store, await claim());
    expect((await request(big)).json()).toMatchObject({
      status: "failed",
      error: "unsupported_size",
      manifest: null,
    });
    expect(
      trace.some((sql) => /^SELECT (?:o\.)?result(?:,| FROM)/.test(sql)),
    ).toBe(false);
  } finally {
    oversize = false;
    trace = undefined;
  }
});
it("bounds actor admission, retained metadata and rejects unsupported actions/bodies", async () => {
  const a = await fixture(),
    b = await fixture(),
    c = await fixture();
  await start(a);
  const busy = { ...a, identity: { ...a.identity, id: randomUUID() } };
  busy.path = a.path.replace(a.identity.id, busy.identity.id);
  expect((await request(busy, "start")).statusCode).toBe(409);
  await start(b);
  expect((await request(c, "start")).statusCode).toBe(503);
  await request(a, "cancel");
  await request(b, "cancel");
  await pool.query(
    "INSERT INTO v2_authoring.operation_result_preparations(workspace_id,actor_id,id,action,key,status) SELECT $1,'editor',gen_random_uuid(),'cuesheet.create',$2,'cancelled' FROM generate_series(1,1024)",
    [a.workspaceId, a.identity.key],
  );
  expect((await request(c, "start")).statusCode).toBe(503);
  expect(
    (
      await app.inject({
        method: "POST",
        url: c.path.replace("cuesheet.create", "draft.create"),
        headers,
        payload: {},
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await app.inject({
        method: "POST",
        url: c.path,
        headers,
        payload: { unexpected: true },
      })
    ).statusCode,
  ).toBe(400);
});
it("keeps HTTP polling responsive while a separate worker is stopped beyond the client timeout, then resumes", async () => {
  const f = await fixture(true);
  await start(f);
  const blocker = await pool.connect();
  await blocker.query("BEGIN");
  await blocker.query("SELECT pg_advisory_xact_lock(20261016,54)");
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "src/operation-result-worker.ts", "--once"],
    {
      cwd: "apps/api",
      env: { ...process.env, WEBCG_V2_DATABASE_URL: fixtureDatabaseUrl() },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on("data", () => {});
  const exit = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
  try {
    // Worker module startup competes with browser/large-document suites in CI.
    // Wait for the persisted claim before starting the client-timeout test.
    await expect
      .poll(async () => (await request(f)).json().status, {
        timeout: 15000,
        interval: 50,
      })
      .toBe("working");
    expect(child.kill("SIGSTOP")).toBe(true);
    await blocker.query("COMMIT");
    await new Promise((r) => setTimeout(r, 11000));
    const before = Date.now();
    expect((await request(f)).json().status).toBe("working");
    expect(Date.now() - before).toBeLessThan(2000);
    child.kill("SIGCONT");
    expect(await exit).toBe(0);
    expect(output).toContain('"finished":true');
    expect((await request(f)).json()).toMatchObject({
      status: "ready",
      validatedItems: 1,
    });
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
    child.kill("SIGCONT");
    child.kill("SIGKILL");
    await exit;
  }
}, 45000);

it("prepares and downloads a real 128MiB-plus legacy receipt through a separate worker and the default HTTP client", async () => {
  const f = await fixture(true),
    text = "한".repeat(20000);
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(result,'{items}',
    (SELECT jsonb_agg(jsonb_set(jsonb_set(result->'items'->0,'{id}',to_jsonb('large-'||n)), '{data,values}',
      (SELECT jsonb_object_agg('field-'||i,$3::text) FROM generate_series(1,300) i)) ORDER BY n) FROM generate_series(1,8) n))
    WHERE ${own}`,
    [f.workspaceId, f.identity.key, text],
  );
  const hash = createHash("sha256");
  let length = 0;
  const append = (value: string) => {
    const bytes = Buffer.from(value);
    length += bytes.length;
    hash.update(bytes);
  };
  append(
    `{"action":"cuesheet.create","key":${JSON.stringify(f.identity.key)},"result":{"cuesheet":${canonicalJson(f.receipt.result.cuesheet)},"items":[`,
  );
  const values = Object.fromEntries(
    Array.from({ length: 300 }, (_, i) => [`field-${i + 1}`, text]),
  );
  for (let i = 1; i <= 8; i++)
    append(
      `${i > 1 ? "," : ""}${canonicalJson({ ...f.receipt.result.items[0], id: `large-${i}`, data: { ...f.receipt.result.items[0].data, values } })}`,
    );
  append(']},"status":"committed"}');
  const expected = hash.digest("hex");
  expect(length).toBeGreaterThan(128 * 1024 * 1024);
  const root = await mkdtemp(join(tmpdir(), "webcg-prepared-result-"));
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "src/operation-result-worker.ts"],
    {
      cwd: "apps/api",
      env: { ...process.env, WEBCG_V2_DATABASE_URL: fixtureDatabaseUrl() },
      stdio: "ignore",
    },
  );
  const exit = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
  try {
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
    const output = join(root, "receipt.json");
    trace = [];
    const downloaded = await downloadOperationResult(api, {
      ...f.identity,
      output,
      prepare: { id: f.identity.id },
    });
    expect(downloaded.status).toBe("committed");
    expect(
      trace.some((sql) =>
        /^SELECT (?:o\.)?result(?:,| FROM)|FETCH FORWARD|AS item_sizes/.test(
          sql,
        ),
      ),
    ).toBe(false);
    trace = undefined;
    const actual = createHash("sha256");
    for await (const bytes of createReadStream(output)) actual.update(bytes);
    expect(actual.digest("hex")).toBe(expected);
    expect((await stat(output)).size).toBe(length);
    expect((await stat(output)).mode & 0o777).toBe(0o600);
    expect((await request(f)).json()).toMatchObject({
      status: "ready",
      validatedItems: 8,
      attempts: 1,
    });
  } finally {
    trace = undefined;
    child.kill("SIGTERM");
    await exit;
    await rm(root, { recursive: true, force: true });
  }
}, 180000);

it("recovers an actual SIGKILL worker from its persisted lease in a new process", async () => {
  const f = await fixture();
  await start(f);
  const blocker = await pool.connect();
  await blocker.query("BEGIN");
  await blocker.query("SELECT pg_advisory_xact_lock(20261016,54)");
  const launch = () => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "src/operation-result-worker.ts", "--once"],
      {
        cwd: "apps/api",
        env: { ...process.env, WEBCG_V2_DATABASE_URL: fixtureDatabaseUrl() },
        stdio: "ignore",
      },
    );
    return {
      child,
      exit: new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", resolve);
      }),
    };
  };
  const first = launch();
  try {
    await expect
      .poll(async () => (await request(f)).json(), {
        timeout: 15000,
        interval: 50,
      })
      .toMatchObject({ status: "working", attempts: 1 });
    first.child.kill("SIGKILL");
    expect(await first.exit).toBeNull();
    await blocker.query("COMMIT");
    // Fast-forward only the abandoned fixture lease, not production timeout policy.
    await pool.query(
      "UPDATE v2_authoring.operation_result_preparations SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",
      [f.identity.id],
    );
    const second = launch();
    try {
      expect(await second.exit).toBe(0);
    } finally {
      second.child.kill("SIGKILL");
      await second.exit;
    }
    expect((await request(f)).json()).toMatchObject({
      status: "ready",
      attempts: 2,
    });
  } finally {
    first.child.kill("SIGKILL");
    await first.exit;
    await blocker.query("ROLLBACK");
    blocker.release();
  }
}, 45000);

it("keeps a just-completed result ready when a polling read overlaps worker completion", async () => {
  const f = await fixture();
  await start(f);
  const row = await claim();
  let entered!: () => void, release!: () => void;
  const entering = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  pauseRead = async () => {
    entered();
    await gate;
  };
  const polling = request(f);
  try {
    await entering;
    expect(await executeResultPreparation(store, row)).toBe(true);
  } finally {
    release();
  }
  expect((await polling).json().status).toBe("ready");
});

it("normalizes uppercase UUIDs for replay, polling and cancellation", async () => {
  const f = await fixture();
  const upper = {
    ...f,
    path: f.path.replace(f.identity.id, f.identity.id.toUpperCase()),
  };
  expect((await start(upper)).id).toBe(f.identity.id);
  expect((await start(f)).id).toBe(f.identity.id);
  expect((await request(upper)).json().status).toBe("queued");
  expect((await request(upper, "cancel")).json().status).toBe("cancelled");
  expect(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM v2_authoring.operation_result_preparations WHERE workspace_id=$1",
        [f.workspaceId],
      )
    ).rows[0].count,
  ).toBe(1);
});
