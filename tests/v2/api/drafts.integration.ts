import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { GraphicDraft } from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({ pool, authenticate: fixtureAuthentication });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const headers = (key = randomUUID(), token = "fixture-editor") => ({
  authorization: `Bearer ${token}`,
  "idempotency-key": key,
});

function create(
  draft = fixture.draft,
  key = randomUUID(),
  token = "fixture-editor",
) {
  return app.inject({
    method: "POST",
    url: `${fixture.base}/drafts`,
    headers: headers(key, token),
    payload: { draft },
  });
}
function save(
  draft = fixture.draft,
  key = randomUUID(),
  token = "fixture-editor",
) {
  return app.inject({
    method: "PUT",
    url: `${fixture.base}/drafts/${draft.id}`,
    headers: headers(key, token),
    payload: { draft, expectedRevision: draft.revision },
  });
}
function read(token = "fixture-editor") {
  return app.inject({
    method: "GET",
    url: `${fixture.base}/drafts/${fixture.draft.id}`,
    headers: headers(undefined, token),
  });
}
function operation(action: string, key: string, token = "fixture-editor") {
  return app.inject({
    method: "GET",
    url: `${fixture.base}/operations/${action}/${key}`,
    headers: headers(undefined, token),
  });
}
async function counts() {
  const result = await pool.query<{
    drafts: string;
    operations: string;
    audit: string;
  }>(
    `SELECT (SELECT count(*) FROM v2_authoring.drafts WHERE workspace_id = $1)::text AS drafts,
     (SELECT count(*) FROM v2_authoring.operations WHERE workspace_id = $1)::text AS operations,
     (SELECT count(*) FROM v2_authoring.audit WHERE workspace_id = $1)::text AS audit`,
    [fixture.workspaceId],
  );
  return result.rows[0];
}
function worker(request: unknown): Promise<{
  status: number;
  body: { draft: GraphicDraft; archived: boolean };
}> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(
          new URL(
            "../../../apps/api/node_modules/tsx/dist/cli.mjs",
            import.meta.url,
          ),
        ),
        fileURLToPath(new URL("./process-worker.ts", import.meta.url)),
      ],
      {
        env: { ...process.env, NODE_ENV: "test" },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Worker timed out"));
    }, 12000);
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`Worker failed: ${stderr}`));
      else {
        try {
          resolve(JSON.parse(stdout));
        } catch (error) {
          reject(error);
        }
      }
    });
    child.stdin.end(JSON.stringify(request));
  });
}

beforeAll(async () => {
  await migrate(pool);
  await migrate(pool); // Replay is safe and checks the applied migration checksum.
  await app.ready();
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("durable draft API / isolated PostgreSQL", () => {
  it("creates and reopens the complete draft in a separate session", async () => {
    expect((await create()).statusCode).toBe(201);
    const response = await read("fixture-viewer");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      draft: fixture.draft,
      archived: false,
      access: { scope: "workspace", ownerActorId: "editor" },
    });
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(await counts()).toEqual({
      drafts: "1",
      operations: "1",
      audit: "1",
    });
  });

  it("persists across exit of the writer process and startup of a new API process", async () => {
    const created = await worker({
      method: "POST",
      url: `${fixture.base}/drafts`,
      payload: { draft: fixture.draft },
      key: randomUUID(),
      token: "fixture-editor",
    });
    expect(created.status).toBe(201);
    const reopened = await worker({
      method: "GET",
      url: `${fixture.base}/drafts/${fixture.draft.id}`,
      token: "fixture-viewer",
    });
    expect(reopened.status).toBe(200);
    expect(reopened.body).toEqual(created.body);
  });

  it("also works over a real HTTP listener", async () => {
    const server = createApi({ pool, authenticate: fixtureAuthentication });
    try {
      const origin = await server.listen({ host: "127.0.0.1", port: 0 });
      const created = await fetch(`${origin}${fixture.base}/drafts`, {
        method: "POST",
        headers: { ...headers(), "content-type": "application/json" },
        body: JSON.stringify({ draft: fixture.draft }),
      });
      expect(created.status).toBe(201);
      const reopened = await fetch(
        `${origin}${fixture.base}/drafts/${fixture.draft.id}`,
        { headers: headers(undefined, "fixture-viewer") },
      );
      expect(await reopened.json()).toEqual({
        draft: fixture.draft,
        archived: false,
        access: { scope: "workspace", ownerActorId: "editor" },
      });
    } finally {
      await server.close();
    }
  });

  it("stores a safe but incomplete draft and diagnoses the saved revision separately", async () => {
    fixture.draft.form = [];
    expect((await create()).statusCode).toBe(201);
    const inspection = await app.inject({
      method: "POST",
      url: `${fixture.base}/drafts/${fixture.draft.id}/inspect`,
      headers: headers(),
      payload: { revision: 1 },
    });
    expect(inspection.statusCode).toBe(200);
    expect(inspection.json()).toMatchObject({
      kind: "structural-only",
      revision: 1,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: "form_invalid" }),
      ]),
    });
    expect((await read()).json().draft.form).toEqual([]);
  });

  it("uses a conditional revision and refuses stale structural inspections", async () => {
    await create();
    fixture.draft.metadata.title = "수정한 출연자 소개";
    const updated = await save();
    expect(updated.statusCode).toBe(200);
    expect(updated.json().draft.revision).toBe(2);
    expect((await save()).json()).toEqual({
      error: { code: "revision_conflict", currentRevision: 2 },
    });
    const inspection = await app.inject({
      method: "POST",
      url: `${fixture.base}/drafts/${fixture.draft.id}/inspect`,
      headers: headers(),
      payload: { revision: 1 },
    });
    expect(inspection.statusCode).toBe(409);
    expect((await read()).json().draft.metadata.title).toBe(
      "수정한 출연자 소개",
    );
    expect(await counts()).toEqual({
      drafts: "1",
      operations: "2",
      audit: "2",
    });
  });

  it("lets exactly one of two concurrent editors save and never overwrites the winner", async () => {
    await create();
    const first = structuredClone(fixture.draft);
    const second = structuredClone(fixture.draft);
    first.metadata.title = "A 편집";
    second.metadata.title = "B 편집";
    const responses = await Promise.all([
      save(first),
      save(second, randomUUID(), "fixture-other-editor"),
    ]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([
      200, 409,
    ]);
    const winner = responses
      .find((response) => response.statusCode === 200)
      ?.json();
    expect((await read()).json()).toEqual(winner);
    expect(await counts()).toEqual({
      drafts: "1",
      operations: "2",
      audit: "2",
    });
  });

  it("serializes concurrent identical create retries into one record and one history entry", async () => {
    const key = randomUUID();
    const results = await Promise.all([
      create(fixture.draft, key),
      create(fixture.draft, key),
    ]);
    expect(results.map((result) => result.statusCode)).toEqual([201, 201]);
    expect(results[0]?.json()).toEqual(results[1]?.json());
    expect(await counts()).toEqual({
      drafts: "1",
      operations: "1",
      audit: "1",
    });
  });

  it("recovers a discarded save response by operation lookup and exact replay even after a newer save", async () => {
    await create();
    const key = randomUUID();
    fixture.draft.metadata.title = "응답을 잃은 저장";
    await save(fixture.draft, key); // Deliberately discard the response, as after a client disconnect.
    const status = await operation("draft.save", key);
    expect(status.json()).toMatchObject({
      status: "committed",
      result: { draft: { revision: 2 } },
    });
    const newer = structuredClone(status.json().result.draft) as GraphicDraft;
    newer.metadata.title = "그 뒤의 편집";
    expect((await save(newer)).json().draft.revision).toBe(3);
    const replay = await save(fixture.draft, key);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(status.json().result);
    expect((await read()).json().draft.metadata.title).toBe("그 뒤의 편집");
    expect(await counts()).toEqual({
      drafts: "1",
      operations: "3",
      audit: "3",
    });
  });

  it("rejects different content or a different target under an already committed key", async () => {
    const key = randomUUID();
    await create(fixture.draft, key);
    fixture.draft.metadata.title = "다른 내용";
    expect((await create(fixture.draft, key)).json()).toEqual({
      error: { code: "idempotency_conflict" },
    });
    fixture.draft.id = "another-draft";
    expect((await create(fixture.draft, key)).statusCode).toBe(409);
    expect(await counts()).toEqual({
      drafts: "1",
      operations: "1",
      audit: "1",
    });
  });

  it("binds operation receipts to actor, workspace and action", async () => {
    const key = randomUUID();
    await create(fixture.draft, key);
    expect(
      (await operation("draft.create", key, "fixture-other-editor")).json(),
    ).toEqual({ status: "unknown" });
    expect((await operation("draft.save", key)).json()).toEqual({
      status: "unknown",
    });
    const other = await seedWorkspace(pool);
    const result = await app.inject({
      method: "GET",
      url: `${other.base}/operations/draft.create/${key}`,
      headers: headers(),
    });
    expect(result.json()).toEqual({ status: "unknown" });
  });

  it("rolls back draft and receipt if audit insertion fails; the same key can retry afterwards", async () => {
    await create();
    const constraint = `fixture_audit_${randomUUID().replaceAll("-", "")}`;
    // Only this test's randomly allocated workspace is affected. Never touches existing user data.
    await pool.query(`ALTER TABLE v2_authoring.audit ADD CONSTRAINT ${constraint}
      CHECK (NOT (workspace_id = '${fixture.workspaceId}' AND action = 'draft.save'))`);
    const key = randomUUID();
    fixture.draft.metadata.title = "이력과 원자 저장";
    try {
      const response = await save(fixture.draft, key);
      expect(response.statusCode).toBe(503);
      expect(response.body).not.toContain(constraint);
      expect((await read()).json().draft.revision).toBe(1);
      expect((await operation("draft.save", key)).json()).toEqual({
        status: "unknown",
      });
      expect(await counts()).toEqual({
        drafts: "1",
        operations: "1",
        audit: "1",
      });
    } finally {
      await pool.query(
        `ALTER TABLE v2_authoring.audit DROP CONSTRAINT ${constraint}`,
      );
    }
    expect((await save(fixture.draft, key)).json().draft.revision).toBe(2);
    expect(await counts()).toEqual({
      drafts: "1",
      operations: "2",
      audit: "2",
    });
  });

  it("rejects unauthenticated, expired and forged identity/role headers", async () => {
    await create();
    for (const authHeaders of [
      {},
      {
        authorization: "Bearer expired",
        "x-user-id": "editor",
        "x-role": "admin",
      },
    ]) {
      const response = await app.inject({
        method: "GET",
        url: `${fixture.base}/drafts/${fixture.draft.id}`,
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(401);
      expect(response.body).not.toContain(fixture.draft.metadata.title);
    }
  });

  it("allows reading but not writing, archiving or receipt reads for a viewer", async () => {
    await create();
    expect((await read("fixture-viewer")).statusCode).toBe(200);
    expect(
      (await save(fixture.draft, randomUUID(), "fixture-viewer")).statusCode,
    ).toBe(403);
    const archived = await app.inject({
      method: "POST",
      url: `${fixture.base}/drafts/${fixture.draft.id}/archive`,
      headers: headers(undefined, "fixture-viewer"),
      payload: { expectedRevision: 1 },
    });
    expect(archived.statusCode).toBe(403);
    expect(
      (await operation("draft.save", randomUUID(), "fixture-viewer"))
        .statusCode,
    ).toBe(403);
  });

  it("checks membership again on replay/read/history after revocation", async () => {
    const key = randomUUID();
    await create(fixture.draft, key);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities = '{}' WHERE workspace_id = $1 AND actor_id = 'editor'",
      [fixture.workspaceId],
    );
    expect((await create(fixture.draft, key)).statusCode).toBe(403);
    expect((await read()).statusCode).toBe(403);
    expect((await operation("draft.create", key)).statusCode).toBe(403);
    const history = await app.inject({
      method: "GET",
      url: `${fixture.base}/drafts/${fixture.draft.id}/history`,
      headers: headers(),
    });
    expect(history.statusCode).toBe(403);
  });

  it("does not expose a different workspace even if IDs are known", async () => {
    await create();
    const original = fixture;
    fixture = await seedWorkspace(pool);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities = '{}' WHERE workspace_id = $1 AND actor_id = 'editor'",
      [original.workspaceId],
    );
    const denied = await app.inject({
      method: "GET",
      url: `${original.base}/drafts/${original.draft.id}`,
      headers: headers(),
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.body).not.toContain(original.draft.metadata.title);
    expect((await read()).statusCode).toBe(404);
    const mismatch = await create(original.draft);
    expect(mismatch.statusCode).toBe(400);
  });

  it("refuses invalid revision, unknown properties, workspace mismatch and fabricated publication baselines", async () => {
    for (const draft of [
      { ...fixture.draft, revision: 4 },
      { ...fixture.draft, actorId: "editor" },
      { ...fixture.draft, workspaceId: "unowned" },
      {
        ...fixture.draft,
        basePublication: { id: fixture.draft.graphicId, revision: 1 },
      },
    ])
      expect(
        (
          await app.inject({
            method: "POST",
            url: `${fixture.base}/drafts`,
            headers: headers(),
            payload: { draft },
          })
        ).statusCode,
      ).toBe(400);
    expect(await counts()).toEqual({
      drafts: "0",
      operations: "0",
      audit: "0",
    });
  });

  it("does not let save replace graphic identity, scene identity or pinned baseline", async () => {
    await create();
    for (const draft of [
      { ...fixture.draft, graphicId: "somebody-elses-original" },
      {
        ...fixture.draft,
        scene: { ...fixture.draft.scene, id: "another-scene" },
      },
      {
        ...fixture.draft,
        basePublication: { id: fixture.draft.graphicId, revision: 1 },
      },
    ])
      expect((await save(draft)).json()).toEqual({
        error: { code: "identity_conflict" },
      });
    expect((await read()).json().draft).toEqual(fixture.draft);
  });

  it("rejects duplicate draft or graphic IDs without adding receipts/history", async () => {
    await create();
    expect((await create()).statusCode).toBe(409);
    expect(
      (await create({ ...fixture.draft, id: "second-draft" })).statusCode,
    ).toBe(409);
    expect(await counts()).toEqual({
      drafts: "1",
      operations: "1",
      audit: "1",
    });
  });

  it("round-trips long Unicode IDs allowed by the authoring contract", async () => {
    fixture.draft.id = "방".repeat(160);
    expect((await create()).statusCode).toBe(201);
    const response = await app.inject({
      method: "GET",
      url: `${fixture.base}/drafts/${encodeURIComponent(fixture.draft.id)}`,
      headers: headers(),
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().draft.id).toBe(fixture.draft.id);
  });

  it("returns validation errors for malformed history cursors and unsupported JSONB text", async () => {
    await create();
    for (const after of ["abc", "-1", "9223372036854775808"]) {
      const response = await app.inject({
        method: "GET",
        url: `${fixture.base}/drafts/${fixture.draft.id}/history?after=${after}`,
        headers: headers(),
      });
      expect(response.statusCode).toBe(400);
    }
    fixture.draft.metadata.title = "bad\u0000text";
    expect((await save()).statusCode).toBe(400);
    expect((await read()).json().draft.revision).toBe(1);
  });

  it("archives conditionally without hard deletion and replays safely", async () => {
    await create();
    const key = randomUUID();
    const request = {
      method: "POST" as const,
      url: `${fixture.base}/drafts/${fixture.draft.id}/archive`,
      headers: headers(key),
      payload: { expectedRevision: 1 },
    };
    const response = await app.inject(request);
    expect(response.json()).toMatchObject({
      archived: true,
      draft: { revision: 2 },
    });
    expect((await app.inject(request)).json()).toEqual(response.json());
    expect((await read()).statusCode).toBe(404);
    expect((await save()).statusCode).toBe(404);
    const list = await app.inject({
      method: "GET",
      url: `${fixture.base}/drafts`,
      headers: headers(),
    });
    expect(list.json().items).toEqual([]);
    expect(await counts()).toEqual({
      drafts: "1",
      operations: "2",
      audit: "2",
    });
  });

  it("paginates draft summaries and audit metadata without copying manuscript text into history", async () => {
    await create();
    await create({ ...fixture.draft, id: "draft-b", graphicId: "graphic-b" });
    const first = await app.inject({
      method: "GET",
      url: `${fixture.base}/drafts?limit=1`,
      headers: headers(),
    });
    expect(first.json().items).toHaveLength(1);
    expect(first.json().items[0]).not.toHaveProperty("scene");
    const next = await app.inject({
      method: "GET",
      url: `${fixture.base}/drafts?limit=1&after=${first.json().nextCursor}`,
      headers: headers(),
    });
    expect(next.json().items[0].id).not.toBe(first.json().items[0].id);
    fixture.draft.metadata.title = "민감한 원고 내용을 이력에 복사하지 않음";
    // Asserted so a transient save failure cannot surface as a confusing history gap.
    expect((await save()).statusCode).toBe(200);
    const history = await app.inject({
      method: "GET",
      url: `${fixture.base}/drafts/${fixture.draft.id}/history?limit=1`,
      headers: headers(),
    });
    const more = await app.inject({
      method: "GET",
      url: `${fixture.base}/drafts/${fixture.draft.id}/history?after=${history.json().nextCursor}`,
      headers: headers(),
    });
    expect(more.json().items[0]).toMatchObject({
      actorId: "editor",
      action: "draft.save",
      beforeRevision: 1,
      afterRevision: 2,
      changedSections: ["metadata"],
    });
    expect(more.body).not.toContain(fixture.draft.metadata.title);
  });

  it("rejects missing retry keys, malformed JSON and excessive bodies without persistence", async () => {
    const missingKey = await app.inject({
      method: "POST",
      url: `${fixture.base}/drafts`,
      headers: { authorization: "Bearer fixture-editor" },
      payload: { draft: fixture.draft },
    });
    expect(missingKey.statusCode).toBe(400);
    const malformed = await app.inject({
      method: "POST",
      url: `${fixture.base}/drafts`,
      headers: { ...headers(), "content-type": "application/json" },
      payload: "{",
    });
    expect(malformed.statusCode).toBe(400);
    const oversized = await app.inject({
      method: "POST",
      url: `${fixture.base}/drafts`,
      headers: { ...headers(), "content-type": "application/json" },
      payload: JSON.stringify({ content: "a".repeat(2 * 1024 * 1024) }),
    });
    expect(oversized.statusCode).toBe(413);
    expect(await counts()).toEqual({
      drafts: "0",
      operations: "0",
      audit: "0",
    });
  });
});
