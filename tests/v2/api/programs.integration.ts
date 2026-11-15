import { randomUUID } from "node:crypto";
import type { GraphicDraft } from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  checkProductionWire,
  writeProductionWireCoverage,
} from "../fixtures/production-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({ pool, authenticate: fixtureAuthentication });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
async function request(
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
  key = randomUUID(),
  token = "fixture-editor",
) {
  const response = await app.inject({
    method,
    url: `${fixture.base}${path}`,
    headers: { authorization: `Bearer ${token}`, "idempotency-key": key },
    ...(payload === undefined ? {} : { payload }),
  });
  checkProductionWire(method, `${fixture.base}${path}`, response);
  return response;
}
async function program(title = "프로그램", id = randomUUID()) {
  const response = await request("POST", "/programs", { id, title });
  expect(response.statusCode).toBe(201);
  return id;
}
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  writeProductionWireCoverage("programs");
  await app.close();
  await pool.end();
});

describe("program catalog and linked discovery", () => {
  it("records the creator, validates assignees, and preserves them during slot edits and stale saves", async () => {
    const id = await program("담당자 검증");
    const current = (await request("GET", `/programs/${id}`)).json().program;
    expect(current.assigneeActorId).toBe("editor");
    const assigned = await request("PUT", `/programs/${id}`, {
      expectedRevision: 1,
      title: current.title,
      slots: [],
      assigneeActorId: "viewer",
    });
    expect(assigned.statusCode).toBe(200);
    expect(assigned.json().program.assigneeActorId).toBe("viewer");
    const edited = await request("PUT", `/programs/${id}`, {
      expectedRevision: 2,
      title: current.title,
      slots: [{ id: "title", name: "제목" }],
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().program.assigneeActorId).toBe("viewer");
    expect(
      (
        await request("PUT", `/programs/${id}`, {
          expectedRevision: 2,
          title: "오래된 저장",
          slots: [],
          assigneeActorId: "editor",
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await request("PUT", `/programs/${id}`, {
          expectedRevision: 3,
          title: current.title,
          slots: [],
          assigneeActorId: "missing-member",
        })
      ).statusCode,
    ).toBe(422);
    expect((await request("GET", `/programs/${id}`)).json()).toEqual(
      edited.json(),
    );
    const cleared = await request("PUT", `/programs/${id}`, {
      expectedRevision: 3,
      title: current.title,
      slots: edited.json().program.slots,
      assigneeActorId: null,
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().program.assigneeActorId).toBeNull();
  });
  it("creates once under concurrent retries and scopes result recovery to the actor", async () => {
    const key = randomUUID();
    const payload = { id: randomUUID(), title: "저녁 뉴스" };
    const [first, replay] = await Promise.all([
      request("POST", "/programs", payload, key),
      request("POST", "/programs", payload, key),
    ]);
    expect(first.statusCode).toBe(201);
    expect(replay.statusCode).toBe(201);
    expect(replay.json()).toEqual(first.json());
    expect(first.json().program).toMatchObject({
      ...payload,
      workspaceId: fixture.workspaceId,
      revision: 1,
    });
    expect(new Date(first.json().program.updatedAt).toISOString()).toBe(
      first.json().program.updatedAt,
    );
    expect((await request("GET", `/programs/${payload.id}`)).json()).toEqual(
      first.json(),
    );
    expect(
      (await request("GET", `/operations/program.create/${key}`)).json(),
    ).toMatchObject({ status: "committed", result: first.json() });
    expect(
      (
        await request(
          "GET",
          `/operations/program.create/${key}`,
          undefined,
          randomUUID(),
          "fixture-other-editor",
        )
      ).json(),
    ).toEqual({ status: "unknown" });
    expect(
      (await request("POST", "/programs", { ...payload, title: "변경" }, key))
        .statusCode,
    ).toBe(409);
    expect(
      (
        await request(
          "POST",
          "/programs",
          { id: randomUUID(), title: "시도" },
          randomUUID(),
          "fixture-viewer",
        )
      ).statusCode,
    ).toBe(403);
    const audit = await pool.query(
      "SELECT target_id FROM v2_authoring.audit WHERE workspace_id = $1 AND action = 'program.create' AND key = $2",
      [fixture.workspaceId, key],
    );
    expect(audit.rows).toEqual([{ target_id: payload.id }]);
    const other = await seedWorkspace(pool);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${other.base}/programs/${payload.id}`,
          headers: { authorization: "Bearer fixture-editor" },
        })
      ).statusCode,
    ).toBe(404);
  });

  it("searches literal names and IDs before applying the program cursor", async () => {
    const expected = [
      await program("검색%프로그램 A"),
      await program("검색%프로그램 B"),
    ].sort();
    await program("검색 제외");
    const first = (
      await request("GET", `/programs?q=${encodeURIComponent("검색%")}&limit=1`)
    ).json();
    expect(first.items.map((item: { id: string }) => item.id)).toEqual([
      expected[0],
    ]);
    const second = (
      await request(
        "GET",
        `/programs?q=${encodeURIComponent("검색%")}&limit=1&after=${first.nextCursor}`,
      )
    ).json();
    expect(second.items.map((item: { id: string }) => item.id)).toEqual([
      expected[1],
    ]);
    expect(second.nextCursor).toBeNull();
    expect(
      (await request("GET", `/programs?q=${expected[0]}`)).json().items,
    ).toHaveLength(1);
  });

  it("keeps, inherits, clears and validates cuesheet program links while searching every page", async () => {
    const programId = await program();
    const otherProgram = await program("다른 프로그램");
    const id = randomUUID();
    expect(
      (
        await request("POST", "/cuesheets", {
          id,
          title: "저녁 검색 대상",
          airDate: "2026-10-01",
          programId,
        })
      ).statusCode,
    ).toBe(201);
    const saved = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "저녁 검색 대상",
      airDate: "2026-10-01",
      items: [],
    });
    expect(saved.json().cuesheet.programId).toBe(programId);
    const copyId = randomUUID();
    const copy = await request("POST", "/cuesheets/copies", {
      id: copyId,
      sourceId: id,
      title: "저녁 검색 복제",
      airDate: "2026-10-01",
    });
    expect(copy.statusCode).toBe(201);
    expect(copy.json().cuesheet.programId).toBe(programId);
    const unrelated = await request("POST", "/cuesheets", {
      id: randomUUID(),
      title: "저녁 검색 제외",
      airDate: "2026-10-01",
      programId: otherProgram,
    });
    expect(unrelated.statusCode).toBe(201);
    const filter = `/cuesheets?q=${encodeURIComponent("저녁 검색")}&programId=${programId}&date=2026-10-01&limit=1`;
    const first = (await request("GET", filter)).json();
    const next = (
      await request("GET", `${filter}&after=${first.nextCursor}`)
    ).json();
    expect(
      [...first.items, ...next.items]
        .map((item: { id: string }) => item.id)
        .sort(),
    ).toEqual([id, copyId].sort());
    expect(next.nextCursor).toBeNull();
    expect(
      (await request("GET", `/cuesheets?q=${id}`)).json().items,
    ).toHaveLength(1);
    const cleared = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 2,
      title: "저녁 검색 대상",
      airDate: "2026-10-01",
      programId: null,
      items: [],
    });
    expect(cleared.json().cuesheet.programId).toBeNull();
    const explicitNull = await request("POST", "/cuesheets/copies", {
      id: randomUUID(),
      sourceId: copyId,
      title: "미지정 복제",
      airDate: null,
      programId: null,
    });
    expect(explicitNull.json().cuesheet.programId).toBeNull();
    const foreign = await seedWorkspace(pool);
    const foreignId = randomUUID();
    await pool.query(
      "INSERT INTO v2_authoring.programs(workspace_id, id, title) VALUES ($1, $2, '외부')",
      [foreign.workspaceId, foreignId],
    );
    expect(
      (
        await request("POST", "/cuesheets", {
          id: randomUUID(),
          title: "거부",
          airDate: null,
          programId: foreignId,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await request("PUT", `/cuesheets/${id}`, {
          expectedRevision: 3,
          title: "거부",
          airDate: null,
          programId: foreignId,
          items: [],
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await request("POST", "/cuesheets/copies", {
          id: randomUUID(),
          sourceId: id,
          title: "거부",
          airDate: null,
          programId: foreignId,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await request("GET", `/cuesheets/${id}`)).json().cuesheet.revision,
    ).toBe(3);
  });

  it("filters only the latest publication and supplies table dimensions and field counts", async () => {
    const firstProgram = await program("원래 프로그램");
    const nextProgram = await program("현재 프로그램");
    const draft: GraphicDraft = structuredClone(fixture.draft);
    draft.metadata = {
      ...draft.metadata,
      title: "이전 검색 이름",
      programIds: [firstProgram],
    };
    expect((await request("POST", "/drafts", { draft })).statusCode).toBe(201);
    const first = await request("POST", `/drafts/${draft.id}/publish`, {
      expectedRevision: 1,
    });
    const edited: GraphicDraft = first.json().draft;
    edited.metadata = {
      ...edited.metadata,
      title: "현재 검색 이름",
      programIds: [nextProgram],
    };
    const save = await request("PUT", `/drafts/${draft.id}`, {
      expectedRevision: 2,
      draft: edited,
    });
    expect(save.statusCode).toBe(200);
    expect(
      (
        await request("POST", `/drafts/${draft.id}/publish`, {
          expectedRevision: 3,
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (await request("GET", `/publications?programId=${firstProgram}`)).json()
        .items,
    ).toEqual([]);
    expect(
      (
        await request(
          "GET",
          `/publications?q=${encodeURIComponent("이전 검색")}`,
        )
      ).json().items,
    ).toEqual([]);
    const latest = (
      await request(
        "GET",
        `/publications?programId=${nextProgram}&q=${encodeURIComponent("현재 검색")}`,
      )
    ).json();
    expect(latest.items).toHaveLength(1);
    expect(latest.items[0]).toMatchObject({
      graphicId: draft.graphicId,
      revision: 2,
      width: draft.scene.width,
      height: draft.scene.height,
      fieldCount: draft.scene.fields.length,
    });
    expect(
      (await request("GET", `/publications?q=${draft.graphicId}`)).json().items,
    ).toHaveLength(1);
    expect(
      (
        await request("GET", `/publications/${draft.graphicId}/revisions/1`)
      ).json().metadata.programIds,
    ).toEqual([firstProgram]);
    const another = structuredClone(fixture.draft);
    another.id = randomUUID();
    another.graphicId = randomUUID();
    another.metadata = {
      ...another.metadata,
      title: "현재 검색 두 번째",
      programIds: [nextProgram],
    };
    expect(
      (await request("POST", "/drafts", { draft: another })).statusCode,
    ).toBe(201);
    expect(
      (
        await request("POST", `/drafts/${another.id}/publish`, {
          expectedRevision: 1,
        })
      ).statusCode,
    ).toBe(201);
    const filter = `/publications?programId=${nextProgram}&q=${encodeURIComponent("현재 검색")}&limit=1`;
    const pageOne = (await request("GET", filter)).json();
    const pageTwo = (
      await request("GET", `${filter}&after=${pageOne.nextCursor}`)
    ).json();
    expect(
      [...pageOne.items, ...pageTwo.items]
        .map((item: { graphicId: string }) => item.graphicId)
        .sort(),
    ).toEqual([draft.graphicId, another.graphicId].sort());
    expect(pageTwo.nextCursor).toBeNull();
  });

  it("rejects new unknown draft links but preserves an unchanged legacy link", async () => {
    const draft: GraphicDraft = structuredClone(fixture.draft);
    draft.metadata.programIds = ["missing"];
    expect((await request("POST", "/drafts", { draft })).statusCode).toBe(400);
    draft.metadata.programIds = ["weekend"];
    expect((await request("POST", "/drafts", { draft })).statusCode).toBe(201);
    // Model a pre-catalog document without mutating any real user data.
    await pool.query(
      "UPDATE v2_authoring.drafts SET document = jsonb_set(document, '{metadata,programIds}', '[\"legacy-unregistered\"]'::jsonb) WHERE workspace_id = $1 AND id = $2",
      [fixture.workspaceId, draft.id],
    );
    draft.metadata.programIds = ["legacy-unregistered"];
    draft.metadata.title = "이름 수정";
    const saved = await request("PUT", `/drafts/${draft.id}`, {
      expectedRevision: 1,
      draft,
    });
    expect(saved.statusCode).toBe(200);
    const changed: GraphicDraft = saved.json().draft;
    changed.metadata.programIds = ["new-unregistered"];
    expect(
      (
        await request("PUT", `/drafts/${draft.id}`, {
          expectedRevision: 2,
          draft: changed,
        })
      ).statusCode,
    ).toBe(400);
  });
});
