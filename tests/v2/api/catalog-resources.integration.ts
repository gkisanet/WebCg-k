import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  checkCatalogWire,
  writeCatalogWireCoverage,
} from "../fixtures/catalog-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({
  htmlValidator: fixtureHtmlValidator,
  pool,
  authenticate: fixtureAuthentication,
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const grid = {
  kind: "grid",
  title: "가이드",
  description: "방송 기준",
  width: 1920,
  height: 1080,
  columns: 12,
  rows: 8,
  safePercent: 5,
};
const headers = (actor: string, key: string) => ({
  authorization: `Bearer fixture-${actor}`,
  "idempotency-key": key,
});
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
    payload,
    headers: headers(actor, key),
  });
  checkCatalogWire(method, fixture.base + path, response);
  return response;
};
beforeAll(async () => {
  await migrate(pool);
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  writeCatalogWireCoverage("catalog");
  await app.close();
  await pool.end();
});

it("hides private grid/HTML records from other members and checks access on every recovery path", async () => {
  for (const value of [
    grid,
    {
      kind: "html",
      title: "비공개 HTML",
      description: "개인 작업",
      width: 1920,
      height: 1080,
      html: "<p>초안</p>",
    },
  ]) {
    const id = randomUUID(),
      key = randomUUID();
    const created = await request(
      "POST",
      `/catalog/${value.kind}`,
      { id, value, scope: "private" },
      "editor",
      key,
    );
    expect(created.statusCode).toBe(201);
    expect(
      (
        await request(
          "GET",
          `/catalog/${value.kind}/${id}`,
          undefined,
          "other-editor",
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await request(
          "GET",
          `/catalog/${value.kind}`,
          undefined,
          "other-editor",
        )
      ).json().items,
    ).toEqual([]);
    expect(
      (
        await request(
          "PUT",
          `/catalog/${value.kind}/${id}`,
          { value, expectedRevision: 1 },
          "other-editor",
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await request(
          "GET",
          `/operations/catalog.create/${key}`,
          undefined,
          "other-editor",
        )
      ).json().status,
    ).toBe("unknown");
    expect(
      (await request("GET", `/operations/catalog.create/${key}`)).json().result,
    ).toEqual(created.json());
  }
  await pool.query(
    `UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'`,
    [fixture.workspaceId],
  );
  expect(
    (
      await request("POST", "/catalog/grid", {
        id: randomUUID(),
        value: grid,
        scope: "workspace",
      })
    ).statusCode,
  ).toBe(403);
});

it("creates once across retries, rejects stale saves and never changes resource scope/kind", async () => {
  const id = randomUUID(),
    key = randomUUID(),
    body = { id, value: grid, scope: "workspace" };
  const results = await Promise.all([
    request("POST", "/catalog/grid", body, "editor", key),
    request("POST", "/catalog/grid", body, "editor", key),
  ]);
  expect(results.map((result) => result.statusCode)).toEqual([201, 201]);
  expect(results[0]?.json()).toEqual(results[1]?.json());
  expect(
    (
      await request(
        "POST",
        "/catalog/grid",
        { ...body, scope: "private" },
        "editor",
        key,
      )
    ).statusCode,
  ).toBe(409);
  const path = `/catalog/grid/${id}`;
  const saved = await request("PUT", path, {
    expectedRevision: 1,
    value: { ...grid, rows: 6 },
  });
  expect(saved.json()).toMatchObject({ revision: 2, value: { rows: 6 } });
  expect(
    (await request("PUT", path, { expectedRevision: 1, value: grid }))
      .statusCode,
  ).toBe(409);
  expect(
    (
      await request("PUT", path, {
        expectedRevision: 2,
        value: grid,
        scope: "private",
      })
    ).statusCode,
  ).toBe(400);
  expect((await request("GET", `/catalog/html/${id}`)).statusCode).toBe(404);
  expect((await request("GET", path, undefined, "viewer")).statusCode).toBe(
    200,
  );
  expect(
    (await request("PUT", path, { expectedRevision: 2, value: grid }, "viewer"))
      .statusCode,
  ).toBe(403);
  await expect(
    pool.query(
      `UPDATE v2_authoring.catalog_resources SET access_scope='private' WHERE workspace_id=$1 AND id=$2`,
      [fixture.workspaceId, id],
    ),
  ).rejects.toThrow();
});

it("returns summaries without HTML source, validates limits, and isolates other workspaces", async () => {
  const id = randomUUID();
  const html = {
    kind: "html",
    title: "HTML",
    description: "메모",
    width: 1920,
    height: 1080,
    html: "<script>window.untrusted = true</script><p>보관 원본</p>",
  };
  expect(
    (
      await request("POST", "/catalog/html", {
        id,
        scope: "workspace",
        value: html,
      })
    ).statusCode,
  ).toBe(201);
  const list = (await request("GET", "/catalog/html")).json();
  expect(list.items[0]).toMatchObject({ id, title: "HTML", kind: "html" });
  expect(list.items[0]).not.toHaveProperty("value");
  expect(list.items[0]).not.toHaveProperty("html");
  expect((await request("GET", `/catalog/html/${id}`)).json().value.html).toBe(
    html.html,
  );
  for (const value of [
    { ...grid, width: 0 },
    { ...grid, columns: 65 },
    { ...grid, safePercent: 50 },
  ])
    expect(
      (
        await request("POST", "/catalog/grid", {
          id: randomUUID(),
          scope: "workspace",
          value,
        })
      ).statusCode,
    ).toBe(400);
  const other = await seedWorkspace(pool);
  expect(
    (
      await app.inject({
        method: "GET",
        url: `${other.base}/catalog/html/${id}`,
        headers: headers("editor", randomUUID()),
      })
    ).statusCode,
  ).toBe(404);
});

it("shares one exact grid revision and keeps the original receipt after later source edits", async () => {
  const id = randomUUID(),
    key = randomUUID();
  const created = await request(
    "POST",
    "/catalog/grid",
    { id, scope: "private", value: grid },
    "editor",
    key,
  );
  expect(created.statusCode).toBe(201);
  const review = await request(
    "GET",
    `/catalog/grid/${id}/assets-review?expectedRevision=1&purpose=share`,
  );
  expect(review.statusCode).toBe(200);
  expect(review.json().assets).toEqual([]);
  const shareKey = randomUUID();
  const shared = await request(
    "POST",
    `/catalog/grid/${id}/shares`,
    { id: randomUUID(), expectedRevision: 1 },
    "editor",
    shareKey,
  );
  expect(shared.statusCode).toBe(200);
  expect(
    (await request("GET", `/catalog/grid/${id}/shares`)).json().items,
  ).toEqual([shared.json()]);
  expect(
    (
      await request(
        "GET",
        `/catalog/grid/${id}/shares`,
        undefined,
        "other-editor",
      )
    ).statusCode,
  ).toBe(404);
  const saveKey = randomUUID();
  const saved = await request(
    "PUT",
    `/catalog/grid/${id}`,
    { expectedRevision: 1, value: { ...grid, title: "새 이름" } },
    "editor",
    saveKey,
  );
  expect(saved.statusCode).toBe(200);
  expect(
    (await request("GET", `/operations/catalog.save/${saveKey}`)).json(),
  ).toMatchObject({
    status: "committed",
    action: "catalog.save",
    result: saved.json(),
  });
  const receipt = await request("GET", `/operations/catalog.create/${key}`);
  expect(receipt.json()).toMatchObject({
    status: "committed",
    result: created.json(),
  });
  expect(
    (await request("GET", `/operations/catalog.share/${shareKey}`)).json(),
  ).toMatchObject({ status: "committed", result: shared.json() });
  expect(
    (await request("GET", `/operations/catalog.create/${randomUUID()}`)).json(),
  ).toEqual({ status: "unknown" });
});

it("reports corrupt persisted catalog records and receipts as redacted server failures", async () => {
  const id = randomUUID(),
    key = randomUUID();
  expect(
    (
      await request(
        "POST",
        "/catalog/grid",
        { id, scope: "private", value: grid },
        "editor",
        key,
      )
    ).statusCode,
  ).toBe(201);
  await pool.query(
    "UPDATE v2_authoring.catalog_resources SET document=jsonb_set(document,'{width}','\"corrupt\"'::jsonb) WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, id],
  );
  for (const url of [
    `/catalog/grid/${id}`,
    `/catalog/grid`,
    `/operations/catalog.create/${key}`,
  ]) {
    const response = await request("GET", url);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: { code: "temporarily_unavailable" },
    });
  }
  await pool.query(
    "UPDATE v2_authoring.catalog_resources SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, id, JSON.stringify(grid)],
  );
  await pool.query(
    "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
    [fixture.workspaceId, key, JSON.stringify({ secret: "not-public" })],
  );
  const response = await request("GET", `/operations/catalog.create/${key}`);
  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
});

it("rejects a share receipt missing its original source and a replay pointing at a different record", async () => {
  const id = randomUUID(),
    key = randomUUID();
  const payload = { id, scope: "private", value: grid };
  const created = await request(
    "POST",
    "/catalog/grid",
    payload,
    "editor",
    key,
  );
  expect(created.statusCode).toBe(201);
  const shareKey = randomUUID();
  const shared = await request(
    "POST",
    `/catalog/grid/${id}/shares`,
    { id: randomUUID(), expectedRevision: 1 },
    "editor",
    shareKey,
  );
  expect(shared.statusCode).toBe(200);
  const { sharedFrom: _source, ...missingSource } = shared.json();
  await pool.query(
    "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
    [fixture.workspaceId, shareKey, JSON.stringify(missingSource)],
  );
  expect(
    (await request("GET", `/operations/catalog.share/${shareKey}`)).statusCode,
  ).toBe(503);
  await pool.query(
    "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
    [fixture.workspaceId, key, JSON.stringify(shared.json())],
  );
  const replay = await request("POST", "/catalog/grid", payload, "editor", key);
  expect(replay.statusCode).toBe(503);
  expect(replay.json()).toEqual({ error: { code: "temporarily_unavailable" } });
});

it("pages more than 100 immutable shares with a fixed upper bound and rechecks source access", async () => {
  const id = randomUUID();
  expect(
    (
      await request("POST", "/catalog/grid", {
        id,
        scope: "private",
        value: grid,
      })
    ).statusCode,
  ).toBe(201);
  const path = `/catalog/grid/${id}/shares`;
  expect((await request("GET", `${path}/page`)).json()).toEqual({
    items: [],
    nextCursor: null,
    throughRevision: 0,
  });
  for (let revision = 1; revision <= 102; revision++) {
    if (revision > 1)
      expect(
        (
          await request("PUT", `/catalog/grid/${id}`, {
            expectedRevision: revision - 1,
            value: { ...grid, title: `판 ${revision}` },
          })
        ).statusCode,
      ).toBe(200);
    expect(
      (
        await request("POST", path, {
          id: randomUUID(),
          expectedRevision: revision,
        })
      ).statusCode,
    ).toBe(200);
  }
  expect((await request("GET", path)).statusCode).toBe(413);
  const first = await request("GET", `${path}/page?limit=100`);
  expect(first.statusCode).toBe(200);
  expect(
    first
      .json()
      .items.map(
        (item: { sharedFrom: { revision: number } }) =>
          item.sharedFrom.revision,
      ),
  ).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
  expect(first.json()).toMatchObject({ nextCursor: 100, throughRevision: 102 });
  expect(
    (
      await request("PUT", `/catalog/grid/${id}`, {
        expectedRevision: 102,
        value: grid,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await request("POST", path, { id: randomUUID(), expectedRevision: 103 }))
      .statusCode,
  ).toBe(200);
  const next = `${path}/page?after=100&through=102&limit=100`;
  expect((await request("GET", next)).json()).toMatchObject({
    items: [
      { sharedFrom: { revision: 101 } },
      { sharedFrom: { revision: 102 } },
    ],
    nextCursor: null,
    throughRevision: 102,
  });
  expect(
    (await request("GET", `${path}/page?after=102&through=102`)).json(),
  ).toEqual({ items: [], nextCursor: null, throughRevision: 102 });
  expect(
    (await request("GET", next, undefined, "other-editor")).statusCode,
  ).toBe(404);
  expect(
    (await request("GET", `/catalog/html/${id}/shares/page`)).statusCode,
  ).toBe(404);
  for (const query of [
    "after=103&through=102",
    "through=104",
    "after=-1",
    "limit=101",
    "before=1",
  ])
    expect((await request("GET", `${path}/page?${query}`)).statusCode).toBe(
      400,
    );
  await pool.query(
    "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect((await request("GET", next)).statusCode).toBe(403);
}, 60000);

it("keeps empty publication history workspace-readable and rejects non-HTML publication pages", async () => {
  const id = randomUUID();
  expect(
    (await request("GET", `/catalog/html/${id}/publications/page`)).json(),
  ).toEqual({ items: [], nextCursor: null, throughRevision: 0 });
  expect(
    (await request("GET", `/catalog/grid/${id}/publications/page`)).statusCode,
  ).toBe(404);
});
