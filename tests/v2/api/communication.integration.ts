import { randomUUID } from "node:crypto";
import {
  communicationNewsPageSchema,
  communicationThreadDetailSchema,
  prepareGraphicPublication,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { pausedCommunicationDelivery } from "../fixtures/communication-delivery-gate";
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

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({ pool, authenticate: fixtureAuthentication });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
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
    headers: {
      authorization: `Bearer fixture-${actor}`,
      "idempotency-key": key,
    },
  });
  checkCommunicationWire(method, fixture.base + path, response);
  const action = communicationReceiptAction(method, fixture.base + path);
  if (response.statusCode === 200 && action) {
    const url = `${fixture.base}/operations/${action}/${key}`;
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
  request("POST", "/communication/commands", body, actor, key);
const create = (target: object, kind = "question") => ({
  command: "create",
  target,
  kind,
  title: "변경 일정",
  body: "다음 버전의 적용일을 알려 주세요.",
  effectiveDate: null,
});
const catalog = async (scope = "workspace", kind = "grid") => {
  const id = randomUUID();
  const value = {
    kind,
    title: "테스트 대상",
    description: "",
    width: 1920,
    height: 1080,
    ...(kind === "grid"
      ? { columns: 12, rows: 8, safePercent: 5 }
      : { html: "<p>안내</p>" }),
  };
  expect(
    (await request("POST", `/catalog/${kind}`, { id, scope, value }))
      .statusCode,
  ).toBe(201);
  return { kind, id, source: "catalog", revision: 1 };
};
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  writeCommunicationWireCoverage("threads");
  await app.close();
  await pool.end();
});

it("keeps questions between the author and current manager; reading and resolution are independent", async () => {
  const target = await catalog();
  const first = await post(create(target), "viewer");
  expect(first.statusCode).toBe(200);
  const id = first.json().threadId;
  expect(
    (
      await request(
        "GET",
        `/communication/threads/${id}`,
        undefined,
        "other-editor",
      )
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await request("GET", "/communication/threads", undefined, "other-editor")
    ).json().items,
  ).toEqual([]);
  expect((await request("GET", "/communication/unread")).json().unread).toBe(1);
  expect(
    (
      await request("GET", "/communication/unread", undefined, "other-editor")
    ).json().unread,
  ).toBe(0);
  expect(
    (
      await post({
        command: "reply",
        threadId: id,
        expectedRevision: 1,
        body: "금요일 적용 예정입니다.",
      })
    ).json().revision,
  ).toBe(2);
  expect(
    (await request("GET", "/communication/unread", undefined, "viewer")).json()
      .unread,
  ).toBe(1);
  expect(
    (
      await request(
        "PUT",
        `/communication/threads/${id}/read`,
        { revision: 2 },
        "viewer",
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (await request("GET", "/communication/unread", undefined, "viewer")).json()
      .unread,
  ).toBe(0);
  expect(
    (
      await request("GET", `/communication/threads/${id}`, undefined, "viewer")
    ).json().thread.status,
  ).toBe("answered");
  expect(
    (
      await post(
        {
          command: "status",
          threadId: id,
          expectedRevision: 2,
          status: "resolved",
        },
        "viewer",
      )
    ).json().revision,
  ).toBe(3);
  expect(
    (
      await post({
        command: "reply",
        threadId: id,
        expectedRevision: 3,
        body: "추가 답변",
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await post(
        {
          command: "status",
          threadId: id,
          expectedRevision: 3,
          status: "waiting",
        },
        "viewer",
      )
    ).statusCode,
  ).toBe(200);
});

it("atomically deduplicates concurrent messages and notifications, rejects stale writes and rechecks revoked management", async () => {
  const target = await catalog(),
    key = randomUUID(),
    body = create(target, "announcement");
  const results = await Promise.all([
    post(body, "editor", key),
    post(body, "editor", key),
  ]);
  expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
  expect(results[0]?.json()).toEqual(results[1]?.json());
  const id = results[0]?.json().threadId;
  expect(
    (await request("GET", `/communication/threads/${id}`)).json().messages,
  ).toHaveLength(1);
  expect(
    (
      await request("GET", "/communication/notifications", undefined, "viewer")
    ).json().items,
  ).toHaveLength(1);
  expect(
    (await post({ ...body, title: "다른 본문" }, "editor", key)).statusCode,
  ).toBe(409);
  expect((await post(body, "other-editor")).statusCode).toBe(403);
  expect(
    (await request("GET", `/operations/communication.write/${key}`)).json()
      .result.threadId,
  ).toBe(id);
  const question = (await post(create(target), "viewer")).json().threadId;
  expect(
    (
      await post({
        command: "reply",
        threadId: question,
        expectedRevision: 1,
        body: "답변",
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await post({
        command: "reply",
        threadId: question,
        expectedRevision: 1,
        body: "낡은 답변",
      })
    ).statusCode,
  ).toBe(409);
  await pool.query(
    `UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'`,
    [fixture.workspaceId],
  );
  expect(
    (await request("GET", `/communication/threads/${question}`)).statusCode,
  ).toBe(404);
  expect((await post(body, "editor", key)).statusCode).toBe(403);
  expect((await request("GET", "/communication/unread")).json().unread).toBe(0);
});

it("never exposes private catalog conversations or alerts, including direct and recovery paths", async () => {
  const target = await catalog("private", "html"),
    key = randomUUID();
  const created = await post(create(target, "announcement"), "editor", key),
    id = created.json().threadId;
  expect(created.statusCode).toBe(200);
  for (const actor of ["viewer", "other-editor"]) {
    expect((await post(create(target), actor)).statusCode).toBe(404);
    expect(
      (await request("GET", `/communication/threads/${id}`, undefined, actor))
        .statusCode,
    ).toBe(404);
    expect(
      (
        await request("GET", "/communication/notifications", undefined, actor)
      ).json().items,
    ).toEqual([]);
    expect(
      (
        await request(
          "GET",
          `/operations/communication.write/${key}`,
          undefined,
          actor,
        )
      ).json().status,
    ).toBe("unknown");
  }
  const other = await seedWorkspace(pool);
  expect(
    (
      await app.inject({
        method: "GET",
        url: `${other.base}/communication/threads/${id}`,
        headers: { authorization: "Bearer fixture-editor" },
      })
    ).statusCode,
  ).toBe(404);
  await pool.query(
    `DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id='editor'`,
    [fixture.workspaceId],
  );
  expect(
    (await request("GET", `/operations/communication.write/${key}`)).statusCode,
  ).toBe(403);
});

it("shares graphic identity across draft and library while keeping private draft discussions private after publication", async () => {
  const d = fixture.draft;
  await pool.query(
    `INSERT INTO v2_authoring.drafts(workspace_id,id,graphic_id,revision,document,access_scope,owner_actor_id) VALUES($1,$2,$3,1,$4::jsonb,'private','editor')`,
    [fixture.workspaceId, d.id, d.graphicId, JSON.stringify(d)],
  );
  const target = {
    kind: "graphic",
    id: d.graphicId,
    source: "draft",
    revision: 1,
  };
  const privateThread = await post(create(target, "announcement"));
  expect(privateThread.statusCode).toBe(200);
  const publication = prepareGraphicPublication(d, 1, 1);
  await pool.query(
    `INSERT INTO v2_authoring.publications(workspace_id,graphic_id,revision,source_draft_id,source_draft_revision,actor_id,document) VALUES($1,$2,1,$3,1,'editor',$4::jsonb)`,
    [fixture.workspaceId, d.graphicId, d.id, JSON.stringify(publication)],
  );
  const published = await post(
    create({ ...target, source: "publication" }, "announcement"),
  );
  expect(published.statusCode).toBe(200);
  const path = `/communication/threads?targetKind=graphic&targetId=${encodeURIComponent(d.graphicId)}`;
  const own = (await request("GET", path)).json().items;
  expect(own).toHaveLength(2);
  const other = (await request("GET", path, undefined, "viewer")).json().items;
  expect(other.map((t: { id: string }) => t.id)).toEqual([
    published.json().threadId,
  ]);
  expect(
    (
      await request(
        "GET",
        `/communication/threads/${privateThread.json().threadId}`,
        undefined,
        "viewer",
      )
    ).statusCode,
  ).toBe(404);
  expect(
    (await request("GET", "/communication/unread", undefined, "viewer")).json()
      .unread,
  ).toBe(1);
  const question = (
    await post(create({ ...target, source: "publication" }), "viewer")
  ).json().threadId;
  expect(
    (await request("GET", `/communication/threads/${question}`)).statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        "GET",
        `/communication/threads/${question}`,
        undefined,
        "other-editor",
      )
    ).statusCode,
  ).toBe(404);
});

it("delivers graphic/grid/HTML news to current readers and links the exact product target; reading does not resolve", async () => {
  const grid = await catalog(),
    html = await catalog("workspace", "html");
  const announcement = await post(create(grid, "announcement"));
  const question = await post(create(html), "viewer");
  expect(announcement.statusCode).toBe(200);
  expect(question.statusCode).toBe(200);
  const answered = await post({
    command: "reply",
    threadId: question.json().threadId,
    expectedRevision: 1,
    body: "HTML 단계는 그대로 유지합니다.",
  });
  expect(answered.statusCode).toBe(200);
  const response = await request(
    "GET",
    "/communication/news",
    undefined,
    "viewer",
  );
  expect(response.statusCode, response.body).toBe(200);
  const news = communicationNewsPageSchema.parse(response.json());
  expect(news.items).toHaveLength(2);
  expect(news.items.every((n) => n.type === "thread")).toBe(true);
  expect(news.through.playout).toBeNull();
  expect(news.actorId).toBe("viewer");
  const detail = await request(
    "GET",
    `/communication/threads/${question.json().threadId}`,
    undefined,
    "viewer",
  );
  const value = communicationThreadDetailSchema.parse(detail.json());
  expect(value.context.href).toContain("/html-graphics/?");
  expect(
    new URL(value.context.href, "https://webcg.invalid").searchParams.get(
      "item",
    ),
  ).toBe(html.id);
  expect(
    (
      await request(
        "PUT",
        "/communication/news/read",
        { through: news.through },
        "viewer",
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        "GET",
        "/communication/news?unread=true",
        undefined,
        "viewer",
      )
    ).json().items,
  ).toEqual([]);
  expect(
    (
      await request(
        "GET",
        `/communication/threads/${value.thread.id}`,
        undefined,
        "viewer",
      )
    ).json().thread.status,
  ).toBe("answered");
  expect(
    (
      await request("GET", "/communication/news", undefined, "other-editor")
    ).json().items,
  ).toHaveLength(1);
  expect(
    (
      await request(
        "GET",
        `/communication/news?target=html:${html.id}`,
        undefined,
        "viewer",
      )
    ).json().items,
  ).toHaveLength(1);
  expect(
    (
      await request(
        "GET",
        `/communication/news?item=${encodeURIComponent(news.items.find((n) => n.type === "thread" && n.thread.target.id === grid.id)?.id ?? "")}`,
        undefined,
        "other-editor",
      )
    ).json().items,
  ).toEqual([]);
});

it("paginates deliveries with preserved microseconds and bulk read leaves later replies unread", async () => {
  const target = await catalog();
  const response = await post(create(target), "viewer");
  const id = response.json().threadId;
  for (let revision = 1; revision <= 52; revision++)
    expect(
      (
        await post({
          command: "reply",
          threadId: id,
          expectedRevision: revision,
          body: `답변 ${revision}`,
        })
      ).statusCode,
    ).toBe(200);
  // Put the page boundary inside one millisecond. A millisecond-only cursor loses rows here.
  await pool.query(
    `WITH ordered AS (SELECT id,row_number() OVER(ORDER BY id) AS position FROM v2_authoring.communication_notifications WHERE workspace_id=$1 AND actor_id='viewer') UPDATE v2_authoring.communication_notifications n SET created_at='2026-10-05T01:00:00Z'::timestamptz + o.position * interval '1 microsecond' FROM ordered o WHERE n.id=o.id`,
    [fixture.workspaceId],
  );
  const first = communicationNewsPageSchema.parse(
    (await request("GET", "/communication/news", undefined, "viewer")).json(),
  );
  expect(first.items).toHaveLength(50);
  expect(first.nextCursor).not.toBeNull();
  const second = communicationNewsPageSchema.parse(
    (
      await request(
        "GET",
        `/communication/news?before=${first.nextCursor}`,
        undefined,
        "viewer",
      )
    ).json(),
  );
  expect(second.items).toHaveLength(2);
  expect(new Set([...first.items, ...second.items].map((n) => n.id)).size).toBe(
    52,
  );
  expect(
    (
      await request(
        "GET",
        "/communication/news?before=not_a_cursor",
        undefined,
        "viewer",
      )
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await post({
        command: "reply",
        threadId: id,
        expectedRevision: 53,
        body: "조회 후 도착한 답변",
      })
    ).statusCode,
  ).toBe(200);
  const body = { through: first.through };
  expect(
    (await request("PUT", "/communication/news/read", body, "viewer"))
      .statusCode,
  ).toBe(200);
  expect(
    (await request("PUT", "/communication/news/read", body, "viewer"))
      .statusCode,
  ).toBe(200);
  const unread = communicationNewsPageSchema.parse(
    (
      await request(
        "GET",
        "/communication/news?unread=true",
        undefined,
        "viewer",
      )
    ).json(),
  );
  expect(unread.items).toHaveLength(1);
  expect(
    unread.items[0]?.type === "thread" && unread.items[0].notificationRevision,
  ).toBe(54);
  expect(
    (
      await request("GET", `/communication/threads/${id}`, undefined, "viewer")
    ).json().thread.status,
  ).toBe("answered");
  expect(
    (
      await request(
        "PUT",
        `/communication/threads/${id}/read`,
        { revision: 53 },
        "viewer",
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        "GET",
        "/communication/news?unread=true",
        undefined,
        "viewer",
      )
    ).json().items,
  ).toHaveLength(1);
  await pool.query(
    `UPDATE v2_authoring.memberships SET capabilities=ARRAY[]::text[] WHERE workspace_id=$1 AND actor_id='viewer'`,
    [fixture.workspaceId],
  );
  expect(
    (await request("GET", "/communication/news", undefined, "viewer"))
      .statusCode,
  ).toBe(403);
  expect(
    (await request("PUT", "/communication/news/read", body, "viewer"))
      .statusCode,
  ).toBe(403);
});

it("rejects receipt/audit corruption on recovery and identical retry", async () => {
  const body = create(await catalog()),
    key = randomUUID();
  const saved = await post(body, "editor", key);
  expect(saved.statusCode).toBe(200);
  const result = saved.json();
  for (const change of ["result", "audit"]) {
    if (change === "result")
      await pool.query(
        "UPDATE v2_authoring.operations SET result=jsonb_set(result,'{revision}','999'::jsonb) WHERE workspace_id=$1 AND actor_id='editor' AND action=$2 AND key=$3",
        [fixture.workspaceId, "communication.write", key],
      );
    else
      await pool.query(
        "UPDATE v2_authoring.audit SET target_id=$4 WHERE workspace_id=$1 AND actor_id='editor' AND action=$2 AND key=$3",
        [fixture.workspaceId, "communication.write", key, randomUUID()],
      );
    for (const response of [
      await request("GET", `/operations/communication.write/${key}`),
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
        [
          fixture.workspaceId,
          "communication.write",
          key,
          JSON.stringify(result),
        ],
      );
  }
});

it("exposes current resource context and acknowledges only the actor's notification without resolving the question", async () => {
  const target = await catalog();
  const query = new URLSearchParams({
    kind: target.kind,
    id: target.id,
    source: target.source,
    revision: String(target.revision),
  });
  const context = await request("GET", `/communication/context?${query}`);
  expect(context.statusCode, context.body).toBe(200);
  expect(context.json()).toMatchObject({
    target,
    scope: "workspace",
    canManage: true,
  });
  const threadId = (await post(create(target), "viewer")).json().threadId;
  const notification = (
    await request("GET", "/communication/notifications")
  ).json().items[0];
  expect(notification.thread.id).toBe(threadId);
  expect(
    (
      await request(
        "PUT",
        `/communication/notifications/${notification.id}/read`,
        undefined,
        "other-editor",
      )
    ).statusCode,
  ).toBe(404);
  for (let i = 0; i < 2; i++) {
    const response = await request(
      "PUT",
      `/communication/notifications/${notification.id}/read`,
    );
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ read: true });
  }
  expect(
    (await request("GET", `/communication/threads/${threadId}`)).json().thread
      .status,
  ).toBe("waiting");
  expect((await request("GET", "/communication/unread")).json().unread).toBe(0);
});

it("orders thread delivery and unified feed cutoffs by commit", async () => {
  const target = await catalog();
  const snapshot = await pausedCommunicationDelivery(
    pool,
    fixture.workspaceId,
    () => post(create(target, "announcement")),
    () => request("GET", "/communication/news", undefined, "viewer"),
  );
  expect(snapshot.write.statusCode).toBe(200);
  expect(snapshot.read.statusCode).toBe(200);
  const through = snapshot.read.json().through;
  expect(through.thread).not.toBeNull();
  await post(create(target, "announcement"));
  expect(
    (await request("PUT", "/communication/news/read", { through }, "viewer"))
      .statusCode,
  ).toBe(200);
  const remaining = (
    await request("GET", "/communication/news?unread=true", undefined, "viewer")
  ).json().items;
  expect(remaining).toHaveLength(1);
  expect(BigInt(remaining[0].id.split(":")[1]) > BigInt(through.thread)).toBe(
    true,
  );
});
