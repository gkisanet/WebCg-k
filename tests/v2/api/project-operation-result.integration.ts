import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canonicalJson,
  type PlayoutProject,
  type WorkspaceOperationAction,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { sha256 } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { projectOperationResult } from "../../../apps/api/src/project-operation-result";
import { readJson, WebCgApi } from "../../../apps/mcp/src/api-client";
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
let trace: string[] | undefined;
let cancel: AbortController | undefined;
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
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let project: PlayoutProject, origin: string, creationKey: string;
const headers = { authorization: "Bearer fixture-editor" };
async function write(
  path: string,
  payload: object,
  method: "POST" | "PUT" = "POST",
  key: string = randomUUID(),
) {
  const r = await app.inject({
    method,
    url: fixture.base + path,
    headers: { ...headers, "idempotency-key": key },
    payload,
  });
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json();
}
const own = "workspace_id=$1 AND actor_id='editor' AND action=$2 AND key=$3";
async function receipt(
  action: WorkspaceOperationAction,
  result: unknown = { project },
) {
  const key = randomUUID();
  await pool.query(
    `INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,'editor',$2,$3,'fixture',$4::jsonb)`,
    [fixture.workspaceId, action, key, JSON.stringify(result)],
  );
  await pool.query(
    `INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,after_revision,changed_sections) VALUES($1,'editor',$2,$3,$4,$5,ARRAY['fixture'])`,
    [fixture.workspaceId, action, key, project.id, project.revision],
  );
  return identity(action, key);
}
function identity(
  action: WorkspaceOperationAction = "playout.create",
  key = creationKey,
) {
  return { workspaceId: fixture.workspaceId, action, key };
}
const args = (id: ReturnType<typeof identity>) => [
  id.workspaceId,
  id.action,
  id.key,
];
const path = (id: ReturnType<typeof identity>) =>
  `${fixture.base}/operations/${id.action}/${id.key}`;
async function get(
  id = identity(),
  suffix = "/result",
  actor = "editor",
  server = app,
) {
  const url = path(id) + suffix;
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
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  await write("/drafts", { draft: fixture.draft });
  const { publication } = await write(`/drafts/${fixture.draft.id}/publish`, {
    expectedRevision: 1,
  });
  await write("/cuesheets", { id: "cue", title: "복구", airDate: null });
  await write(
    "/cuesheets/cue",
    {
      expectedRevision: 1,
      title: "복구",
      airDate: null,
      items: [
        newUsage("cue", fixture.workspaceId, publication, "first", "기본"),
      ],
    },
    "PUT",
  );
  creationKey = randomUUID();
  project = (
    await write(
      "/playout-projects",
      {
        id: "project",
        title: "복구",
        outlet: "1TV",
        cuesheet: { id: "cue", expectedRevision: 2 },
        layout: {},
      },
      "POST",
      creationKey,
    )
  ).project;
});
afterAll(async () => {
  app.server.closeAllConnections();
  await app.close();
  await pool.end();
});

it.each([
  "playout.create",
  "playout.edit",
  "playout.convert",
  "playout.source.apply",
  "playout.urgent.add",
  "playout.waiting.place",
] as const)(
  "preserves the exact original %s receipt and validates the file contract",
  async (action) => {
    const proposal = {
      kind: "placed",
      trackId: "track",
      parentBlockId: null,
      layoutSectionId: null,
      startGu: 0,
      widthGu: 2,
    };
    const result =
      action === "playout.source.apply"
        ? { project, accepted: [], changed: false }
        : ["playout.urgent.add", "playout.waiting.place"].includes(action)
          ? { project, entryId: "entry", proposal }
          : { project };
    const id =
      action === "playout.create" ? identity() : await receipt(action, result);
    const original = await get(id, "");
    expect(original.statusCode, original.body).toBe(200);
    const expected = canonicalJson(original.json());
    const manifest = await get(id);
    expect(manifest.statusCode, manifest.body).toBe(200);
    expect(manifest.json().sha256).toBe(sha256(Buffer.from(expected)));
    const part = await get(
      id,
      `/result/chunks?sha256=${manifest.json().sha256}`,
    );
    const text = Buffer.from(part.json().data, "base64").toString();
    expect(text).toBe(expected);
    expect(
      operationWireSchema(`Receipt_${action.replace(/[.-]/g, "_")}`)(
        JSON.parse(text),
      ),
    ).toBe(true);
  },
);

it("downloads a >32 MiB historical project through the actual MCP client with one cold source read and no warm source reads", async () => {
  const base = project.source.items[0];
  if (!base || !("data" in base)) throw Error("fixture");
  const large = structuredClone(project);
  large.source.items = Array.from({ length: 150 }, (_, i) => ({
    ...structuredClone(base),
    id: `item-${i}`,
    data: {
      ...base.data,
      values: Object.fromEntries(
        Array.from({ length: 4 }, (_, f) => [`field-${f}`, "한".repeat(20000)]),
      ),
    },
  }));
  const id = await receipt("playout.edit", { project: large });
  const original = await get(id, "");
  expect(original.statusCode, original.body.slice(0, 100)).toBe(200);
  expect(Buffer.byteLength(original.body)).toBeGreaterThan(32 * 1024 * 1024);
  const expected = canonicalJson(original.json());
  await expect(
    readJson(await fetch(origin + path(id), { headers }), 32 * 1024 * 1024),
  ).rejects.toMatchObject({ code: "response_too_large" });
  const folder = await mkdtemp(join(tmpdir(), "webcg-project-result-"));
  const client = new WebCgApi(
    parseConfig({
      apiOrigin: origin,
      credentialFile: join(folder, "unused.json"),
      workspaceIds: [fixture.workspaceId],
      allowLocalHttp: true,
    }),
    async (input, init) => {
      const response = await fetch(input, init);
      if (new URL(response.url).pathname.includes("/result"))
        expect(Number(response.headers.get("content-length"))).toBeLessThan(
          6 * 1024 * 1024,
        );
      return response;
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
      id.action,
      id.key,
      "result",
    ]);
    expect(cold).toMatchObject({ status: "committed" });
    expect(
      trace.filter((sql) =>
        sql.startsWith("SELECT result FROM v2_authoring.operations"),
      ),
    ).toHaveLength(1);
    trace = [];
    const output = join(folder, "receipt.json");
    const downloaded = await downloadOperationResult(client, { ...id, output });
    expect(downloaded.status).toBe("committed");
    expect(await readFile(output, "utf8")).toBe(expected);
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

it("rechecks current rights across API instances, isolates actors, and retains historical results after current project deletion", async () => {
  const id = identity();
  const first = await get(id);
  expect(first.statusCode).toBe(200);
  const otherPool = createPool(fixtureDatabaseUrl());
  const other = createApi({
    pool: otherPool,
    authenticate: fixtureAuthentication,
  });
  try {
    await pool.query(
      "DELETE FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, project.id],
    );
    expect((await get(id, "/result", "editor", other)).json()).toEqual(
      first.json(),
    );
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read','playout.edit'] WHERE workspace_id=$1 AND actor_id='viewer'",
      [fixture.workspaceId],
    );
    expect((await get(id, "/result", "viewer", other)).json().status).toBe(
      "unknown",
    );
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect(
      (
        await get(
          id,
          `/result/chunks?sha256=${first.json().sha256}`,
          "editor",
          other,
        )
      ).statusCode,
    ).toBe(403);
    expect((await get(id, "")).statusCode).toBe(403);
  } finally {
    await other.close();
    await otherPool.end();
  }
});

it("invalidates repaired source/audit, rejects broken chunks, and rebuilds expired cache without hiding integrity errors", async () => {
  const id = identity();
  const first = await get(id);
  expect(first.statusCode).toBe(200);
  await pool.query(
    `UPDATE v2_authoring.operations SET result=jsonb_set(result,'{project,title}','"수리"') WHERE ${own}`,
    args(id),
  );
  expect(
    (await get(id, `/result/chunks?sha256=${first.json().sha256}`)).statusCode,
  ).toBe(409);
  const fresh = await get(id);
  expect(fresh.statusCode).toBe(200);
  await pool.query(
    `UPDATE v2_authoring.operation_result_chunks SET sha256=repeat('0',64) WHERE ${own}`,
    args(id),
  );
  expect(
    (await get(id, `/result/chunks?sha256=${fresh.json().sha256}`)).statusCode,
  ).toBe(503);
  await pool.query(
    `UPDATE v2_authoring.operation_result_cache SET expires_at=clock_timestamp()-interval '1 second' WHERE ${own}`,
    args(id),
  );
  expect((await get(id)).statusCode).toBe(200);
  expect(
    (await get(id, `/result/chunks?sha256=${fresh.json().sha256}&offset=1`))
      .statusCode,
  ).toBe(400);
  await pool.query(
    `UPDATE v2_authoring.audit SET after_revision=after_revision+1 WHERE ${own}`,
    args(id),
  );
  const invalid = await get(id);
  expect(invalid.statusCode).toBe(503);
  expect(invalid.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
  expect(
    (
      await pool.query(
        `SELECT count(*)::int AS count FROM v2_authoring.operation_result_cache WHERE ${own}`,
        args(id),
      )
    ).rows[0].count,
  ).toBe(0);
});

it("rolls back a canceled build and leaves oversized legacy recovery on its original reader", async () => {
  const id = identity();
  cancel = new AbortController();
  await expect(
    projectOperationResult(
      pool,
      { workspaceId: fixture.workspaceId, actorId: "editor" },
      id,
      undefined,
      cancel.signal,
    ),
  ).rejects.toBeDefined();
  cancel = undefined;
  expect(
    (
      await pool.query(
        `SELECT count(*)::int AS count FROM v2_authoring.operation_result_cache WHERE ${own}`,
        args(id),
      )
    ).rows[0].count,
  ).toBe(0);
  oversize = true;
  trace = [];
  const fallback = await get(id);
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
  expect((await get(id)).statusCode).toBe(200);
});

it("preserves stored v1 and omitted defaults, and rejects a mismatched project identity", async () => {
  const legacy = {
    ...project,
    schemaVersion: 1,
    sequences: project.sequences.map((s) => ({
      ...s,
      layout: { fps: "30", gapFrames: 15, paddingFrames: 15, blockFrames: 150 },
      blocks: s.blocks.map(({ startGu, widthGu, steps: _steps, ...block }) => ({
        ...block,
        startFrame: startGu * 150,
        durationFrames: widthGu * 150,
      })),
    })),
  };
  delete legacy.assigneeActorId;
  const id = await receipt("playout.convert", { project: legacy });
  const original = await get(id, "");
  expect(original.statusCode, original.body).toBe(200);
  const manifest = await get(id);
  expect(manifest.statusCode, manifest.body).toBe(200);
  const part = await get(id, `/result/chunks?sha256=${manifest.json().sha256}`);
  expect(Buffer.from(part.json().data, "base64").toString()).toBe(
    canonicalJson(original.json()),
  );
  const broken = await receipt("playout.edit", {
    project: { ...project, workspaceId: "wrong" },
  });
  expect((await get(broken)).statusCode).toBe(503);
});
