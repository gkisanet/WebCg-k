import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, type HtmlCuesheetUsage } from "@webcg/contracts";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { cuesheetOperationResult } from "../../../apps/api/src/cuesheet-operation-result";
import { createPool, migrate } from "../../../apps/api/src/db";
import { WebCgApi } from "../../../apps/mcp/src/api-client";
import { parseConfig } from "../../../apps/mcp/src/config";
import { downloadOperationResult } from "../../../apps/mcp/src/operation-download";
import { createHtmlDocument } from "../../../apps/studio/src/features/html-editor/html-graphic-document";
import { newUsage } from "../../../apps/studio/src/services/usage";
import { emptyAuthoringDraft } from "../fixtures/authoring";
import { checkWorkspaceOperationWire } from "../fixtures/operation-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const workspaces: string[] = [];
let force = false,
  corrupt = false,
  corruptBatch = false,
  cancelBatch = false,
  cancel: AbortController | undefined,
  trace: string[] | undefined,
  maxRow = 0,
  maxBatch = 0;
pool.on("connect", (client) => {
  const query = client.query.bind(client);
  client.query = ((...args: unknown[]) => {
    const sql = String(args[0]);
    trace?.push(sql);
    const pending = Reflect.apply(query, client, args);
    if (!pending || typeof pending.then !== "function") return pending;
    return pending.then((r: { rows: Record<string, unknown>[] }) => {
      // Preserve the multi-statement transaction setup result.
      if (Array.isArray(r)) return r;
      if (trace && sql.includes("cuesheet_segment_fields"))
        maxBatch = Math.max(
          maxBatch,
          Buffer.byteLength(JSON.stringify(r.rows)),
        );
      if (trace)
        for (const row of r.rows)
          maxRow = Math.max(maxRow, Buffer.byteLength(JSON.stringify(row)));
      if (sql.includes("cuesheet_segment_fields")) {
        if (cancelBatch) cancel?.abort();
        if (corruptBatch)
          return {
            ...r,
            rows: r.rows.map((row, index) =>
              index === r.rows.length - 1 ? { ...row, value: "changed" } : row,
            ),
          };
      }
      if (force && sql.includes("AS item_sizes"))
        return {
          ...r,
          rows: r.rows.map((row) => ({
            ...row,
            item_sizes: [65 * 1024 * 1024],
          })),
        };
      if (sql.startsWith("SELECT substring(result #>>")) {
        cancel?.abort();
        if (corrupt)
          return {
            ...r,
            rows: r.rows.map((row) => ({
              ...row,
              text: `X${String(row.text).slice(1)}`,
            })),
          };
      }
      return r;
    });
  }) as typeof client.query;
});
const app = createApi({
  pool,
  authenticate: fixtureAuthentication,
  htmlValidator: fixtureHtmlValidator,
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
  trace = undefined;
  await pool.query(
    "DELETE FROM v2_authoring.audit WHERE workspace_id=ANY($1::text[])",
    [workspaces],
  );
  await pool.query(
    "DELETE FROM v2_authoring.operations WHERE workspace_id=ANY($1::text[])",
    [workspaces],
  );
  await pool.end();
});
const own =
  "workspace_id=$1 AND actor_id='editor' AND action='cuesheet.create' AND key=$2";
async function fixture(native = false) {
  force = false;
  corrupt = false;
  corruptBatch = false;
  cancelBatch = false;
  cancel = undefined;
  trace = undefined;
  maxRow = 0;
  maxBatch = 0;
  const f = await seedWorkspace(pool),
    id = randomUUID(),
    key = randomUUID();
  workspaces.push(f.workspaceId);
  const post = async (
    path: string,
    payload: object,
    status = 201,
    operationKey = randomUUID(),
  ) => {
    const r = await app.inject({
      method: "POST",
      url: f.base + path,
      headers: { ...headers, "idempotency-key": operationKey },
      payload,
    });
    expect(r.statusCode, r.body.slice(0, 500)).toBe(status);
    return r.json();
  };
  let item: unknown;
  if (native) {
    const draft = emptyAuthoringDraft(f.workspaceId, "부분 검증");
    draft.scene.fields = [
      { id: "a", type: "string", label: "A", required: false, default: "" },
    ];
    draft.form = [{ fieldId: "a", help: "", semanticId: null }];
    await post("/drafts", { draft });
    const published = await post(`/drafts/${draft.id}/publish`, {
      expectedRevision: 1,
    });
    item = newUsage(id, f.workspaceId, published.publication, "item", "조각");
  } else {
    const document = createHtmlDocument();
    document.html = '<h1 data-field="a"></h1>';
    document.fields = [
      { id: "a", key: "a", label: "A", type: "text" },
      { id: "b", key: "b", label: "B", type: "text" },
    ];
    document.values = { a: "", b: "" };
    document.steps = [{ id: "in", label: "시작" }];
    const graphic = randomUUID();
    await post("/catalog/html", {
      id: graphic,
      scope: "private",
      value: {
        kind: "html",
        title: "조각 HTML",
        description: "",
        width: 1920,
        height: 1080,
        html: document.html,
        document,
      },
    });
    const pub = await post(
      `/catalog/html/${graphic}/publications`,
      { expectedRevision: 1, programId: "weekend" },
      200,
    );
    item = {
      schemaVersion: 1,
      kind: "html",
      workspaceId: f.workspaceId,
      cuesheetId: id,
      id: "item",
      revision: 1,
      title: "조각",
      parentId: null,
      ref: { id: pub.id, revision: pub.revision },
      htmlInputs: { a: "", b: "" },
      htmlStep: "in",
    } satisfies HtmlCuesheetUsage;
  }
  const result = await post(
    "/cuesheets",
    { id, title: "큰 부분", airDate: null, items: [item] },
    201,
    key,
  );
  // These tests exercise legacy receipts without the default section that
  // current creation adds. Seed only that historical receipt; keep the live cue.
  result.items = [item];
  await pool.query(
    `UPDATE v2_authoring.operations SET result=$3::jsonb WHERE ${own}`,
    [f.workspaceId, key, JSON.stringify(result)],
  );
  return {
    ...f,
    key,
    id,
    result,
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
const request = async (f: Fixture, suffix = "") => {
  const r = await app.inject({ url: f.path + suffix, headers });
  checkWorkspaceOperationWire("GET", f.path + suffix, r);
  return r;
};
async function setInputs(f: Fixture, values: object, native = false) {
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(result,$3::text[],$4::jsonb) WHERE ${own}`,
    [
      f.workspaceId,
      f.key,
      native ? ["items", "0", "data", "values"] : ["items", "0", "htmlInputs"],
      JSON.stringify(values),
    ],
  );
}
async function exactSmall(f: Fixture) {
  const receipt = (
    await app.inject({ url: f.path.replace(/\/result$/, ""), headers })
  ).json();
  const bytes = Buffer.from(canonicalJson(receipt)),
    sha256 = createHash("sha256").update(bytes).digest("hex");
  const first = await request(f);
  expect(first.statusCode, first.body.slice(0, 500)).toBe(200);
  expect(first.json()).toMatchObject({ sha256, byteLength: bytes.length });
  const buffers: Buffer[] = [];
  for (let offset = 0; offset < bytes.length; offset += 4194304) {
    const part = await request(f, `/chunks?sha256=${sha256}&offset=${offset}`);
    expect(part.statusCode, part.body.slice(0, 300)).toBe(200);
    buffers.push(Buffer.from(part.json().data, "base64"));
  }
  expect(Buffer.concat(buffers).equals(bytes)).toBe(true);
  return first.json();
}
it("preserves UTF-16/numeric key ordering, own prototype keys, escapes, astral windows and scalar representations", async () => {
  const f = await fixture();
  force = true;
  const values = Object.fromEntries([
    ["2", -0],
    ["10", 1e25],
    ["__proto__", "자체 키"],
    ["constructor", true],
    ["\uE000", "끝"],
    ["𐀀", "앞"],
    ["a", `${"😀".repeat(280000)}\b\f\r\n\t\u0001\\"/\u2028\u2029`],
    ["b", ""],
  ]);
  await setInputs(f, values);
  await exactSmall(f);
  expect(
    (
      await pool.query(
        `SELECT format FROM v2_authoring.operation_result_indexes WHERE ${own}`,
        [f.workspaceId, f.key],
      )
    ).rows[0].format,
  ).toBe("segments-v1");
});
it("validates native field values with the original Unicode code point limits", async () => {
  const f = await fixture(true);
  force = true;
  await setInputs(
    f,
    Object.fromEntries([
      ["__proto__", "원문"],
      ["a", "\u0001".repeat(20000)],
    ]),
    true,
  );
  await exactSmall(f);
  await setInputs(
    f,
    { a: "😀".repeat(20000), ["😀".repeat(160)]: "valid key" },
    true,
  );
  await exactSmall(f);
  await setInputs(f, { a: "😀".repeat(20001) }, true);
  expect((await request(f)).statusCode).toBe(503);
  expect(
    (
      await pool.query(
        `SELECT 1 FROM v2_authoring.operation_result_indexes WHERE ${own}`,
        [f.workspaceId, f.key],
      )
    ).rowCount,
  ).toBe(0);
});
it("streams an actual 8MiB-plus header array and bounded version/source maps without changing the original file", async () => {
  const f = await fixture();
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(result,'{cuesheet,designExcludedItemIds}',(SELECT jsonb_agg(n::text||repeat('x',120) ORDER BY n) FROM generate_series(1,70000) n)) WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  const names = ["2", "10", "__proto__", "𐀀", "\uE000"];
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(jsonb_set(result,'{cuesheet,designSourceRefs}',$3::jsonb),'{cuesheet,fieldVersions}',$4::jsonb) WHERE ${own}`,
    [
      f.workspaceId,
      f.key,
      JSON.stringify(
        Object.fromEntries(
          names.map((key) => [
            key,
            { programId: "weekend", design: { id: "design", revision: 1 } },
          ]),
        ),
      ),
      JSON.stringify(
        Object.fromEntries(
          names.map((key) => [
            key,
            {
              baseline: 1,
              context: 1,
              data: Object.fromEntries([["__proto__", 1]]),
              overrides: {},
            },
          ]),
        ),
      ),
    ],
  );
  trace = [];
  maxRow = 0;
  const first = await request(f);
  expect(first.statusCode, first.body.slice(0, 300)).toBe(200);
  expect(first.json().byteLength).toBeGreaterThan(8 * 1024 * 1024);
  expect(maxRow).toBeLessThan(2 * 1024 * 1024);
  expect(
    trace.some((sql) => sql.startsWith("SELECT result->'cuesheet' AS head")),
  ).toBe(false);
  trace = undefined;
  await exactSmall(f);
});
it("downloads two 64MiB-plus serialized strings in one 128MiB-plus item with bounded PG rows and default HTTP chunks", async () => {
  const f = await fixture();
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(result,'{items,0,htmlInputs}',jsonb_build_object('a',repeat(chr(1),12000000),'b',repeat(chr(1),12000000))) WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  const small = JSON.parse(JSON.stringify(f.result));
  small.items[0].htmlInputs = { a: "__LARGE_A__", b: "__LARGE_B__" };
  const template = canonicalJson({
    action: "cuesheet.create",
    key: f.key,
    result: small,
    status: "committed",
  });
  const expected = createHash("sha256");
  let bytes = 0;
  const append = (text: string) => {
    const b = Buffer.from(text);
    expected.update(b);
    bytes += b.length;
  };
  const pieces = template.split(/"__LARGE_[AB]__"/);
  const block = "\\u0001".repeat(100000);
  for (let n = 0; n < pieces.length; n++) {
    append(pieces[n] ?? "");
    if (n < pieces.length - 1) {
      append('"');
      for (let i = 0; i < 120; i++) append(block);
      append('"');
    }
  }
  const digest = expected.digest("hex");
  expect(bytes).toBeGreaterThan(128 * 1024 * 1024);
  trace = [];
  maxRow = 0;
  const cold = await request(f);
  expect(cold.statusCode, cold.body.slice(0, 500)).toBe(200);
  expect(cold.json()).toMatchObject({ sha256: digest, byteLength: bytes });
  expect(maxRow).toBeLessThan(2 * 1024 * 1024 + 4096);
  expect(
    trace.some(
      (sql) =>
        sql.startsWith("FETCH FORWARD") ||
        /^SELECT (?:o\.)?result(?:,| FROM)/.test(sql),
    ),
  ).toBe(false);
  await verifiedDownload(f, digest, bytes);
}, 240000);
it("rejects malformed fields and late hierarchy errors before releasing any first chunk", async () => {
  const f = await fixture();
  force = true;
  await setInputs(f, { a: { unsupported: "secret" } });
  expect((await request(f)).statusCode).toBe(503);
  await setInputs(f, { a: "valid" });
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(result,'{items,0,parentId}','"missing"') WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  expect(
    (await request(f, `/chunks?sha256=${"0".repeat(64)}`)).statusCode,
  ).toBe(503);
});
it("detects descriptor/window corruption, expires safely and invalidates source repairs", async () => {
  const f = await fixture();
  force = true;
  await setInputs(f, { a: "한".repeat(300000) });
  const first = await exactSmall(f);
  corrupt = true;
  expect((await request(f, `/chunks?sha256=${first.sha256}`)).statusCode).toBe(
    503,
  );
  corrupt = false;
  await pool.query(
    `UPDATE v2_authoring.operation_result_indexes SET parts=jsonb_set(parts,'{0,text}','"tamper"') WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  expect((await request(f)).statusCode).toBe(503);
  await pool.query(
    `UPDATE v2_authoring.operation_result_indexes SET expires_at=clock_timestamp()-interval '1 second' WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  expect((await request(f)).json().sha256).toBe(first.sha256);
  await setInputs(f, { a: "changed" });
  expect((await request(f, `/chunks?sha256=${first.sha256}`)).statusCode).toBe(
    409,
  );
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'",
    [f.workspaceId],
  );
  expect((await request(f)).statusCode).toBe(403);
});
it("stops at a raw-string window on cancellation and saves no partial index", async () => {
  const f = await fixture();
  force = true;
  await setInputs(f, { a: "x".repeat(600000) });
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
  expect(
    trace.filter((sql) => sql.startsWith("SELECT substring(result #>>")).length,
  ).toBe(1);
  trace = undefined;
  cancel = undefined;
  expect(
    (
      await pool.query(
        `SELECT 1 FROM v2_authoring.operation_result_indexes WHERE ${own}`,
        [f.workspaceId, f.key],
      )
    ).rowCount,
  ).toBe(0);
  await exactSmall(f);
});

it("rejects excessive input maps using the original HTML and native field limits", async () => {
  for (const [native, count] of [
    [false, 201],
    [true, 1001],
  ] as const) {
    const f = await fixture(native);
    force = true;
    await setInputs(
      f,
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [`f${i}`, ""]),
      ),
      native,
    );
    expect((await request(f)).statusCode).toBe(503);
    expect(
      (
        await pool.query(
          `SELECT 1 FROM v2_authoring.operation_result_indexes WHERE ${own}`,
          [f.workspaceId, f.key],
        )
      ).rowCount,
    ).toBe(0);
  }
});

it("measures cold and warm queries for 1000 valid native fields", async () => {
  const f = await fixture(true);
  force = true;
  await setInputs(
    f,
    Object.fromEntries(
      Array.from({ length: 1000 }, (_, i) => [
        `f${String(i).padStart(4, "0")}`,
        "native text",
      ]),
    ),
    true,
  );
  trace = [];
  const started = performance.now();
  const manifest = await request(f);
  expect(manifest.statusCode).toBe(200);
  const cold = {
    queries: trace.length,
    milliseconds: Math.round(performance.now() - started),
  };
  trace = [];
  const warmStarted = performance.now();
  const chunk = await request(f, `/chunks?sha256=${manifest.json().sha256}`);
  expect(chunk.statusCode).toBe(200);
  const warm = {
    queries: trace.length,
    milliseconds: Math.round(performance.now() - warmStarted),
  };
  await mkdir(".local/v2/segment-queries", { recursive: true });
  await writeFile(
    ".local/v2/segment-queries/native-fields.json",
    JSON.stringify({ nativeFields: 1000, cold, warm }, null, 2),
  );
  expect(cold.queries).toBeLessThan(200);
  expect(warm.queries).toBeLessThan(200);
  trace = undefined;
  await exactSmall(f);
}, 120000);

async function verifiedDownload(f: Fixture, digest: string, bytes: number) {
  const root = await mkdtemp(join(tmpdir(), "webcg-segmented-"));
  try {
    const output = join(root, "receipt.json"),
      api = new WebCgApi(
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
    maxRow = 0;
    expect(
      (await downloadOperationResult(api, { ...f.identity, output })).status,
    ).toBe("committed");
    expect(
      trace.some(
        (sql) =>
          sql.includes("cuesheet_segment_item") ||
          sql.includes("AS item_sizes"),
      ),
    ).toBe(false);
    expect(maxRow).toBeLessThan(2 * 1024 * 1024 + 4096);
    const actual = createHash("sha256");
    for await (const piece of createReadStream(output)) actual.update(piece);
    expect(actual.digest("hex")).toBe(digest);
    expect((await stat(output)).size).toBe(bytes);
    expect((await stat(output)).mode & 0o777).toBe(0o600);
    expect(
      (
        await pool.query(
          `SELECT 1 FROM v2_authoring.operation_result_cache WHERE ${own}`,
          [f.workspaceId, f.key],
        )
      ).rowCount,
    ).toBe(0);
  } finally {
    trace = undefined;
    await rm(root, { recursive: true, force: true });
  }
}

it("batches a real 1000-field native item above 64MiB through default HTTP downloads", async () => {
  const f = await fixture(true);
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(result,'{items,0,data,values}',(SELECT jsonb_object_agg('f'||lpad(n::text,4,'0'),repeat(chr(1),20000)) FROM generate_series(0,999) n)) WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  const small = structuredClone(f.result);
  small.items[0].data.values = Object.fromEntries(
    Array.from({ length: 1000 }, (_, i) => [
      `f${String(i).padStart(4, "0")}`,
      "__FIELD__",
    ]),
  );
  const template = canonicalJson({
    action: "cuesheet.create",
    key: f.key,
    result: small,
    status: "committed",
  });
  const parts = template.split('"__FIELD__"');
  const hash = createHash("sha256");
  let bytes = 0;
  const append = (text: string) => {
    hash.update(text);
    bytes += Buffer.byteLength(text);
  };
  for (const [index, part] of parts.entries()) {
    append(part);
    if (index < 1000) append(`"${"\\u0001".repeat(20000)}"`);
  }
  const sha256 = hash.digest("hex");
  trace = [];
  maxRow = 0;
  const start = performance.now();
  const manifest = await request(f);
  expect(manifest.statusCode, manifest.body.slice(0, 500)).toBe(200);
  expect(manifest.json()).toMatchObject({ sha256, byteLength: bytes });
  expect(bytes).toBeGreaterThan(64 * 1024 * 1024);
  expect(
    trace.filter((sql) => sql.includes("cuesheet_segment_fields")).length,
  ).toBeLessThan(140);
  expect(trace.length).toBeLessThan(200);
  expect(maxRow).toBeLessThan(128 * 1024 + 4096);
  expect(maxBatch).toBeLessThan(1024 * 1024 + 32768);
  const cold = {
    queries: trace.length,
    milliseconds: Math.round(performance.now() - start),
  };
  await verifiedDownload(f, sha256, bytes);
  await mkdir(".local/v2/segment-queries", { recursive: true });
  await writeFile(
    ".local/v2/segment-queries/native-large.json",
    JSON.stringify({ fields: 1000, byteLength: bytes, cold }, null, 2),
  );
}, 240000);

it("preserves a long HTML string at the schema's Unicode limit across windows", async () => {
  const f = await fixture();
  force = true;
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(result,'{items,0,htmlInputs}',jsonb_build_object('a',repeat('x',19999999)||'😀')) WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  const small = structuredClone(f.result);
  small.items[0].htmlInputs = { a: "__FIELD__" };
  const [before, after] = canonicalJson({
    action: "cuesheet.create",
    key: f.key,
    result: small,
    status: "committed",
  }).split('"__FIELD__"');
  const hash = createHash("sha256")
    .update(before ?? "")
    .update('"');
  for (let n = 0; n < 19; n++) hash.update("x".repeat(1000000));
  hash
    .update("x".repeat(999999))
    .update('😀"')
    .update(after ?? "");
  const sha256 = hash.digest("hex");
  const bytes =
    Buffer.byteLength((before ?? "") + (after ?? "")) + 19999999 + 4 + 2;
  expect((await request(f)).json()).toMatchObject({
    sha256,
    byteLength: bytes,
  });
  await verifiedDownload(f, sha256, bytes);
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(result,'{items,0,htmlInputs,a}',to_jsonb(repeat('x',20000001))) WHERE ${own}`,
    [f.workspaceId, f.key],
  );
  trace = [];
  expect((await request(f)).statusCode).toBe(503);
  expect(
    trace.some((sql) => sql.startsWith("SELECT substring(result #>>")),
  ).toBe(false);
  trace = undefined;
}, 240000);

it("preserves null/prototype maps and JSON fields beyond the inline budget, and rejects prefetched corruption", async () => {
  const f = await fixture();
  force = true;
  const names = ["2", "10", "__proto__", "😀".repeat(160), "small"];
  const refs = Object.fromEntries(names.map((key) => [key, null]));
  const versions = Object.fromEntries(
    names.map((key) => [
      key,
      {
        baseline: 1,
        context: 1,
        overrides: {},
        data:
          key === "small"
            ? Object.fromEntries(
                Array.from({ length: 2000 }, (_, i) => [
                  `f${i}${"x".repeat(100)}`,
                  1,
                ]),
              )
            : {},
      },
    ]),
  );
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(jsonb_set(result,'{cuesheet,designSourceRefs}',$3::jsonb),'{cuesheet,fieldVersions}',$4::jsonb) WHERE ${own}`,
    [f.workspaceId, f.key, JSON.stringify(refs), JSON.stringify(versions)],
  );
  const manifest = await exactSmall(f);
  corruptBatch = true;
  expect(
    (await request(f, `/chunks?sha256=${manifest.sha256}`)).statusCode,
  ).toBe(503);
  corruptBatch = false;
});
it("cancels immediately after a field batch without saving a partial index", async () => {
  const f = await fixture(true);
  force = true;
  await setInputs(
    f,
    Object.fromEntries(
      Array.from({ length: 16 }, (_, i) => [`f${i}`, "small"]),
    ),
    true,
  );
  cancel = new AbortController();
  cancelBatch = true;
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
  expect(
    trace.filter((sql) => sql.includes("cuesheet_segment_fields")).length,
  ).toBe(1);
  trace = undefined;
  cancel = undefined;
  cancelBatch = false;
  expect(
    (
      await pool.query(
        `SELECT 1 FROM v2_authoring.operation_result_indexes WHERE ${own}`,
        [f.workspaceId, f.key],
      )
    ).rowCount,
  ).toBe(0);
  await exactSmall(f);
});
