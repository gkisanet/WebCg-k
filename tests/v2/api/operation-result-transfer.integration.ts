import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { readJson } from "../../../apps/mcp/src/api-client";
import { downloadOperationResult } from "../../../apps/mcp/src/operation-download";
import { newUsage } from "../../../apps/studio/src/services/usage";
import { authoringRect, emptyAuthoringDraft } from "../fixtures/authoring";
import { checkWorkspaceOperationWire } from "../fixtures/operation-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let trace: { sql: string[]; maxRowBytes: number } | undefined;
pool.on("connect", (client) => {
  const query = client.query.bind(client);
  client.query = ((...args: unknown[]) => {
    const capture = trace;
    const pending = Reflect.apply(query, client, args);
    if (!capture || !pending?.then) return pending;
    capture.sql.push(String(args[0]));
    return pending.then((result: { rows: Record<string, unknown>[] }) => {
      // Preserve the multi-statement transaction setup result.
      if (Array.isArray(result)) return result;
      for (const row of result.rows) {
        const bytes = Buffer.isBuffer(row.data)
          ? row.data.length + 4096
          : Buffer.byteLength(JSON.stringify(row));
        capture.maxRowBytes = Math.max(capture.maxRowBytes, bytes);
      }
      return result;
    });
  }) as typeof client.query;
});
const app = createApi({ pool, authenticate: fixtureAuthentication });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>, origin: string;
beforeAll(async () => {
  await migrate(pool);
  fixture = await seedWorkspace(pool);
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
});
afterAll(async () => {
  app.server.closeAllConnections();
  await app.close();
  await pool.end();
});
const headers = { authorization: "Bearer fixture-editor" };
async function request(
  method: "POST" | "PUT",
  path: string,
  body: object,
  key = randomUUID(),
) {
  return app.inject({
    method,
    url: fixture.base + path,
    headers: { ...headers, "idempotency-key": key },
    payload: body,
  });
}
it("enforces the actual 2 MiB native draft request limit", async () => {
  const draft = emptyAuthoringDraft(fixture.workspaceId, "본문 한도");
  for (let i = 0; i < 40; i++) {
    draft.scene.fields.push({
      id: `f-${i}`,
      type: "string",
      label: `필드 ${i}`,
      required: false,
      default: "가".repeat(20000),
    });
    draft.form.push({ fieldId: `f-${i}`, help: "", semanticId: null });
  }
  expect(Buffer.byteLength(JSON.stringify({ draft }))).toBeGreaterThan(
    2 * 1024 * 1024,
  );
  expect((await request("POST", "/drafts", { draft })).statusCode).toBe(413);
});
it("demonstrates committed >32 MiB receipts through valid partial cuesheet updates below request limits", async () => {
  const draft = emptyAuthoringDraft(fixture.workspaceId, "큰 영수증");
  draft.scene.elements.push(authoringRect());
  for (let n = 0; n < 4; n++) {
    draft.scene.fields.push({
      id: `field-${n}`,
      type: "string",
      label: `문구 ${n}`,
      required: false,
      default: "",
    });
    draft.form.push({ fieldId: `field-${n}`, help: "", semanticId: null });
  }
  expect((await request("POST", "/drafts", { draft })).statusCode).toBe(201);
  const published = await request("POST", `/drafts/${draft.id}/publish`, {
    expectedRevision: 1,
  });
  expect(published.statusCode, published.body.slice(0, 400)).toBe(201);
  const id = randomUUID();
  expect(
    (
      await request("POST", "/cuesheets", {
        id,
        title: "큰 큐시트",
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  const items = Array.from({ length: 150 }, (_, i) =>
    newUsage(
      id,
      fixture.workspaceId,
      published.json().publication,
      `item-${i}`,
      `항목 ${i}`,
    ),
  );
  const saved = await request("PUT", `/cuesheets/${id}`, {
    expectedRevision: 1,
    title: "큰 큐시트",
    airDate: null,
    items,
  });
  expect(saved.statusCode, saved.body.slice(0, 400)).toBe(200);
  const expectedStructureRevision = saved.json().cuesheet.structureRevision;
  const text = "가".repeat(20000);
  const large = items.map((item) => ({
    ...item,
    data: {
      ...item.data,
      values: Object.fromEntries(
        draft.scene.fields.map((field) => [field.id, text]),
      ),
    },
  }));
  const first = await request("PUT", `/cuesheets/${id}/items`, {
    expectedStructureRevision,
    changes: large.slice(0, 75).map((item) => ({ item, expectedRevision: 1 })),
  });
  expect(first.statusCode, first.body.slice(0, 400)).toBe(200);
  const key = randomUUID();
  const body = JSON.stringify({
    expectedStructureRevision,
    changes: large.slice(75).map((item) => ({ item, expectedRevision: 1 })),
  });
  expect(Buffer.byteLength(body)).toBeLessThan(24 * 1024 * 1024);
  const response = await fetch(
    `${origin}${fixture.base}/cuesheets/${id}/items`,
    {
      method: "PUT",
      headers: {
        ...headers,
        "content-type": "application/json",
        "idempotency-key": key,
      },
      body,
    },
  );
  expect(response.status).toBe(200);
  await expect(readJson(response)).rejects.toMatchObject({
    code: "response_too_large",
  });
  const stored = await pool.query(
    "SELECT octet_length(result::text) AS bytes FROM v2_authoring.operations WHERE workspace_id=$1 AND actor_id='editor' AND action='cuesheet.items.save' AND key=$2",
    [fixture.workspaceId, key],
  );
  expect(Number(stored.rows[0].bytes)).toBeGreaterThan(32 * 1024 * 1024);
  const api = {
    get: async (
      workspaceId: string,
      segments: string[],
      query: Record<string, string | number | undefined> = {},
      signal?: AbortSignal,
    ) => {
      const params = new URLSearchParams(
        Object.entries(query).flatMap(([key, value]) =>
          value === undefined ? [] : [[key, String(value)]],
        ),
      );
      const result = await fetch(
        `${origin}/api/v2/workspaces/${workspaceId}/${segments.map(encodeURIComponent).join("/")}?${params}`,
        { headers, signal },
      );
      expect(result.status).toBe(200);
      expect(Number(result.headers.get("content-length"))).toBeLessThan(
        6 * 1024 * 1024,
      );
      const value = await readJson(result);
      const url = new URL(result.url);
      checkWorkspaceOperationWire("GET", url.pathname + url.search, {
        statusCode: result.status,
        headers: Object.fromEntries(result.headers),
        json: () => value,
      });
      return value;
    },
  };
  const folder = await mkdtemp(join(tmpdir(), "webcg-operation-result-"));
  try {
    const output = join(folder, "receipt.json");
    const cold = { sql: [] as string[], maxRowBytes: 0 };
    trace = cold;
    const recovered = await downloadOperationResult(api, {
      workspaceId: fixture.workspaceId,
      action: "cuesheet.items.save",
      key,
      output,
    });
    trace = undefined;
    expect(
      cold.sql.filter((sql) => sql === "FETCH FORWARD 1 FROM operation_items"),
    ).toHaveLength(151);
    expect(cold.maxRowBytes).toBeLessThanOrEqual(4 * 1024 * 1024 + 4096);
    expect(
      cold.sql.some((sql) => /SELECT\s+(?:o\.)?result\s*(?:,|FROM)/i.test(sql)),
    ).toBe(false);
    expect(recovered.status).toBe("committed");
    if (recovered.status !== "committed") throw Error("missing receipt");
    expect(recovered.byteLength).toBeGreaterThan(32 * 1024 * 1024);
    expect((await stat(output)).mode & 0o777).toBe(0o600);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(output)) hash.update(chunk);
    expect(hash.digest("hex")).toBe(recovered.sha256);
    const value = JSON.parse(await readFile(output, "utf8"));
    expect(value).toMatchObject({
      status: "committed",
      action: "cuesheet.items.save",
      key,
      result: { cuesheet: { id }, items: expect.any(Array) },
    });
    expect(value.result.items).toHaveLength(150);
    expect(value.result.items[149].data.values["field-3"]).toBe(text);
    expect(await readdir(folder)).toEqual(["receipt.json"]);
    const transferPath = `${fixture.base}/operations/cuesheet.items.save/${key}/result`;
    const warm = { sql: [] as string[], maxRowBytes: 0 };
    trace = warm;
    const manifest = await app.inject({ url: transferPath, headers });
    const cachedPart = await app.inject({
      url: `${transferPath}/chunks?sha256=${recovered.sha256}`,
      headers,
    });
    trace = undefined;
    expect(cachedPart.statusCode).toBe(200);
    expect(
      warm.sql.some((sql) =>
        /result->|result::|FETCH FORWARD|DECLARE operation_items/.test(sql),
      ),
    ).toBe(false);
    expect(warm.maxRowBytes).toBeLessThanOrEqual(4 * 1024 * 1024 + 4096);
    checkWorkspaceOperationWire("GET", transferPath, manifest);
    expect(manifest.json().sha256).toBe(recovered.sha256);
    for (const query of [
      `sha256=${"0".repeat(64)}`,
      `sha256=${recovered.sha256}&offset=1`,
      `sha256=${recovered.sha256}&offset=${recovered.byteLength}`,
      `sha256=${recovered.sha256}&extra=x`,
    ]) {
      const result = await app.inject({
        url: `${transferPath}/chunks?${query}`,
        headers,
      });
      expect(result.statusCode).toBe(
        query.startsWith(`sha256=${"0".repeat(64)}`) ? 409 : 400,
      );
    }
    expect(
      (
        await app.inject({
          url: transferPath,
          headers: { authorization: "Bearer fixture-other-editor" },
        })
      ).json().status,
    ).toBe("unknown");
    await pool.query(
      "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect(
      (
        await app.inject({
          url: `${transferPath}/chunks?sha256=${recovered.sha256}`,
          headers,
        })
      ).statusCode,
    ).toBe(403);
    const count = await pool.query(
      "SELECT count(*)::int AS count FROM v2_authoring.operations WHERE workspace_id=$1 AND action='cuesheet.items.save' AND key=$2",
      [fixture.workspaceId, key],
    );
    expect(count.rows[0].count).toBe(1);
  } finally {
    trace = undefined;
    await rm(folder, { recursive: true, force: true });
  }
}, 180000);
