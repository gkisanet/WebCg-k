import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { authoringRect, emptyAuthoringDraft } from "../fixtures/authoring";
import {
  checkAuthoringWire,
  writeAuthoringWireCoverage,
} from "../fixtures/authoring-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let app: ReturnType<typeof createApi>;
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let root: string;
beforeAll(async () => {
  await migrate(pool);
  root = await mkdtemp(join(tmpdir(), "webcg-native-contract-"));
  app = createApi({
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: new LocalAssetFiles(root),
  });
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'graphic.share') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
});
afterAll(async () => {
  writeAuthoringWireCoverage("native");
  await app.close();
  await pool.end();
  await rm(root, { recursive: true, force: true });
});
async function request(
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
  key = randomUUID(),
  actor = "editor",
) {
  const url = fixture.base + path;
  const response = await app.inject({
    method,
    url,
    payload,
    headers: {
      authorization: `Bearer fixture-${actor}`,
      "idempotency-key": key,
    },
  });
  checkAuthoringWire(method, url, response);
  return response;
}
function draft() {
  const value = emptyAuthoringDraft(fixture.workspaceId, "API 계약 검증");
  value.scene.elements.push(authoringRect());
  return value;
}
it("validates all 22 actual HTTP operations and recovers historical results after current revisions move", async () => {
  const source = draft(),
    createKey = randomUUID();
  const path = `/drafts/${source.id}`;
  const created = await request(
    "POST",
    "/drafts",
    { draft: source, access: { scope: "private" } },
    createKey,
  );
  expect(created.statusCode, created.body).toBe(201);
  expect((await request("GET", `${path}/resource-info`)).json().revision).toBe(
    0,
  );
  const metadataKey = randomUUID();
  expect(
    (
      await request(
        "PUT",
        `${path}/resource-info`,
        { expectedRevision: 0, changes: { description: "설명" } },
        metadataKey,
      )
    ).json().revision,
  ).toBe(1);
  expect(
    (
      await request(
        "GET",
        `/operations/graphic.resource.metadata/${metadataKey}`,
      )
    ).json().result.revision,
  ).toBe(1);
  const saveKey = randomUUID();
  const saved = await request(
    "PUT",
    path,
    {
      draft: {
        ...source,
        metadata: { ...source.metadata, title: "수정 제목" },
      },
      expectedRevision: 1,
    },
    saveKey,
  );
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json().draft.revision).toBe(2);
  for (const url of [
    "/drafts?limit=1&scope=private",
    path,
    `${path}/design-usage`,
    `${path}/history?limit=1`,
  ]) {
    const result = await request("GET", url);
    expect(result.statusCode, result.body).toBe(200);
  }
  const history = (await request("GET", `${path}/history?limit=1`)).json();
  expect(history.nextCursor).toMatch(/^[1-9][0-9]*$/);
  expect(
    (await request("GET", `${path}/history?after=${history.nextCursor}`)).json()
      .items,
  ).toHaveLength(1);
  for (const suffix of ["inspect", "assets/inspect"]) {
    const result = await request("POST", `${path}/${suffix}`, { revision: 2 });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json().diagnostics).toEqual([]);
  }
  const preparation = await request("POST", `${path}/publish/prepare`, {
    expectedRevision: 2,
  });
  expect(preparation.statusCode, preparation.body).toBe(200);
  const publishKey = randomUUID();
  const body = {
    expectedRevision: 2,
    disclosure: { candidateDigest: preparation.json().candidateDigest },
  };
  const published = await request("POST", `${path}/publish`, body, publishKey);
  expect(published.statusCode, published.body).toBe(201);
  expect(published.json().draft.revision).toBe(3);
  expect(
    (await request("POST", `${path}/publish`, body, publishKey)).json(),
  ).toEqual(published.json());
  for (const [action, key, revision] of [
    ["draft.create", createKey, 1],
    ["draft.save", saveKey, 2],
    ["publication.create", publishKey, 3],
  ] as const) {
    const receipt = await request("GET", `/operations/${action}/${key}`);
    expect(receipt.statusCode, receipt.body).toBe(200);
    expect(receipt.json().result.draft.revision).toBe(revision);
  }
  const pub = `/publications/${source.graphicId}`,
    exact = `${pub}/revisions/1`;
  for (const url of [
    "/publications?limit=1&q=수정",
    pub,
    `${pub}/revisions`,
    `${pub}/revisions?after=2`,
    exact,
    `${pub}/usage`,
  ]) {
    const result = await request("GET", url);
    expect(result.statusCode, result.body).toBe(200);
  }
  const settings = {
    expectedShareRevision: 0,
    active: true,
    allowFork: true,
    allowReshare: false,
  };
  const unconfigured = await request("GET", `${exact}/share`);
  expect(unconfigured.statusCode, unconfigured.body).toBe(200);
  expect(unconfigured.json().revision).toBe(0);
  const review = await request("POST", `${exact}/share/prepare`, settings);
  expect(review.statusCode, review.body).toBe(200);
  const shareKey = randomUUID();
  const share = await request(
    "PUT",
    `${exact}/share`,
    {
      ...settings,
      candidateDigest: review.json().candidateDigest,
    },
    shareKey,
  );
  expect(share.statusCode, share.body).toBe(200);
  expect(
    (
      await request("GET", `/operations/graphic.share.update/${shareKey}`)
    ).json().result.revision,
  ).toBe(1);
  const copyKey = randomUUID();
  const copy = await request(
    "POST",
    `${exact}/copies`,
    {
      title: "복사",
      scope: "private",
      programId: null,
    },
    copyKey,
  );
  expect(copy.statusCode, copy.body).toBe(201);
  expect(copy.json().draft.id).not.toBe(source.id);
  expect(
    (await request("GET", `/operations/publication.copy/${copyKey}`)).json()
      .result.draft.id,
  ).toBe(copy.json().draft.id);
  const archiveKey = randomUUID();
  expect(
    (
      await request(
        "POST",
        `${path}/archive`,
        { expectedRevision: 3 },
        archiveKey,
      )
    ).statusCode,
  ).toBe(200);
  const archived = await request(
    "GET",
    `/operations/draft.archive/${archiveKey}`,
  );
  expect(archived.statusCode, archived.body).toBe(200);
  expect(archived.json().result.archived).toBe(true);
  expect((await request("GET", path)).statusCode).toBe(404);
  expect((await request("GET", exact)).statusCode).toBe(200);
});
it("rejects corrupted stored drafts and actor receipts with redacted 503, while exact replay preserves request identity", async () => {
  const source = draft(),
    key = randomUUID(),
    body = { draft: source };
  expect((await request("POST", "/drafts", body, key)).statusCode).toBe(201);
  await pool.query(
    "UPDATE v2_authoring.drafts SET document=jsonb_set(document,'{metadata,title}','null') WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, source.id],
  );
  const corrupted = await request("GET", `/drafts/${source.id}`);
  expect(corrupted.statusCode).toBe(503);
  expect(corrupted.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
  await pool.query(
    "UPDATE v2_authoring.drafts SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, source.id, JSON.stringify(source)],
  );
  const other = draft();
  expect((await request("POST", "/drafts", { draft: other })).statusCode).toBe(
    201,
  );
  await pool.query(
    "UPDATE v2_authoring.operations SET result=jsonb_set(result,'{draft}',$3::jsonb) WHERE workspace_id=$1 AND key=$2",
    [fixture.workspaceId, key, JSON.stringify(other)],
  );
  expect((await request("POST", "/drafts", body, key)).statusCode).toBe(503);
  await pool.query(
    "UPDATE v2_authoring.operations SET result='{}'::jsonb WHERE workspace_id=$1 AND key=$2",
    [fixture.workspaceId, key],
  );
  expect(
    (await request("GET", `/operations/draft.create/${key}`)).statusCode,
  ).toBe(503);
});
it("rejects wrong publication identity on read and a publication receipt detached from its draft", async () => {
  const source = draft(),
    key = randomUUID();
  expect((await request("POST", "/drafts", { draft: source })).statusCode).toBe(
    201,
  );
  expect(
    (
      await request(
        "POST",
        `/drafts/${source.id}/publish`,
        { expectedRevision: 1 },
        key,
      )
    ).statusCode,
  ).toBe(201);
  // Never mutate an append-only publication or disable its database trigger.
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
                    sql.startsWith(
                      "SELECT document, revision::text FROM v2_authoring.publications",
                    )
                  )
                    for (const row of result.rows)
                      row.document = {
                        ...row.document,
                        workspaceId: "wrong-workspace",
                      };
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
    const response = await reader.inject({
      method: "GET",
      url: `${fixture.base}/publications/${source.graphicId}/revisions/1`,
      headers: { authorization: "Bearer fixture-editor" },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: { code: "temporarily_unavailable" },
    });
  } finally {
    await reader.close();
  }
  await pool.query(
    "UPDATE v2_authoring.operations SET result=jsonb_set(result,'{publication,sourceDraft,id}','\"other-draft\"') WHERE workspace_id=$1 AND key=$2",
    [fixture.workspaceId, key],
  );
  expect(
    (await request("GET", `/operations/publication.create/${key}`)).statusCode,
  ).toBe(503);
  expect(
    (
      await request(
        "POST",
        `/drafts/${source.id}/publish`,
        { expectedRevision: 1 },
        key,
      )
    ).statusCode,
  ).toBe(503);
});
