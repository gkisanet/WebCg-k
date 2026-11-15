import { randomUUID } from "node:crypto";
import type { CuesheetSection } from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({
  pool,
  authenticate: async (token) => {
    if (token === "fixture-foreign")
      return { id: "foreign", label: "다른 공간" };
    const actor = await fixtureAuthentication(token);
    return actor ? { ...actor, label: "동명이인" } : null;
  },
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const request = (
  method: "GET" | "POST" | "PUT" | "PATCH",
  path: string,
  payload?: object,
  token = "fixture-editor",
  key = randomUUID(),
) =>
  app.inject({
    method,
    url: `${fixture.base}${path}`,
    headers: { authorization: `Bearer ${token}`, "idempotency-key": key },
    ...(payload === undefined ? {} : { payload }),
  });
const createCue = async (id = "cue", token = "fixture-editor") => {
  const created = await request(
    "POST",
    "/cuesheets",
    {
      id,
      title: "방송 회차",
      airDate: "2026-10-03",
      programId: "weekend",
    },
    token,
  );
  expect(created.statusCode).toBe(201);
  return created.json();
};
const patch = (
  id: string,
  expectedRevision: number,
  changes: object,
  token = "fixture-editor",
  key = randomUUID(),
) =>
  request(
    "PATCH",
    `/cuesheets/${id}/basic-info`,
    { expectedRevision, changes },
    token,
    key,
  );
const createProject = async (
  id: string,
  token = "fixture-editor",
  key = randomUUID(),
) => {
  const response = await request(
    "POST",
    "/playout-projects",
    {
      id,
      title: "송출 준비",
      outlet: "1TV",
      cuesheet: { id: "cue", expectedRevision: 1 },
      layout: {},
    },
    token,
    key,
  );
  expect(response.statusCode).toBe(201);
  return response;
};

beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  await pool.query(
    `UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.edit')
     WHERE workspace_id=$1 AND actor_id IN ('editor','other-editor')`,
    [fixture.workspaceId],
  );
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("actual work assignment and cue basic information", () => {
  it("assigns new cues, episode copies, and projects to the authenticated actor ID", async () => {
    const first = await createCue();
    expect(first.cuesheet).toMatchObject({
      assigneeActorId: "editor",
      airTime: null,
    });
    const copy = await request(
      "POST",
      "/cuesheets/copies",
      {
        id: "copied",
        sourceId: "cue",
        sourceRevision: 1,
        title: "새 회차",
        airDate: null,
      },
      "fixture-other-editor",
    );
    expect(copy.statusCode).toBe(201);
    expect(copy.json().cuesheet).toMatchObject({
      assigneeActorId: "other-editor",
      airTime: null,
    });
    expect(
      (await createProject("project", "fixture-other-editor")).json().project
        .assigneeActorId,
    ).toBe("other-editor");
    expect(
      (await request("GET", "/playout-projects/project")).json().project
        .assigneeActorId,
    ).toBe("other-editor");
    const forbiddenInput = await request("POST", "/cuesheets", {
      id: "spoofed",
      title: "위조 담당",
      airDate: null,
      assigneeActorId: "viewer",
    });
    expect(forbiddenInput.statusCode).toBe(400);
  });

  it("reports old documents as unassigned without using creator audit records", async () => {
    await createCue();
    await createProject("project");
    await pool.query(
      `UPDATE v2_authoring.cuesheets SET document=document-'assigneeActorId'-'airTime'
       WHERE workspace_id=$1 AND id='cue'`,
      [fixture.workspaceId],
    );
    await pool.query(
      `UPDATE v2_authoring.playout_preparations SET document=document-'assigneeActorId'
       WHERE workspace_id=$1 AND id='project'`,
      [fixture.workspaceId],
    );
    expect(
      (await request("GET", "/cuesheets/cue")).json().cuesheet,
    ).toMatchObject({ assigneeActorId: null, airTime: null });
    expect((await request("GET", "/cuesheets")).json().items[0]).toMatchObject({
      assigneeActorId: null,
      airTime: null,
    });
    expect(
      (await request("GET", "/playout-projects/project")).json().project
        .assigneeActorId,
    ).toBeNull();
    expect(
      (await request("GET", "/playout-projects")).json().items[0]
        .assigneeActorId,
    ).toBeNull();
    expect(
      (await request("GET", "/cuesheets?assigneeActorId=editor")).json().items,
    ).toEqual([]);
    expect(
      (await request("GET", "/playout-projects?assigneeActorId=editor")).json()
        .items,
    ).toEqual([]);
  });

  it("patches only form metadata while preserving section data and the program link", async () => {
    await createCue();
    const section: CuesheetSection = {
      schemaVersion: 1,
      kind: "section",
      workspaceId: fixture.workspaceId,
      cuesheetId: "cue",
      id: "section",
      revision: 1,
      title: "기자 원고",
      parentId: null,
    };
    const stored = await request("PUT", "/cuesheets/cue", {
      expectedRevision: 1,
      title: "방송 회차",
      airDate: "2026-10-03",
      items: [section],
    });
    expect(stored.statusCode).toBe(200);
    const changed = await patch("cue", 2, {
      title: "  저녁 회차  ",
      assigneeActorId: "other-editor",
      airTime: "21:05",
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().cuesheet).toMatchObject({
      revision: 3,
      title: "저녁 회차",
      assigneeActorId: "other-editor",
      airDate: "2026-10-03",
      airTime: "21:05",
      programId: "weekend",
      fieldVersions: stored.json().cuesheet.fieldVersions,
    });
    expect(changed.json().items).toEqual(stored.json().items);
    const ownerOnly = await patch("cue", 3, { assigneeActorId: null });
    expect(ownerOnly.statusCode).toBe(200);
    expect(ownerOnly.json().cuesheet).toMatchObject({
      assigneeActorId: null,
      title: "저녁 회차",
      airTime: "21:05",
      structureRevision: changed.json().cuesheet.structureRevision,
    });
    expect((await request("GET", "/cuesheets/cue")).json()).toEqual(
      ownerOnly.json(),
    );
  });

  it("preserves saved assignment/time through the existing whole-item save path", async () => {
    await createCue();
    expect(
      (await patch("cue", 1, { assigneeActorId: "viewer", airTime: "09:30" }))
        .statusCode,
    ).toBe(200);
    const saved = await request("PUT", "/cuesheets/cue", {
      expectedRevision: 2,
      title: "기존 저장 경로",
      airDate: "2026-10-03",
      items: [],
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().cuesheet).toMatchObject({
      assigneeActorId: "viewer",
      airTime: "09:30",
    });
    const cleared = await patch("cue", 3, { airDate: null, airTime: null });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().cuesheet).toMatchObject({
      airDate: null,
      airTime: null,
    });
  });

  it("rejects an unavailable or foreign-workspace assignee without changing any fields", async () => {
    await createCue();
    const foreignSpace = await seedWorkspace(pool);
    await pool.query(
      `INSERT INTO v2_authoring.memberships(workspace_id,actor_id,capabilities)
       VALUES($1,'foreign',ARRAY['draft.read','cuesheet.edit'])`,
      [foreignSpace.workspaceId],
    );
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY[]::text[] WHERE workspace_id=$1 AND actor_id='other-editor'",
      [fixture.workspaceId],
    );
    for (const assigneeActorId of ["foreign", "other-editor", "missing"]) {
      const response = await patch("cue", 1, {
        title: "변경 금지",
        assigneeActorId,
      });
      expect(response.statusCode).toBe(422);
      expect(response.json().error.code).toBe("assignee_unavailable");
    }
    expect(
      (await request("GET", "/cuesheets/cue")).json().cuesheet,
    ).toMatchObject({
      revision: 1,
      title: "방송 회차",
      assigneeActorId: "editor",
    });
    expect(
      (await patch("cue", 1, { assigneeActorId: null }, "fixture-foreign"))
        .statusCode,
    ).toBe(403);
  });

  it("blocks read-only and revoked writers, including replay and operation recovery", async () => {
    await createCue();
    const key = randomUUID();
    const changes = { assigneeActorId: "other-editor" };
    expect((await patch("cue", 1, changes, "fixture-viewer")).statusCode).toBe(
      403,
    );
    expect(
      (await patch("cue", 1, changes, "fixture-editor", key)).statusCode,
    ).toBe(200);
    await pool.query(
      `UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'cuesheet.edit')
       WHERE workspace_id=$1 AND actor_id='editor'`,
      [fixture.workspaceId],
    );
    expect(
      (await patch("cue", 1, changes, "fixture-editor", key)).statusCode,
    ).toBe(403);
    expect(
      (await request("GET", `/operations/cuesheet.basic-info/${key}`))
        .statusCode,
    ).toBe(403);
  });

  it("replays one committed result after later edits and keeps the receipt actor-scoped", async () => {
    await createCue();
    const key = randomUUID();
    const first = await patch(
      "cue",
      1,
      { assigneeActorId: "other-editor" },
      "fixture-editor",
      key,
    );
    expect(first.statusCode).toBe(200);
    expect(
      (await patch("cue", 2, { title: "후속 변경" }, "fixture-other-editor"))
        .statusCode,
    ).toBe(200);
    const replay = await patch(
      "cue",
      1,
      { assigneeActorId: "other-editor" },
      "fixture-editor",
      key,
    );
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(first.json());
    expect(
      (await request("GET", `/operations/cuesheet.basic-info/${key}`)).json(),
    ).toMatchObject({ status: "committed", result: first.json() });
    expect(
      (
        await request(
          "GET",
          `/operations/cuesheet.basic-info/${key}`,
          undefined,
          "fixture-other-editor",
        )
      ).json(),
    ).toEqual({ status: "unknown" });
    expect(
      (await patch("cue", 1, { assigneeActorId: null }, "fixture-editor", key))
        .statusCode,
    ).toBe(409);
    const audit = await pool.query<{ count: number }>(
      "SELECT count(*)::int FROM v2_authoring.audit WHERE workspace_id=$1 AND action='cuesheet.basic-info' AND key=$2",
      [fixture.workspaceId, key],
    );
    expect(audit.rows[0]?.count).toBe(1);
    expect(
      (await request("GET", "/cuesheets/cue")).json().cuesheet.revision,
    ).toBe(3);
  });

  it("serializes concurrent metadata edits and requires a fresh revision to preserve both", async () => {
    await createCue();
    const results = await Promise.all([
      patch("cue", 1, { title: "새 회차명" }),
      patch(
        "cue",
        1,
        { assigneeActorId: "other-editor" },
        "fixture-other-editor",
      ),
    ]);
    expect(results.map((result) => result.statusCode).sort()).toEqual([
      200, 409,
    ]);
    expect(
      results.find((result) => result.statusCode === 409)?.json(),
    ).toMatchObject({
      error: { code: "revision_conflict", currentRevision: 2 },
    });
    const latest = (await request("GET", "/cuesheets/cue")).json().cuesheet;
    const missing =
      latest.title === "새 회차명"
        ? { assigneeActorId: "other-editor" }
        : { title: "새 회차명" };
    expect((await patch("cue", 2, missing)).statusCode).toBe(200);
    expect(
      (await request("GET", "/cuesheets/cue")).json().cuesheet,
    ).toMatchObject({
      title: "새 회차명",
      assigneeActorId: "other-editor",
      revision: 3,
    });
  });

  it("validates the merged broadcast schedule and does not commit invalid patches", async () => {
    await createCue();
    expect((await patch("cue", 1, { airTime: "21:00" })).statusCode).toBe(200);
    for (const changes of [
      { airDate: null },
      { airDate: "2026-02-31" },
      { airTime: "24:00" },
      {},
    ])
      expect((await patch("cue", 2, changes)).statusCode).toBe(400);
    expect(
      (await request("GET", "/cuesheets/cue")).json().cuesheet,
    ).toMatchObject({ revision: 2, airDate: "2026-10-03", airTime: "21:00" });
    expect(
      (await patch("cue", 2, { airDate: null, airTime: null })).statusCode,
    ).toBe(200);
  });

  it("filters exact assignment before paging cues and projects", async () => {
    await createCue();
    await createCue("a-unrelated", "fixture-other-editor");
    await createCue("d-assigned");
    await createCue("e-assigned");
    const cues = (
      await request("GET", "/cuesheets?assigneeActorId=editor&limit=1")
    ).json();
    expect(cues.items.map((item: { id: string }) => item.id)).toEqual(["cue"]);
    expect(cues.nextCursor).toBe("cue");
    const next = (
      await request(
        "GET",
        "/cuesheets?assigneeActorId=editor&limit=1&after=cue",
      )
    ).json();
    expect(next.items.map((item: { id: string }) => item.id)).toEqual([
      "d-assigned",
    ]);
    await createProject("a-unrelated", "fixture-other-editor");
    await createProject("b-assigned");
    await createProject("c-assigned");
    const projects = (
      await request("GET", "/playout-projects?assigneeActorId=editor&limit=1")
    ).json();
    expect(projects.items.map((item: { id: string }) => item.id)).toEqual([
      "b-assigned",
    ]);
    expect(projects.nextCursor).toBe("b-assigned");
    expect(
      (
        await request(
          "GET",
          "/playout-projects?assigneeActorId=editor&limit=1&after=b-assigned",
        )
      ).json().items[0].id,
    ).toBe("c-assigned");
  });
});

describe("workspace member display directory", () => {
  it("uses verified labels with stable IDs and current jobs, never client-supplied names", async () => {
    // Auth labels are updated for an actor across all workspaces. Give this
    // label-specific fixture its own actors so parallel suites cannot rename them.
    const prefix = `directory-${randomUUID()}-`;
    await pool.query(
      "UPDATE v2_authoring.memberships SET actor_id=$2 || actor_id WHERE workspace_id=$1",
      [fixture.workspaceId, prefix],
    );
    const directoryApp = createApi({
      pool,
      authenticate: async (token) => {
        const actor = await fixtureAuthentication(token);
        return actor ? { id: prefix + actor.id, label: "동명이인" } : null;
      },
    });
    const get = (path: string, token = "fixture-editor") =>
      directoryApp.inject({
        url: fixture.base + path,
        headers: { authorization: `Bearer ${token}` },
      });
    try {
      for (const token of ["fixture-editor", "fixture-other-editor"])
        await directoryApp.inject({
          url: "/api/v2/session",
          headers: { authorization: `Bearer ${token}` },
        });
      await pool.query(
        "UPDATE v2_authoring.memberships SET job_role='reporter' WHERE workspace_id=$1 AND actor_id=$2",
        [fixture.workspaceId, `${prefix}other-editor`],
      );
      const directory = await get("/members");
      expect(directory.statusCode).toBe(200);
      expect(directory.json().items).toEqual([
        { actorId: `${prefix}editor`, label: "동명이인", jobRole: "other" },
        {
          actorId: `${prefix}other-editor`,
          label: "동명이인",
          jobRole: "reporter",
        },
        {
          actorId: `${prefix}viewer`,
          label: `${prefix}viewer`,
          jobRole: "other",
        },
      ]);
      expect((await get("/members?label=위조")).statusCode).toBe(400);
    } finally {
      await directoryApp.close();
    }
  });

  it("paginates current members within one workspace and rechecks read authority", async () => {
    const first = (
      await request("GET", "/members?limit=1", undefined, "fixture-viewer")
    ).json();
    expect(first.items[0].actorId).toBe("editor");
    expect(first.nextCursor).toBe("editor");
    expect(
      (await request("GET", "/members?limit=1&after=editor")).json().items[0]
        .actorId,
    ).toBe("other-editor");
    expect(
      (await request("GET", "/members", undefined, "fixture-foreign"))
        .statusCode,
    ).toBe(403);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY[]::text[] WHERE workspace_id=$1 AND actor_id='viewer'",
      [fixture.workspaceId],
    );
    expect(
      (await request("GET", "/members"))
        .json()
        .items.map((item: { actorId: string }) => item.actorId),
    ).toEqual(["editor", "other-editor"]);
    expect(
      (await request("GET", "/members", undefined, "fixture-viewer"))
        .statusCode,
    ).toBe(403);
  });
});
