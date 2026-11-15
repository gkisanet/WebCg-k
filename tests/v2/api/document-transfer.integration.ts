import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canonicalJson,
  type DocumentIdentity,
  findElement,
  type PlayoutProject,
  parseGraphicPublication,
  playoutProjectSchema,
} from "@webcg/contracts";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { sha256 } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { documentTransfer } from "../../../apps/api/src/document-transfer";
import { readJson, WebCgApi } from "../../../apps/mcp/src/api-client";
import { parseConfig } from "../../../apps/mcp/src/config";
import { downloadDocument } from "../../../apps/mcp/src/document-download";
import { newUsage } from "../../../apps/studio/src/services/usage";
import { emptyAuthoringDraft } from "../fixtures/authoring";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let trace: string[] | undefined;
let cancelOnInsert: AbortController | undefined;
pool.on("connect", (client) => {
  const query = client.query.bind(client);
  client.query = ((...args: unknown[]) => {
    const sql = String(args[0]);
    trace?.push(sql);
    const result = Reflect.apply(query, client, args);
    if (
      sql.includes("INSERT INTO v2_authoring.document_transfer_chunks") &&
      cancelOnInsert
    ) {
      const abort = cancelOnInsert;
      return result.then((value: unknown) => {
        abort.abort();
        return value;
      });
    }
    return result;
  }) as typeof client.query;
});
const app = createApi({ pool, authenticate: fixtureAuthentication });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let project: PlayoutProject;
let publication: ReturnType<typeof parseGraphicPublication>;
let origin: string;
const headers = { authorization: "Bearer fixture-editor" };
const spec = JSON.parse(
  readFileSync(
    new URL("../../../docs/v2/document.openapi.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({ $id: "urn:webcg:document", components: spec.components });
function wire(value: unknown, name: string) {
  const validate = ajv.getSchema(
    `urn:webcg:document#/components/schemas/${name}`,
  );
  expect(validate).toBeTypeOf("function");
  expect(validate?.(value), JSON.stringify(validate?.errors)).toBe(true);
}
async function write(
  path: string,
  payload: object,
  method: "POST" | "PUT" = "POST",
) {
  const r = await app.inject({
    method,
    url: fixture.base + path,
    headers: { ...headers, "idempotency-key": randomUUID() },
    payload,
  });
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json();
}
const identity = (
  kind: DocumentIdentity["kind"] = "playout-project",
): DocumentIdentity => ({
  workspaceId: fixture.workspaceId,
  kind,
  id: kind === "playout-project" ? project.id : publication.definition.id,
  revision: 1,
});
const endpoint = (id: DocumentIdentity) =>
  `${fixture.base}/document-transfers/${id.kind}/${id.id}/${id.revision}`;
async function get(
  id: DocumentIdentity,
  suffix = "",
  actor = "editor",
  server = app,
) {
  const r = await server.inject({
    method: "GET",
    url: endpoint(id) + suffix,
    headers: { authorization: `Bearer fixture-${actor}` },
  });
  wire(
    r.json(),
    r.statusCode === 200
      ? suffix.startsWith("/chunks")
        ? "Chunk"
        : "Manifest"
      : "ApiError",
  );
  expect(r.headers["cache-control"]).toBe("no-store");
  return r;
}
async function saveProject(value: PlayoutProject) {
  playoutProjectSchema.parse(value);
  await pool.query(
    "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb,revision=$4 WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, value.id, JSON.stringify(value), value.revision],
  );
}
beforeAll(async () => {
  await migrate(pool);
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
});
beforeEach(async () => {
  trace = undefined;
  cancelOnInsert = undefined;
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  await write("/drafts", { draft: fixture.draft });
  publication = (
    await write(`/drafts/${fixture.draft.id}/publish`, { expectedRevision: 1 })
  ).publication;
  await write("/cuesheets", { id: "cue", title: "파일 회수", airDate: null });
  const usage = newUsage(
    "cue",
    fixture.workspaceId,
    publication,
    "first",
    "기본",
  );
  await write(
    "/cuesheets/cue",
    { expectedRevision: 1, title: "파일 회수", airDate: null, items: [usage] },
    "PUT",
  );
  project = (
    await write("/playout-projects", {
      id: "project",
      title: "회수 프로젝트",
      outlet: "1TV",
      cuesheet: { id: "cue", expectedRevision: 2 },
      layout: {},
    })
  ).project;
});
afterAll(async () => {
  app.server.closeAllConnections();
  await app.close();
  await pool.end();
});

it("exports >32 MiB valid native publications and projects over HTTP without raising the MCP response limit", async () => {
  publication.definition.id = "large-native";
  const text = findElement(publication.definition.base.elements, "title");
  if (text?.type !== "text") throw Error("fixture text");
  publication.definition.base.elements.push(
    ...Array.from({ length: 600 }, (_, i) => ({
      ...structuredClone(text),
      id: `large-${i}`,
      fieldId: null,
      text: "한".repeat(20000),
    })),
  );
  parseGraphicPublication(publication);
  await pool.query(
    `INSERT INTO v2_authoring.publications(workspace_id,graphic_id,revision,source_draft_id,source_draft_revision,actor_id,document) VALUES($1,$2,1,$3,$4,'editor',$5::jsonb)`,
    [
      fixture.workspaceId,
      publication.definition.id,
      publication.sourceDraft.id,
      publication.sourceDraft.revision,
      JSON.stringify(publication),
    ],
  );
  const usage = project.source.items[0];
  if (!usage) throw Error("fixture usage");
  project.source.items = Array.from({ length: 150 }, (_, i) => {
    const item = structuredClone(usage);
    item.id = `big-${i}`;
    if (!("data" in item)) throw Error("fixture graphic");
    item.data.values = Object.fromEntries(
      Array.from({ length: 4 }, (_, f) => [`field-${f}`, "한".repeat(20000)]),
    );
    return item;
  });
  await saveProject(project);
  const folder = await mkdtemp(join(tmpdir(), "webcg-document-http-"));
  const client = new WebCgApi(
    parseConfig({
      apiOrigin: origin,
      credentialFile: join(folder, "unused.json"),
      workspaceIds: [fixture.workspaceId],
      allowLocalHttp: true,
    }),
    async (input, init) => {
      const response = await fetch(input, init);
      if (new URL(response.url).pathname.includes("/document-transfers/")) {
        expect(response.status).toBe(200);
        expect(Number(response.headers.get("content-length"))).toBeLessThan(
          6 * 1024 * 1024,
        );
      }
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
  const api = {
    get: async (
      workspace: string,
      segments: string[],
      query: Record<string, string | number | undefined> = {},
      signal?: AbortSignal,
    ) => {
      const result = await client.get(workspace, segments, query, signal);
      wire(result, segments.at(-1) === "chunks" ? "Chunk" : "Manifest");
      return result;
    },
  };

  try {
    for (const [kind, document, path] of [
      [
        "native-publication",
        publication,
        `/publications/${publication.definition.id}/revisions/1`,
      ],
      ["playout-project", project, `/playout-projects/${project.id}`],
    ] as const) {
      const expected = canonicalJson(document);
      expect(Buffer.byteLength(expected)).toBeGreaterThan(32 * 1024 * 1024);
      const response = await fetch(`${origin}${fixture.base}${path}`, {
        headers,
      });
      expect(response.status).toBe(200);
      await expect(readJson(response)).rejects.toMatchObject({
        code: "response_too_large",
      });
      const output = join(folder, `${kind}.json`);
      trace = [];
      const result = await downloadDocument(api, { ...identity(kind), output });
      expect(
        trace.filter((sql) => sql.startsWith("SELECT document FROM")),
      ).toHaveLength(1);
      trace = [];
      const warm = await get(identity(kind));
      expect(warm.statusCode).toBe(200);
      expect(
        trace.some((sql) => /SELECT (document|octet_length)/.test(sql)),
      ).toBe(false);
      trace = undefined;
      expect(result.sha256).toBe(sha256(Buffer.from(expected)));
      const downloaded = await readFile(output, "utf8");
      expect(downloaded).toBe(expected);
      wire(
        JSON.parse(downloaded),
        kind === "playout-project" ? "StoredProject" : "NativePublication",
      );
      expect((await stat(output)).mode & 0o777).toBe(0o600);
    }
  } finally {
    trace = undefined;
    await rm(folder, { recursive: true, force: true });
  }
}, 120000);

it("rechecks current authority, lifecycle, explicit revision and immutable publication visibility on cache hits across API instances", async () => {
  const second = createApi({ pool, authenticate: fixtureAuthentication });
  try {
    for (const kind of ["playout-project", "native-publication"] as const)
      expect((await get(identity(kind))).statusCode).toBe(200);
    expect((await get(identity(), "", "viewer", second)).statusCode).toBe(200);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY[]::text[] WHERE workspace_id=$1 AND actor_id='viewer'",
      [fixture.workspaceId],
    );
    expect((await get(identity(), "", "viewer", second)).statusCode).toBe(403);
    const first = (await get(identity())).json();
    const updated = { ...project, revision: 2, title: "변경 후" };
    await saveProject(updated);
    expect((await get(identity())).statusCode).toBe(409);
    expect(
      (
        await get(
          { ...identity(), revision: 2 },
          `/chunks?sha256=${first.sha256}&offset=0`,
        )
      ).statusCode,
    ).toBe(409);
    await pool.query(
      "UPDATE v2_authoring.drafts SET archived=true WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, fixture.draft.id],
    );
    // Published graphics remain readable under the original publication GET contract.
    expect(
      (await get(identity("native-publication"), "", "other-editor", second))
        .statusCode,
    ).toBe(200);
    await pool.query(
      "INSERT INTO v2_authoring.resource_lifecycle(workspace_id,kind,resource_id,revision,archived_at,actor_id) VALUES($1,'project',$2,1,now(),'editor')",
      [fixture.workspaceId, project.id],
    );
    expect((await get({ ...identity(), revision: 2 })).statusCode).toBe(404);
  } finally {
    await second.close();
  }
});

it("invalidates same-revision source repairs and source deletion, and rejects corrupt source or cached chunks", async () => {
  const id = identity();
  const first = (await get(id)).json();
  project.title = "same revision repair";
  await saveProject(project);
  expect(
    (await get(id, `/chunks?sha256=${first.sha256}&offset=0`)).statusCode,
  ).toBe(409);
  const current = (await get(id)).json();
  await pool.query(
    "UPDATE v2_authoring.document_transfer_chunks SET data=decode(repeat('00',byte_length),'hex') WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(
    (await get(id, `/chunks?sha256=${current.sha256}&offset=0`)).statusCode,
  ).toBe(503);
  await pool.query(
    "DELETE FROM v2_authoring.document_transfer_chunks WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect((await get(id)).statusCode).toBe(503);
  await pool.query(
    "UPDATE v2_authoring.document_transfer_cache SET expires_at=now()-interval '1 second' WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect((await get(id)).statusCode).toBe(200);
  await pool.query(
    "UPDATE v2_authoring.playout_preparations SET document=jsonb_set(document,'{sequences}','[{}]'::jsonb) WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, project.id],
  );
  expect((await get(id)).statusCode).toBe(503);
  expect(
    (
      await pool.query(
        "SELECT 1 FROM v2_authoring.document_transfer_cache WHERE workspace_id=$1",
        [fixture.workspaceId],
      )
    ).rowCount,
  ).toBe(0);
  await saveProject(project);
  expect((await get(id)).statusCode).toBe(200);
  await pool.query(
    "DELETE FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, project.id],
  );
  expect((await get(id)).statusCode).toBe(404);
  expect(
    (
      await pool.query(
        "SELECT 1 FROM v2_authoring.document_transfer_cache WHERE workspace_id=$1",
        [fixture.workspaceId],
      )
    ).rowCount,
  ).toBe(0);
});

it("rolls back cancelled cache construction and serializes cold builders without blocking warm reads", async () => {
  const abort = new AbortController();
  cancelOnInsert = abort;
  await expect(
    documentTransfer(
      pool,
      { workspaceId: fixture.workspaceId, actorId: "editor" },
      identity(),
      undefined,
      abort.signal,
    ),
  ).rejects.toThrow();
  cancelOnInsert = undefined;
  expect(
    (
      await pool.query(
        "SELECT 1 FROM v2_authoring.document_transfer_cache WHERE workspace_id=$1",
        [fixture.workspaceId],
      )
    ).rowCount,
  ).toBe(0);
  expect((await get(identity())).statusCode).toBe(200);
  const holder = await pool.connect();
  try {
    await holder.query("BEGIN");
    await holder.query("SELECT pg_advisory_xact_lock(20261016,5501)");
    expect((await get(identity())).statusCode).toBe(200);
    expect((await get(identity("native-publication"))).statusCode).toBe(429);
  } finally {
    await holder.query("ROLLBACK");
    holder.release();
  }
  expect((await get(identity("native-publication"))).statusCode).toBe(200);
});

it("rejects wrong chunk bounds and digest, and deletes partial local files if revision changes mid-download", async () => {
  const id = identity();
  const first = (await get(id)).json();
  for (const offset of [1, first.byteLength])
    expect(
      (await get(id, `/chunks?sha256=${first.sha256}&offset=${offset}`))
        .statusCode,
    ).toBe(400);
  expect(
    (await get(id, `/chunks?sha256=${"0".repeat(64)}&offset=0`)).statusCode,
  ).toBe(409);
  const folder = await mkdtemp(join(tmpdir(), "webcg-document-change-"));
  const api = {
    get: async (_w: string, segments: string[]) => {
      if (segments.at(-1) === "chunks") {
        await saveProject({ ...project, revision: 2 });
        throw Error("revision_conflict");
      }
      return first;
    },
  };
  try {
    await expect(
      downloadDocument(api, { ...id, output: join(folder, "snapshot.json") }),
    ).rejects.toThrow("revision_conflict");
    expect(await readdir(folder)).toEqual([]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

it("checks size metadata before source transfer and preserves authentication before malformed parameters", async () => {
  let reads = 0;
  const proxy = new Proxy(pool, {
    get(target, name) {
      if (name === "connect")
        return async () => {
          const client = await target.connect();
          return new Proxy(client, {
            get(connection, property) {
              if (property === "query")
                return async (sql: string, args?: unknown[]) => {
                  if (sql.startsWith("SELECT octet_length(document::text)"))
                    return {
                      rows: [{ bytes: 120 * 1024 * 1024 + 1 }],
                      rowCount: 1,
                    };
                  if (sql.startsWith("SELECT document FROM")) {
                    reads++;
                    throw Error("unexpected source transfer");
                  }
                  return connection.query(sql, args);
                };
              const value = Reflect.get(connection, property, connection);
              return typeof value === "function"
                ? value.bind(connection)
                : value;
            },
          });
        };
      const value = Reflect.get(target, name, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const server = createApi({
    pool: proxy,
    authenticate: fixtureAuthentication,
  });
  try {
    expect((await get(identity(), "", "editor", server)).statusCode).toBe(413);
    expect(reads).toBe(0);
    const response = await server.inject({
      method: "GET",
      url: `${fixture.base}/document-transfers/invalid/project/invalid`,
    });
    expect(response.statusCode).toBe(401);
    expect(
      (
        await get(
          { ...identity(), kind: "invalid" as DocumentIdentity["kind"] },
          "",
          "editor",
          server,
        )
      ).statusCode,
    ).toBe(400);
  } finally {
    await server.close();
  }
});
it("evicts expired/oldest synthetic cache metadata within entry and byte budgets without deleting sources", async () => {
  // Metadata-only capacity pressure; this is not evidence of physical disk use.
  const held = await pool.connect();
  try {
    await held.query("BEGIN");
    // The builder uses its independent transaction after the fixture commits.
    await held.query(
      `INSERT INTO v2_authoring.document_transfer_cache(workspace_id,kind,resource_id,revision,sha256,byte_length,created_at,expires_at)
      SELECT $1,'playout-project','pressure-'||n,1,repeat('0',64),CASE WHEN n<3 THEN 134217728 ELSE 1 END,clock_timestamp()-interval '1 hour',clock_timestamp()+interval '1 hour' FROM generate_series(1,256) n`,
      [fixture.workspaceId],
    );
    await held.query("COMMIT");
  } finally {
    held.release();
  }
  expect((await get(identity())).statusCode).toBe(200);
  const row = (
    await pool.query(
      "SELECT count(*)::int AS count,sum(byte_length)::float8 AS bytes FROM v2_authoring.document_transfer_cache",
    )
  ).rows[0];
  expect(row.count).toBeLessThanOrEqual(256);
  expect(row.bytes).toBeLessThanOrEqual(256 * 1024 * 1024);
  expect(
    (
      await pool.query(
        "SELECT 1 FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
        [fixture.workspaceId, project.id],
      )
    ).rowCount,
  ).toBe(1);
});

it("exports stored v1 without implicit conversion and preserves omitted assignment fields", async () => {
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
  wire(legacy, "StoredProject");
  await pool.query(
    "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, project.id, JSON.stringify(legacy)],
  );
  const metadata = await get(identity());
  expect(metadata.statusCode, metadata.body).toBe(200);
  const chunk = await get(
    identity(),
    `/chunks?sha256=${metadata.json().sha256}&offset=0`,
  );
  expect(Buffer.from(chunk.json().data, "base64").toString()).toBe(
    canonicalJson(legacy),
  );
  const normal = await app.inject({
    method: "GET",
    url: `${fixture.base}/playout-projects/${project.id}`,
    headers,
  });
  expect(normal.json().conversionRequired).toBe(true);
  expect(normal.json().project.schemaVersion).toBe(2);
});
it("keeps published exports readable without granting access to a private source draft and rejects other workspace identities", async () => {
  const draft = emptyAuthoringDraft(fixture.workspaceId, "private source");
  await write("/drafts", { draft, access: { scope: "private" } });
  const candidate = await write(`/drafts/${draft.id}/publish/prepare`, {
    expectedRevision: 1,
  });
  const released = await write(`/drafts/${draft.id}/publish`, {
    expectedRevision: 1,
    disclosure: { candidateDigest: candidate.candidateDigest },
  });
  const id = {
    ...identity("native-publication"),
    id: released.publication.definition.id,
  };
  expect((await get(id, "", "other-editor")).statusCode).toBe(200);
  const privateRead = await app.inject({
    method: "GET",
    url: `${fixture.base}/drafts/${draft.id}`,
    headers: { authorization: "Bearer fixture-other-editor" },
  });
  expect(privateRead.statusCode).toBe(404);
  const other = await seedWorkspace(pool);
  const wrong = await app.inject({
    method: "GET",
    url: endpoint(id).replace(fixture.workspaceId, other.workspaceId),
    headers,
  });
  expect(wrong.statusCode).toBe(404);
});
