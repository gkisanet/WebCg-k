import { randomUUID } from "node:crypto";
import type {
  GraphicDraft,
  PendingProgramDesignMapping,
  ProgramDesignMapping,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({ pool, authenticate: fixtureAuthentication });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
function request(
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: unknown,
  actor = "editor",
  base = fixture.base,
) {
  return app.inject({
    method,
    url: base + path,
    headers: {
      authorization: `Bearer fixture-${actor}`,
      "idempotency-key": randomUUID(),
    },
    ...(payload ? { payload } : {}),
  });
}
async function graphic(
  scope = "workspace",
  graphicId = randomUUID(),
  target = fixture,
) {
  const draft = {
    ...structuredClone(target.draft),
    id: randomUUID(),
    graphicId,
  };
  const response = await request(
    "POST",
    "/drafts",
    { draft, access: { scope } },
    "editor",
    target.base,
  );
  expect(response.statusCode, response.body).toBe(201);
  return draft;
}
async function published(draft: GraphicDraft, base = fixture.base) {
  const response = await request(
    "POST",
    `/drafts/${draft.id}/publish`,
    { expectedRevision: 1 },
    "editor",
    base,
  );
  expect(response.statusCode, response.body).toBe(201);
  return response.json();
}
async function program(id: string, base = fixture.base) {
  const created = await request(
    "POST",
    "/programs",
    { id, title: id },
    "editor",
    base,
  );
  expect(created.statusCode, created.body).toBe(201);
  const saved = await request(
    "PUT",
    `/programs/${id}`,
    {
      expectedRevision: 1,
      title: id,
      slots: [{ id: "primary", name: "기본 화면" }],
    },
    "editor",
    base,
  );
  expect(saved.statusCode, saved.body).toBe(200);
}
async function theme(
  programId: string,
  mappings: ProgramDesignMapping[] = [],
  pendingMappings: PendingProgramDesignMapping[] = [],
  base = fixture.base,
) {
  const id = randomUUID();
  const response = await request(
    "POST",
    `/programs/${programId}/designs`,
    {
      id,
      title: "검증 테마",
    },
    "editor",
    base,
  );
  expect(response.statusCode, response.body).toBe(201);
  const saved = await request(
    "PUT",
    `/programs/${programId}/designs/${id}`,
    {
      expectedRevision: 1,
      title: "검증 테마",
      mappings,
      pendingMappings,
    },
    "editor",
    base,
  );
  expect(saved.statusCode, saved.body).toBe(200);
  return { id, programId };
}
const usage = (draft: GraphicDraft, actor = "editor", base = fixture.base) =>
  request("GET", `/drafts/${draft.id}/design-usage`, undefined, actor, base);
const mapping = (graphicId: string): ProgramDesignMapping => ({
  key: "primary",
  title: "기본 화면",
  graphicId,
  revision: 1,
});
const pending = (graphicId: string): PendingProgramDesignMapping => ({
  ...mapping(graphicId),
  revision: null,
});

beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

it("uses exact graphic identities without inferring usage from tags, titles or prefix matches", async () => {
  const target = await graphic();
  const other = await graphic("workspace", `${target.graphicId}-suffix`);
  await published(other);
  await theme("weekend", [
    { ...mapping(other.graphicId), title: target.graphicId },
  ]);
  const response = await usage(target, "viewer");
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toEqual({
    graphicId: target.graphicId,
    inUse: false,
    programIds: [],
  });
});

it("includes pending bindings in every same-workspace program and returns sorted unique program IDs", async () => {
  const target = await graphic();
  expect(target.metadata.programIds).toEqual(["weekend"]);
  for (const id of ["z-other", "a-other"]) {
    await program(id);
    await theme(id, [], [pending(target.graphicId)]);
  }
  await theme("a-other", [], [pending(target.graphicId)]);
  const response = await usage(target);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toEqual({
    graphicId: target.graphicId,
    inUse: true,
    programIds: ["a-other", "z-other"],
  });
});

it("keeps historical released usage after the current theme and newest release reference another graphic", async () => {
  const target = await graphic(),
    other = await graphic();
  await published(target);
  await published(other);
  const design = await theme("weekend", [mapping(target.graphicId)]);
  const path = `/programs/weekend/designs/${design.id}`;
  const first = await request("POST", `${path}/releases`, {
    expectedRevision: 2,
  });
  expect(first.statusCode, first.body).toBe(201);
  const frozen = (await request("GET", `${path}/releases/1`)).json();
  const changed = await request("PUT", path, {
    expectedRevision: 3,
    title: "새 구성",
    mappings: [mapping(other.graphicId)],
    pendingMappings: [],
  });
  expect(changed.statusCode, changed.body).toBe(200);
  const second = await request("POST", `${path}/releases`, {
    expectedRevision: 4,
  });
  expect(second.statusCode, second.body).toBe(201);
  const current = (await request("GET", "/programs/weekend/designs")).json();
  expect(current.defaultDesign).toBeNull();
  expect(current.versions[0]).toMatchObject({
    publishedRevision: 2,
    mappings: [mapping(other.graphicId)],
  });
  expect((await usage(target)).json()).toEqual({
    graphicId: target.graphicId,
    inUse: true,
    programIds: ["weekend"],
  });
  expect((await request("GET", `${path}/releases/1`)).json()).toEqual(frozen);
});

it("reflects current fixed mappings and becomes unused when an unreleased binding is removed", async () => {
  const target = await graphic();
  await published(target);
  const design = await theme("weekend", [mapping(target.graphicId)]);
  expect((await usage(target)).json()).toMatchObject({
    inUse: true,
    programIds: ["weekend"],
  });
  const changed = await request(
    "PUT",
    `/programs/weekend/designs/${design.id}`,
    {
      expectedRevision: 2,
      title: "연결 해제",
      mappings: [],
      pendingMappings: [],
    },
  );
  expect(changed.statusCode, changed.body).toBe(200);
  expect((await usage(target)).json()).toEqual({
    graphicId: target.graphicId,
    inUse: false,
    programIds: [],
  });
});

it("rechecks private source access, archived state and current read capability", async () => {
  const target = await graphic("private");
  expect((await usage(target)).statusCode).toBe(200);
  for (const actor of ["viewer", "other-editor"])
    expect((await usage(target, actor)).statusCode).toBe(404);
  expect(
    (await request("GET", `/drafts/${randomUUID()}/design-usage`)).statusCode,
  ).toBe(404);
  const archived = await graphic();
  const changed = await request("POST", `/drafts/${archived.id}/archive`, {
    expectedRevision: 1,
  });
  expect(changed.statusCode, changed.body).toBe(200);
  expect((await usage(archived)).statusCode).toBe(404);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'draft.read') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect((await usage(target)).statusCode).toBe(403);
});

it("isolates equal graphic IDs across different workspaces", async () => {
  const target = await graphic();
  const otherWorkspace = await seedWorkspace(pool);
  const other = await graphic("workspace", target.graphicId, otherWorkspace);
  await program("only-other", otherWorkspace.base);
  await theme(
    "only-other",
    [],
    [pending(other.graphicId)],
    otherWorkspace.base,
  );
  expect((await usage(target)).json()).toEqual({
    graphicId: target.graphicId,
    inUse: false,
    programIds: [],
  });
  expect((await usage(other, "editor", otherWorkspace.base)).json()).toEqual({
    graphicId: target.graphicId,
    inUse: true,
    programIds: ["only-other"],
  });
});
