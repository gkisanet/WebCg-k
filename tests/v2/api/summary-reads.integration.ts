import { randomUUID } from "node:crypto";
import {
  findElement,
  type GraphicDraft,
  type GraphicPublication,
  type PlayoutProject,
  parseGraphicDraft,
  parseGraphicPublication,
  playoutProjectSchema,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { newUsage } from "../../../apps/studio/src/services/usage";
import { emptyAuthoringDraft } from "../fixtures/authoring";
import { checkAuthoringWire } from "../fixtures/authoring-wire-contract";
import { checkContextProjectWire } from "../fixtures/context-project-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
type Row = Record<string, unknown>;
type Trace = {
  sql: string[];
  maxRowBytes: number;
  fullReads: string[];
  fullRowCounts: number[];
};
let trace: Trace | undefined;
let afterQuery: ((sql: string, rows: Row[]) => Promise<void>) | undefined;
pool.on("connect", (client) => {
  const query = client.query.bind(client);
  client.query = ((...args: unknown[]) => {
    const capture = trace,
      hook = afterQuery,
      sql = String(args[0]);
    const pending = Reflect.apply(query, client, args);
    if (!pending?.then || (!capture && !hook)) return pending;
    return pending.then(async (result: { rows: Row[] }) => {
      // Multi-statement transaction setup returns an array of query results.
      if (Array.isArray(result)) {
        capture?.sql.push(sql);
        return result;
      }
      if (capture) {
        capture.sql.push(sql);
        for (const row of result.rows)
          capture.maxRowBytes = Math.max(
            capture.maxRowBytes,
            Buffer.byteLength(JSON.stringify(row)),
          );
        if (
          sql.startsWith(
            "SELECT document FROM v2_authoring.playout_preparations",
          )
        ) {
          capture.fullReads.push(String((args[1] as string[])[1]));
          capture.fullRowCounts.push(result.rows.length);
        }
      }
      await hook?.(sql, result.rows);
      return result;
    });
  }) as typeof client.query;
});
const app = createApi({ pool, authenticate: fixtureAuthentication });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let draft: GraphicDraft,
  publication: GraphicPublication,
  project: PlayoutProject;
const headers = { authorization: "Bearer fixture-editor" };
async function request(
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
  actor = "editor",
) {
  const response = await app.inject({
    method,
    url: fixture.base + path,
    headers: {
      authorization: `Bearer fixture-${actor}`,
      "idempotency-key": randomUUID(),
    },
    payload,
  });
  checkAuthoringWire(method, fixture.base + path, response);
  checkContextProjectWire(method, fixture.base + path, response);
  return response;
}
async function write(
  path: string,
  payload: object,
  method: "POST" | "PUT" = "POST",
) {
  const response = await request(method, path, payload);
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json();
}
const startTrace = () => {
  trace = { sql: [], maxRowBytes: 0, fullReads: [], fullRowCounts: [] };
  return trace;
};
async function insertProject(value: PlayoutProject) {
  playoutProjectSchema.parse(value);
  await pool.query(
    "INSERT INTO v2_authoring.playout_preparations(workspace_id,id,revision,document) VALUES($1,$2,$3,$4::jsonb)",
    [fixture.workspaceId, value.id, value.revision, JSON.stringify(value)],
  );
}
beforeAll(() => migrate(pool));
beforeEach(async () => {
  trace = undefined;
  afterQuery = undefined;
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  await write("/drafts", { draft: fixture.draft });
  const released = await write(`/drafts/${fixture.draft.id}/publish`, {
    expectedRevision: 1,
  });
  publication = released.publication;
  draft = released.draft;
  await write("/cuesheets", { id: "cue", title: "요약 목록", airDate: null });
  await write(
    "/cuesheets/cue",
    {
      expectedRevision: 1,
      title: "요약 목록",
      airDate: null,
      items: [
        newUsage("cue", fixture.workspaceId, publication, "first", "기본"),
      ],
    },
    "PUT",
  );
  project = (
    await write("/playout-projects", {
      id: "project-a",
      title: "기본 프로젝트",
      outlet: "1TV",
      cuesheet: { id: "cue", expectedRevision: 2 },
      layout: {},
    })
  ).project;
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

it("returns draft/latest/revision summaries without transferring >32 MiB scene bodies and preserves filters/cursors", async () => {
  const text = findElement(draft.scene.elements, "title");
  if (text?.type !== "text") throw Error("fixture text");
  draft.scene.elements.push(
    ...Array.from({ length: 600 }, (_, i) => ({
      ...structuredClone(text),
      id: `big-${i}`,
      fieldId: null,
      text: "한".repeat(20000),
    })),
  );
  parseGraphicDraft(draft);
  expect(Buffer.byteLength(JSON.stringify(draft))).toBeGreaterThan(
    32 * 1024 * 1024,
  );
  await pool.query(
    "UPDATE v2_authoring.drafts SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, draft.id, JSON.stringify(draft)],
  );
  const large = structuredClone(publication);
  large.definition.revision = 2;
  large.definition.base = draft.scene;
  large.sourceDraft.revision = draft.revision;
  parseGraphicPublication(large);
  await pool.query(
    `INSERT INTO v2_authoring.publications(workspace_id,graphic_id,revision,source_draft_id,source_draft_revision,actor_id,document) VALUES($1,$2,2,$3,$4,'editor',$5::jsonb)`,
    [
      fixture.workspaceId,
      large.definition.id,
      large.sourceDraft.id,
      large.sourceDraft.revision,
      JSON.stringify(large),
    ],
  );
  const second = emptyAuthoringDraft(fixture.workspaceId, "별도 자료");
  second.id = "z-private";
  second.graphicId = "z-graphic";
  await write("/drafts", { draft: second, access: { scope: "private" } });
  const candidate = await write(`/drafts/${second.id}/publish/prepare`, {
    expectedRevision: 1,
  });
  await write(`/drafts/${second.id}/publish`, {
    expectedRevision: 1,
    disclosure: { candidateDigest: candidate.candidateDigest },
  });
  const captured = startTrace();
  const drafts = await request("GET", "/drafts?limit=1");
  expect(drafts.statusCode, drafts.body).toBe(200);
  expect(drafts.json().items[0].id).toBe(draft.id);
  expect(drafts.json().nextCursor).toBe(draft.id);
  expect(
    (await request("GET", `/drafts?after=${draft.id}&limit=1`)).json().items[0]
      .id,
  ).toBe(second.id);
  expect(
    (await request("GET", "/drafts?scope=private", undefined, "viewer")).json()
      .items,
  ).toEqual([]);
  const latest = await request("GET", "/publications?limit=1");
  expect(latest.statusCode, latest.body).toBe(200);
  expect(latest.json().items[0].revision).toBe(2);
  expect(latest.json().nextCursor).toBe(large.definition.id);
  const revisions = await request(
    "GET",
    `/publications/${large.definition.id}/revisions?limit=1`,
  );
  expect(revisions.json().items[0].revision).toBe(2);
  expect(revisions.json().nextCursor).toBe("2");
  const older = await request(
    "GET",
    `/publications/${large.definition.id}/revisions?limit=1&after=2`,
  );
  expect(older.json().items[0].revision).toBe(1);
  expect(older.json().nextCursor).toBeNull();
  const filtered = await request(
    "GET",
    `/publications?q=${encodeURIComponent("별도")}`,
    undefined,
    "viewer",
  );
  expect(filtered.json().items).toHaveLength(1);
  expect(filtered.json().items[0].sourceDraftAccessible).toBe(false);
  expect(
    (await request("GET", "/publications?programId=weekend")).json().items,
  ).toHaveLength(1);
  expect(captured.maxRowBytes).toBeLessThan(256 * 1024 + 4096);
  expect(captured.sql.some((sql) => /^SELECT document/.test(sql))).toBe(false);
  trace = undefined;
}, 60000);

it("reads one complete project at a time, preserves full validation and never loads the look-ahead body", async () => {
  const item = project.source.items[0];
  if (!item || !("data" in item)) throw Error("fixture graphic");
  const large = structuredClone(project);
  large.source.items = Array.from({ length: 150 }, (_, i) => ({
    ...structuredClone(item),
    id: `big-${i}`,
    data: {
      ...item.data,
      values: Object.fromEntries(
        Array.from({ length: 4 }, (_, f) => [`f-${f}`, "한".repeat(20000)]),
      ),
    },
  }));
  playoutProjectSchema.parse(large);
  expect(Buffer.byteLength(JSON.stringify(large))).toBeGreaterThan(
    32 * 1024 * 1024,
  );
  await pool.query(
    "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, large.id, JSON.stringify(large)],
  );
  await insertProject({ ...large, id: "project-b", title: "큰 두 번째" });
  await insertProject({ ...large, id: "project-c", title: "다음 항목" });
  const captured = startTrace();
  const response = await request("GET", "/playout-projects?limit=2");
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json().items.map((v: { id: string }) => v.id)).toEqual([
    "project-a",
    "project-b",
  ]);
  expect(response.json().nextCursor).toBe("project-b");
  expect(captured.fullReads).toEqual(["project-a", "project-b"]);
  expect(captured.fullRowCounts).toEqual([1, 1]);
  expect(captured.sql.some((sql) => sql.includes("SELECT document,id"))).toBe(
    false,
  );
  trace = undefined;
  expect(
    (await request("GET", "/playout-projects?after=project-b&limit=2")).json()
      .items[0].id,
  ).toBe("project-c");
}, 60000);

it("keeps ID selection and document validation in one repeatable-read snapshot during concurrent edits", async () => {
  await insertProject({ ...project, id: "project-b", title: "수정 전" });
  let changed = false;
  afterQuery = async (sql) => {
    if (!sql.startsWith("SELECT id,revision::float8") || changed) return;
    changed = true;
    await pool.query(
      "UPDATE v2_authoring.playout_preparations SET revision=2,document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
      [
        fixture.workspaceId,
        "project-b",
        JSON.stringify({
          ...project,
          id: "project-b",
          title: "수정 후",
          revision: 2,
        }),
      ],
    );
  };
  const response = await request("GET", "/playout-projects?limit=2");
  afterQuery = undefined;
  expect(changed).toBe(true);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json().items[1]).toMatchObject({
    id: "project-b",
    title: "수정 전",
    revision: 1,
  });
  const current = await request("GET", "/playout-projects/project-b");
  expect(current.json().project.revision).toBe(2);
});

it("rejects malformed summary metadata, including look-ahead, without transferring oversized metadata", async () => {
  const other = emptyAuthoringDraft(fixture.workspaceId, "다음 요약");
  other.id = "z-invalid";
  await write("/drafts", { draft: other });
  await pool.query(
    "UPDATE v2_authoring.drafts SET document=jsonb_set(document,'{metadata,title}',to_jsonb(repeat('x',300000))) WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, other.id],
  );
  const captured = startTrace();
  const response = await request("GET", "/drafts?limit=1");
  expect(response.statusCode, response.body).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
  expect(captured.maxRowBytes).toBeLessThan(4096);
  trace = undefined;
  afterQuery = async (sql, rows) => {
    if (
      sql.includes("WITH heads AS MATERIALIZED") &&
      sql.includes("v2_authoring.publications")
    )
      for (const row of rows) row.document_workspace_id = "wrong";
  };
  const invalidIdentity = await request("GET", "/publications");
  afterQuery = undefined;
  expect(invalidIdentity.statusCode).toBe(503);
});

it("does not return a partial summary page if a later stored project fails full document validation", async () => {
  await insertProject({ ...project, id: "project-b" });
  await pool.query(
    "UPDATE v2_authoring.playout_preparations SET document=jsonb_set(document,'{sequences}','[{}]'::jsonb) WHERE workspace_id=$1 AND id='project-b'",
    [fixture.workspaceId],
  );
  const response = await request("GET", "/playout-projects?limit=2");
  expect(response.statusCode, response.body).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
});

it("stops after the current document on HTTP disconnect and releases the authorized transaction", async () => {
  await insertProject({ ...project, id: "project-b" });
  let started: () => void = () => {},
    release: () => void = () => {},
    closed: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const disconnected = new Promise<void>((resolve) => {
    closed = resolve;
  });
  afterQuery = async (sql) => {
    if (
      sql.startsWith("SELECT document FROM v2_authoring.playout_preparations")
    ) {
      started();
      await gate;
    }
  };
  const server = createApi({ pool, authenticate: fixtureAuthentication });
  server.server.once("connection", (socket) => socket.once("close", closed));
  const origin = await server.listen({ host: "127.0.0.1", port: 0 });
  const abort = new AbortController();
  const captured = startTrace();
  try {
    const pending = fetch(`${origin}${fixture.base}/playout-projects?limit=2`, {
      headers: { ...headers, connection: "close" },
      signal: abort.signal,
    }).catch(() => null);
    await ready;
    abort.abort();
    await pending;
    await disconnected;
    release();
    server.server.closeAllConnections();
    await server.close();
    afterQuery = undefined;
    trace = undefined;
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY[]::text[] WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect(captured.fullReads).toEqual(["project-a"]);
  } finally {
    release();
    abort.abort();
    afterQuery = undefined;
    trace = undefined;
    server.server.closeAllConnections();
    await server.close();
  }
});
