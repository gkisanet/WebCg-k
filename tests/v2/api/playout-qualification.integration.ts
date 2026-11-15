import { randomBytes, randomUUID } from "node:crypto";
import { authoringCapabilities } from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  checkProjectWorkflowWire,
  writeProjectWorkflowWireCoverage,
} from "../fixtures/project-workflow-wire-contract";
import { fixtureDatabaseUrl } from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const actors: string[] = Array.from({ length: 4 }, () => randomUUID());
const [owner, designer, viewer, outsider] = actors as [
  string,
  string,
  string,
  string,
];
const options = {
  pool,
  authenticate: async (token: string) =>
    actors.includes(token) ? { id: token } : null,
};
const app = createApi(options);
let workspaceId: string;
const designCaps = ["draft.read", "draft.edit", "graphic.publish", "asset.use"];
const readCaps = ["draft.read", "asset.use"];
const base = () => `/api/v2/workspaces/${workspaceId}`;
const path = () => `${base()}/rehearsal-operators`;
const headers = (actor = owner, key = randomUUID()) => ({
  authorization: `Bearer ${actor}`,
  "idempotency-key": key,
});
const set = async (
  actorId = designer,
  allowed = true,
  expectedRevision = 0,
  actor = owner,
  key = randomUUID(),
  server = app,
) => {
  const options = {
    method: "PUT" as const,
    url: `${path()}/${encodeURIComponent(actorId)}`,
    headers: headers(actor, key),
    payload: { allowed, expectedRevision },
  };
  const response = await server.inject(options);
  checkProjectWorkflowWire("PUT", options.url, response);
  return response;
};
const directory = async (actor = owner, query = "", server = app) => {
  const options = {
    url: path() + query,
    headers: headers(actor),
  };
  const response = await server.inject(options);
  checkProjectWorkflowWire("GET", options.url, response);
  return response;
};
const receipt = async (key: string, actor = owner, server = app) => {
  const options = {
    url: `${base()}/operations/membership.rehearsal/${key}`,
    headers: headers(actor),
  };
  const response = await server.inject(options);
  checkProjectWorkflowWire("GET", options.url, response);
  return response;
};
const memberOptional = async (actorId = designer) =>
  (
    await pool.query<{
      capabilities: string[];
      authority_revision: string;
      job_role: string;
    }>(
      "SELECT capabilities,authority_revision::text,job_role FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
      [workspaceId, actorId],
    )
  ).rows[0];
const member = async (actorId = designer) => {
  const row = await memberOptional(actorId);
  if (!row) throw Error("Expected fixture membership");
  return row;
};
const counts = async () =>
  (
    await pool.query(
      `SELECT
   (SELECT count(*)::int FROM v2_authoring.operations WHERE workspace_id=$1 AND action='membership.rehearsal') AS operations,
   (SELECT count(*)::int FROM v2_authoring.audit WHERE workspace_id=$1 AND action='membership.rehearsal') AS audits`,
      [workspaceId],
    )
  ).rows[0];

beforeAll(() => migrate(pool));
beforeEach(async () => {
  workspaceId = `qualification-${randomUUID()}`;
  await pool.query(
    "INSERT INTO v2_authoring.workspaces(id,name,outlet,owner_actor_id) VALUES($1,'리허설 자격 검증','검증 매체',$2)",
    [workspaceId, owner],
  );
  for (const [actor, caps, jobRole, label] of [
    [owner, [...authoringCapabilities], "engineer", "공간 관리자"],
    [designer, designCaps, "other", "제작 참여자"],
    [viewer, readCaps, "reporter", "열람 참여자"],
  ] as const)
    await pool.query(
      "INSERT INTO v2_authoring.memberships(workspace_id,actor_id,capabilities,job_role,actor_label) VALUES($1,$2,$3,$4,$5)",
      [workspaceId, actor, caps, jobRole, label],
    );
});
afterAll(async () => {
  writeProjectWorkflowWireCoverage("qualification");
  await app.close();
  await pool.end();
});

describe("additional web output qualification", () => {
  it("does not infer eligibility from other jobs, viewer membership or workspace ownership", async () => {
    const response = await directory();
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().items).toHaveLength(3);
    for (const row of response.json().items) {
      expect(row.allowed).toBe(false);
      expect(row.authorityRevision).toBe(0);
      expect(row).not.toHaveProperty("capabilities");
      expect(row).not.toHaveProperty("canManage");
    }
    expect((await member()).capabilities).toEqual(designCaps);
    expect((await member(viewer)).capabilities).toEqual(readCaps);
    expect((await member(owner)).capabilities).toEqual([
      ...authoringCapabilities,
    ]);
  });

  it("grants a designer rehearsal eligibility without requiring or granting project editing or live authority", async () => {
    const response = await set();
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({
      qualification: {
        workspaceId,
        actorId: designer,
        allowed: true,
        authorityRevision: 1,
      },
    });
    expect((await member()).capabilities).toEqual([
      ...designCaps,
      "playout.rehearse",
    ]);
    expect((await member()).capabilities).not.toContain("playout.edit");
    expect((await member()).capabilities).not.toContain("playout.live");
    const session = await app.inject({
      url: "/api/v2/session",
      headers: headers(designer),
    });
    expect(
      session
        .json()
        .workspaces.find((w: { id: string }) => w.id === workspaceId)
        .capabilities,
    ).toContain("playout.rehearse");
    const audit = await pool.query(
      "SELECT actor_id,target_id,before_revision::text,after_revision::text,changed_sections FROM v2_authoring.audit WHERE workspace_id=$1 AND action='membership.rehearsal'",
      [workspaceId],
    );
    expect(audit.rows).toEqual([
      {
        actor_id: owner,
        target_id: designer,
        before_revision: "0",
        after_revision: "1",
        changed_sections: ["capabilities.playout.rehearse"],
      },
    ]);
    expect(await counts()).toEqual({ operations: 1, audits: 1 });
  });

  it("may explicitly qualify a current reader while preserving its read-only authoring capabilities", async () => {
    expect((await set(viewer)).statusCode).toBe(200);
    expect((await member(viewer)).capabilities).toEqual([
      ...readCaps,
      "playout.rehearse",
    ]);
    expect((await member(viewer)).capabilities).not.toContain("draft.edit");
    expect((await set(designer, true, 0, viewer)).statusCode).toBe(403);
  });

  it("revokes only rehearsal permission and advances authority CAS without changing job or other capabilities", async () => {
    await set();
    const response = await set(designer, false, 1);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().qualification).toMatchObject({
      allowed: false,
      authorityRevision: 2,
    });
    expect(await member()).toEqual({
      capabilities: designCaps,
      authority_revision: "2",
      job_role: "other",
    });
    const listed = (await directory())
      .json()
      .items.find((r: { actorId: string }) => r.actorId === designer);
    expect(listed).toMatchObject({ allowed: false, authorityRevision: 2 });
  });

  it("same-key concurrent retries grant once and return the exact historical receipt", async () => {
    const key = randomUUID();
    const results = await Promise.all([
      set(designer, true, 0, owner, key),
      set(designer, true, 0, owner, key),
    ]);
    expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(results[0].json()).toEqual(results[1].json());
    expect((await member()).authority_revision).toBe("1");
    expect(await counts()).toEqual({ operations: 1, audits: 1 });
    const confirmed = await receipt(key);
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(confirmed.json()).toMatchObject({
      status: "committed",
      action: "membership.rehearsal",
      key,
      result: results[0].json(),
    });
  });

  it("receipt retries after revoke do not recreate a later removed permission", async () => {
    const key = randomUUID();
    const granted = await set(designer, true, 0, owner, key);
    await set(designer, false, 1);
    expect((await set(designer, true, 0, owner, key)).json()).toEqual(
      granted.json(),
    );
    expect((await receipt(key)).json().result).toEqual(granted.json());
    expect((await member()).capabilities).toEqual(designCaps);
    expect((await member()).authority_revision).toBe("2");
    expect(await counts()).toEqual({ operations: 2, audits: 2 });
  });

  it("same-key different payload or target is a conflict and never changes either membership", async () => {
    const key = randomUUID();
    await set(designer, true, 0, owner, key);
    expect((await set(designer, false, 1, owner, key)).statusCode).toBe(409);
    expect((await set(viewer, true, 0, owner, key)).statusCode).toBe(409);
    expect((await member()).authority_revision).toBe("1");
    expect((await member(viewer)).authority_revision).toBe("0");
    expect(await counts()).toEqual({ operations: 1, audits: 1 });
  });

  it("concurrent independent decisions use authority revision CAS, and stale changes leave grants and audit untouched", async () => {
    const results = await Promise.all([set(), set(designer, false)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect((await member()).authority_revision).toBe("1");
    const before = await member();
    const stale = await set(designer, true, 0);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toMatchObject({
      code: "revision_conflict",
      currentRevision: 1,
    });
    expect(await member()).toEqual(before);
    expect(await counts()).toEqual({ operations: 1, audits: 1 });
  });

  it("explicit self-qualification and different concurrent owner decisions do not deadlock on lock upgrades", async () => {
    const results = await Promise.all([set(owner), set()]);
    expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
    expect((await member(owner)).capabilities).toEqual([
      ...authoringCapabilities,
      "playout.rehearse",
    ]);
    expect((await member()).capabilities).toEqual([
      ...designCaps,
      "playout.rehearse",
    ]);
    expect(await counts()).toEqual({ operations: 2, audits: 2 });
  });

  it("requires authenticated current owner membership; designer, qualified operator and other-workspace actor cannot manage", async () => {
    expect((await app.inject({ url: path() })).statusCode).toBe(401);
    await set();
    for (const actor of [designer, viewer, outsider]) {
      expect((await directory(actor)).statusCode).toBe(403);
      expect((await set(viewer, true, 0, actor)).statusCode).toBe(403);
      expect((await receipt(randomUUID(), actor)).statusCode).toBe(403);
    }
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'draft.read') WHERE workspace_id=$1 AND actor_id=$2",
      [workspaceId, owner],
    );
    expect((await directory()).statusCode).toBe(403);
    expect((await set(viewer)).statusCode).toBe(403);
    expect((await receipt(randomUUID())).statusCode).toBe(403);
  });

  it("a revoked target membership or read access blocks grants and receipt recovery without restoring access", async () => {
    const key = randomUUID();
    await set(designer, true, 0, owner, key);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'draft.read') WHERE workspace_id=$1 AND actor_id=$2",
      [workspaceId, designer],
    );
    expect((await set(designer, false, 1)).statusCode).toBe(403);
    expect((await set(designer, true, 0, owner, key)).statusCode).toBe(403);
    expect((await receipt(key)).statusCode).toBe(403);
    await pool.query(
      "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
      [workspaceId, designer],
    );
    expect((await set(designer, true, 0, owner, key)).statusCode).toBe(404);
    expect((await receipt(key)).statusCode).toBe(404);
    expect(await memberOptional()).toBeUndefined();
  });

  it("owner membership revocation blocks historical success recovery and unknown results", async () => {
    const key = randomUUID();
    await set(designer, true, 0, owner, key);
    await pool.query(
      "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
      [workspaceId, owner],
    );
    expect((await directory()).statusCode).toBe(403);
    expect((await set(designer, true, 0, owner, key)).statusCode).toBe(403);
    expect((await receipt(key)).statusCode).toBe(403);
    expect((await receipt(randomUUID())).statusCode).toBe(403);
  });

  it("rejects foreign-workspace targets, unknown members and caller-supplied authority without writes", async () => {
    await pool.query(
      "INSERT INTO v2_authoring.workspaces(id,owner_actor_id) VALUES($1,$2)",
      [`other-${workspaceId}`, outsider],
    );
    await pool.query(
      "INSERT INTO v2_authoring.memberships(workspace_id,actor_id,capabilities,job_role) VALUES($1,$2,$3,'designer')",
      [`other-${workspaceId}`, outsider, designCaps],
    );
    expect((await set(outsider)).statusCode).toBe(404);
    expect((await set(randomUUID())).statusCode).toBe(404);
    for (const patch of [
      { actorId: owner },
      { capabilities: ["playout.rehearse"] },
      { jobRole: "designer" },
      { owner: true },
      { expectedRevision: -1 },
      { expectedRevision: 0.5 },
      { allowed: "true" },
    ]) {
      const response = await app.inject({
        method: "PUT",
        url: `${path()}/${designer}`,
        headers: headers(),
        payload: { allowed: true, expectedRevision: 0, ...patch },
      });
      expect(response.statusCode, response.body).toBe(400);
    }
    expect(await counts()).toEqual({ operations: 0, audits: 0 });
  });

  it("pages the current readable directory and excludes data about unrelated permissions or workspaces", async () => {
    const first = await directory(owner, "?limit=1");
    expect(first.statusCode).toBe(200);
    expect(first.json().items).toHaveLength(1);
    const second = await directory(
      owner,
      `?limit=2&after=${encodeURIComponent(first.json().nextCursor)}`,
    );
    expect(second.json().items).toHaveLength(2);
    expect(second.json().nextCursor).toBeNull();
    expect(
      new Set(
        [...first.json().items, ...second.json().items].map(
          (r: { actorId: string }) => r.actorId,
        ),
      ).size,
    ).toBe(3);
    for (const query of ["?limit=0", "?limit=101", "?approved=true"])
      expect((await directory(owner, query)).statusCode).toBe(400);
  });

  it("job changes derive qualification without persisting grants and preserve independent grants", async () => {
    const job = (actor: string, jobRole: string, expectedRevision: number) =>
      app.inject({
        method: "POST",
        url: `${base()}/my-job`,
        headers: headers(actor),
        payload: { jobRole, expectedRevision },
      });
    expect((await job(viewer, "operator", 0)).statusCode).toBe(200);
    expect((await member(viewer)).capabilities).toEqual(readCaps);
    expect((await member(viewer)).authority_revision).toBe("1");
    expect(
      (await directory())
        .json()
        .items.find((row: { actorId: string }) => row.actorId === viewer)
        .allowed,
    ).toBe(true);
    expect((await job(viewer, "reporter", 1)).statusCode).toBe(200);
    expect((await member(viewer)).authority_revision).toBe("2");
    expect(
      (await directory())
        .json()
        .items.find((row: { actorId: string }) => row.actorId === viewer)
        .allowed,
    ).toBe(false);
    await set();
    expect((await job(designer, "reporter", 0)).statusCode).toBe(200);
    expect((await member()).capabilities).toEqual([
      ...designCaps,
      "playout.rehearse",
    ]);
    expect((await member()).authority_revision).toBe("1");
  });

  it.each(["designer", "operator"])(
    "exposes automatic %s eligibility in directory and session without a grant",
    async (jobRole) => {
      await pool.query(
        "UPDATE v2_authoring.memberships SET job_role=$3 WHERE workspace_id=$1 AND actor_id=$2",
        [workspaceId, viewer, jobRole],
      );
      const listed = (await directory())
        .json()
        .items.find((row: { actorId: string }) => row.actorId === viewer);
      expect(listed).toMatchObject({
        jobRole,
        allowed: true,
        authorityRevision: 0,
      });
      const response = await app.inject({
        url: "/api/v2/session",
        headers: headers(viewer),
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(
        response
          .json()
          .workspaces.find((w: { id: string }) => w.id === workspaceId)
          .capabilities,
      ).toEqual([...readCaps, "playout.rehearse"]);
      expect((await member(viewer)).capabilities).toEqual(readCaps);
      await pool.query(
        "UPDATE v2_authoring.memberships SET capabilities='{}' WHERE workspace_id=$1 AND actor_id=$2",
        [workspaceId, viewer],
      );
      expect(
        (await directory())
          .json()
          .items.some((row: { actorId: string }) => row.actorId === viewer),
      ).toBe(false);
    },
  );

  it("new space and contributor invitation defaults do not inherit rehearsal eligibility from the capability registry or job", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/v2/workspaces",
      headers: headers(),
      payload: { name: "새 디자인 공간", outlet: "검증", jobRole: "designer" },
    });
    expect(created.statusCode, created.body).toBe(200);
    const id = created.json().workspaceId;
    const code = randomBytes(32).toString("hex");
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/v2/workspaces/${id}/invitations`,
          headers: headers(),
          payload: { code, access: "contributor" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/v2/workspace-joins",
          headers: headers(outsider),
          payload: { code, jobRole: "designer" },
        })
      ).statusCode,
    ).toBe(200);
    const rows = await pool.query(
      "SELECT capabilities,authority_revision::text FROM v2_authoring.memberships WHERE workspace_id=$1",
      [id],
    );
    expect(rows.rows).toHaveLength(2);
    for (const row of rows.rows) {
      expect(row.capabilities).not.toContain("playout.rehearse");
      expect(row.authority_revision).toBe("0");
    }
  });

  it("persists directory and receipt across API restart and blocks corrupted or cross-workspace stored receipt", async () => {
    const key = randomUUID();
    const result = await set(designer, true, 0, owner, key);
    const restarted = createApi(options);
    try {
      expect((await receipt(key, owner, restarted)).json().result).toEqual(
        result.json(),
      );
      expect((await directory(owner, "", restarted)).json()).toEqual(
        (await directory()).json(),
      );
      await pool.query(
        "UPDATE v2_authoring.operations SET result=$4::jsonb WHERE workspace_id=$1 AND actor_id=$2 AND action='membership.rehearsal' AND key=$3",
        [
          workspaceId,
          owner,
          key,
          JSON.stringify({
            qualification: {
              ...result.json().qualification,
              workspaceId: "other",
            },
          }),
        ],
      );
      expect((await receipt(key, owner, restarted)).statusCode).toBe(503);
      expect(
        (await set(designer, true, 0, owner, key, restarted)).statusCode,
      ).toBe(503);
    } finally {
      await restarted.close();
    }
  });

  it("rejects authority revision overflow atomically and reports unknown receipts without making a grant", async () => {
    await pool.query(
      "UPDATE v2_authoring.memberships SET authority_revision=$3 WHERE workspace_id=$1 AND actor_id=$2",
      [workspaceId, designer, Number.MAX_SAFE_INTEGER],
    );
    const response = await set(designer, true, Number.MAX_SAFE_INTEGER);
    expect(response.statusCode).toBe(409);
    expect((await member()).capabilities).toEqual(designCaps);
    expect(await counts()).toEqual({ operations: 0, audits: 0 });
    expect((await receipt(randomUUID())).json()).toEqual({ status: "unknown" });
  });
});

it("checks the audited authority revision and target without restoring revoked qualification", async () => {
  const key = randomUUID();
  const made = await set(designer, true, 0, owner, key);
  expect(made.statusCode).toBe(200);
  const original = made.json();
  expect((await set(designer, false, 1)).statusCode).toBe(200);
  for (const patch of [{ actorId: viewer }, { authorityRevision: 99 }]) {
    await pool.query(
      "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
      [
        workspaceId,
        key,
        JSON.stringify({
          qualification: { ...original.qualification, ...patch },
        }),
      ],
    );
    for (const response of [
      await receipt(key),
      await set(designer, true, 0, owner, key),
    ]) {
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        error: { code: "temporarily_unavailable" },
      });
    }
  }
  await pool.query(
    "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
    [workspaceId, key, JSON.stringify(original)],
  );
  expect((await set(designer, true, 0, owner, key)).json()).toEqual(original);
  expect((await member()).capabilities).not.toContain("playout.rehearse");
});
