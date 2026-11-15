import { randomUUID } from "node:crypto";
import {
  communicationNewsPageSchema,
  designTaskContextSchema,
  isCuesheetGraphic,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { lockDesignTaskDelivery } from "../../../apps/api/src/design-tasks";
import { newSection, newUsage } from "../../../apps/studio/src/services/usage";
import {
  checkCommunicationWire,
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
const req = async (
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
  actor = "editor",
) => {
  const response = await app.inject({
    method,
    url: f.base + path,
    payload,
    headers: {
      authorization: `Bearer fixture-${actor}`,
      "idempotency-key": randomUUID(),
    },
  });
  checkCommunicationWire(method, f.base + path, response);
  return response;
};
async function post(body: object, actor = "editor") {
  const response = await req(
    "POST",
    "/communication/tasks/commands",
    body,
    actor,
  );
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
}
const feed = async (actor = "other-editor", query = "") => {
  const response = await req(
    "GET",
    `/communication/news${query}`,
    undefined,
    actor,
  );
  expect(response.statusCode, response.body).toBe(200);
  return communicationNewsPageSchema.parse(response.json());
};
const create = (cuesheetId = "cue") =>
  post({
    command: "create",
    cuesheetId,
    expectedCuesheetRevision: 2,
    target: { kind: "section", id: "section" },
    body: "디자인 결과를 확인해 주세요.",
    assigneeId: "other-editor",
    due: null,
  });
async function seedCue(id: string, title: string) {
  expect(
    (await req("POST", "/cuesheets", { id, title, airDate: null })).statusCode,
  ).toBe(201);
  expect(
    (
      await req("PUT", `/cuesheets/${id}`, {
        expectedRevision: 1,
        title,
        airDate: null,
        items: [newSection(id, f.workspaceId, "section", "첫 기사")],
      })
    ).statusCode,
  ).toBe(200);
}
beforeAll(() => migrate(pool));
beforeEach(async () => {
  f = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET job_role='designer' WHERE workspace_id=$1 AND actor_id='other-editor'",
    [f.workspaceId],
  );
  await seedCue("cue", "방송 큐시트");
});
afterAll(async () => {
  writeCommunicationWireCoverage("news");
  await app.close();
  await pool.end();
});
it("groups personal task deliveries under a stable detail link and keeps older unread deliveries visible", async () => {
  const before = (await req("GET", "/cuesheets/cue")).json(),
    { taskId } = await create(),
    initial = await feed();
  expect(initial.items).toHaveLength(1);
  expect(initial.items[0]).toMatchObject({
    type: "task",
    read: false,
    notificationRevision: 1,
    task: { id: taskId, cuesheetTitle: "방송 큐시트", status: "requested" },
  });
  const link = initial.items[0]?.id;
  expect(link).toMatch(/^task:/);
  expect((await feed("editor")).items).toEqual([]);
  expect((await feed("viewer")).items).toEqual([]);
  await post({ command: "start", taskId, expectedRevision: 1 }, "other-editor");
  await post({
    command: "comment",
    taskId,
    expectedRevision: 2,
    body: "새 댓글",
  });
  expect((await feed()).items).toHaveLength(1);
  const latest = (await feed("other-editor", `?item=${link}`)).items[0];
  expect(latest).toMatchObject({
    id: link,
    notificationRevision: 3,
    task: { id: taskId, status: "working", revision: 3 },
  });
  // Reading only the newest delivery must not hide an older unread request.
  await pool.query(
    "UPDATE v2_authoring.design_task_notifications SET read_at=now() WHERE workspace_id=$1 AND task_id=$2 AND actor_id='other-editor' AND revision=3",
    [f.workspaceId, taskId],
  );
  expect((await feed("other-editor", "?unread=true")).items[0]?.read).toBe(
    false,
  );
  expect(
    (
      await req(
        "PUT",
        `/communication/tasks/${taskId}/read`,
        { revision: 3 },
        "other-editor",
      )
    ).statusCode,
  ).toBe(200);
  expect((await feed()).items[0]?.read).toBe(true);
  expect((await req("GET", "/cuesheets/cue")).json()).toEqual(before);
});
it("reads all grouped deliveries only through the queried cutoff, preserving later comments, tasks and excluded cues", async () => {
  await seedCue("excluded", "제외 큐시트");
  const { taskId } = await create(),
    excluded = await create("excluded"),
    snapshot = await feed("other-editor", "?q=방송&target=cuesheet:cue");
  expect(snapshot.items).toHaveLength(1);
  expect(snapshot.through.task).not.toBeNull();
  await post({
    command: "comment",
    taskId,
    expectedRevision: 1,
    body: "조회 후 새 댓글",
  });
  const later = await create(),
    before = (await req("GET", `/communication/tasks/${taskId}`)).json();
  const body = { through: snapshot.through, q: "방송", target: "cuesheet:cue" };
  for (let i = 0; i < 2; i++)
    expect(
      (await req("PUT", "/communication/news/read", body, "other-editor"))
        .statusCode,
    ).toBe(200);
  const unread = (await feed("other-editor", "?unread=true")).items;
  expect(unread).toHaveLength(3);
  expect(
    unread.map((n) => (n.type === "task" ? n.task.id : null)).sort(),
  ).toEqual([taskId, excluded.taskId, later.taskId].sort());
  expect(
    (
      await pool.query(
        "SELECT revision,read_at IS NOT NULL AS read FROM v2_authoring.design_task_notifications WHERE workspace_id=$1 AND task_id=$2 AND actor_id='other-editor' ORDER BY revision",
        [f.workspaceId, taskId],
      )
    ).rows,
  ).toEqual([
    { revision: "1", read: true },
    { revision: "2", read: false },
  ]);
  expect((await req("GET", `/communication/tasks/${taskId}`)).json()).toEqual(
    before,
  );
  // Older clients omit the new cutoff: they must never silently read tasks.
  const legacy = { ...snapshot.through };
  delete (legacy as { task?: string | null }).task;
  await req(
    "PUT",
    "/communication/news/read",
    { through: legacy },
    "other-editor",
  );
  expect((await feed("other-editor", "?unread=true")).items).toHaveLength(3);
  const all = await feed();
  await req(
    "PUT",
    "/communication/news/read",
    { through: all.through },
    "other-editor",
  );
  expect((await feed("other-editor", "?unread=true")).items).toEqual([]);
  expect(
    (
      await req("GET", "/communication/unread", undefined, "other-editor")
    ).json().unread,
  ).toBe(0);
});
it("offers submitted results to the requester through the same news link without confusing read with apply", async () => {
  expect((await req("POST", "/drafts", { draft: f.draft })).statusCode).toBe(
    201,
  );
  const released = await req("POST", `/drafts/${f.draft.id}/publish`, {
    expectedRevision: 1,
  });
  expect(released.statusCode, released.body).toBe(201);
  const pub = released.json().publication;
  expect(
    (
      await req("PUT", "/cuesheets/cue", {
        expectedRevision: 2,
        title: "방송 큐시트",
        airDate: null,
        items: [
          newSection("cue", f.workspaceId, "section", "첫 기사"),
          newUsage("cue", f.workspaceId, pub, "one", "그래픽"),
        ],
      })
    ).statusCode,
  ).toBe(200);
  const { taskId } = await post({
    command: "create",
    cuesheetId: "cue",
    expectedCuesheetRevision: 3,
    target: { kind: "entry", id: "one" },
    body: "색상 확인",
    assigneeId: "other-editor",
    due: null,
  });
  await post({ command: "start", taskId, expectedRevision: 1 }, "other-editor");
  const context = designTaskContextSchema.parse(
      (
        await req(
          "GET",
          `/communication/tasks/${taskId}/result-context`,
          undefined,
          "other-editor",
        )
      ).json(),
    ),
    baseline = context.items.filter(isCuesheetGraphic),
    drafts = structuredClone(baseline);
  for (const item of drafts) item.instance.overrides["title-color"] = "#ff0000";
  await post(
    {
      command: "submit",
      taskId,
      expectedRevision: 2,
      result: { designStamp: context.designStamp, baseline, drafts },
    },
    "other-editor",
  );
  const review = (await feed("editor")).items[0];
  expect(review).toMatchObject({
    type: "task",
    notificationRevision: 3,
    read: false,
    task: { id: taskId, status: "review" },
  });
  const cue = (await req("GET", "/cuesheets/cue")).json();
  await req("PUT", "/communication/news/read", {
    through: (await feed("editor")).through,
  });
  expect(
    (await req("GET", `/communication/tasks/${taskId}`)).json().task.status,
  ).toBe("review");
  expect((await req("GET", "/cuesheets/cue")).json()).toEqual(cue);
  const current = designTaskContextSchema.parse(
    (await req("GET", `/communication/tasks/${taskId}/result-context`)).json(),
  );
  if (!current.review) throw Error("Missing result review");
  await post({
    command: "apply",
    taskId,
    expectedRevision: 3,
    stamp: current.review.stamp,
  });
  expect((await feed("editor", `?item=${review?.id}`)).items[0]).toMatchObject({
    id: review?.id,
    read: true,
    task: { status: "applied" },
  });
  expect((await feed()).items[0]).toMatchObject({
    read: false,
    notificationRevision: 4,
    task: { status: "applied" },
  });
});
it("paginates grouped tasks and other news at tied microsecond timestamps without duplicate namespaces", async () => {
  for (let i = 0; i < 53; i++) await create();
  await pool.query(
    "UPDATE v2_authoring.design_task_notifications SET created_at='2026-10-06T01:00:00.000123Z' WHERE workspace_id=$1",
    [f.workspaceId],
  );
  await pool.query(
    `INSERT INTO v2_authoring.communication_notices(workspace_id,id,title,body,author_id,author_label,created_at) SELECT $1,gen_random_uuid(),'공지 '||g,'본문','other-editor','디자이너','2026-10-06T01:00:00.000123Z'::timestamptz FROM generate_series(1,4) g`,
    [f.workspaceId],
  );
  const first = await feed(),
    second = await feed("other-editor", `?before=${first.nextCursor}`);
  expect(first.items).toHaveLength(50);
  expect(second.items).toHaveLength(7);
  expect(second.nextCursor).toBeNull();
  const items = [...first.items, ...second.items];
  expect(new Set(items.map((n) => n.id)).size).toBe(57);
  expect(items.filter((n) => n.type === "task")).toHaveLength(53);
  expect(
    JSON.parse(Buffer.from(first.nextCursor ?? "", "base64url").toString()).at,
  ).toBe("2026-10-06T01:00:00.000123Z");
});
it("requires current workspace read access for task news, stable direct links and all-read operations", async () => {
  await create();
  const snapshot = await feed(),
    link = snapshot.items[0]?.id;
  expect((await feed("viewer", `?item=${link}`)).items).toEqual([]);
  const ownBase = f.base;
  const foreign = await seedWorkspace(pool);
  expect(
    (
      await app.inject({
        method: "GET",
        url: `${foreign.base}/communication/news?item=${link}`,
        headers: { authorization: "Bearer fixture-other-editor" },
      })
    ).json().items,
  ).toEqual([]);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY[]::text[] WHERE workspace_id=$1 AND actor_id='other-editor'",
    [f.workspaceId],
  );
  for (const path of [
    "/communication/news",
    `/communication/news?item=${link}`,
    "/communication/news/summary",
  ])
    expect((await req("GET", path, undefined, "other-editor")).statusCode).toBe(
      403,
    );
  expect(
    (
      await req(
        "PUT",
        "/communication/news/read",
        { through: snapshot.through },
        "other-editor",
      )
    ).statusCode,
  ).toBe(403);
  expect(f.base).toBe(ownBase);
});

it("orders pending delivery IDs and feed cutoffs by commit without reading a later delivery", async () => {
  const { taskId } = await create(),
    other = await create(),
    writer = await pool.connect();
  let pendingWrite: Promise<unknown> | undefined,
    pendingFeed: ReturnType<typeof feed> | undefined;
  try {
    await writer.query("BEGIN");
    await lockDesignTaskDelivery(writer, f.workspaceId);
    const pid = (
      await writer.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
    ).rows[0]?.pid;
    if (!pid) throw Error("Missing fixture backend PID");
    // Pause a valid fixture delivery at the final pre-commit point. The actual
    // next command must wait before it can allocate a later notification ID.
    await writer.query(
      "UPDATE v2_authoring.design_tasks SET document=jsonb_set(document,'{revision}','2'::jsonb) WHERE workspace_id=$1 AND id=$2",
      [f.workspaceId, taskId],
    );
    await writer.query(
      "INSERT INTO v2_authoring.design_task_notifications(workspace_id,task_id,revision,actor_id) VALUES($1,$2,2,'other-editor')",
      [f.workspaceId, taskId],
    );
    const waits = async (mode: string) =>
      (
        await pool.query<{ waiting: boolean }>(
          `SELECT EXISTS(SELECT 1 FROM pg_locks a JOIN pg_locks b USING(locktype,database,classid,objid,objsubid) WHERE a.pid=$1 AND a.locktype='advisory' AND a.granted AND NOT b.granted AND b.mode=$2) AS waiting`,
          [pid, mode],
        )
      ).rows[0]?.waiting;
    let writeFinished = false,
      feedFinished = false;
    pendingWrite = post({
      command: "comment",
      taskId: other.taskId,
      expectedRevision: 1,
      body: "실제 명령의 대기 중 전달",
    }).then((result) => {
      writeFinished = true;
      return result;
    });
    await expect.poll(() => waits("ExclusiveLock")).toBe(true);
    pendingFeed = feed().then((result) => {
      feedFinished = true;
      return result;
    });
    await expect.poll(() => waits("ShareLock")).toBe(true);
    expect(writeFinished).toBe(false);
    expect(feedFinished).toBe(false);
    await writer.query("COMMIT");
    await pendingWrite;
    const snapshot = await pendingFeed;
    expect(snapshot.items).toHaveLength(2);
    for (const item of snapshot.items)
      expect(item).toMatchObject({
        type: "task",
        notificationRevision: 2,
        read: false,
        task: { revision: 2 },
      });
    await post({
      command: "comment",
      taskId,
      expectedRevision: 2,
      body: "조회 이후 추가 전달",
    });
    expect(
      (
        await req(
          "PUT",
          "/communication/news/read",
          { through: snapshot.through },
          "other-editor",
        )
      ).statusCode,
    ).toBe(200);
    expect((await feed("other-editor", "?unread=true")).items[0]).toMatchObject(
      { type: "task", notificationRevision: 3, read: false },
    );
    expect(
      (
        await pool.query(
          "SELECT revision,read_at IS NOT NULL AS read FROM v2_authoring.design_task_notifications WHERE workspace_id=$1 AND task_id=$2 AND actor_id='other-editor' ORDER BY revision",
          [f.workspaceId, taskId],
        )
      ).rows,
    ).toEqual([
      { revision: "1", read: true },
      { revision: "2", read: true },
      { revision: "3", read: false },
    ]);
  } finally {
    await writer.query("ROLLBACK");
    writer.release();
    await Promise.allSettled([pendingWrite, pendingFeed]);
  }
});
