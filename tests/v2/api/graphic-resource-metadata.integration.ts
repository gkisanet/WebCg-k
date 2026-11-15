import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import type { GraphicResourceInfo } from "../../../apps/api/src/graphic-resource-metadata";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let app: ReturnType<typeof createApi>;
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const action = "graphic.resource.metadata";
function request(
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: unknown,
  actor = "editor",
  key = randomUUID(),
  base = fixture.base,
) {
  return app.inject({
    method,
    url: base + path,
    headers: {
      authorization: `Bearer fixture-${actor}`,
      "idempotency-key": key,
    },
    ...(payload ? { payload } : {}),
  });
}
async function graphic(
  scope = "workspace",
  target = fixture,
  id = randomUUID(),
) {
  const draft = {
    ...structuredClone(target.draft),
    id,
    graphicId: randomUUID(),
    scene: {
      ...target.draft.scene,
      assets: [],
      fonts: [],
      assetFamilies: [],
      fields: [],
      elements: [],
    },
    form: [],
    elementMetadata: [],
    exposedProperties: [],
  };
  const response = await request(
    "POST",
    "/drafts",
    { draft, access: { scope } },
    "editor",
    randomUUID(),
    target.base,
  );
  expect(response.statusCode, response.body).toBe(201);
  return draft;
}
const path = (draft: { id: string }) => `/drafts/${draft.id}/resource-info`;
const body = (expectedRevision: number, description: string) => ({
  expectedRevision,
  changes: { description },
});
beforeAll(async () => {
  await migrate(pool);
  app = createApi({ pool, authenticate: fixtureAuthentication });
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  await app?.close();
  await pool.end();
});

it("stores up to 1200 description characters separately without modifying the source document or its revision", async () => {
  const draft = await graphic();
  const blank = await request("GET", path(draft));
  expect(blank.statusCode, blank.body).toBe(200);
  expect(blank.json()).toEqual({
    revision: 0,
    description: "",
    updatedAt: null,
  });
  const before = (await request("GET", `/drafts/${draft.id}`)).json();
  const description = `  방송 전 참고\n${"가".repeat(1188)}  `;
  expect(description.length).toBe(1200);
  const saved = await request("PUT", path(draft), body(0, description));
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json()).toEqual({
    revision: 1,
    description,
    updatedAt: expect.any(String),
  });
  expect((await request("GET", path(draft))).json()).toEqual(saved.json());
  expect((await request("GET", `/drafts/${draft.id}`)).json()).toEqual(before);
  for (const invalid of [
    body(1, "x".repeat(1201)),
    body(-1, "invalid"),
    body(0.5, "invalid"),
    { expectedRevision: 1, changes: {} },
    { expectedRevision: 1, changes: { description: "ok", scope: "workspace" } },
  ])
    expect((await request("PUT", path(draft), invalid)).statusCode).toBe(400);
});

it("serializes concurrent initial and later CAS changes and preserves no-op revision/timestamp", async () => {
  const draft = await graphic();
  for (const expectedRevision of [0, 1]) {
    const results = await Promise.all([
      request(
        "PUT",
        path(draft),
        body(expectedRevision, `first ${expectedRevision}`),
      ),
      request(
        "PUT",
        path(draft),
        body(expectedRevision, `second ${expectedRevision}`),
      ),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.statusCode === 409)?.json()).toEqual({
      error: {
        code: "revision_conflict",
        currentRevision: expectedRevision + 1,
      },
    });
  }
  const current = (
    await request("GET", path(draft))
  ).json<GraphicResourceInfo>();
  expect(current.revision).toBe(2);
  const unchanged = await request(
    "PUT",
    path(draft),
    body(2, current.description),
  );
  expect(unchanged.statusCode, unchanged.body).toBe(200);
  expect(unchanged.json()).toEqual(current);
});

it("deduplicates a lost-response retry, recovers the fixed receipt and rejects changed idempotency input", async () => {
  const draft = await graphic(),
    key = randomUUID(),
    input = body(0, "응답 유실 후 복구");
  const results = await Promise.all([
    request("PUT", path(draft), input, "editor", key),
    request("PUT", path(draft), input, "editor", key),
  ]);
  expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
  expect(results[0]?.json()).toEqual(results[1]?.json());
  const receipt = await request("GET", `/operations/${action}/${key}`);
  expect(receipt.json()).toEqual({
    status: "committed",
    action,
    key,
    result: results[0]?.json(),
  });
  expect(
    (await request("PUT", path(draft), body(0, "바뀐 본문"), "editor", key))
      .statusCode,
  ).toBe(409);
  const second = await request("PUT", path(draft), body(1, "그 이후 수정"));
  expect(second.statusCode, second.body).toBe(200);
  expect(
    (await request("PUT", path(draft), input, "editor", key)).json(),
  ).toEqual(results[0]?.json());
  expect((await request("GET", path(draft))).json()).toEqual(second.json());
  const counts = await pool.query(
    `SELECT (SELECT count(*) FROM v2_authoring.operations WHERE workspace_id=$1 AND action=$2)::int AS operations,
            (SELECT count(*) FROM v2_authoring.audit WHERE workspace_id=$1 AND action=$2)::int AS audit`,
    [fixture.workspaceId, action],
  );
  expect(counts.rows[0]).toEqual({ operations: 2, audit: 2 });
});

it("keeps private source notes protected after publishing and leaves immutable output and copied notes unchanged", async () => {
  const draft = await graphic("private");
  const saved = await request("PUT", path(draft), body(0, "비공개 제작 참고"));
  expect(saved.statusCode, saved.body).toBe(200);
  const prepared = await request(
    "POST",
    `/drafts/${draft.id}/publish/prepare`,
    { expectedRevision: 1 },
  );
  expect(prepared.statusCode, prepared.body).toBe(200);
  const published = await request("POST", `/drafts/${draft.id}/publish`, {
    expectedRevision: 1,
    disclosure: { candidateDigest: prepared.json().candidateDigest },
  });
  expect(published.statusCode, published.body).toBe(201);
  const publication = published.json().publication;
  expect(JSON.stringify(publication)).not.toContain("비공개 제작 참고");
  const publishedPath = `/publications/${draft.graphicId}/revisions/1`;
  const before = await request("GET", publishedPath, undefined, "other-editor");
  expect(before.statusCode, before.body).toBe(200);
  for (const actor of ["viewer", "other-editor"]) {
    expect(
      (await request("GET", path(draft), undefined, actor)).statusCode,
    ).toBe(404);
    expect(
      (await request("PUT", path(draft), body(1, "무단 수정"), actor))
        .statusCode,
    ).toBe(actor === "viewer" ? 403 : 404);
  }
  const changed = await request(
    "PUT",
    path(draft),
    body(1, "개인 설명 후속 수정"),
  );
  expect(changed.statusCode, changed.body).toBe(200);
  expect(
    (await request("GET", publishedPath, undefined, "other-editor")).json(),
  ).toEqual(before.json());
  expect((await request("GET", `/drafts/${draft.id}`)).json().draft).toEqual(
    published.json().draft,
  );
  const copy = await request(
    "POST",
    `${publishedPath}/copies`,
    {
      title: "팀 출력 사본",
      scope: "workspace",
      programId: null,
    },
    "other-editor",
  );
  expect(copy.statusCode, copy.body).toBe(201);
  expect(
    (
      await request("GET", path(copy.json().draft), undefined, "other-editor")
    ).json(),
  ).toEqual({ revision: 0, description: "", updatedAt: null });
});

it("rechecks revoked edit/read authority and archived source access before writes, replays and receipt recovery", async () => {
  const draft = await graphic(),
    key = randomUUID(),
    input = body(0, "한 번 저장");
  expect(
    (await request("PUT", path(draft), input, "editor", key)).statusCode,
  ).toBe(200);
  expect(
    (await request("PUT", path(draft), body(1, "viewer"), "viewer")).statusCode,
  ).toBe(403);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'draft.edit') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect((await request("GET", path(draft))).statusCode).toBe(200);
  expect(
    (await request("PUT", path(draft), input, "editor", key)).statusCode,
  ).toBe(403);
  expect(
    (await request("GET", `/operations/${action}/${key}`)).statusCode,
  ).toBe(403);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read','draft.edit'] WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  const archived = await request("POST", `/drafts/${draft.id}/archive`, {
    expectedRevision: 1,
  });
  expect(archived.statusCode, archived.body).toBe(200);
  expect((await request("GET", path(draft))).statusCode).toBe(404);
  expect(
    (await request("PUT", path(draft), input, "editor", key)).statusCode,
  ).toBe(404);
  expect(
    (await request("GET", `/operations/${action}/${key}`)).statusCode,
  ).toBe(404);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities='{}' WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect((await request("GET", path(draft))).statusCode).toBe(403);
});

it("recovers the exact committed receipt across API restart and isolates equal draft IDs between workspaces", async () => {
  const draft = await graphic(),
    key = randomUUID(),
    input = body(0, "재시작 후 복구");
  const saved = await request("PUT", path(draft), input, "editor", key);
  expect(saved.statusCode, saved.body).toBe(200);
  await app.close();
  app = createApi({ pool, authenticate: fixtureAuthentication });
  expect(
    (await request("GET", `/operations/${action}/${key}`)).json(),
  ).toMatchObject({ status: "committed", result: saved.json() });
  expect(
    (await request("PUT", path(draft), input, "editor", key)).json(),
  ).toEqual(saved.json());
  expect(
    (
      await request(
        "GET",
        `/operations/${action}/${key}`,
        undefined,
        "other-editor",
      )
    ).json(),
  ).toEqual({ status: "unknown" });
  const otherWorkspace = await seedWorkspace(pool);
  const other = await graphic("workspace", otherWorkspace, draft.id);
  expect(
    (
      await request(
        "GET",
        path(other),
        undefined,
        "editor",
        randomUUID(),
        otherWorkspace.base,
      )
    ).json(),
  ).toEqual({ revision: 0, description: "", updatedAt: null });
  const changed = await request(
    "PUT",
    path(other),
    body(0, "다른 공간 설명"),
    "editor",
    randomUUID(),
    otherWorkspace.base,
  );
  expect(changed.statusCode, changed.body).toBe(200);
  expect((await request("GET", path(draft))).json()).toEqual(saved.json());
});
