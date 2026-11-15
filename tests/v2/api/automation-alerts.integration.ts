import { createHash } from "node:crypto";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { alertStateSchema, canonicalJson } from "@webcg/contracts";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { assertActiveAlert } from "../../../apps/api/src/automation-alerts";
import { createPool, migrate, transaction } from "../../../apps/api/src/db";
import { WebCgApi } from "../../../apps/mcp/src/api-client";
import { createWebCgMcp } from "../../../apps/mcp/src/server";
import {
  checkAutomationWire,
  writeAutomationWireCoverage,
} from "../fixtures/automation-wire-contract";
import { mcpData } from "../fixtures/mcp-result";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({ pool, authenticate: fixtureAuthentication });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const message = (
  version = 1,
  kind: "initial" | "correction" | "cancel" = "initial",
) => ({
  source: "fixture-provider",
  eventId: "event / 한글",
  messageId: `message-${version}`,
  version,
  kind,
  referencesVersion: kind === "initial" ? null : version - 1,
  issuedAt: new Date(Date.now() - 2000).toISOString(),
  effectiveAt: new Date(Date.now() - 1000).toISOString(),
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  mode: "test",
  regions: ["서울"],
  title: "시험 사건",
  inputs: { headline: `입력 ${version}` },
  raw: `원문 ${version}`,
});
const req = async (
  method: "GET" | "POST",
  query = "",
  payload?: object,
  actor = "editor",
) => {
  const response = await app.inject({
    method,
    url: `${fixture.base}/automation/alerts${query}`,
    headers: { authorization: `Bearer fixture-${actor}` },
    ...(payload ? { payload } : {}),
  });
  checkAutomationWire(
    method,
    `${fixture.base}/automation/alerts${query}`,
    response,
  );
  return response;
};
const query = (extra = "") =>
  `?source=fixture-provider&eventId=${encodeURIComponent("event / 한글")}${extra}`;
const ingest = async (body = message()) => {
  const r = await req("POST", "", body);
  expect(r.statusCode, r.body).toBe(200);
  return alertStateSchema.parse(r.json());
};
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id IN ('editor','other-editor')",
    [fixture.workspaceId],
  );
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  writeAutomationWireCoverage("alerts");
  await app.close();
  await pool.end();
});

it("stores an immutable original and hashes; exact replay returns the original received time", async () => {
  const body = message();
  const first = await ingest(body);
  const replay = await ingest(body);
  expect(replay).toMatchObject({ state: "active", snapshot: first.snapshot });
  expect(first.snapshot.rawHash).toBe(
    createHash("sha256").update(body.raw).digest("hex"),
  );
  expect(first.snapshot.inputHash).toBe(
    createHash("sha256").update(canonicalJson(body.inputs)).digest("hex"),
  );
  expect((await req("GET", query())).json().snapshot).toEqual(first.snapshot);
  const counts = await pool.query(
    "SELECT count(*) FROM v2_authoring.automation_alert_snapshots WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(counts.rows[0].count).toBe("1");
});
it("rejects changed content, reused provider message IDs and reused event versions atomically", async () => {
  const body = message();
  await ingest(body);
  for (const changed of [
    { ...body, raw: "changed" },
    { ...body, eventId: "different event" },
    { ...body, messageId: "different-message" },
  ]) {
    const r = await req("POST", "", changed);
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("idempotency_conflict");
  }
  expect((await req("GET", query())).json().latestVersion).toBe(1);
});
it("uses provider versions, not arrival time, and pages history without skipping versions", async () => {
  const third = await ingest(message(3, "correction"));
  const second = await ingest(message(2, "correction"));
  const first = await ingest(message());
  expect(third.state).toBe("active");
  expect(second.state).toBe("superseded");
  expect(first.state).toBe("superseded");
  const p1 = (await req("GET", `/history${query("&limit=2")}`)).json();
  expect(
    p1.items.map((v: { message: { version: number } }) => v.message.version),
  ).toEqual([3, 2]);
  expect(p1.nextBeforeVersion).toBe(2);
  const p2 = (
    await req("GET", `/history${query("&beforeVersion=2&limit=2")}`)
  ).json();
  expect(
    p2.items.map((v: { message: { version: number } }) => v.message.version),
  ).toEqual([1]);
  expect(p2.nextBeforeVersion).toBeNull();
  expect((await req("GET", query("&version=1"))).json().snapshot).toEqual(
    first.snapshot,
  );
});
it("preserves a cancellation arriving before the original; later updates cannot silently revive it", async () => {
  await ingest(message(3, "cancel"));
  expect((await ingest(message())).state).toBe("cancelled");
  expect(await ingest(message(4, "correction"))).toMatchObject({
    state: "cancelled",
    latestVersion: 4,
    cancelledVersion: 3,
  });
  expect((await req("GET", query("&version=1"))).json().state).toBe(
    "cancelled",
  );
});
it("an older cancellation also prevents revival after a newer correction already arrived", async () => {
  await ingest(message(4, "correction"));
  const cancelled = await ingest(message(2, "cancel"));
  expect(cancelled).toMatchObject({
    state: "cancelled",
    latestVersion: 4,
    cancelledVersion: 2,
  });
});
it("computes future validity and expiry on every read, without changing original snapshots", async () => {
  const body = message();
  const first = await ingest(body);
  const original = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(original + 600_001);
  expect((await req("GET", query())).json()).toMatchObject({
    state: "expired",
    snapshot: first.snapshot,
  });
  vi.restoreAllMocks();
  const scheduled = message(2, "correction");
  scheduled.effectiveAt = new Date(Date.now() + 60_000).toISOString();
  expect((await ingest(scheduled)).state).toBe("scheduled");
});
it("rejects invalid causal references, validity windows, modes and excessively large UTF-8 input", async () => {
  const body = message();
  for (const changed of [
    { ...body, referencesVersion: 1 },
    { ...body, version: 2 },
    { ...body, kind: "correction" },
    { ...body, kind: "cancel", referencesVersion: 1 },
    { ...body, expiresAt: body.effectiveAt },
    { ...body, mode: "broadcast" },
  ])
    expect((await req("POST", "", changed)).statusCode).toBe(400);
  expect(
    (await req("POST", "", { ...body, raw: "가".repeat(100_000) })).statusCode,
  ).toBe(413);
});
it("isolates actor records and requires current preparation permissions on ingestion", async () => {
  await ingest();
  expect(
    (await req("GET", query(), undefined, "other-editor")).statusCode,
  ).toBe(404);
  expect(
    (await req("POST", "", message(2, "correction"), "viewer")).statusCode,
  ).toBe(403);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect((await req("POST", "", message(2, "correction"))).statusCode).toBe(
    403,
  );
  expect((await req("GET", query())).statusCode).toBe(200);
});
it("concurrent exact copies collapse to one immutable message", async () => {
  const body = message();
  const replies = await Promise.all([ingest(body), ingest(body), ingest(body)]);
  expect(new Set(replies.map((r) => r.snapshot.receivedAt)).size).toBe(1);
});
it("current-event checks hold a shared head lock through business commit", async () => {
  const first = await ingest();
  const scope = { workspaceId: fixture.workspaceId, actorId: "editor" };
  const blocker = await pool.connect();
  await blocker.query("BEGIN");
  try {
    await assertActiveAlert(blocker, scope, first.snapshot.message);
    // Use an explicit low lock timeout on a second connection, rather than timing
    // an HTTP promise: PostgreSQL itself proves the correction cannot pass.
    const writer = await pool.connect();
    try {
      await writer.query("BEGIN");
      await writer.query("SET LOCAL lock_timeout='100ms'");
      await expect(
        writer.query(
          "UPDATE v2_authoring.automation_alert_heads SET latest_version=2 WHERE workspace_id=$1",
          [fixture.workspaceId],
        ),
      ).rejects.toMatchObject({ code: "55P03" });
      await writer.query("ROLLBACK");
    } finally {
      writer.release();
    }
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
  await ingest(message(2, "cancel"));
  await expect(
    transaction(pool, (c) =>
      assertActiveAlert(c, scope, first.snapshot.message),
    ),
  ).rejects.toMatchObject({ code: "automation_alert_inactive" });
});

it("never changes an event from exercise/test to actual through a correction", async () => {
  await ingest();
  const r = await req("POST", "", {
    ...message(2, "correction"),
    mode: "actual",
  });
  expect(r.statusCode).toBe(409);
  expect(r.json().error.code).toBe("identity_conflict");
});
it("MCP ingests and reads history through the API, recovering a lost reply by the same provider identity", async () => {
  let lose = true;
  const api = new WebCgApi(
    {
      apiOrigin: "https://fixture.test",
      credentialFile: "/unused",
      workspaceIds: [fixture.workspaceId],
      allowLocalHttp: false,
    },
    async (input, init) => {
      const url = new URL(String(input));
      const r = await app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST",
        url: url.pathname + url.search,
        headers: Object.fromEntries(new Headers(init?.headers)),
        ...(init?.body ? { payload: JSON.parse(String(init.body)) } : {}),
      });
      if (lose && init?.method === "POST" && r.statusCode === 200) {
        lose = false;
        throw Error("reply lost");
      }
      return new Response(r.body, { status: r.statusCode });
    },
    async () => ({
      version: 1,
      apiOrigin: "https://fixture.test",
      actorId: "editor",
      accessToken: "fixture-editor",
      expiresAt: Date.now() + 60000,
    }),
  );
  const server = createWebCgMcp(api),
    client = new Client({ name: "alert-integration", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await client.connect(ct);
  const call = (name: string, args: object) =>
    client.callTool({
      name,
      arguments: { workspaceId: fixture.workspaceId, ...args },
    });
  try {
    const body = { ...message(), messageId: "외부 메시지 / 1" };
    const lost = await call("webcg_ingest_alert", { message: body });
    expect(lost.isError).toBe(true);
    expect(JSON.stringify(lost)).toContain("alert_outcome_unknown");
    const recovered = mcpData(
      await call("webcg_get_alert", {
        source: body.source,
        eventId: body.eventId,
        version: 1,
      }),
    );
    expect(recovered.state).toBe("active");
    expect(
      mcpData(await call("webcg_ingest_alert", { message: body })).snapshot,
    ).toEqual(recovered.snapshot);
    const history = mcpData(
      await call("webcg_list_alert_history", {
        source: body.source,
        eventId: body.eventId,
      }),
    );
    expect(history.items).toHaveLength(1);
    expect(JSON.stringify(history)).not.toContain("fixture-editor");
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect(
      (await call("webcg_ingest_alert", { message: message(2, "cancel") }))
        .isError,
    ).toBe(true);
  } finally {
    await client.close();
    await server.close();
  }
});
