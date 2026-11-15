import { randomUUID } from "node:crypto";
import { designTaskDetailSchema, designTaskPageSchema } from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { newSection } from "../../../apps/studio/src/services/usage";
import {
  checkCommunicationWire,
  communicationReceiptAction,
  writeCommunicationWireCoverage,
} from "../fixtures/communication-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl()),
  app = createApi({ pool, authenticate: fixtureAuthentication });
let f: Awaited<ReturnType<typeof seedWorkspace>>;
const request = async (
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
  actor = "editor",
  key = randomUUID(),
) => {
  const response = await app.inject({
    method,
    url: f.base + path,
    payload,
    headers: {
      authorization: `Bearer fixture-${actor}`,
      "idempotency-key": key,
    },
  });
  checkCommunicationWire(method, f.base + path, response);
  const action = communicationReceiptAction(method, f.base + path);
  if (response.statusCode === 200 && action) {
    const url = `${f.base}/operations/${action}/${key}`;
    const recovered = await app.inject({
      url,
      headers: { authorization: `Bearer fixture-${actor}` },
    });
    checkCommunicationWire("GET", url, recovered);
    expect(recovered.statusCode, recovered.body).toBe(200);
    expect(recovered.json()).toEqual({
      status: "committed",
      result: response.json(),
    });
  }
  return response;
};
const create = (patch: object = {}) => ({
  command: "create",
  cuesheetId: "cue",
  expectedCuesheetRevision: 2,
  target: { kind: "section", id: "section" },
  body: "표와 문구 디자인을 확인해 주세요.",
  assigneeId: null,
  due: null,
  ...patch,
});
const post = (body: object, actor = "editor", key = randomUUID()) =>
  request("POST", "/communication/tasks/commands", body, actor, key);
const list = async (subset = "all", actor = "editor", extra = "") =>
  designTaskPageSchema.parse(
    (
      await request(
        "GET",
        `/communication/tasks?subset=${subset}${extra}`,
        undefined,
        actor,
      )
    ).json(),
  );
const detail = async (id: string, actor = "editor") =>
  designTaskDetailSchema.parse(
    (
      await request("GET", `/communication/tasks/${id}`, undefined, actor)
    ).json(),
  );
beforeAll(() => migrate(pool));
beforeEach(async () => {
  f = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET job_role='designer' WHERE workspace_id=$1 AND actor_id='other-editor'",
    [f.workspaceId],
  );
  expect(
    (
      await request("POST", "/cuesheets", {
        id: "cue",
        title: "방송 큐시트",
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (
      await request("PUT", "/cuesheets/cue", {
        expectedRevision: 1,
        title: "방송 큐시트",
        airDate: null,
        items: [newSection("cue", f.workspaceId, "section", "첫 기사")],
      })
    ).statusCode,
  ).toBe(200);
});
afterAll(async () => {
  writeCommunicationWireCoverage("tasks");
  await app.close();
  await pool.end();
});
it("lists requested jobs independently of delivery, lets a current designer claim a waiting task, and preserves the cue", async () => {
  const cue = (await request("GET", "/cuesheets/cue")).json();
  const r = await post(create());
  expect(r.statusCode).toBe(200);
  const id = r.json().taskId;
  expect((await list("requested")).items[0]).toMatchObject({
    id,
    status: "requested",
    read: true,
    canStart: false,
  });
  expect((await list("mine")).items).toHaveLength(0);
  expect((await list("team", "other-editor")).items[0]).toMatchObject({
    id,
    read: false,
    canStart: true,
  });
  expect(
    (await post({ command: "start", taskId: id, expectedRevision: 1 }))
      .statusCode,
  ).toBe(403);
  expect(
    (
      await post(
        { command: "start", taskId: id, expectedRevision: 1 },
        "other-editor",
      )
    ).statusCode,
  ).toBe(200);
  expect((await list("team", "other-editor")).items).toEqual([]);
  expect((await list("mine", "other-editor")).items[0]).toMatchObject({
    status: "working",
    assignee: { id: "other-editor" },
  });
  expect((await request("GET", "/cuesheets/cue")).json()).toEqual(cue);
  expect((await detail(id)).messages.map((m) => m.system)).toEqual([
    false,
    true,
  ]);
});
it("keeps immutable original request and participant comments under CAS, with readable cancellation history", async () => {
  const id = (
    await post(
      create({ assigneeId: "other-editor", due: "2026-10-07T10:00:00.000Z" }),
    )
  ).json().taskId;
  expect(
    (
      await post(
        {
          command: "comment",
          taskId: id,
          expectedRevision: 1,
          body: "개인 의견",
        },
        "viewer",
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await post(
        {
          command: "comment",
          taskId: id,
          expectedRevision: 1,
          body: "배경을 확인하겠습니다.",
        },
        "other-editor",
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await post({
        command: "comment",
        taskId: id,
        expectedRevision: 1,
        body: "낡은 댓글",
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await post(
        { command: "cancel", taskId: id, expectedRevision: 2 },
        "other-editor",
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (await post({ command: "cancel", taskId: id, expectedRevision: 2 }))
      .statusCode,
  ).toBe(200);
  expect((await list("done")).items[0]?.id).toBe(id);
  expect((await list("requested")).items).toEqual([]);
  const stored = await detail(id);
  expect(stored.task.body).toBe(create().body);
  expect(stored.messages).toHaveLength(3);
  expect(stored.task.canStart).toBe(false);
});
it("does not grant authoring from a designer title, and orders simultaneous claims to one assignee", async () => {
  const id = (await post(create())).json().taskId;
  await pool.query(
    "UPDATE v2_authoring.memberships SET job_role='designer' WHERE workspace_id=$1 AND actor_id='viewer'",
    [f.workspaceId],
  );
  expect((await detail(id, "viewer")).task.canStart).toBe(false);
  expect((await list("team", "viewer")).items).toHaveLength(1);
  expect(
    (
      await post(
        { command: "start", taskId: id, expectedRevision: 1 },
        "viewer",
      )
    ).statusCode,
  ).toBe(403);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read','draft.edit','cuesheet.edit'] WHERE workspace_id=$1 AND actor_id='viewer'",
    [f.workspaceId],
  );
  const results = await Promise.all(
    ["viewer", "other-editor"].map((actor) =>
      post({ command: "start", taskId: id, expectedRevision: 1 }, actor),
    ),
  );
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  const data = await detail(id);
  expect(data.task.status).toBe("working");
  expect(data.messages.filter((m) => m.system)).toHaveLength(1);
});
it("replays the reviewed command/receipt once and rejects wrong target, stale cue, readonly sender and invalid designer", async () => {
  expect((await post(create(), "viewer")).statusCode).toBe(403);
  expect((await post(create({ expectedCuesheetRevision: 1 }))).statusCode).toBe(
    409,
  );
  expect(
    (await post(create({ target: { kind: "entry", id: "section" } })))
      .statusCode,
  ).toBe(404);
  expect((await post(create({ assigneeId: "editor" }))).statusCode).toBe(422);
  const key = randomUUID(),
    body = create(),
    r = await post(body, "editor", key);
  expect((await post(body, "editor", key)).json()).toEqual(r.json());
  expect(
    (await post({ ...body, body: "변경된 본문" }, "editor", key)).statusCode,
  ).toBe(409);
  expect(
    (await request("GET", `/operations/design.task.write/${key}`)).json(),
  ).toMatchObject({ status: "committed", result: r.json() });
  expect((await list()).items).toHaveLength(1);
  expect((await detail(r.json().taskId)).messages).toHaveLength(1);
  const stranger = await seedWorkspace(pool);
  expect(
    (
      await app.inject({
        method: "GET",
        url: `${stranger.base}/communication/tasks/${r.json().taskId}`,
        headers: { authorization: "Bearer fixture-editor" },
      })
    ).statusCode,
  ).toBe(404);
});
it("marks only the displayed task revision and keeps a later participant comment unread", async () => {
  const id = (await post(create({ assigneeId: "other-editor" }))).json().taskId;
  const old = await detail(id, "other-editor");
  await post({
    command: "comment",
    taskId: id,
    expectedRevision: 1,
    body: "추가 안내",
  });
  expect(
    (
      await request(
        "PUT",
        `/communication/tasks/${id}/read`,
        { revision: old.task.revision },
        "other-editor",
      )
    ).statusCode,
  ).toBe(200);
  expect((await detail(id, "other-editor")).task.read).toBe(false);
  expect(
    (
      await request("GET", "/communication/unread", undefined, "other-editor")
    ).json().designUnread,
  ).toBe(1);
  expect(
    (
      await request(
        "PUT",
        `/communication/tasks/${id}/read`,
        { revision: 2 },
        "other-editor",
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request("GET", "/communication/unread", undefined, "other-editor")
    ).json().designUnread,
  ).toBe(0);
});
it("preserves records after target deletion, denies new claims, and rechecks current membership on writes and reads", async () => {
  const id = (await post(create())).json().taskId;
  await request("PUT", "/cuesheets/cue", {
    expectedRevision: 2,
    title: "방송 큐시트",
    airDate: null,
    items: [],
  });
  expect((await detail(id, "other-editor")).task).toMatchObject({
    targetMissing: true,
    canStart: false,
  });
  expect(
    (
      await post(
        { command: "start", taskId: id, expectedRevision: 1 },
        "other-editor",
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (await post({ command: "cancel", taskId: id, expectedRevision: 1 }))
      .statusCode,
  ).toBe(200);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['asset.use'] WHERE workspace_id=$1 AND actor_id='other-editor'",
    [f.workspaceId],
  );
  expect(
    (
      await request(
        "GET",
        `/communication/tasks/${id}`,
        undefined,
        "other-editor",
      )
    ).statusCode,
  ).toBe(403);
});
it("paginates messages and current state without marking unseen pages or confusing search with read state", async () => {
  const id = (await post(create({ assigneeId: "other-editor" }))).json().taskId;
  await pool.query(
    "INSERT INTO v2_authoring.design_task_messages(workspace_id,task_id,author_id,author_label,body,system) SELECT $1,$2,'editor','기자','추가 대화 '||g,false FROM generate_series(1,53) g",
    [f.workspaceId, id],
  );
  const first = await detail(id, "other-editor");
  expect(first.messages).toHaveLength(50);
  expect(first.nextCursor).not.toBeNull();
  const second = designTaskDetailSchema.parse(
    (
      await request(
        "GET",
        `/communication/tasks/${id}?after=${first.nextCursor}`,
        undefined,
        "other-editor",
      )
    ).json(),
  );
  expect(second.messages).toHaveLength(4);
  expect(
    new Set([...first.messages, ...second.messages].map((m) => m.id)).size,
  ).toBe(54);
  expect(
    (await list("requested", "editor", "&q=문구&cuesheetId=cue")).items,
  ).toHaveLength(1);
  expect((await list("requested", "editor", "&q=없음")).items).toHaveLength(0);
  expect((await detail(id, "other-editor")).task.read).toBe(false);
});

it("rejects receipt/audit corruption on recovery and identical retry", async () => {
  const body = create(),
    key = randomUUID();
  const saved = await post(body, "editor", key);
  expect(saved.statusCode).toBe(200);
  const result = saved.json();
  for (const change of ["result", "audit"]) {
    if (change === "result")
      await pool.query(
        "UPDATE v2_authoring.operations SET result=jsonb_set(result,'{revision}','999'::jsonb) WHERE workspace_id=$1 AND actor_id='editor' AND action=$2 AND key=$3",
        [f.workspaceId, "design.task.write", key],
      );
    else
      await pool.query(
        "UPDATE v2_authoring.audit SET target_id=$4 WHERE workspace_id=$1 AND actor_id='editor' AND action=$2 AND key=$3",
        [f.workspaceId, "design.task.write", key, randomUUID()],
      );
    for (const response of [
      await request("GET", `/operations/design.task.write/${key}`),
      await post(body, "editor", key),
    ]) {
      expect(response.statusCode, response.body).toBe(503);
      expect(response.json()).toEqual({
        error: { code: "temporarily_unavailable" },
      });
    }
    if (change === "result")
      await pool.query(
        "UPDATE v2_authoring.operations SET result=$4::jsonb WHERE workspace_id=$1 AND actor_id='editor' AND action=$2 AND key=$3",
        [f.workspaceId, "design.task.write", key, JSON.stringify(result)],
      );
  }
});

it("rejects stored task identity mismatches and malformed values rather than blaming the request", async () => {
  const body = create(),
    key = randomUUID();
  const saved = await post(body, "editor", key),
    id = saved.json().taskId;
  const original = (
    await pool.query(
      "SELECT document FROM v2_authoring.design_tasks WHERE workspace_id=$1 AND id=$2",
      [f.workspaceId, id],
    )
  ).rows[0].document;
  for (const patch of [
    { id: randomUUID() },
    { cuesheetId: "another-cue" },
    { revision: "broken" },
  ]) {
    await pool.query(
      "UPDATE v2_authoring.design_tasks SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
      [f.workspaceId, id, JSON.stringify({ ...original, ...patch })],
    );
    for (const [method, path, payload] of [
      ["GET", "/communication/tasks?subset=all", undefined],
      ["GET", `/communication/tasks/${id}`, undefined],
      ["GET", `/communication/tasks/${id}/result-context`, undefined],
      ["PUT", `/communication/tasks/${id}/read`, { revision: 1 }],
      ["GET", `/operations/design.task.write/${key}`, undefined],
    ] as const) {
      const response = await request(method, path, payload);
      expect(response.statusCode, response.body).toBe(503);
    }
  }
  await pool.query(
    "UPDATE v2_authoring.design_tasks SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
    [f.workspaceId, id, JSON.stringify(original)],
  );
});
it("fails malformed task news as a server integrity error", async () => {
  const id = (await post(create())).json().taskId;
  await pool.query(
    "UPDATE v2_authoring.design_tasks SET document=jsonb_set(document,'{status}',to_jsonb('invalid'::text)) WHERE workspace_id=$1 AND id=$2",
    [f.workspaceId, id],
  );
  const response = await request(
    "GET",
    "/communication/news",
    undefined,
    "other-editor",
  );
  expect(response.statusCode, response.body).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
});
