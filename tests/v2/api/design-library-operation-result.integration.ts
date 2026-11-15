import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, type GraphicBundle } from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { sha256 } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { designLibraryOperationResult } from "../../../apps/api/src/design-library-operation-result";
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
let trace: string[] | undefined, cancel: AbortController | undefined;
let oversize = false;
pool.on("connect", (client) => {
  const query = client.query.bind(client);
  client.query = ((...args: unknown[]) => {
    const sql = String(args[0]);
    trace?.push(sql);
    const result = Reflect.apply(query, client, args);
    if (
      oversize &&
      sql.startsWith("SELECT octet_length(result::text) AS bytes")
    )
      return result.then((r: { rows: unknown[] }) => ({
        ...r,
        rows: [{ bytes: 121 * 1024 * 1024 }],
      }));
    if (
      cancel &&
      sql.includes("INSERT INTO v2_authoring.operation_result_chunks")
    ) {
      const abort = cancel;
      return result.then((r: unknown) => {
        abort.abort();
        return r;
      });
    }
    return result;
  }) as typeof client.query;
});
const app = createApi({ pool, authenticate: fixtureAuthentication });
const otherPool = createPool(fixtureDatabaseUrl());
const other = createApi({
  pool: otherPool,
  authenticate: fixtureAuthentication,
});
const actions = [
  "program.design.create",
  "program.design.save",
  "program.design.publish",
  "program.design.default",
  "bundle.publish",
  "bundle.draft.open",
  "bundle.draft.save",
  "bundle.release.publish",
] as const;
type Action = (typeof actions)[number];
let fixture: Awaited<ReturnType<typeof seedWorkspace>>, origin: string;
let saved: Record<string, { key: string; result: unknown }>;
const headers = { authorization: "Bearer fixture-editor" };
const own = "workspace_id=$1 AND actor_id='editor' AND action=$2 AND key=$3";
const args = (action: Action) => [
  fixture.workspaceId,
  action,
  saved[action]?.key,
];
const identity = (action: Action) => ({
  workspaceId: fixture.workspaceId,
  action,
  key: saved[action]?.key ?? "missing-key",
});
async function write(
  path: string,
  payload: object,
  method: "POST" | "PUT" = "POST",
  action?: Action,
) {
  const key = randomUUID();
  const r = await app.inject({
    method,
    url: fixture.base + path,
    headers: { ...headers, "idempotency-key": key },
    payload,
  });
  expect(r.statusCode, r.body).toBeLessThan(300);
  if (action) saved[action] = { key, result: r.json() };
  return r.json();
}
async function get(
  action: Action,
  suffix = "/result",
  server = app,
  actor = "editor",
) {
  const url = `${fixture.base}/operations/${action}/${saved[action]?.key}${suffix}`;
  const r = await server.inject({
    url,
    headers: { authorization: `Bearer fixture-${actor}` },
  });
  checkWorkspaceOperationWire("GET", url, r);
  return r;
}
beforeAll(async () => {
  await migrate(pool);
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
});
beforeEach(async () => {
  trace = undefined;
  cancel = undefined;
  oversize = false;
  saved = {};
  fixture = await seedWorkspace(pool);
  await write("/drafts", { draft: fixture.draft });
  const { publication } = await write(`/drafts/${fixture.draft.id}/publish`, {
    expectedRevision: 1,
  });
  const mappings = [
    {
      key: "headline",
      title: "제목",
      graphicId: publication.definition.id,
      revision: 1,
    },
  ];
  await write(
    "/programs/weekend/designs",
    { id: "design", title: "디자인" },
    "POST",
    "program.design.create",
  );
  await write(
    "/programs/weekend/designs/design",
    { expectedRevision: 1, title: "디자인 수정", mappings },
    "PUT",
    "program.design.save",
  );
  await write(
    "/programs/weekend/designs/design/releases",
    { expectedRevision: 2 },
    "POST",
    "program.design.publish",
  );
  await write(
    "/programs/weekend/design-default",
    { expectedRevision: 1, design: { id: "design", revision: 1 } },
    "PUT",
    "program.design.default",
  );
  const items = [
    newUsage("source", fixture.workspaceId, publication, "item", "기본"),
  ];
  await write(
    "/bundles",
    {
      id: "bundle",
      title: "묶음",
      programId: null,
      designRef: null,
      slotKeys: {},
      items,
    },
    "POST",
    "bundle.publish",
  );
  await write(
    "/bundles/bundle/draft",
    { sourceRevision: 1, expectedRevision: null },
    "POST",
    "bundle.draft.open",
  );
  await write(
    "/bundles/bundle/draft",
    { expectedRevision: 1, title: "묶음 수정", items, slotKeys: {} },
    "PUT",
    "bundle.draft.save",
  );
  await write(
    "/bundles/bundle/releases",
    { expectedDraftRevision: 2 },
    "POST",
    "bundle.release.publish",
  );
});
afterAll(async () => {
  app.server.closeAllConnections();
  await app.close();
  await other.close();
  await otherPool.end();
  await pool.end();
});

it.each(actions)(
  "recovers real %s writes exactly and enforces its edit/publish rights on another API",
  async (action) => {
    const original = await get(action, "");
    expect(original.statusCode, original.body).toBe(200);
    expect(original.json().result).toEqual(saved[action]?.result);
    const expected = canonicalJson(original.json());
    const manifest = await get(action);
    expect(manifest.statusCode, manifest.body).toBe(200);
    const publishing = [
      "program.design.publish",
      "bundle.publish",
      "bundle.release.publish",
    ].includes(action);
    const required = publishing ? "graphic.publish" : "draft.edit",
      wrong = publishing ? "draft.edit" : "graphic.publish";
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read',$2] WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId, required],
    );
    const part = await get(
      action,
      `/result/chunks?sha256=${manifest.json().sha256}`,
      other,
    );
    expect(part.statusCode, part.body).toBe(200);
    const raw = Buffer.from(part.json().data, "base64").toString();
    expect(raw).toBe(expected);
    expect(
      operationWireSchema(`Receipt_${action.replace(/[.-]/g, "_")}`)(
        JSON.parse(raw),
      ),
    ).toBe(true);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read',$2] WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId, wrong],
    );
    expect((await get(action, "/result", other)).statusCode).toBe(403);
    expect((await get(action, "")).statusCode).toBe(403);
  },
);

it("exports >32 MiB bundle item values with the real MCP client's default bounds and no repeated source reads", async () => {
  const action = "bundle.publish",
    stored = saved[action]?.result as { bundle: GraphicBundle };
  const bundle = structuredClone(stored.bundle),
    base = bundle.items[0];
  if (!base || !("instance" in base)) throw Error("fixture");
  bundle.items = Array.from({ length: 100 }, (_, i) => ({
    ...structuredClone(base),
    id: `item-${i}`,
    instance: { ...base.instance, id: `item-${i}` },
    data: {
      ...base.data,
      values: Object.fromEntries(
        Array.from({ length: 6 }, (_, f) => [`field-${f}`, "한".repeat(20000)]),
      ),
    },
  }));
  await pool.query(
    `UPDATE v2_authoring.operations SET result=$4::jsonb WHERE ${own}`,
    [...args(action), JSON.stringify({ bundle })],
  );
  const original = await get(action, "");
  expect(original.statusCode, original.body.slice(0, 100)).toBe(200);
  const expected = canonicalJson(original.json());
  expect(Buffer.byteLength(expected)).toBeGreaterThan(32 * 1024 * 1024);
  const folder = await mkdtemp(join(tmpdir(), "webcg-bundle-result-"));
  const client = new WebCgApi(
    parseConfig({
      apiOrigin: origin,
      credentialFile: join(folder, "unused.json"),
      workspaceIds: [fixture.workspaceId],
      allowLocalHttp: true,
    }),
    async (input, init) => {
      const r = await fetch(input, init);
      if (new URL(r.url).pathname.includes("/result"))
        expect(Number(r.headers.get("content-length"))).toBeLessThan(
          6 * 1024 * 1024,
        );
      return r;
    },
    async () => ({
      version: 1,
      apiOrigin: origin,
      actorId: "editor",
      accessToken: "fixture-editor",
      expiresAt: Date.now() + 3600000,
    }),
  );
  try {
    trace = [];
    const cold = await client.get(fixture.workspaceId, [
      "operations",
      action,
      identity(action).key,
      "result",
    ]);
    expect(cold).toMatchObject({ status: "committed" });
    expect(
      trace.filter((sql) =>
        sql.startsWith("SELECT result FROM v2_authoring.operations"),
      ),
    ).toHaveLength(1);
    trace = [];
    const output = join(folder, "bundle.json");
    const result = await downloadOperationResult(client, {
      ...identity(action),
      output,
    });
    expect(result.status).toBe("committed");
    const bytes = await readFile(output);
    expect(bytes.toString()).toBe(expected);
    expect(sha256(bytes)).toBe(sha256(Buffer.from(expected)));
    expect((await stat(output)).mode & 0o777).toBe(0o600);
    expect(
      trace.some(
        (sql) =>
          sql.startsWith("SELECT result") ||
          sql.startsWith("SELECT octet_length(result"),
      ),
    ).toBe(false);
  } finally {
    trace = undefined;
    await rm(folder, { recursive: true, force: true });
  }
}, 60000);

it("keeps full cross-result checks and audit revisions before caching malformed historical results", async () => {
  for (const [action, path, value] of [
    ["program.design.publish", "{release,mappings}", []],
    ["bundle.release.publish", "{draft,title}", "불일치"],
  ] as const) {
    await pool.query(
      `UPDATE v2_authoring.operations SET result=jsonb_set(result,$4::text[],$5::jsonb) WHERE ${own}`,
      [...args(action), path, JSON.stringify(value)],
    );
    expect((await get(action)).statusCode).toBe(503);
    expect((await get(action, "")).statusCode).toBe(503);
  }
  await pool.query(
    `UPDATE v2_authoring.audit SET after_revision=after_revision+1 WHERE ${own}`,
    args("program.design.default"),
  );
  expect((await get("program.design.default")).statusCode).toBe(503);
  expect(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM v2_authoring.operation_result_cache WHERE workspace_id=$1",
        [fixture.workspaceId],
      )
    ).rows[0].count,
  ).toBe(0);
});

it("invalidates repaired sources, preserves own mapping keys and original bytes, and isolates actors", async () => {
  const action = "program.design.save",
    first = await get(action);
  expect(first.statusCode).toBe(200);
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(result,'{design,mappings,0,fieldBindings}',$4::jsonb) WHERE ${own}`,
    [...args(action), '{"__proto__":"title-field"}'],
  );
  expect(
    (await get(action, `/result/chunks?sha256=${first.json().sha256}`))
      .statusCode,
  ).toBe(409);
  const fresh = await get(action);
  const part = await get(
    action,
    `/result/chunks?sha256=${fresh.json().sha256}`,
  );
  const text = Buffer.from(part.json().data, "base64").toString();
  expect(text).toBe(canonicalJson((await get(action, "")).json()));
  expect(
    Object.hasOwn(
      JSON.parse(text).result.design.mappings[0].fieldBindings,
      "__proto__",
    ),
  ).toBe(true);
  expect(
    (await get(action, "/result", other, "other-editor")).json().status,
  ).toBe("unknown");
  await pool.query(`DELETE FROM v2_authoring.audit WHERE ${own}`, args(action));
  expect((await get(action)).statusCode).toBe(503);
  await pool.query(
    `DELETE FROM v2_authoring.operations WHERE ${own}`,
    args(action),
  );
  expect((await get(action)).json().status).toBe("unknown");
  expect(
    (await get(action, `/result/chunks?sha256=${fresh.json().sha256}`))
      .statusCode,
  ).toBe(404);
});

it("rolls back cancellation and preserves the original oversized legacy reader", async () => {
  const action = "bundle.draft.save";
  cancel = new AbortController();
  await expect(
    designLibraryOperationResult(
      pool,
      { workspaceId: fixture.workspaceId, actorId: "editor" },
      identity(action),
      undefined,
      cancel.signal,
    ),
  ).rejects.toBeDefined();
  cancel = undefined;
  expect(
    (
      await pool.query(
        `SELECT count(*)::int AS count FROM v2_authoring.operation_result_cache WHERE ${own}`,
        args(action),
      )
    ).rows[0].count,
  ).toBe(0);
  oversize = true;
  trace = [];
  const fallback = await get(action);
  expect(fallback.statusCode, fallback.body).toBe(200);
  expect(
    trace.some((sql) =>
      sql.startsWith("SELECT result FROM v2_authoring.operations"),
    ),
  ).toBe(false);
  expect(
    trace.some((sql) => sql.startsWith("SELECT o.result,a.target_id")),
  ).toBe(true);
  oversize = false;
  trace = undefined;
  expect((await get(action)).statusCode).toBe(200);
});
