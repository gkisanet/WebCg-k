import { randomUUID } from "node:crypto";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { htmlDocumentSchema } from "@webcg/contracts";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { WebCgApi } from "../../../apps/mcp/src/api-client";
import { saveHtmlInput } from "../../../apps/mcp/src/html-drafts";
import { createWebCgMcp } from "../../../apps/mcp/src/server";
import { mcpData } from "../fixtures/mcp-result";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({ pool, authenticate: fixtureAuthentication });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const cleanup: (() => Promise<void>)[] = [];
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  const created = await app.inject({
    method: "POST",
    url: `${fixture.base}/catalog/grid`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
    },
    payload: {
      id: "grid",
      scope: "workspace",
      value: {
        kind: "grid",
        title: "MCP 그리드",
        description: "",
        width: 1920,
        height: 1080,
        columns: 2,
        rows: 2,
        safePercent: 5,
      },
    },
  });
  expect(created.statusCode).toBe(201);
});
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

async function connect(actor = "editor", loseResponse = false) {
  let lost = false;
  const methods: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    methods.push(method);
    const response = await app.inject({
      method: method as "GET" | "POST" | "PUT",
      url: url.pathname + url.search,
      headers: Object.fromEntries(new Headers(init?.headers)),
      ...(init?.body ? { payload: JSON.parse(String(init.body)) } : {}),
    });
    if (loseResponse && !lost && method !== "GET") {
      lost = true;
      throw new Error("response lost after commit: private-token");
    }
    return new Response(response.body, { status: response.statusCode });
  };
  const server = createWebCgMcp(
    new WebCgApi(
      {
        apiOrigin: "https://fixture.test",
        credentialFile: "/unused",
        workspaceIds: [fixture.workspaceId],
        allowLocalHttp: false,
      },
      fetcher,
      async () => ({
        version: 1,
        apiOrigin: "https://fixture.test",
        actorId: actor,
        accessToken: `fixture-${actor}`,
        expiresAt: Date.now() + 3600000,
      }),
    ),
  );
  const client = new Client({ name: "mcp-html-test", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await client.connect(ct);
  cleanup.push(async () => {
    await client.close();
    await server.close();
  });
  return {
    methods,
    call: (name: string, args: Record<string, unknown>) =>
      client.callTool({
        name,
        arguments: { workspaceId: fixture.workspaceId, ...args },
      }),
  };
}
async function createInput(
  connection: Awaited<ReturnType<typeof connect>>,
): Promise<ReturnType<typeof saveHtmlInput.parse>> {
  const result = await connection.call("webcg_get_grid_context", {
    gridId: "grid",
    expectedRevision: 1,
    selectedIds: ["row-1-column-1"],
  });
  expect(result.isError).toBeUndefined();
  const layout = htmlDocumentSchema.shape.layout.parse(mcpData(result).layout);
  return {
    workspaceId: fixture.workspaceId,
    id: randomUUID(),
    action: "create",
    operationKey: randomUUID(),
    scope: "private",
    sourceGridRevision: 1,
    title: "AI 초안",
    description: "임시 검사",
    programId: null,
    document: htmlDocumentSchema.parse({
      revision: randomUUID(),
      layout,
      html: '<p data-field="headline"></p>',
      css: "p { color: white; }",
      js: "",
      fields: [{ id: "title", key: "headline", label: "제목", type: "text" }],
      values: { headline: "첫 문구" },
      steps: [{ id: "intro", label: "소개" }],
    }),
  };
}
const updateInput = (
  input: ReturnType<typeof saveHtmlInput.parse>,
  expectedRevision = 1,
) =>
  saveHtmlInput.parse({
    ...input,
    action: "update",
    scope: undefined,
    operationKey: randomUUID(),
    expectedRevision,
    document: {
      ...input.document,
      revision: randomUUID(),
      values: { headline: "수정 문구" },
    },
  });

it("creates and updates the same Studio document, keeps private access and immutable receipts", async () => {
  const owner = await connect(),
    other = await connect("other-editor");
  const input = await createInput(owner);
  const saved = await owner.call("webcg_save_html_draft", input);
  expect(saved.isError).toBeUndefined();
  expect(saved.structuredContent).toMatchObject({
    data: { revision: 1, scope: "private", validation: "not_run" },
  });
  const read = await owner.call("webcg_get_html_draft", { id: input.id });
  expect(read.structuredContent).toMatchObject({
    data: { document: input.document },
  });
  expect(
    (await other.call("webcg_get_html_draft", { id: input.id })).isError,
  ).toBe(true);
  const update = updateInput(input);
  const changed = await owner.call("webcg_save_html_draft", update);
  expect(changed.isError).toBeUndefined();
  expect(changed.structuredContent).toMatchObject({
    data: { id: input.id, revision: 2 },
  });
  const receipt = await owner.call("webcg_get_operation", {
    action: "catalog.create",
    operationKey: input.operationKey,
  });
  expect(receipt.structuredContent).toMatchObject({
    data: {
      status: "committed",
      result: { id: input.id, revision: 1, document: input.document },
    },
  });
  const apiRead = await app.inject({
    method: "GET",
    url: `${fixture.base}/catalog/html/${input.id}`,
    headers: { authorization: "Bearer fixture-editor" },
  });
  expect(apiRead.json()).toMatchObject({
    revision: 2,
    value: { document: update.document },
  });
});

it("replays one key without duplication and rejects changed content or a stale draft revision", async () => {
  const client = await connect(),
    input = await createInput(client);
  expect(
    (await client.call("webcg_save_html_draft", input)).isError,
  ).toBeUndefined();
  expect(
    (await client.call("webcg_save_html_draft", input)).isError,
  ).toBeUndefined();
  const mismatch = await client.call("webcg_save_html_draft", {
    ...input,
    title: "다른 요청",
  });
  expect(JSON.stringify(mismatch)).toContain("idempotency_conflict");
  expect(
    (await client.call("webcg_save_html_draft", updateInput(input))).isError,
  ).toBeUndefined();
  const conflict = await client.call(
    "webcg_save_html_draft",
    updateInput(input),
  );
  expect(conflict.isError).toBe(true);
  expect(JSON.stringify(conflict)).toContain("currentRevision");
  const count = await pool.query(
    "SELECT count(*)::int AS n FROM v2_authoring.catalog_resources WHERE workspace_id=$1 AND kind='html'",
    [fixture.workspaceId],
  );
  expect(count.rows[0].n).toBe(1);
});

it("recovers a committed but lost response after a new MCP connection without another ID", async () => {
  const client = await connect("editor", true),
    input = await createInput(client);
  const lost = await client.call("webcg_save_html_draft", input);
  expect(JSON.stringify(lost)).toContain("write_outcome_unknown");
  expect(JSON.stringify(lost)).not.toContain("private-token");
  const restarted = await connect();
  const receipt = await restarted.call("webcg_get_operation", {
    action: "catalog.create",
    operationKey: input.operationKey,
  });
  expect(receipt.structuredContent).toMatchObject({
    data: { status: "committed", result: { id: input.id, revision: 1 } },
  });
  expect(
    (await restarted.call("webcg_save_html_draft", input)).isError,
  ).toBeUndefined();
  const count = await pool.query(
    "SELECT count(*)::int AS n FROM v2_authoring.audit WHERE workspace_id=$1 AND target_id=$2",
    [fixture.workspaceId, input.id],
  );
  expect(count.rows[0].n).toBe(1);
});

it("rejects altered, stale and non-rectangular grid context before saving", async () => {
  const client = await connect(),
    input = await createInput(client);
  for (const changed of [
    { ...input, sourceGridRevision: 2 },
    {
      ...input,
      document: {
        ...input.document,
        layout: { ...input.document.layout, sourceTitle: "변조" },
      },
    },
    {
      ...input,
      document: {
        ...input.document,
        layout: {
          ...input.document.layout,
          selectedIds: ["row-1-column-1", "row-2-column-2"],
        },
      },
    },
  ])
    expect((await client.call("webcg_save_html_draft", changed)).isError).toBe(
      true,
    );
  expect(client.methods.every((method) => method === "GET")).toBe(true);
  const separate = await client.call("webcg_save_html_draft", {
    ...input,
    document: {
      ...input.document,
      layout: {
        ...input.document.layout,
        selectedIds: ["row-1-column-1", "row-2-column-2"],
        mode: "separate",
      },
    },
  });
  expect(separate.isError).toBeUndefined();
});

it("keeps an already saved snapshot when the source grid changes, including receipt replay", async () => {
  const client = await connect(),
    input = await createInput(client);
  await client.call("webcg_save_html_draft", input);
  await pool.query(
    "UPDATE v2_authoring.catalog_resources SET revision=2 WHERE workspace_id=$1 AND id='grid'",
    [fixture.workspaceId],
  );
  expect(
    (await client.call("webcg_save_html_draft", input)).isError,
  ).toBeUndefined();
  expect(
    (await client.call("webcg_save_html_draft", updateInput(input))).isError,
  ).toBeUndefined();
});

it("checks write permission again for writes and receipts and never exposes publishing actions", async () => {
  const client = await connect(),
    input = await createInput(client),
    viewer = await connect("viewer");
  expect(
    JSON.stringify(await viewer.call("webcg_save_html_draft", input)),
  ).toContain("forbidden");
  await client.call("webcg_save_html_draft", input);
  const wrongAction = await client.call("webcg_get_operation", {
    action: "catalog.html.publish",
    operationKey: input.operationKey,
  });
  expect(wrongAction.isError).toBe(true);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect(
    JSON.stringify(await client.call("webcg_save_html_draft", input)),
  ).toContain("forbidden");
  expect(
    JSON.stringify(
      await client.call("webcg_get_operation", {
        action: "catalog.create",
        operationKey: input.operationKey,
      }),
    ),
  ).toContain("forbidden");
});

it("reports unknown receipts without implying failure and requires a new document identity for changes", async () => {
  const client = await connect(),
    input = await createInput(client);
  expect(
    (
      await client.call("webcg_get_operation", {
        action: "catalog.create",
        operationKey: input.operationKey,
      })
    ).structuredContent,
  ).toMatchObject({
    data: { status: "unknown", retry: "same_key_id_and_body_only" },
  });
  await client.call("webcg_save_html_draft", input);
  const changed = updateInput(input);
  changed.document.revision = input.document.revision;
  expect(
    JSON.stringify(await client.call("webcg_save_html_draft", changed)),
  ).toContain("document_revision_required");
});
