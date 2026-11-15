import { randomBytes, randomUUID } from "node:crypto";
import { managedMemberPageSchema } from "@webcg/contracts";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  checkOnboardingWire,
  writeOnboardingWireCoverage,
} from "../fixtures/onboarding-wire-contract";
import { fixtureDatabaseUrl } from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const owner: string = randomUUID(),
  member: string = randomUUID(),
  outsider: string = randomUUID();
const app = createApi({
  pool,
  authenticate: async (token) =>
    [owner, member, outsider].includes(token) ? { id: token } : null,
});
beforeAll(() => migrate(pool));
afterAll(async () => {
  writeOnboardingWireCoverage("member-management");
  await app.close();
  await pool.end();
});
async function request(
  path: string,
  body?: unknown,
  actor = owner,
  key = randomUUID(),
) {
  const response = await app.inject({
    method: body === undefined ? "GET" : "POST",
    url: `/api/v2${path}`,
    headers: { authorization: `Bearer ${actor}`, "idempotency-key": key },
    ...(body === undefined ? {} : { payload: body as object }),
  });
  checkOnboardingWire(
    body === undefined ? "GET" : "POST",
    `/api/v2${path}`,
    response,
  );
  return response;
}
async function setup() {
  const created = await request("/workspaces", {
    name: "구성원 시험",
    outlet: "시험 채널",
    jobRole: "producer",
  });
  expect(created.statusCode, created.body).toBe(200);
  const workspace = created.json().workspaceId as string;
  const base = `/workspaces/${workspace}`;
  const invite = async () => {
    const code = randomBytes(32).toString("hex");
    expect(
      (await request(`${base}/invitations`, { code, access: "contributor" }))
        .statusCode,
    ).toBe(200);
    return code;
  };
  expect(
    (
      await request(
        "/workspace-joins",
        { code: await invite(), jobRole: "designer" },
        member,
      )
    ).statusCode,
  ).toBe(200);
  const list = async () =>
    managedMemberPageSchema.parse(
      (await request(`${base}/member-management`)).json(),
    );
  const current = async () => {
    const found = (await list()).items.find((m) => m.actorId === member);
    if (!found) throw Error("missing_fixture_member");
    return found;
  };
  const body = (m: Awaited<ReturnType<typeof current>>) => ({
    expectedRevision: m.revision,
    expectedAuthorityRevision: m.authorityRevision,
    jobRole: "reporter",
    capabilities: ["draft.read", "asset.use"],
  });
  return { workspace, base, invite, list, current, body };
}

it("restricts management to the owner and protects the sole owner, including cross-workspace requests", async () => {
  const s = await setup(),
    m = await s.current();
  for (const actor of [member, outsider]) {
    expect(
      (await request(`${s.base}/member-management`, undefined, actor))
        .statusCode,
    ).toBe(403);
    expect(
      (await request(`${s.base}/member-management/${member}`, s.body(m), actor))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await request(
          `${s.base}/member-management/${member}/revoke`,
          {
            expectedRevision: m.revision,
            expectedAuthorityRevision: m.authorityRevision,
          },
          actor,
        )
      ).statusCode,
    ).toBe(403);
  }
  expect(
    (await request(`${s.base}/member-management/${owner}`, s.body(m)))
      .statusCode,
  ).toBe(403);
  expect(
    (
      await request(`${s.base}/member-management/${owner}/revoke`, {
        expectedRevision: 0,
        expectedAuthorityRevision: 0,
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        `/workspaces/missing/member-management/${member}`,
        s.body(m),
      )
    ).statusCode,
  ).toBe(403);
});

it("persists explicit capabilities separately from jobs and rechecks new API access immediately", async () => {
  const s = await setup(),
    m = await s.current();
  const changed = await request(
    `${s.base}/member-management/${member}`,
    s.body(m),
  );
  expect(changed.statusCode, changed.body).toBe(200);
  expect(await s.current()).toMatchObject({
    jobRole: "reporter",
    capabilities: ["draft.read", "asset.use"],
    revision: 1,
    authorityRevision: 1,
  });
  const session = (await request("/session", undefined, member)).json();
  expect(
    session.workspaces.find((w: { id: string }) => w.id === s.workspace)
      .capabilities,
  ).not.toContain("playout.rehearse");
  expect(
    (
      await request(
        `${s.base}/programs`,
        { id: "blocked", title: "권한 없음" },
        member,
      )
    ).statusCode,
  ).toBe(403);
});

it("detects two-owner-window edits, self job edits, and concurrent qualification changes", async () => {
  const s = await setup(),
    m = await s.current();
  const results = await Promise.all([
    request(`${s.base}/member-management/${member}`, s.body(m)),
    request(`${s.base}/member-management/${member}`, {
      ...s.body(m),
      jobRole: "producer",
    }),
  ]);
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  const latest = await s.current();
  expect(
    (
      await request(
        `${s.base}/my-job`,
        { jobRole: "engineer", expectedRevision: latest.revision },
        member,
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (await request(`${s.base}/member-management/${member}`, s.body(latest)))
      .statusCode,
  ).toBe(409);
  const beforeQualification = await s.current();
  // Models the existing independently versioned qualification writer.
  await pool.query(
    "UPDATE v2_authoring.memberships SET authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id=$2",
    [s.workspace, member],
  );
  expect(
    (
      await request(
        `${s.base}/member-management/${member}`,
        s.body(beforeQualification),
      )
    ).statusCode,
  ).toBe(409);
});

it("recovers a lost response, deduplicates exact requests and rejects changed-body replay", async () => {
  const s = await setup(),
    m = await s.current(),
    key = randomUUID();
  const body = s.body(m);
  const r = await request(
    `${s.base}/member-management/${member}`,
    body,
    owner,
    key,
  );
  expect(r.statusCode, r.body).toBe(200);
  expect(
    (await request(`${s.base}/operations/membership.manage/${key}`)).json(),
  ).toEqual({ status: "committed", result: r.json() });
  expect(
    (
      await request(`${s.base}/operations/membership.manage/${randomUUID()}`)
    ).json(),
  ).toEqual({ status: "unknown" });
  expect(
    (await request(`${s.base}/member-management/operations/${key}`)).json(),
  ).toEqual({ status: "committed", result: r.json() });
  expect(
    (
      await request(`${s.base}/member-management/${member}`, body, owner, key)
    ).json(),
  ).toEqual(r.json());
  expect(
    (
      await request(
        `${s.base}/member-management/${member}`,
        { ...body, jobRole: "engineer" },
        owner,
        key,
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await request(
        `${s.base}/member-management/operations/${key}`,
        undefined,
        member,
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(`${s.base}/member-management/operations/${randomUUID()}`)
    ).json(),
  ).toEqual({ status: "unknown" });
  expect(
    (
      await pool.query(
        "SELECT 1 FROM v2_authoring.audit WHERE workspace_id=$1 AND action='membership.manage' AND key=$2",
        [s.workspace, key],
      )
    ).rowCount,
  ).toBe(1);
});

it("revokes membership immediately, preserves materials, and rejoins with a fresh authority epoch", async () => {
  const s = await setup(),
    m = await s.current(),
    key = randomUUID();
  const body = {
    expectedRevision: m.revision,
    expectedAuthorityRevision: m.authorityRevision,
  };
  const outputId = randomUUID();
  expect(
    (
      await request(
        `${s.base}/output-clients`,
        { id: outputId, label: "보존할 출력 클라이언트", outlets: ["1TV"] },
        member,
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        `${s.base}/programs`,
        { id: "kept", title: "보존 자료" },
        member,
      )
    ).statusCode,
  ).toBe(201);
  const removed = await request(
    `${s.base}/member-management/${member}/revoke`,
    body,
    owner,
    key,
  );
  expect(removed.statusCode, removed.body).toBe(200);
  expect(
    (
      await pool.query(
        "SELECT revoked_at FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
        [s.workspace, member],
      )
    ).rows[0]?.revoked_at,
  ).not.toBeNull();
  expect(
    (
      await pool.query(
        "SELECT document->>'revoked' AS revoked FROM v2_authoring.output_clients WHERE workspace_id=$1 AND id=$2",
        [s.workspace, outputId],
      )
    ).rows[0]?.revoked,
  ).toBe("true");
  expect(
    (await request(`${s.base}/programs`, undefined, member)).statusCode,
  ).toBe(403);
  expect((await s.list()).items.some((m) => m.actorId === member)).toBe(false);
  expect(
    (await request("/session", undefined, member))
      .json()
      .workspaces.some((w: { id: string }) => w.id === s.workspace),
  ).toBe(false);
  expect(
    (await request(`${s.base}/programs`))
      .json()
      .items.some((p: { id: string }) => p.id === "kept"),
  ).toBe(true);
  expect(
    (
      await request(
        `${s.base}/member-management/${member}/revoke`,
        body,
        owner,
        key,
      )
    ).json(),
  ).toEqual(removed.json());
  expect(
    (
      await request(
        "/workspace-joins",
        { code: await s.invite(), jobRole: "designer" },
        member,
      )
    ).statusCode,
  ).toBe(200);
  const rejoined = await s.current();
  expect(rejoined.authorityRevision).toBeGreaterThan(m.authorityRevision);
  expect(rejoined.revision).toBeGreaterThan(removed.json().revision);
  expect(
    (await request(`${s.base}/member-management/${member}`, s.body(m)))
      .statusCode,
  ).toBe(409);
});

it("rejects unsupported grants and keeps management pagination complete", async () => {
  const s = await setup(),
    m = await s.current();
  for (const capabilities of [[], ["admin"], ["draft.read", "draft.read"]])
    expect(
      (
        await request(`${s.base}/member-management/${member}`, {
          ...s.body(m),
          capabilities,
        })
      ).statusCode,
    ).toBe(400);
  const first = (await request(`${s.base}/member-management?limit=1`)).json();
  const second = (
    await request(
      `${s.base}/member-management?limit=1&after=${encodeURIComponent(first.nextCursor)}`,
    )
  ).json();
  expect(
    new Set(
      [...first.items, ...second.items].map(
        (m: { actorId: string }) => m.actorId,
      ),
    ).size,
  ).toBe(2);
});
