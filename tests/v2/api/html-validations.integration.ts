import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import type { HtmlValidator } from "../../../apps/api/src/html-validations";
import { JSON_PAGE_BYTES } from "../../../apps/api/src/json-page-budget";
import { readJson } from "../../../apps/mcp/src/api-client";
import { createHtmlDocument } from "../../../apps/studio/src/features/html-editor/html-graphic-document";
import {
  catalogPublications,
  catalogShares,
} from "../../../apps/studio/src/services/catalog-history";
import {
  checkCatalogWire,
  writeCatalogWireCoverage,
} from "../fixtures/catalog-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let runner: HtmlValidator = async () => ({ passed: true, diagnostics: [] });
const app = createApi({
  pool,
  authenticate: fixtureAuthentication,
  htmlValidator: (input, signal) => runner(input, signal),
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>,
  id: string,
  document: ReturnType<typeof createHtmlDocument>;
const request = async (
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
  actor = "editor",
  key = randomUUID(),
) => {
  const response = await app.inject({
    method,
    url: fixture.base + path,
    headers: {
      authorization: `Bearer fixture-${actor}`,
      "idempotency-key": key,
    },
    ...(payload ? { payload } : {}),
  });
  checkCatalogWire(method, fixture.base + path, response);
  return response;
};
const value = () => ({
  kind: "html",
  title: "실행 검사",
  description: "",
  width: document.layout.grid.width,
  height: document.layout.grid.height,
  html: document.html,
  document,
});
const start = (requestId = randomUUID(), programId: string | null = null) =>
  request("POST", `/catalog/html/${id}/validations`, {
    requestId,
    expectedRevision: 1,
    programId,
  });
async function completed(requestId: string) {
  for (let n = 0; n < 100; n++) {
    const response = await request("GET", `/html-validations/${requestId}`);
    if (response.json().status !== "pending") return response;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("fixture validation timed out");
}
beforeAll(() => migrate(pool));
beforeEach(async () => {
  runner = async () => ({ passed: true, diagnostics: [] });
  fixture = await seedWorkspace(pool);
  id = randomUUID();
  document = createHtmlDocument();
  document.html = "<h1>검사</h1>";
  document.js = "";
  expect(
    (
      await request("POST", "/catalog/html", {
        id,
        scope: "private",
        value: value(),
      })
    ).statusCode,
  ).toBe(201);
});
afterAll(async () => {
  writeCatalogWireCoverage("validations");
  await app.close();
  await pool.end();
});

it("persists an exact candidate and publishes it with the validation receipt, including lost response replay", async () => {
  const requestId = randomUUID();
  expect((await start(requestId)).statusCode).toBe(202);
  const result = await completed(requestId);
  expect(result.json()).toMatchObject({
    status: "passed",
    sourceId: id,
    sourceRevision: 1,
    programId: null,
  });
  const key = randomUUID(),
    body = { expectedRevision: 1, programId: null, validationId: requestId };
  const published = await request(
    "POST",
    `/catalog/html/${id}/publications`,
    body,
    "editor",
    key,
  );
  expect(published.statusCode, published.body).toBe(200);
  expect(published.json()).toMatchObject({
    validationId: requestId,
    sourceVersion: 1,
    document,
  });
  expect(
    (
      await request(
        "POST",
        `/catalog/html/${id}/publications`,
        body,
        "editor",
        key,
      )
    ).json(),
  ).toEqual(published.json());
});
it("retains the old API request shape but performs server validation, never bypassing failed execution", async () => {
  runner = async () => ({
    passed: false,
    diagnostics: [{ phase: "show", code: "execution_failed" }],
  });
  const result = await request("POST", `/catalog/html/${id}/publications`, {
    expectedRevision: 1,
    programId: null,
  });
  expect(result.statusCode).toBe(409);
  expect(result.json().error.code).toBe("html_validation_failed");
  expect(
    (await request("GET", `/catalog/html/${id}/publications`)).json().items,
  ).toEqual([]);
});
it("rejects old candidate revisions and another program, retaining immutable earlier publication", async () => {
  const rid = randomUUID();
  await start(rid);
  await completed(rid);
  const mismatched = await request("POST", `/catalog/html/${id}/publications`, {
    expectedRevision: 1,
    programId: "weekend",
    validationId: rid,
  });
  expect(mismatched.json().error.code).toBe("html_validation_stale");
  document = { ...document, revision: randomUUID(), html: "<h1>수정</h1>" };
  expect(
    (
      await request("PUT", `/catalog/html/${id}`, {
        expectedRevision: 1,
        value: value(),
      })
    ).statusCode,
  ).toBe(200);
  expect((await request("GET", `/html-validations/${rid}`)).json().status).toBe(
    "stale",
  );
  expect(
    (
      await request("POST", `/catalog/html/${id}/publications`, {
        expectedRevision: 2,
        programId: null,
        validationId: rid,
      })
    ).json().error.code,
  ).toBe("html_validation_stale");
});
it("reuses the same validation request without rerunning and rejects changed request bodies", async () => {
  let calls = 0;
  runner = async () => {
    calls++;
    return { passed: true, diagnostics: [] };
  };
  const rid = randomUUID();
  await start(rid);
  await completed(rid);
  await start(rid);
  expect(calls).toBe(1);
  expect((await start(rid, "weekend")).json().error.code).toBe(
    "idempotency_conflict",
  );
});
it("requires current membership, private source access and write or publish capability", async () => {
  const rid = randomUUID();
  await start(rid);
  await completed(rid);
  for (const actor of ["viewer", "other-editor"]) {
    expect(
      (await request("GET", `/html-validations/${rid}`, undefined, actor))
        .statusCode,
    ).toBe(404);
    expect(
      (
        await request(
          "POST",
          `/catalog/html/${id}/validations`,
          { requestId: randomUUID(), expectedRevision: 1, programId: null },
          actor,
        )
      ).statusCode,
    ).toBe(actor === "viewer" ? 403 : 404);
  }
  await pool.query(
    "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect((await request("GET", `/html-validations/${rid}`)).statusCode).toBe(
    403,
  );
});
it("fences a result when the draft or permission changes while a worker is running", async () => {
  let finish: () => void = () => {},
    enter = () => {};
  const ready = new Promise<void>((resolve) => {
    enter = resolve;
  });
  runner = () =>
    new Promise((resolve) => {
      enter();
      finish = () => resolve({ passed: true, diagnostics: [] });
    });
  const rid = randomUUID();
  await start(rid);
  await ready;
  document = { ...document, revision: randomUUID(), html: "<h1>새 버전</h1>" };
  await request("PUT", `/catalog/html/${id}`, {
    expectedRevision: 1,
    value: value(),
  });
  finish();
  await new Promise((r) => setTimeout(r, 50));
  expect((await completed(rid)).json().status).toBe("stale");
});
it("reclaims only an expired identical pending request and fences the earlier worker attempt", async () => {
  let oldFinish: () => void = () => {},
    enter = () => {};
  const ready = new Promise<void>((resolve) => {
    enter = resolve;
  });
  runner = () =>
    new Promise((resolve) => {
      enter();
      oldFinish = () =>
        resolve({
          passed: false,
          diagnostics: [{ phase: "old", code: "failed" }],
        });
    });
  const rid = randomUUID();
  await start(rid);
  await ready;
  await pool.query(
    "UPDATE v2_authoring.html_validations SET lease_until=now()-interval '1 second' WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, rid],
  );
  expect(
    (await request("GET", `/html-validations/${rid}`)).json().diagnostics[0]
      .code,
  ).toBe("interrupted_retry_same_request");
  runner = async () => ({ passed: true, diagnostics: [] });
  expect((await start(rid)).json().status).toBe("pending");
  oldFinish();
  expect((await completed(rid)).json().status).toBe("passed");
  await new Promise((r) => setTimeout(r, 50));
  expect((await completed(rid)).json().status).toBe("passed");
});
it("returns sanitized worker errors and cannot use failed or invented validation IDs for publication", async () => {
  runner = async () => {
    throw new Error("secret-token DB connection");
  };
  const rid = randomUUID();
  await start(rid);
  const result = await completed(rid);
  expect(result.json().status).toBe("failed");
  expect(result.body).not.toContain("secret-token");
  for (const validationId of [rid, randomUUID()])
    expect(
      (
        await request("POST", `/catalog/html/${id}/publications`, {
          expectedRevision: 1,
          programId: null,
          validationId,
        })
      ).json().error.code,
    ).toBe("html_validation_required");
});

it("marks a late result stale after editing and publishing permissions are revoked", async () => {
  let finish: () => void = () => {},
    enter = () => {};
  const ready = new Promise<void>((resolve) => {
    enter = resolve;
  });
  runner = () =>
    new Promise((resolve) => {
      enter();
      finish = () => resolve({ passed: true, diagnostics: [] });
    });
  const rid = randomUUID();
  await start(rid);
  await ready;
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  finish();
  expect((await completed(rid)).json().status).toBe("stale");
});
it("bounds simultaneous browser jobs and releases the slots on completion", async () => {
  const finish: (() => void)[] = [];
  runner = () =>
    new Promise((resolve) => {
      finish.push(() => resolve({ passed: true, diagnostics: [] }));
    });
  const first = randomUUID(),
    second = randomUUID();
  expect((await start(first)).statusCode).toBe(202);
  expect((await start(second)).statusCode).toBe(202);
  expect((await start()).statusCode).toBe(429);
  await expect.poll(() => finish.length).toBe(1);
  finish[0]?.();
  await completed(first);
  await expect.poll(() => finish.length).toBe(2);
  finish[1]?.();
  await completed(second);
  runner = async () => ({ passed: true, diagnostics: [] });
  const final = randomUUID();
  expect((await start(final)).statusCode).toBe(202);
  await completed(final);
});
it("does not revive failed validation when an uncooperative renderer finishes after lease loss", async () => {
  let release = () => {},
    enter = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    enter = resolve;
  });
  runner = async () => {
    enter();
    await gate;
    return { passed: true, diagnostics: [], preview: Buffer.from("late") };
  };
  const rid = randomUUID();
  try {
    expect((await start(rid)).statusCode).toBe(202);
    await ready;
    await pool.query(
      "UPDATE v2_authoring.workload_requests SET lease_until=clock_timestamp()-interval '1 second' WHERE workspace_id=$1 AND kind='html'",
      [fixture.workspaceId],
    );
    await expect
      .poll(
        async () =>
          (await request("GET", `/html-validations/${rid}`)).json().status,
        { timeout: 6000 },
      )
      .toBe("failed");
    expect(
      (
        await pool.query(
          "SELECT 1 FROM v2_authoring.workload_requests WHERE workspace_id=$1 AND status='running'",
          [fixture.workspaceId],
        )
      ).rowCount,
    ).toBe(1);
    release();
    await expect
      .poll(
        async () =>
          (
            await pool.query(
              "SELECT 1 FROM v2_authoring.workload_requests WHERE workspace_id=$1",
              [fixture.workspaceId],
            )
          ).rowCount,
      )
      .toBe(0);
    expect(
      (
        await pool.query(
          "SELECT status,preview FROM v2_authoring.html_validations WHERE workspace_id=$1 AND id=$2",
          [fixture.workspaceId, rid],
        )
      ).rows[0],
    ).toEqual({ status: "failed", preview: null });
  } finally {
    release();
  }
});
it("fails closed when the trusted execution worker is not configured", async () => {
  const unconfigured = createApi({ pool, authenticate: fixtureAuthentication });
  try {
    const response = await unconfigured.inject({
      method: "POST",
      url: `${fixture.base}/catalog/html/${id}/publications`,
      headers: {
        authorization: "Bearer fixture-editor",
        "idempotency-key": randomUUID(),
      },
      payload: { expectedRevision: 1, programId: null },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe("html_validation_unavailable");
  } finally {
    await unconfigured.close();
  }
});

it("serves scoped PNG evidence and paginated publication DTOs without exposing private source", async () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
    "base64",
  );
  runner = async () => ({ passed: true, diagnostics: [], preview: png });
  const requestId = randomUUID();
  await start(requestId);
  expect((await completed(requestId)).json().status).toBe("passed");
  const preview = await request(
    "GET",
    `/html-validations/${requestId}/preview`,
  );
  expect(preview.statusCode).toBe(200);
  expect(preview.rawPayload).toEqual(png);
  expect(
    (
      await request(
        "GET",
        `/html-validations/${requestId}/preview`,
        undefined,
        "other-editor",
      )
    ).statusCode,
  ).toBe(404);
  const key = randomUUID();
  const publication = await request(
    "POST",
    `/catalog/html/${id}/publications`,
    { expectedRevision: 1, programId: null, validationId: requestId },
    "editor",
    key,
  );
  expect(publication.statusCode).toBe(200);
  const library = await request(
    "GET",
    "/html-publications?q=검사&limit=1",
    undefined,
    "viewer",
  );
  expect(library.statusCode).toBe(200);
  expect(library.json().items[0]).toMatchObject({
    id,
    revision: 1,
    fieldCount: document.fields.length,
    stepCount: document.steps.length,
  });
  expect(library.json().items[0]).not.toHaveProperty("document");
  const page = await request(
    "GET",
    `/html-publications/${id}/revisions?limit=1`,
    undefined,
    "viewer",
  );
  expect(page.json()).toEqual({
    items: [publication.json()],
    nextCursor: null,
  });
  expect(
    (
      await request(
        "GET",
        `/html-publications/${id}/revisions/1`,
        undefined,
        "viewer",
      )
    ).json(),
  ).toEqual(publication.json());
  expect(
    (await request("GET", `/catalog/html/${id}`, undefined, "viewer"))
      .statusCode,
  ).toBe(404);
  expect(
    (await request("GET", `/operations/catalog.html.publish/${key}`)).json(),
  ).toMatchObject({ status: "committed", result: publication.json() });
  await request("PUT", `/catalog/html/${id}`, {
    expectedRevision: 1,
    value: value(),
  });
  expect(
    (await request("GET", `/html-validations/${requestId}/preview`)).statusCode,
  ).toBe(404);
  expect(
    (await request("GET", `/html-validations/${requestId}`)).json().status,
  ).toBe("stale");
});

it("fails closed on malformed or wrong-scope stored publication and validation responses", async () => {
  const requestId = randomUUID();
  await start(requestId);
  await completed(requestId);
  const publication = await request(
    "POST",
    `/catalog/html/${id}/publications`,
    { expectedRevision: 1, programId: null, validationId: requestId },
  );
  expect(publication.statusCode).toBe(200);
  for (const patch of [
    { workspaceId: "another-workspace" },
    { id: "another-source" },
    { revision: 2 },
    { document: {} },
  ]) {
    // Publications are append-only even in the fixture DB. Inject a broken read
    // without disabling the database invariant or modifying a committed version.
    const proxy = new Proxy(pool, {
      get(target, name) {
        if (name === "connect")
          return async () => {
            const client = await target.connect();
            return new Proxy(client, {
              get(connection, property) {
                if (property === "query")
                  return async (sql: string, parameters?: unknown[]) => {
                    const result = await connection.query(sql, parameters);
                    if (
                      sql.startsWith("SELECT") &&
                      sql.includes("v2_authoring.html_catalog_publications")
                    )
                      for (const row of result.rows)
                        if (row.document)
                          row.document = { ...row.document, ...patch };
                    return result;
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
    const reader = createApi({
      pool: proxy,
      authenticate: fixtureAuthentication,
    });
    try {
      for (const path of [
        "/html-publications",
        `/html-publications/${id}/revisions`,
        `/html-publications/${id}/revisions/1`,
        `/catalog/html/${id}/publications`,
      ]) {
        const result = await reader.inject({
          method: "GET",
          url: fixture.base + path,
          headers: { authorization: "Bearer fixture-editor" },
        });
        checkCatalogWire("GET", fixture.base + path, result);
        expect(result.statusCode).toBe(503);
        expect(result.json()).toEqual({
          error: { code: "temporarily_unavailable" },
        });
      }
    } finally {
      await reader.close();
    }
  }
  await pool.query(
    "UPDATE v2_authoring.html_validations SET diagnostics=$3::jsonb WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, requestId, JSON.stringify([{ phase: 7 }])],
  );
  const result = await request("GET", `/html-validations/${requestId}`);
  expect(result.statusCode).toBe(503);
  expect(result.json()).toEqual({ error: { code: "temporarily_unavailable" } });
});

it("pages real published HTML by UTF-8 bytes below MCP limits without losing revisions", async () => {
  // A large but valid saved layout signature: each document remains under the existing 2 MiB validation limit.
  document.layout.sourceSignature = "가".repeat(600000);
  let totalBytes = 0;
  for (let revision = 1; revision <= 20; revision++) {
    document.revision = randomUUID();
    const saved = await request("PUT", `/catalog/html/${id}`, {
      expectedRevision: revision,
      value: value(),
    });
    expect(saved.statusCode).toBe(200);
    const published = await request(
      "POST",
      `/catalog/html/${id}/publications`,
      { expectedRevision: revision + 1, programId: null },
    );
    expect(published.statusCode, published.body.slice(0, 200)).toBe(200);
    totalBytes += Buffer.byteLength(published.body);
    const shared = await request("POST", `/catalog/html/${id}/shares`, {
      id: randomUUID(),
      expectedRevision: revision + 1,
    });
    expect(shared.statusCode).toBe(200);
  }
  expect(totalBytes).toBeGreaterThan(32 * 1024 * 1024);
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const revisions: number[] = [];
  let cursor: number | null = null,
    pages = 0;
  do {
    const suffix: string = cursor === null ? "" : `&before=${cursor}`;
    const response = await fetch(
      `${origin}${fixture.base}/html-publications/${id}/revisions?limit=50${suffix}`,
      { headers: { authorization: "Bearer fixture-editor" } },
    );
    expect(response.status).toBe(200);
    expect(Number(response.headers.get("content-length"))).toBeLessThanOrEqual(
      JSON_PAGE_BYTES,
    );
    const result = (await readJson(response)) as {
      items: Array<{ revision: number; document: typeof document }>;
      nextCursor: number | null;
    };
    expect(result.items.length).toBeGreaterThan(0);
    for (const item of result.items) {
      expect(item.document.layout.sourceSignature).toBe(
        document.layout.sourceSignature,
      );
      revisions.push(item.revision);
    }
    cursor = result.nextCursor;
    pages++;
    expect(pages).toBeLessThan(5);
  } while (cursor !== null);
  expect(pages).toBeGreaterThan(1);
  expect(revisions).toEqual(Array.from({ length: 20 }, (_, i) => 20 - i));
  for (const path of ["publications", "shares"])
    expect(
      (await request("GET", `/catalog/html/${id}/${path}`)).statusCode,
    ).toBe(413);
  const pagesRead: string[] = [];
  const api = {
    workspace: fixture.workspaceId,
    request: async <T>(path: string, init?: RequestInit): Promise<T> => {
      const response = await fetch(`${origin}${fixture.base}${path}`, {
        ...init,
        headers: { authorization: "Bearer fixture-editor" },
      });
      expect(response.status).toBe(200);
      expect(
        Number(response.headers.get("content-length")),
      ).toBeLessThanOrEqual(JSON_PAGE_BYTES);
      pagesRead.push(path);
      return (await readJson(response)) as T;
    },
  };
  const publications = await catalogPublications(
    api,
    id,
    new AbortController().signal,
  );
  expect(publications.map((p) => p.revision)).toEqual(
    Array.from({ length: 20 }, (_, i) => i + 1),
  );
  const shares = await catalogShares(
    api,
    "html",
    id,
    new AbortController().signal,
  );
  expect(shares.map((p) => p.sharedFrom?.revision)).toEqual(
    Array.from({ length: 20 }, (_, i) => i + 2),
  );
  expect(
    pagesRead.filter((p) => p.includes("publications/page")).length,
  ).toBeGreaterThan(1);
  expect(
    pagesRead.filter((p) => p.includes("shares/page")).length,
  ).toBeGreaterThan(1);
}, 120000);

it("keeps an ascending publication boundary when another publication is appended", async () => {
  for (let revision = 1; revision <= 2; revision++) {
    if (revision > 1) {
      document.revision = randomUUID();
      expect(
        (
          await request("PUT", `/catalog/html/${id}`, {
            expectedRevision: revision - 1,
            value: value(),
          })
        ).statusCode,
      ).toBe(200);
    }
    expect(
      (
        await request("POST", `/catalog/html/${id}/publications`, {
          expectedRevision: revision,
          programId: null,
        })
      ).statusCode,
    ).toBe(200);
  }
  const path = `/catalog/html/${id}/publications/page`;
  const first = await request("GET", `${path}?limit=1`);
  expect(first.json()).toMatchObject({
    items: [{ revision: 1 }],
    nextCursor: 1,
    throughRevision: 2,
  });
  document.revision = randomUUID();
  expect(
    (
      await request("PUT", `/catalog/html/${id}`, {
        expectedRevision: 2,
        value: value(),
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request("POST", `/catalog/html/${id}/publications`, {
        expectedRevision: 3,
        programId: null,
      })
    ).statusCode,
  ).toBe(200);
  // Workspace publications remain readable even when the caller cannot read the private source.
  const next = await request(
    "GET",
    `${path}?after=1&through=2`,
    undefined,
    "other-editor",
  );
  expect(next.statusCode).toBe(200);
  expect(next.json()).toMatchObject({
    items: [{ revision: 2 }],
    nextCursor: null,
    throughRevision: 2,
  });
  expect(next.json().items).toHaveLength(1);
  expect((await request("GET", `${path}?after=2&through=2`)).json()).toEqual({
    items: [],
    nextCursor: null,
    throughRevision: 2,
  });
});
