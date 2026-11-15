import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, findElement } from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import {
  type ContextualAction,
  cachedContextualActions,
  contextualOperationResult,
} from "../../../apps/api/src/contextual-operation-result";
import { createPool, migrate } from "../../../apps/api/src/db";
import { DraftStore } from "../../../apps/api/src/drafts";
import {
  contextDigest,
  digest,
} from "../../../apps/api/src/operation-result-cache";
import { WebCgApi } from "../../../apps/mcp/src/api-client";
import { parseConfig } from "../../../apps/mcp/src/config";
import { downloadOperationResult } from "../../../apps/mcp/src/operation-download";
import { createHtmlDocument } from "../../../apps/studio/src/features/html-editor/html-graphic-document";
import { emptyAuthoringDraft } from "../fixtures/authoring";
import { checkWorkspaceOperationWire } from "../fixtures/operation-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let trace: string[] | undefined,
  cancel: AbortController | undefined,
  oversize = false;
pool.on("connect", (client) => {
  const query = client.query.bind(client);
  client.query = ((...args: unknown[]) => {
    const sql = String(args[0]);
    trace?.push(sql);
    const result = Reflect.apply(query, client, args);
    if (
      oversize &&
      sql.startsWith("SELECT octet_length(result::text) AS result_bytes")
    )
      return result.then((r: { rows: unknown[] }) => ({
        ...r,
        rows: [{ result_bytes: 121 * 1024 * 1024, document_bytes: 100 }],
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
const app = createApi({
  pool,
  authenticate: fixtureAuthentication,
  htmlValidator: fixtureHtmlValidator,
});
const otherPool = createPool(fixtureDatabaseUrl());
const other = createApi({
  pool: otherPool,
  authenticate: fixtureAuthentication,
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>, origin: string;
let saved: Partial<Record<ContextualAction, string>>;
const headers = { authorization: "Bearer fixture-editor" };
const own = "workspace_id=$1 AND actor_id='editor' AND action=$2 AND key=$3";
const args = (action: ContextualAction) => [
  fixture.workspaceId,
  action,
  saved[action],
];
async function write(
  path: string,
  payload: object,
  action?: ContextualAction,
  method: "POST" | "PUT" = "POST",
) {
  const key = randomUUID();
  const response = await app.inject({
    method,
    url: fixture.base + path,
    headers: { ...headers, "idempotency-key": key },
    payload,
  });
  expect(response.statusCode, response.body.slice(0, 1000)).toBeLessThan(300);
  if (action) saved[action] = key;
  return response.json();
}
async function get(
  action: ContextualAction,
  suffix = "/result",
  server = app,
  actor = "editor",
) {
  const url = `${fixture.base}/operations/${action}/${saved[action]}${suffix}`;
  const response = await server.inject({
    url,
    headers: { authorization: `Bearer fixture-${actor}` },
  });
  checkWorkspaceOperationWire("GET", url, response);
  return response;
}
const rawReads = (sql: string[]) =>
  sql.filter((value) =>
    /^SELECT result FROM|^SELECT document, archived|^SELECT id,revision,document/.test(
      value,
    ),
  );
async function assertSame(action: ContextualAction) {
  const receipt = await get(action, "");
  expect(receipt.statusCode, receipt.body).toBe(200);
  trace = [];
  const manifest = await get(action);
  expect(manifest.statusCode, manifest.body).toBe(200);
  expect(manifest.json().sha256).toBe(
    digest(Buffer.from(canonicalJson(receipt.json()))),
  );
  expect(rawReads(trace).length).toBeGreaterThan(0);
  trace = [];
  const part = await get(
    action,
    `/result/chunks?sha256=${manifest.json().sha256}&offset=0`,
  );
  expect(part.statusCode, part.body.slice(0, 400)).toBe(200);
  expect(
    JSON.parse(Buffer.from(part.json().data, "base64").toString()),
  ).toEqual(receipt.json());
  expect(rawReads(trace)).toEqual([]);
  expect(trace.some((sql) => sql.includes("octet_length(result::text)"))).toBe(
    false,
  );
  trace = undefined;
  return manifest.json();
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
  await write("/drafts", { draft: fixture.draft }, "draft.create");
  await write(
    `/drafts/${fixture.draft.id}`,
    { draft: fixture.draft, expectedRevision: 1 },
    "draft.save",
    "PUT",
  );
  const published = await write(
    `/drafts/${fixture.draft.id}/publish`,
    { expectedRevision: 2 },
    "publication.create",
  );
  await write(
    `/publications/${published.publication.definition.id}/revisions/1/copies`,
    { title: "복사", scope: "private", programId: null },
    "publication.copy",
  );
  const archived = structuredClone(fixture.draft);
  archived.id = "archive";
  archived.graphicId = "archive-graphic";
  await write("/drafts", { draft: archived });
  await write(
    "/drafts/archive/archive",
    { expectedRevision: 1 },
    "draft.archive",
  );
  const document = createHtmlDocument();
  document.html = "<p>원본</p>";
  document.js = "";
  const value = {
    kind: "html",
    title: "HTML",
    description: "",
    width: document.layout.grid.width,
    height: document.layout.grid.height,
    html: document.html,
    document,
  };
  await write(
    "/catalog/html",
    { id: "html", scope: "private", value },
    "catalog.create",
  );
  await write(
    "/catalog/html/html",
    { expectedRevision: 1, value: { ...value, title: "수정" } },
    "catalog.save",
    "PUT",
  );
  await write(
    "/catalog/html/html/shares",
    { id: "shared-html", expectedRevision: 2 },
    "catalog.share",
  );
  const requestId = randomUUID();
  await write("/catalog/html/html/validations", {
    requestId,
    expectedRevision: 2,
    programId: null,
  });
  for (let n = 0; n < 100; n++) {
    const response = await app.inject({
      url: `${fixture.base}/html-validations/${requestId}`,
      headers,
    });
    if (response.json().status === "passed") break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await write(
    "/catalog/html/html/publications",
    { expectedRevision: 2, programId: null, validationId: requestId },
    "catalog.html.publish",
  );
});
afterAll(async () => {
  app.server.closeAllConnections();
  await app.close();
  await other.close();
  await pool.end();
  await otherPool.end();
});

it.each(cachedContextualActions)(
  "preserves %s reader bytes and rechecks current capabilities across API instances",
  async (action) => {
    await assertSame(action);
    const publishing = ["publication.create", "catalog.html.publish"].includes(
      action,
    );
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read',$2,'asset.use'] WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId, publishing ? "draft.edit" : "graphic.publish"],
    );
    expect((await get(action, "/result", other)).statusCode).toBe(403);
    expect(
      (await get(action, "/result", other, "other-editor")).json().status,
    ).toBe("unknown");
  },
);

it("revalidates same-revision native repairs, concurrent stale readers, lifecycle and source reincarnation", async () => {
  const action = "draft.create";
  await assertSame(action);
  const before = (
    await pool.query(
      `SELECT context_key FROM v2_authoring.operation_result_cache WHERE ${own}`,
      args(action),
    )
  ).rows[0].context_key;
  const source = (
    await pool.query(
      "SELECT document FROM v2_authoring.drafts WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, fixture.draft.id],
    )
  ).rows[0].document;
  await pool.query(
    "UPDATE v2_authoring.drafts SET document=document-'scene' WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, fixture.draft.id],
  );
  expect((await get(action)).statusCode).toBe(503);
  await pool.query(
    "UPDATE v2_authoring.drafts SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, fixture.draft.id, JSON.stringify(source)],
  );
  const results = await Promise.all([
    get(action),
    get(action, "/result", other),
  ]);
  expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
  expect(
    (
      await pool.query(
        `SELECT context_key FROM v2_authoring.operation_result_cache WHERE ${own}`,
        args(action),
      )
    ).rows[0].context_key,
  ).not.toBe(before);
  await assertSame("publication.create");
  await pool.query(
    "INSERT INTO v2_authoring.resource_lifecycle(workspace_id,kind,resource_id,revision,archived_at,actor_id) VALUES($1,'graphic',$2,1,now(),'editor')",
    [fixture.workspaceId, fixture.draft.id],
  );
  expect((await get(action)).statusCode).toBe(200);
  expect((await get("publication.create")).statusCode).toBe(404);
  const disposable = structuredClone(fixture.draft);
  disposable.id = "recreated";
  disposable.graphicId = "recreated-graphic";
  await write("/drafts", { draft: disposable }, "draft.create");
  await assertSame(action);
  const token = (
    await pool.query(
      "SELECT token FROM v2_authoring.operation_read_sources WHERE workspace_id=$1 AND kind='draft' AND resource_id='recreated'",
      [fixture.workspaceId],
    )
  ).rows[0].token;
  await pool.query(
    "DELETE FROM v2_authoring.drafts WHERE workspace_id=$1 AND id='recreated'",
    [fixture.workspaceId],
  );
  expect((await get(action)).statusCode).toBe(404);
  expect(
    (
      await pool.query(
        "SELECT 1 FROM v2_authoring.operation_read_sources WHERE workspace_id=$1 AND kind='draft' AND resource_id='recreated'",
        [fixture.workspaceId],
      )
    ).rowCount,
  ).toBe(0);
  await pool.query(
    "INSERT INTO v2_authoring.drafts(workspace_id,id,graphic_id,revision,document,access_scope,owner_actor_id) VALUES($1,'recreated','recreated-graphic',1,$2,'private','other-editor')",
    [fixture.workspaceId, JSON.stringify(disposable)],
  );
  expect(
    (
      await pool.query(
        "SELECT token FROM v2_authoring.operation_read_sources WHERE workspace_id=$1 AND kind='draft' AND resource_id='recreated'",
        [fixture.workspaceId],
      )
    ).rows[0].token,
  ).not.toBe(token);
  expect((await get(action)).statusCode).toBe(404);
});

it("revalidates the original catalog share source, including full document corruption and archive", async () => {
  await assertSame("catalog.share");
  const original = (
    await pool.query(
      "SELECT document FROM v2_authoring.catalog_resources WHERE workspace_id=$1 AND id='html'",
      [fixture.workspaceId],
    )
  ).rows[0].document;
  await pool.query(
    "UPDATE v2_authoring.catalog_resources SET document=document-'title' WHERE workspace_id=$1 AND id='html'",
    [fixture.workspaceId],
  );
  expect((await get("catalog.share")).statusCode).toBe(503);
  await pool.query(
    "UPDATE v2_authoring.catalog_resources SET document=$2::jsonb WHERE workspace_id=$1 AND id='html'",
    [fixture.workspaceId, JSON.stringify(original)],
  );
  expect((await get("catalog.share")).statusCode).toBe(200);
  await pool.query(
    "INSERT INTO v2_authoring.resource_lifecycle(workspace_id,kind,resource_id,revision,archived_at,actor_id) VALUES($1,'html','html',1,now(),'editor')",
    [fixture.workspaceId],
  );
  expect((await get("catalog.share")).statusCode).toBe(404);
});

it("preserves no-audit legacy recovery and rejects corrupted context attestations", async () => {
  await assertSame("draft.create");
  await pool.query(
    `UPDATE v2_authoring.operation_result_cache SET context='{"assetUse":true}'::jsonb WHERE ${own}`,
    args("draft.create"),
  );
  expect((await get("draft.create")).statusCode).toBe(503);
  const metadata = (
    await pool.query(
      `SELECT context_key,sha256 FROM v2_authoring.operation_result_cache WHERE ${own}`,
      args("draft.create"),
    )
  ).rows[0];
  const invalid = { assetUse: "false" };
  await pool.query(
    `UPDATE v2_authoring.operation_result_cache SET context=$4,context_sha256=$5 WHERE ${own}`,
    [
      ...args("draft.create"),
      JSON.stringify(invalid),
      contextDigest(metadata.context_key, metadata.sha256, invalid),
    ],
  );
  expect((await get("draft.create")).statusCode).toBe(503);
  await pool.query(
    `DELETE FROM v2_authoring.audit WHERE ${own}`,
    args("draft.create"),
  );
  const legacy = await get("draft.create", "");
  const recovered = await get("draft.create");
  expect(recovered.statusCode).toBe(200);
  expect(recovered.json().sha256).toBe(
    digest(Buffer.from(canonicalJson(legacy.json()))),
  );
  expect(
    (
      await pool.query(
        `SELECT 1 FROM v2_authoring.operation_result_cache WHERE ${own}`,
        args("draft.create"),
      )
    ).rowCount,
  ).toBe(0);
});

it("rolls back interrupted generation and preserves oversized legacy fallback", async () => {
  const scope = { workspaceId: fixture.workspaceId, actorId: "editor" };
  const identity = {
    workspaceId: fixture.workspaceId,
    action: "draft.create" as const,
    key: saved["draft.create"] as string,
  };
  const store = new DraftStore(pool);
  const reader = (client: Parameters<typeof store.readOperation>[0]) =>
    store.readOperation(client, scope, "draft.create", identity.key);
  cancel = new AbortController();
  await expect(
    contextualOperationResult(
      pool,
      scope,
      identity,
      reader,
      undefined,
      cancel.signal,
    ),
  ).rejects.toThrow();
  cancel = undefined;
  expect(
    (
      await pool.query(
        `SELECT 1 FROM v2_authoring.operation_result_cache WHERE ${own}`,
        args("draft.create"),
      )
    ).rowCount,
  ).toBe(0);
  trace = [];
  oversize = true;
  expect(
    await contextualOperationResult(pool, scope, identity, reader),
  ).toBeUndefined();
  expect(rawReads(trace)).toEqual([]);
  expect((await get("draft.create")).statusCode).toBe(200);
  expect(rawReads(trace).length).toBeGreaterThan(0);
  oversize = false;
  trace = undefined;
});

it.each(["draft.create", "catalog.create"] as const)(
  "downloads a valid legacy >32 MiB %s through the real default MCP client",
  async (action) => {
    const receipt = (await get(action, "")).json();
    if (action === "draft.create") {
      const draft = receipt.result.draft;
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
    } else {
      receipt.result.value.document.values = {
        ...receipt.result.value.document.values,
        large: "한".repeat(12_000_000),
      };
    }
    await pool.query(
      `UPDATE v2_authoring.operations SET result=$4::jsonb WHERE ${own}`,
      [
        ...args(action),
        JSON.stringify(
          action === "draft.create"
            ? { draft: receipt.result.draft, archived: receipt.result.archived }
            : receipt.result,
        ),
      ],
    );
    if (action === "draft.create")
      await pool.query(
        "UPDATE v2_authoring.drafts SET document=jsonb_set(document,'{scene}',$3::jsonb) WHERE workspace_id=$1 AND id=$2",
        [
          fixture.workspaceId,
          fixture.draft.id,
          JSON.stringify(receipt.result.draft.scene),
        ],
      );
    const root = await mkdtemp(join(tmpdir(), "webcg-context-transfer-"));
    try {
      const output = join(root, "receipt.json");
      const api = new WebCgApi(
        parseConfig({
          apiOrigin: origin,
          credentialFile: join(root, "unused.json"),
          workspaceIds: [fixture.workspaceId],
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
      await downloadOperationResult(api, {
        workspaceId: fixture.workspaceId,
        action,
        key: saved[action] as string,
        output,
      });
      const sql = trace;
      trace = undefined;
      const bytes = await readFile(output);
      expect(bytes.length).toBeGreaterThan(32 * 1024 * 1024);
      expect(bytes.toString()).toBe(canonicalJson(receipt));
      expect((await stat(output)).mode & 0o777).toBe(0o600);
      expect(
        sql.filter((value) => value.startsWith("SELECT result FROM")).length,
      ).toBe(1);
      expect(
        sql.filter((value) => value.includes("octet_length(result::text)"))
          .length,
      ).toBe(1);
    } finally {
      trace = undefined;
      await rm(root, { recursive: true, force: true });
    }
  },
  60000,
);

it("rechecks conditional native private-publication asset permission on warm reads", async () => {
  const draft = emptyAuthoringDraft(fixture.workspaceId, "개인 방송 그래픽");
  draft.id = "personal";
  draft.graphicId = "personal-graphic";
  await write("/drafts", { draft, access: { scope: "private" } });
  const prepare = await write("/drafts/personal/publish/prepare", {
    expectedRevision: 1,
  });
  await write(
    "/drafts/personal/publish",
    {
      expectedRevision: 1,
      disclosure: { candidateDigest: prepare.candidateDigest },
    },
    "publication.create",
  );
  await assertSame("publication.create");
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'asset.use') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect((await get("publication.create", "/result", other)).statusCode).toBe(
    403,
  );
  await pool.query(
    `DELETE FROM v2_authoring.operation_result_cache WHERE ${own}`,
    args("publication.create"),
  );
  expect((await get("publication.create")).statusCode).toBe(403);
});

it.each(["image", "font"] as const)(
  "rechecks conditional HTML %s rights and fails closed on altered attestation",
  async (kind) => {
    const action = "catalog.create";
    const result = (await get(action, "")).json().result;
    const hash = "a".repeat(64);
    if (kind === "image")
      result.value.document.values = {
        ...result.value.document.values,
        photo: {
          kind: "image-asset",
          asset: {
            id: "image",
            revision: 1,
            url: "https://example.test/image.png",
          },
          sha256: hash,
          byteLength: 100,
          width: 10,
          height: 10,
        },
      };
    else
      result.value.document.fonts = [
        {
          family: `WebCGAsset-${hash}-400-normal`,
          font: {
            id: "font",
            revision: 1,
            url: "https://example.test/font.woff2",
            weight: 400,
            style: "normal",
          },
          sha256: hash,
          byteLength: 100,
        },
      ];
    await pool.query(
      `UPDATE v2_authoring.operations SET result=$4::jsonb WHERE ${own}`,
      [...args(action), JSON.stringify(result)],
    );
    await assertSame(action);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'asset.use') WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect((await get(action, "/result", other)).statusCode).toBe(403);
    await pool.query(
      `UPDATE v2_authoring.operation_result_cache SET context='{"assetUse":false}'::jsonb WHERE ${own}`,
      args(action),
    );
    expect((await get(action)).statusCode).toBe(503);
    await pool.query(
      `DELETE FROM v2_authoring.operation_result_cache WHERE ${own}`,
      args(action),
    );
    expect((await get(action)).statusCode).toBe(403);
  },
);

it("preserves normalized grid receipts and rejects a same-id catalog reincarnation owned by another actor", async () => {
  const value = {
    kind: "grid",
    title: "그리드",
    description: "",
    width: 1920,
    height: 1080,
    columns: 2,
    rows: 1,
    safePercent: 5,
  };
  await write(
    "/catalog/grid",
    { id: "grid", scope: "private", value },
    "catalog.create",
  );
  const original = (
    await pool.query(
      "SELECT * FROM v2_authoring.catalog_resources WHERE workspace_id=$1 AND id='grid'",
      [fixture.workspaceId],
    )
  ).rows[0];
  await assertSame("catalog.create");
  const token = (
    await pool.query(
      "SELECT token FROM v2_authoring.operation_read_sources WHERE workspace_id=$1 AND kind='catalog' AND resource_id='grid'",
      [fixture.workspaceId],
    )
  ).rows[0].token;
  await pool.query(
    "DELETE FROM v2_authoring.catalog_resources WHERE workspace_id=$1 AND id='grid'",
    [fixture.workspaceId],
  );
  expect((await get("catalog.create")).statusCode).toBe(404);
  await pool.query(
    "INSERT INTO v2_authoring.catalog_resources(workspace_id,id,kind,revision,document,access_scope,owner_actor_id) VALUES($1,'grid','grid',1,$2,'private','other-editor')",
    [fixture.workspaceId, JSON.stringify(original.document)],
  );
  expect(
    (
      await pool.query(
        "SELECT token FROM v2_authoring.operation_read_sources WHERE workspace_id=$1 AND kind='catalog' AND resource_id='grid'",
        [fixture.workspaceId],
      )
    ).rows[0].token,
  ).not.toBe(token);
  expect((await get("catalog.create")).statusCode).toBe(404);
});
