import { randomUUID } from "node:crypto";
import {
  communicationNewsPageSchema,
  communicationNoticeDetailSchema,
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

const pool = createPool(fixtureDatabaseUrl()),
  app = createApi({ pool, authenticate: fixtureAuthentication });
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
const create = (
  title = "방송 안내",
  pinned = true,
  programId: string | null = null,
) => ({
  command: "create",
  title,
  body: "저장한 공지 내용",
  pinned,
  programId,
});
const post = (body: object, actor = "editor", key = randomUUID()) =>
  request("POST", "/communication/notices/commands", body, actor, key);
const feed = async (actor = "editor", q = "") =>
  communicationNewsPageSchema.parse(
    (await request("GET", `/communication/news${q}`, undefined, actor)).json(),
  );
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  writeCommunicationWireCoverage("notices");
  await app.close();
  await pool.end();
});

it("uses current authoring grants, targets only this workspace and preserves the author's own board without unread delivery", async () => {
  expect((await post(create(), "viewer")).statusCode).toBe(403);
  expect(
    (await post(create("다른 프로그램", false, "missing"))).statusCode,
  ).toBe(404);
  const result = await post(create("주말 공지", false, "weekend"));
  expect(result.statusCode).toBe(200);
  const id = result.json().noticeId;
  const own = await feed();
  expect(own.items).toHaveLength(1);
  expect(own.items[0]).toMatchObject({
    type: "notice",
    read: true,
    notice: {
      id,
      isAuthor: true,
      programTitle: "주말 프로그램",
      canManage: true,
    },
  });
  expect((await request("GET", "/communication/unread")).json().unread).toBe(0);
  const viewer = await feed("viewer");
  expect(viewer.items[0]).toMatchObject({
    read: false,
    notice: { canManage: false, isAuthor: false },
  });
  expect(
    (await request("GET", "/communication/unread", undefined, "viewer")).json()
      .unread,
  ).toBe(1);
  const detail = communicationNoticeDetailSchema.parse(
    (
      await request("GET", `/communication/notices/${id}`, undefined, "viewer")
    ).json(),
  );
  expect(detail.body).toBe("저장한 공지 내용");
  expect(
    (await request("PUT", `/communication/notices/${id}/read`, {}, "viewer"))
      .statusCode,
  ).toBe(200);
  expect(
    (await request("GET", "/communication/unread", undefined, "viewer")).json()
      .unread,
  ).toBe(0);
  const other = await seedWorkspace(pool);
  expect(
    (
      await app.inject({
        method: "GET",
        url: `${other.base}/communication/notices/${id}`,
        headers: { authorization: "Bearer fixture-editor" },
      })
    ).statusCode,
  ).toBe(404);
});
it("orders concurrent pin creates under the limit, unpins into the table, and never sends a second delivery", async () => {
  const responses = await Promise.all(
    Array.from({ length: 5 }, (_, i) => post(create(`동시 공지 ${i}`))),
  );
  expect(responses.filter((r) => r.statusCode === 200)).toHaveLength(3);
  expect(
    responses
      .filter((r) => r.statusCode === 409)
      .map((r) => r.json().error.code),
  ).toEqual(["communication_pin_limit", "communication_pin_limit"]);
  const board = await feed("viewer", "?unread=true");
  expect(board.pinned).toHaveLength(3);
  expect(board.items).toEqual([]);
  const first = board.pinned[0];
  if (first?.type !== "notice") throw Error("missing notice");
  expect(
    (
      await request(
        "GET",
        `/communication/news?item=${first.id}`,
        undefined,
        "viewer",
      )
    ).json().items[0].id,
  ).toBe(first.id);
  expect(
    (
      await post({
        command: "pin",
        noticeId: first.notice.id,
        expectedRevision: 1,
        pinned: false,
      })
    ).statusCode,
  ).toBe(200);
  const unpinned = await feed("viewer");
  expect(unpinned.pinned).toHaveLength(2);
  expect(unpinned.items).toHaveLength(1);
  expect(
    (await request("GET", "/communication/unread", undefined, "viewer")).json()
      .unread,
  ).toBe(3);
  expect(
    (
      await post({
        command: "pin",
        noticeId: first.notice.id,
        expectedRevision: 1,
        pinned: true,
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await post(
        {
          command: "pin",
          noticeId: first.notice.id,
          expectedRevision: 2,
          pinned: true,
        },
        "viewer",
      )
    ).statusCode,
  ).toBe(403);
});
it("replays the exact create and pin receipts, rejects changed keys and revocation, and audits once", async () => {
  const key = randomUUID(),
    body = create("응답 복구", false),
    first = await post(body, "editor", key);
  expect((await post(body, "editor", key)).json()).toEqual(first.json());
  expect(
    (await post({ ...body, title: "다른 요청" }, "editor", key)).statusCode,
  ).toBe(409);
  expect(
    (
      await request("GET", `/operations/communication.notice.write/${key}`)
    ).json(),
  ).toMatchObject({ status: "committed", result: first.json() });
  const pinKey = randomUUID(),
    pin = {
      command: "pin",
      noticeId: first.json().noticeId,
      expectedRevision: 1,
      pinned: true,
    },
    pinned = await post(pin, "editor", pinKey);
  expect(pinned.statusCode).toBe(200);
  expect((await post(pin, "editor", pinKey)).json()).toEqual(pinned.json());
  expect(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM v2_authoring.audit WHERE workspace_id=$1 AND action='communication.notice.write'",
          [fixture.workspaceId],
        )
      ).rows[0].count,
    ),
  ).toBe(2);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect((await post(body, "editor", key)).statusCode).toBe(403);
  expect(
    (await request("GET", `/operations/communication.notice.write/${key}`))
      .statusCode,
  ).toBe(403);
  expect(
    (await request("GET", `/communication/notices/${first.json().noticeId}`))
      .statusCode,
  ).toBe(200);
});
it("keeps pinned posts after read, and marks only the searched snapshot while later notices remain unread", async () => {
  await post(create("일치 첫 공지", true, "weekend"));
  await post(create("범위 밖", false));
  const snapshot = await feed("viewer", "?q=일치&target=program:weekend");
  await post(create("일치 늦은 공지", false, "weekend"));
  expect(
    (
      await request(
        "PUT",
        "/communication/news/read",
        { through: snapshot.through, q: "일치", target: "program:weekend" },
        "viewer",
      )
    ).statusCode,
  ).toBe(200);
  const latest = await feed("viewer", "?unread=true");
  expect(latest.pinned).toHaveLength(1);
  expect(latest.pinned[0]?.read).toBe(true);
  expect(latest.items).toHaveLength(2);
  expect(latest.items.every((n) => !n.read)).toBe(true);
  expect(
    (await request("GET", "/communication/unread", undefined, "viewer")).json()
      .unread,
  ).toBe(2);
});
it("adds asset announcements authored by me to the same feed without inventing an unread notification", async () => {
  const id = randomUUID();
  expect(
    (
      await request("POST", "/catalog/grid", {
        id,
        scope: "workspace",
        value: {
          kind: "grid",
          title: "뉴스 그리드",
          description: "",
          width: 1920,
          height: 1080,
          columns: 12,
          rows: 8,
          safePercent: 5,
        },
      })
    ).statusCode,
  ).toBe(201);
  const response = await request("POST", "/communication/commands", {
    command: "create",
    kind: "announcement",
    target: { kind: "grid", id, source: "catalog", revision: 1 },
    title: "내 자산 공지",
    body: "확인한 자산",
    effectiveDate: null,
  });
  expect(response.statusCode).toBe(200);
  const own = await feed();
  expect(own.items[0]).toMatchObject({
    type: "thread",
    read: true,
    event: "announcement",
    thread: { isAuthor: true },
  });
  expect(own.items[0]?.id).toMatch(/^authored:/);
  expect(
    (
      await request("GET", `/communication/news?item=${own.items[0]?.id}`)
    ).json().items,
  ).toHaveLength(1);
  expect((await request("GET", "/communication/unread")).json().unread).toBe(0);
  const viewer = await feed("viewer");
  expect(viewer.items[0]?.id).toMatch(/^thread:/);
  expect(viewer.items[0]?.read).toBe(false);
  await post(create("고정 안 된 공지", false));
  await post(create("고정 첫 공지", true));
  await post(create("고정 다음 공지", true));
  const summary = (
    await request("GET", "/communication/news/summary", undefined, "viewer")
  ).json();
  expect(summary.workspaceId).toBe(fixture.workspaceId);
  expect(summary.actorId).toBe("viewer");
  expect(summary.nextCursor).toBeNull();
  expect(summary.items).toHaveLength(3);
  expect(
    summary.items
      .slice(0, 2)
      .every(
        (n: { type: string; notice: { pinned: boolean } }) =>
          n.type === "notice" && n.notice.pinned,
      ),
  ).toBe(true);
  expect(summary.items[2]).toMatchObject({
    type: "thread",
    thread: { title: "내 자산 공지" },
    read: false,
  });
});
it("paginates tied microsecond timestamps including notices and own announcements without duplicates", async () => {
  await pool.query(
    `INSERT INTO v2_authoring.communication_notices(workspace_id,id,title,body,author_id,author_label,created_at) SELECT $1,gen_random_uuid(),'공지 '||g,'본문','editor','작성자','2026-10-06T00:00:00.000123Z'::timestamptz FROM generate_series(1,57) g`,
    [fixture.workspaceId],
  );
  const first = await feed();
  expect(first.items).toHaveLength(50);
  expect(first.nextCursor).not.toBeNull();
  const second = await feed("editor", `?before=${first.nextCursor}`);
  expect(second.items).toHaveLength(7);
  expect(second.nextCursor).toBeNull();
  expect(new Set([...first.items, ...second.items].map((n) => n.id)).size).toBe(
    57,
  );
  const at = JSON.parse(
    Buffer.from(first.nextCursor ?? "", "base64url").toString(),
  ).at;
  expect(at).toBe("2026-10-06T00:00:00.000123Z");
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
        [fixture.workspaceId, "communication.notice.write", key],
      );
    else
      await pool.query(
        "UPDATE v2_authoring.audit SET target_id=$4 WHERE workspace_id=$1 AND actor_id='editor' AND action=$2 AND key=$3",
        [fixture.workspaceId, "communication.notice.write", key, randomUUID()],
      );
    for (const response of [
      await request("GET", `/operations/communication.notice.write/${key}`),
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
          "communication.notice.write",
          key,
          JSON.stringify(result),
        ],
      );
  }
});

it("orders notice sequence allocation and feed cutoff by commit", async () => {
  const snapshot = await pausedCommunicationDelivery(
    pool,
    fixture.workspaceId,
    () => post(create("first", false)),
    () => request("GET", "/communication/news", undefined, "viewer"),
  );
  expect(snapshot.write.statusCode).toBe(200);
  expect(snapshot.read.statusCode).toBe(200);
  const through = snapshot.read.json().through;
  expect(through.notice).not.toBeNull();
  await post(create("late", false));
  expect(
    (await request("PUT", "/communication/news/read", { through }, "viewer"))
      .statusCode,
  ).toBe(200);
  const remaining = (await feed("viewer", "?unread=true")).items;
  expect(remaining).toHaveLength(1);
  expect(remaining[0]).toMatchObject({
    type: "notice",
    notice: { title: "late" },
    read: false,
  });
});
