import { randomUUID } from "node:crypto";
import {
  cuesheetPreparationSchema,
  type DesignTaskContext,
  designTaskContextSchema,
  designTaskDetailSchema,
  designTaskPageSchema,
  type GraphicUsage,
  isCuesheetGraphic,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { newSection, newUsage } from "../../../apps/studio/src/services/usage";
import {
  checkCommunicationWire,
  communicationReceiptAction,
  writeCommunicationWireCoverage,
} from "../fixtures/communication-wire-contract";
import {
  checkCueWorkflowWire,
  writeCueWorkflowWireCoverage,
} from "../fixtures/cue-workflow-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw Error("Missing fixture value");
  return value;
}
const pool = createPool(fixtureDatabaseUrl()),
  app = createApi({ pool, authenticate: fixtureAuthentication });
let f: Awaited<ReturnType<typeof seedWorkspace>>;
const req = async (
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
  checkCueWorkflowWire(method, f.base + path, response);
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

const post = (body: object, actor = "editor", key = randomUUID()) =>
  req("POST", "/communication/tasks/commands", body, actor, key);
const cue = async () => (await req("GET", "/cuesheets/cue")).json();
const preparation = async (actor = "editor") =>
  cuesheetPreparationSchema.parse(
    (await req("GET", "/cuesheets/cue/preparation", undefined, actor)).json(),
  );
const context = async (id: string, actor = "editor") =>
  designTaskContextSchema.parse(
    (
      await req(
        "GET",
        `/communication/tasks/${id}/result-context`,
        undefined,
        actor,
      )
    ).json(),
  );
const task = async (id: string) =>
  designTaskDetailSchema.parse(
    (await req("GET", `/communication/tasks/${id}`)).json(),
  ).task;
async function save(change: (items: GraphicUsage[]) => void) {
  const r = await cue();
  change(r.items.filter(isCuesheetGraphic));
  const response = await req("PUT", "/cuesheets/cue", {
    expectedRevision: r.cuesheet.revision,
    title: r.cuesheet.title,
    airDate: null,
    items: r.items,
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
}
async function create(target = { kind: "entry", id: "one" }) {
  const r = await post({
    command: "create",
    cuesheetId: "cue",
    expectedCuesheetRevision: (await cue()).cuesheet.revision,
    target,
    body: "색상 보정",
    assigneeId: "other-editor",
    due: null,
  });
  expect(r.statusCode, r.body).toBe(200);
  const id = r.json().taskId;
  expect(
    (
      await post(
        { command: "start", taskId: id, expectedRevision: 1 },
        "other-editor",
      )
    ).statusCode,
  ).toBe(200);
  return id as string;
}
function result(c: DesignTaskContext) {
  const candidates = c.items.filter(isCuesheetGraphic),
    drafts = structuredClone(candidates);
  for (const item of drafts) item.instance.overrides["title-color"] = "#ff0000";
  return { designStamp: c.designStamp, baseline: candidates, drafts };
}
async function submit(id: string) {
  const c = await context(id);
  const response = await post(
    {
      command: "submit",
      taskId: id,
      expectedRevision: c.taskRevision,
      result: result(c),
    },
    "other-editor",
  );
  expect(response.statusCode, response.body).toBe(200);
  return context(id);
}
beforeAll(() => migrate(pool));
beforeEach(async () => {
  f = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET job_role='designer' WHERE workspace_id=$1 AND actor_id='other-editor'",
    [f.workspaceId],
  );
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
      await req("POST", "/cuesheets", {
        id: "cue",
        title: "작업 결과",
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  const items = [
    newSection("cue", f.workspaceId, "section", "기사"),
    newUsage("cue", f.workspaceId, pub, "one", "첫 그래픽"),
    newUsage("cue", f.workspaceId, pub, "two", "둘째 그래픽"),
  ];
  expect(
    (
      await req("PUT", "/cuesheets/cue", {
        expectedRevision: 1,
        title: "작업 결과",
        airDate: null,
        items,
      })
    ).statusCode,
  ).toBe(200);
});
afterAll(async () => {
  writeCommunicationWireCoverage("results");
  writeCueWorkflowWireCoverage("preparation");
  await app.close();
  await pool.end();
});
it("submits a detached design, merges current broadcast input only at explicit apply, and advances permanent field tokens without changing structure", async () => {
  const id = await create({ kind: "section", id: "section" }),
    before = await cue(),
    c = await context(id),
    body = {
      command: "submit",
      taskId: id,
      expectedRevision: 2,
      result: result(c),
    };
  required(body.result.drafts[0]).data.values["title-field"] =
    "이 값은 방송 입력을 덮어쓸 수 없습니다";
  expect((await post(body, "other-editor")).statusCode).toBe(200);
  expect(await cue()).toEqual(before);
  const old = await context(id);
  await save((items) => {
    required(items[0]).data.values["title-field"] = "기자의 최신 문구";
    required(items[0]).data.revision++;
  });
  expect(
    (
      await post({
        command: "apply",
        taskId: id,
        expectedRevision: 3,
        stamp: required(old.review).stamp,
      })
    ).statusCode,
  ).toBe(409);
  const current = await context(id);
  expect(required(current.review).contentChanged).toBe(true);
  expect(
    required(required(current.review).items[0]).data.values["title-field"],
  ).toBe("기자의 최신 문구");
  const prior = await cue(),
    key = randomUUID(),
    apply = {
      command: "apply",
      taskId: id,
      expectedRevision: 3,
      stamp: required(current.review).stamp,
    };
  const r = await post(apply, "editor", key);
  expect(r.statusCode, r.body).toBe(200);
  expect((await post(apply, "editor", key)).json()).toEqual(r.json());
  const after = await cue();
  expect(after.cuesheet.structureRevision).toBe(
    prior.cuesheet.structureRevision,
  );
  expect(after.cuesheet.revision).toBe(prior.cuesheet.revision + 1);
  expect(after.items.map((i: GraphicUsage) => i.id)).toEqual(
    prior.items.map((i: GraphicUsage) => i.id),
  );
  for (const item of after.items.filter(isCuesheetGraphic)) {
    expect(item.instance.overrides["title-color"]).toBe("#ff0000");
    expect(item.data).toEqual(
      prior.items.find((i: GraphicUsage) => i.id === item.id).data,
    );
    expect(item.instance.revision).toBe(
      prior.items.find((i: GraphicUsage) => i.id === item.id).instance
        .revision + 1,
    );
    expect(after.cuesheet.fieldVersions[item.id].overrides["title-color"]).toBe(
      item.revision,
    );
  }
  expect((await task(id)).status).toBe("applied");
  expect((await context(id)).needsReview).toBe(false);
  expect(
    (await preparation()).tasks.find((t) => t.id === id)?.needsReview,
  ).toBe(false);
  expect(
    (
      await pool.query(
        "SELECT kind FROM v2_authoring.design_task_results WHERE workspace_id=$1 AND task_id=$2 ORDER BY revision",
        [f.workspaceId, id],
      )
    ).rows.map((r) => r.kind),
  ).toEqual(["submission", "application"]);
  expect(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
        [f.workspaceId],
      )
    ).rows[0].count,
  ).toBe(0);
});
it("preserves submitted design and original conflict baseline through revision requests and comments, while reading latest input for the resubmission", async () => {
  const id = await create({ kind: "section", id: "section" });
  await submit(id);
  const initial = required((await task(id)).result);
  expect(
    (
      await post({
        command: "revise",
        taskId: id,
        expectedRevision: 3,
        body: "조금 더 밝게",
      })
    ).statusCode,
  ).toBe(200);
  await save((items) => {
    required(items[0]).data.values["title-field"] = "최신 입력";
    required(items[0]).data.revision++;
  });
  const c = await context(id),
    res = result(c);
  required(res.drafts[0]).instance.overrides["title-color"] = "#00ff00";
  expect(
    (
      await post(
        {
          command: "comment",
          taskId: id,
          expectedRevision: 4,
          body: "확인 중",
        },
        "other-editor",
      )
    ).statusCode,
  ).toBe(200);
  const saved = await post(
    { command: "submit", taskId: id, expectedRevision: 5, result: res },
    "other-editor",
  );
  expect(saved.statusCode, saved.body).toBe(200);
  const next = required((await task(id)).result);
  expect(next.id).not.toBe(initial.id);
  expect(next.baseline).toEqual(initial.baseline);
  expect(required(next.drafts[0]).data.values["title-field"]).toBe("최신 입력");
  expect(required((await context(id)).review).contentChanged).toBe(true);
  expect(
    (
      await pool.query(
        "SELECT count(*)::int n FROM v2_authoring.design_task_results WHERE workspace_id=$1 AND task_id=$2 AND kind='submission'",
        [f.workspaceId, id],
      )
    ).rows[0].n,
  ).toBe(2);
  await expect(
    pool.query(
      "UPDATE v2_authoring.design_task_results SET kind='recheck' WHERE workspace_id=$1 AND task_id=$2",
      [f.workspaceId, id],
    ),
  ).rejects.toThrow();
});
it("requires rechecking changed applied content under the latest stamp and keeps the completion history separate from current readiness", async () => {
  const id = await create({ kind: "section", id: "section" }),
    c = await submit(id);
  expect(
    (
      await post({
        command: "apply",
        taskId: id,
        expectedRevision: 3,
        stamp: required(c.review).stamp,
      })
    ).statusCode,
  ).toBe(200);
  const old = await context(id);
  await save((items) => {
    required(items[0]).data.values["title-field"] = "반영 후 변경";
    required(items[0]).data.revision++;
  });
  const updated = await context(id);
  expect(updated.needsReview).toBe(true);
  expect((await preparation()).tasks.find((t) => t.id === id)).toMatchObject({
    status: "applied",
    needsReview: true,
    appliedItemIds: ["one", "two"],
  });
  const mine = designTaskPageSchema.parse(
    (await req("GET", "/communication/tasks?subset=mine")).json(),
  );
  expect(mine.items[0]).toMatchObject({
    id,
    status: "applied",
    needsReview: true,
  });
  expect(
    (
      await post({
        command: "recheck",
        taskId: id,
        expectedRevision: 4,
        stamp: old.applicationStamp,
      })
    ).statusCode,
  ).toBe(409);
  const prior = await cue();
  expect(
    (
      await post({
        command: "recheck",
        taskId: id,
        expectedRevision: 4,
        stamp: updated.applicationStamp,
      })
    ).statusCode,
  ).toBe(200);
  expect(await cue()).toEqual(prior);
  expect((await context(id)).needsReview).toBe(false);
  expect(
    (await preparation()).tasks.find((t) => t.id === id)?.needsReview,
  ).toBe(false);
  expect(
    designTaskPageSchema.parse(
      (await req("GET", "/communication/tasks?subset=mine")).json(),
    ).items,
  ).toHaveLength(0);
});
it("returns a read-only current preparation source with live task status, exact cue order, actor/workspace boundary and actual asset grants", async () => {
  const before = await cue(),
    initial = await preparation("viewer");
  expect(initial).toMatchObject({
    workspaceId: f.workspaceId,
    actorId: "viewer",
    canUseAssets: true,
    items: before.items,
    tasks: [],
  });
  const id = await create(),
    working = await preparation("viewer");
  expect(working.tasks).toMatchObject([
    { id, status: "working", needsReview: false },
  ]);
  expect(working.cue.revision).toBe(initial.cue.revision);
  expect(working.stamp).not.toBe(initial.stamp);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='viewer'",
    [f.workspaceId],
  );
  const noAssets = await preparation("viewer");
  expect(noAssets.canUseAssets).toBe(false);
  expect(noAssets.stamp).not.toBe(working.stamp);
  expect(await cue()).toEqual(before);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY[]::text[] WHERE workspace_id=$1 AND actor_id='viewer'",
    [f.workspaceId],
  );
  expect(
    (await req("GET", "/cuesheets/cue/preparation", undefined, "viewer"))
      .statusCode,
  ).toBe(403);
  expect(
    (await req("GET", "/cuesheets/not-there/preparation")).statusCode,
  ).toBe(404);
  const other = await seedWorkspace(pool);
  expect(
    (
      await app.inject({
        method: "GET",
        url: `${other.base}/cuesheets/cue/preparation`,
        headers: { authorization: "Bearer fixture-editor" },
      })
    ).statusCode,
  ).toBe(404);
});
it("agrees with task context when inserting a section moves unchanged graphic documents to another section", async () => {
  const id = await create({ kind: "section", id: "section" }),
    c = await submit(id);
  expect(
    (
      await post({
        command: "apply",
        taskId: id,
        expectedRevision: 3,
        stamp: required(c.review).stamp,
      })
    ).statusCode,
  ).toBe(200);
  const before = await cue();
  const saved = await req("PUT", "/cuesheets/cue", {
    expectedRevision: before.cuesheet.revision,
    title: before.cuesheet.title,
    airDate: null,
    items: [
      before.items[0],
      newSection("cue", f.workspaceId, "interruption", "새 기사"),
      ...before.items.slice(1),
    ],
  });
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json().items.filter(isCuesheetGraphic)).toEqual(
    before.items.filter(isCuesheetGraphic),
  );
  expect((await context(id)).needsReview).toBe(true);
  expect(
    (await preparation()).tasks.find((t) => t.id === id)?.needsReview,
  ).toBe(true);
  expect((await task(id)).needsReview).toBe(true);
  expect(
    designTaskPageSchema
      .parse((await req("GET", "/communication/tasks?subset=mine")).json())
      .items.find((t) => t.id === id)?.needsReview,
  ).toBe(true);
});
it("rejects an unrelated graphic, hidden properties and a changed design including change-back tokens, then explicitly re-prepares without losing earlier submission", async () => {
  const id = await create(),
    current = await context(id),
    entry = required(
      current.items.filter(isCuesheetGraphic).find((i) => i.id === "one"),
    );
  const input = {
    designStamp: current.designStamp,
    baseline: [entry],
    drafts: [structuredClone(entry)],
  };
  const unrelated = required(
    current.items.filter(isCuesheetGraphic).find((item) => item.id === "two"),
  );
  expect(
    (
      await post(
        {
          command: "submit",
          taskId: id,
          expectedRevision: 2,
          result: { ...input, drafts: [unrelated] },
        },
        "other-editor",
      )
    ).statusCode,
  ).toBe(422);
  required(input.drafts[0]).instance.overrides.unpublished = "#ff0000";
  expect(
    (
      await post(
        { command: "submit", taskId: id, expectedRevision: 2, result: input },
        "other-editor",
      )
    ).statusCode,
  ).toBe(422);
  required(input.drafts[0]).instance.overrides = { "title-color": "#ff0000" };
  expect(
    (
      await post(
        { command: "submit", taskId: id, expectedRevision: 2, result: input },
        "other-editor",
      )
    ).statusCode,
  ).toBe(200);
  await save((items) => {
    required(items[0]).instance.overrides["title-color"] = "#0000ff";
    required(items[0]).instance.revision++;
  });
  await save((items) => {
    delete required(items[0]).instance.overrides["title-color"];
    required(items[0]).instance.revision++;
  });
  expect(required((await context(id)).review).error).toContain("바뀌었습니다");
  expect(
    (
      await post({
        command: "apply",
        taskId: id,
        expectedRevision: 3,
        stamp: required((await context(id)).review).stamp,
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await post({
        command: "revise",
        taskId: id,
        expectedRevision: 3,
        body: "최신 기준으로 작업",
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await post(
        { command: "prepare", taskId: id, expectedRevision: 4 },
        "other-editor",
      )
    ).statusCode,
  ).toBe(200);
  expect((await task(id)).result).toBeNull();
  const next = await context(id),
    nextEntry = required(
      next.items.filter(isCuesheetGraphic).find((i) => i.id === "one"),
    );
  const r = await post(
    {
      command: "submit",
      taskId: id,
      expectedRevision: 5,
      result: {
        designStamp: next.designStamp,
        baseline: [nextEntry],
        drafts: [nextEntry],
      },
    },
    "other-editor",
  );
  expect(r.statusCode, r.body).toBe(200);
  expect(
    (
      await pool.query(
        "SELECT count(*)::int n FROM v2_authoring.design_task_results WHERE workspace_id=$1 AND task_id=$2",
        [f.workspaceId, id],
      )
    ).rows[0].n,
  ).toBe(2);
});
it("does not unlock published locked layers and revokes result editing with current grants", async () => {
  const draft = structuredClone(f.draft);
  draft.id = randomUUID();
  draft.graphicId = randomUUID();
  draft.elementMetadata = draft.elementMetadata.map((node) => ({
    ...node,
    locked: true,
  }));
  expect((await req("POST", "/drafts", { draft })).statusCode).toBe(201);
  const published = await req("POST", `/drafts/${draft.id}/publish`, {
    expectedRevision: 1,
  });
  expect(published.statusCode, published.body).toBe(201);
  await save((items) => {
    for (const item of items)
      item.instance.definitionRef = {
        id: published.json().publication.definition.id,
        revision: 1,
      };
  });
  const id = await create(),
    c = await context(id),
    before = required(
      c.items.filter(isCuesheetGraphic).find((item) => item.id === "one"),
    ),
    changed = structuredClone(before);
  changed.instance.overrides["title-color"] = "#ff0000";
  const body = {
    command: "submit",
    taskId: id,
    expectedRevision: 2,
    result: {
      designStamp: c.designStamp,
      baseline: [before],
      drafts: [changed],
    },
  };
  expect((await post(body, "other-editor")).statusCode).toBe(422);
  expect((await task(id)).status).toBe("working");
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read','asset.use'] WHERE workspace_id=$1 AND actor_id='other-editor'",
    [f.workspaceId],
  );
  expect((await context(id, "other-editor")).canSubmit).toBe(false);
  expect(
    (
      await post(
        { ...body, result: { ...body.result, drafts: [before] } },
        "other-editor",
      )
    ).statusCode,
  ).toBe(403);
});
it("keeps all edits atomic and checks current designer/reviewer permissions, precise targets, deletion and task revisions", async () => {
  const id = await create({ kind: "section", id: "section" }),
    c = await context(id),
    body = {
      command: "submit",
      taskId: id,
      expectedRevision: 2,
      result: result(c),
    },
    before = await cue();
  expect((await post(body, "editor")).statusCode).toBe(403);
  expect((await post(body, "viewer")).statusCode).toBe(403);
  required(body.result.drafts[1]).instance.overrides.hidden = 2;
  expect((await post(body, "other-editor")).statusCode).toBe(422);
  expect(await cue()).toEqual(before);
  expect((await task(id)).status).toBe("working");
  delete required(body.result.drafts[1]).instance.overrides.hidden;
  expect((await post(body, "other-editor")).statusCode).toBe(200);
  const review = await context(id);
  expect(
    (
      await post(
        {
          command: "apply",
          taskId: id,
          expectedRevision: 3,
          stamp: required(review.review).stamp,
        },
        "other-editor",
      )
    ).statusCode,
  ).toBe(403);
  const record = await cue();
  expect(
    (
      await req("PUT", "/cuesheets/cue", {
        expectedRevision: record.cuesheet.revision,
        title: record.cuesheet.title,
        airDate: null,
        items: [],
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await post({
        command: "apply",
        taskId: id,
        expectedRevision: 3,
        stamp: required(review.review).stamp,
      })
    ).statusCode,
  ).toBe(403);
  expect((await task(id)).result).not.toBeNull();
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read','asset.use'] WHERE workspace_id=$1 AND actor_id='editor'",
    [f.workspaceId],
  );
  expect(
    (
      await post({
        command: "revise",
        taskId: id,
        expectedRevision: 3,
        body: "권한 없음",
      })
    ).statusCode,
  ).toBe(403);
});

it("rejects damaged or wrong-target task records in cue preparation as server integrity failures", async () => {
  const id = await create();
  const original = (
    await pool.query(
      "SELECT document FROM v2_authoring.design_tasks WHERE workspace_id=$1 AND id=$2",
      [f.workspaceId, id],
    )
  ).rows[0].document;
  for (const patch of [
    { id: randomUUID() },
    { cuesheetId: "wrong" },
    { revision: 0 },
  ]) {
    await pool.query(
      "UPDATE v2_authoring.design_tasks SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
      [f.workspaceId, id, JSON.stringify({ ...original, ...patch })],
    );
    const response = await req("GET", "/cuesheets/cue/preparation");
    expect(response.statusCode, response.body).toBe(503);
    expect(response.json()).toEqual({
      error: { code: "temporarily_unavailable" },
    });
  }
  await pool.query(
    "UPDATE v2_authoring.design_tasks SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
    [f.workspaceId, id, JSON.stringify(original)],
  );
  expect((await req("GET", "/cuesheets/cue/preparation")).statusCode).toBe(200);
});
