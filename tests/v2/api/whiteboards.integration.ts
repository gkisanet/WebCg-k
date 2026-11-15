import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl()),
  app = createApi({ pool, authenticate: fixtureAuthentication });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
beforeAll(async () => {
  await migrate(pool);
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  await app.close();
  await pool.end();
});
const content = { name: "판서", width: 1920, height: 1080, strokes: [] };
const call = (
  id: string,
  revision: number,
  key: string,
  actor = "fixture-editor",
  name = "판서",
) =>
  app.inject({
    method: "PUT",
    url: `${fixture.base}/whiteboards/${id}`,
    headers: { authorization: `Bearer ${actor}`, "idempotency-key": key },
    payload: { expectedRevision: revision, content: { ...content, name } },
  });
it("rechecks write/read grants, scopes and cached retries", async () => {
  const id = randomUUID(),
    key = randomUUID();
  expect((await call(id, 0, key, "fixture-viewer")).statusCode).toBe(403);
  expect((await call(id, 0, key)).statusCode).toBe(200);
  expect(
    (
      await app.inject({
        method: "GET",
        url: `${fixture.base}/whiteboards/${id}`,
        headers: { authorization: "Bearer fixture-viewer" },
      })
    ).json().revision,
  ).toBe(1);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect((await call(id, 0, key)).statusCode).toBe(403);
  const other = await seedWorkspace(pool);
  expect(
    (
      await app.inject({
        method: "GET",
        url: `${other.base}/whiteboards/${id}`,
        headers: { authorization: "Bearer fixture-editor" },
      })
    ).statusCode,
  ).toBe(404);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read','draft.edit'] WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
});
it("serializes duplicate writes and competing revisions, records one audit per commit", async () => {
  const id = randomUUID(),
    key = randomUUID();
  const results = await Promise.all([call(id, 0, key), call(id, 0, key)]);
  expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
  expect(results[0]?.json()).toEqual(results[1]?.json());
  expect((await call(id, 0, key, "fixture-editor", "다름")).statusCode).toBe(
    409,
  );
  const writes = await Promise.all([
    call(id, 1, randomUUID(), "fixture-editor", "A"),
    call(id, 1, randomUUID(), "fixture-other-editor", "B"),
  ]);
  expect(writes.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(
    Number(
      (
        await pool.query(
          "SELECT count(*) AS n FROM v2_authoring.audit WHERE workspace_id=$1 AND target_id=$2",
          [fixture.workspaceId, id],
        )
      ).rows[0].n,
    ),
  ).toBe(2);
});
it("publishes a fenced editor draft for read-only playout and rejects late/duplicate writes", async () => {
  const id = randomUUID();
  await call(id, 0, randomUUID());
  const editorId = randomUUID(),
    generation = randomUUID(),
    url = `${fixture.base}/whiteboards/${id}/live`;
  const send = (payload: Record<string, unknown>, actor = "fixture-editor") =>
    app.inject({
      method: "PUT",
      url,
      headers: { authorization: `Bearer ${actor}` },
      payload,
    });
  const read = (after?: string, actor = "fixture-viewer") =>
    app.inject({
      method: "GET",
      url: url + (after ? `?after=${encodeURIComponent(after)}` : ""),
      headers: { authorization: `Bearer ${actor}` },
    });
  const claim = {
    kind: "claim",
    editorId,
    generation,
    expectedRevision: 1,
    content,
  };
  expect((await send(claim, "fixture-viewer")).statusCode).toBe(403);
  const claimed = await send(claim);
  expect(claimed.statusCode).toBe(200);
  expect((await send(claim)).json().generation).toBe(generation);
  expect(
    (
      await send(
        { ...claim, editorId: randomUUID(), generation: randomUUID() },
        "fixture-other-editor",
      )
    ).statusCode,
  ).toBe(409);
  const stroke = {
    id: randomUUID(),
    tool: "pen",
    color: "#ff0000",
    width: 9,
    points: [{ x: 960, y: 540, pressure: 0.5 }],
  };
  const change = {
    kind: "update",
    editorId,
    generation,
    sequence: 2,
    patch: { keep: 0, strokes: [stroke], name: "라이브" },
  };
  expect((await send(change)).statusCode).toBe(200);
  expect((await send(change)).json().sequence).toBe(2);
  const live = (await read()).json();
  expect(live.content.strokes).toHaveLength(1);
  expect(live.active).toBe(true);
  expect((await read(live.version)).json().content).toBeUndefined();
  expect(
    (
      await send({
        ...change,
        patch: { keep: 0, strokes: [], name: "늦은 값" },
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (await send({ kind: "release", editorId, generation })).statusCode,
  ).toBe(200);
  expect((await send(change)).statusCode).toBe(409);
  expect((await read()).json().content.strokes).toHaveLength(1);
  const next = { ...claim, editorId: randomUUID(), generation: randomUUID() };
  expect((await send(next, "fixture-other-editor")).statusCode).toBe(200);
  expect((await send(change)).statusCode).toBe(409);
  expect(
    (
      await send(
        {
          kind: "update",
          editorId: next.editorId,
          generation: next.generation,
          sequence: 1,
        },
        "fixture-other-editor",
      )
    ).statusCode,
  ).toBe(200);
  const resumed = {
    ...next,
    generation: randomUUID(),
    replaceGeneration: next.generation,
  };
  expect((await send(resumed, "fixture-other-editor")).statusCode).toBe(200);
  expect((await send(next, "fixture-other-editor")).statusCode).toBe(409);
  await pool.query(
    "UPDATE v2_authoring.whiteboard_live SET expires_at=now()-interval '1 second' WHERE workspace_id=$1 AND board_id=$2",
    [fixture.workspaceId, id],
  );
  expect((await read()).json().active).toBe(false);
  expect(
    (
      await send(
        { ...change, editorId: next.editorId, generation: next.generation },
        "fixture-other-editor",
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (await call(id, 1, randomUUID(), "fixture-editor", "종료 후 저장"))
      .statusCode,
  ).toBe(200);
  expect((await read()).json().content.name).toBe("종료 후 저장");
  const other = await seedWorkspace(pool);
  expect(
    (
      await app.inject({
        method: "GET",
        url: `${other.base}/whiteboards/${id}/live`,
        headers: { authorization: "Bearer fixture-editor" },
      })
    ).statusCode,
  ).toBe(404);
});
