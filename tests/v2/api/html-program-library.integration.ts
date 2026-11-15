import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { createHtmlDocument } from "../../../apps/studio/src/features/html-editor/html-graphic-document";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl()),
  app = createApi({
    pool,
    authenticate: fixtureAuthentication,
    htmlValidator: fixtureHtmlValidator,
  });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
beforeAll(async () => {
  await migrate(pool);
  fixture = await seedWorkspace(pool);
  await pool.query(
    "INSERT INTO v2_authoring.programs(workspace_id,id,title) VALUES($1,'other','다른 프로그램')",
    [fixture.workspaceId],
  );
});
afterAll(async () => {
  await app.close();
  await pool.end();
});
const request = (
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
) =>
  app.inject({
    method,
    url: fixture.base + path,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
    },
    payload,
  });
const document = createHtmlDocument();
document.html = "<p>프로그램 매핑</p>";
async function publish(id: string, programId: string | null) {
  const value = {
    kind: "html",
    title: id,
    description: "",
    width: 1920,
    height: 1080,
    html: document.html,
    document,
    programId,
  };
  const made = await request("POST", "/catalog/html", {
    id,
    scope: "private",
    value,
  });
  expect(made.statusCode, made.body).toBe(201);
  expect(made.json().value.programId).toBe(programId);
  const pub = await request("POST", `/catalog/html/${id}/publications`, {
    expectedRevision: 1,
    programId,
  });
  expect(pub.statusCode, pub.body).toBe(200);
  return made.json();
}
it("uses creation/publication mappings to list current-program and common HTML with correct pagination", async () => {
  await publish("map-a", "weekend");
  await publish("map-b", "other");
  await publish("map-c", null);
  const current = await request(
    "GET",
    "/html-publications?programScope=program&programId=weekend&limit=1",
  );
  expect(current.statusCode, current.body).toBe(200);
  expect(current.json().items.map((p: { id: string }) => p.id)).toEqual([
    "map-a",
  ]);
  expect(current.json().nextCursor).toBe("map-a");
  const next = await request(
    "GET",
    "/html-publications?programScope=program&programId=weekend&limit=1&after=map-a",
  );
  expect(next.json().items.map((p: { id: string }) => p.id)).toEqual(["map-c"]);
  expect(next.json().nextCursor).toBeNull();
  expect(
    (await request("GET", "/html-publications?programScope=common"))
      .json()
      .items.map((p: { id: string }) => p.id),
  ).toEqual(["map-c"]);
  expect(
    (await request("GET", "/html-publications?programScope=all"))
      .json()
      .items.map((p: { id: string }) => p.id),
  ).toEqual(["map-a", "map-b", "map-c"]);
  expect(
    (await request("GET", "/html-publications?programId=weekend"))
      .json()
      .items.map((p: { id: string }) => p.id),
  ).toEqual(["map-a"]);
  expect(
    (await request("GET", "/html-publications?programScope=program"))
      .statusCode,
  ).toBe(400);
});
it("filters the latest published mapping and excludes unposted drafts", async () => {
  const draft = await publish("map-move", "weekend");
  const saved = await request("PUT", "/catalog/html/map-move", {
    expectedRevision: 1,
    value: { ...draft.value, title: "프로그램 변경", programId: "other" },
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const pub = await request("POST", "/catalog/html/map-move/publications", {
    expectedRevision: 2,
    programId: "other",
  });
  expect(pub.statusCode, pub.body).toBe(200);
  expect(
    (
      await request(
        "GET",
        "/html-publications?q=프로그램 변경&programScope=program&programId=weekend",
      )
    ).json().items,
  ).toEqual([]);
  expect(
    (
      await request(
        "GET",
        "/html-publications?q=프로그램 변경&programScope=program&programId=other",
      )
    ).json().items[0],
  ).toMatchObject({ id: "map-move", programId: "other", revision: 2 });
  const created = await request("POST", "/catalog/html", {
    id: "unpublished",
    scope: "private",
    value: { ...draft.value, title: "게시 전", programId: "weekend" },
  });
  expect(created.statusCode).toBe(201);
  expect(
    (
      await request("GET", "/html-publications?q=게시 전&programScope=all")
    ).json().items,
  ).toEqual([]);
});
