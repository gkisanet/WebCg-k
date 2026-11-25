import { randomUUID } from "node:crypto";
import type { PlayoutProject } from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { htmlTransitionFixture } from "../fixtures/html-transitions";
import { checkPlayoutSessionWire } from "../fixtures/playout-session-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({
  pool,
  authenticate: fixtureAuthentication,
  htmlValidator: fixtureHtmlValidator,
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;

const request = async (
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  payload?: object,
  token = "fixture-editor",
  key = randomUUID(),
) => {
  const response = await app.inject({
    method,
    url: fixture.base + path,
    headers: { authorization: `Bearer ${token}`, "idempotency-key": key },
    ...(payload === undefined ? {} : { payload }),
  });
  checkPlayoutSessionWire(method, fixture.base + path, response);
  return response;
};

beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=capabilities || ARRAY['playout.edit','playout.rehearse'] WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

it("persists and resets dynamic HTML card standby JSONB without changing project revision, and enforces playout.rehearse", async () => {
  const data = htmlTransitionFixture();
  const doc = data.publication.document;
  expect(
    (
      await request("POST", "/catalog/html", {
        id: "standby-html",
        scope: "private",
        value: {
          kind: "html",
          title: "스탠바이 검증",
          description: "",
          width: 1920,
          height: 1080,
          html: doc.html,
          document: doc,
        },
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (
      await request("POST", "/catalog/html/standby-html/publications", {
        expectedRevision: 1,
        programId: null,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request("POST", "/cuesheets", {
        id: "standby-cue",
        title: "스탠바이 큐시트",
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  const usage = {
    ...data.block.usage,
    workspaceId: fixture.workspaceId,
    cuesheetId: "standby-cue",
    ref: { id: "standby-html", revision: 1 },
  };
  expect(
    (
      await request("PUT", "/cuesheets/standby-cue", {
        expectedRevision: 1,
        title: "스탠바이 큐시트",
        airDate: null,
        items: [usage],
      })
    ).statusCode,
  ).toBe(200);
  const created = await request("POST", "/playout-projects", {
    id: "standby-project",
    title: "스탠바이 프로젝트",
    outlet: "1TV",
    cuesheet: { id: "standby-cue", expectedRevision: 2 },
    layout: {},
  });
  expect(created.statusCode, created.body).toBe(201);
  const project = created.json().project as PlayoutProject;
  const block = project.sequences[0]?.blocks[0];
  if (!block) throw Error("fixture block missing");

  const basePath = `/playout-projects/${project.id}/html-card-states`;
  const initialList = await request("GET", basePath);
  expect(initialList.statusCode, initialList.body).toBe(200);
  expect(initialList.json()).toEqual({ items: [] });

  // Viewer (draft.read only) can read, but cannot PUT or DELETE standby state.
  expect(
    (
      await request(
        "PUT",
        `${basePath}/${block.id}`,
        {
          state: {
            htmlInputs: { headline: "무단 수정" },
            htmlStep: "second",
            publicationRef: { id: "standby-html", revision: 1 },
          },
        },
        "fixture-viewer",
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        "DELETE",
        `${basePath}/${block.id}`,
        undefined,
        "fixture-viewer",
      )
    ).statusCode,
  ).toBe(403);

  const saved = await request("PUT", `${basePath}/${block.id}`, {
    state: {
      htmlInputs: { headline: "PGM에서 내려온 값", score: 42 },
      htmlStep: "second",
      publicationRef: { id: "standby-html", revision: 1 },
    },
  });
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json().item).toMatchObject({
    blockId: block.id,
    updatedBy: "editor",
    state: {
      htmlInputs: { headline: "PGM에서 내려온 값", score: 42 },
      htmlStep: "second",
      publicationRef: { id: "standby-html", revision: 1 },
    },
  });

  // Idempotent update & read-back as viewer.
  const updated = await request("PUT", `${basePath}/${block.id}`, {
    state: {
      htmlInputs: { headline: "재송출 대기 값", active: true },
      htmlStep: "first",
      publicationRef: { id: "standby-html", revision: 1 },
    },
  });
  expect(updated.statusCode, updated.body).toBe(200);

  const viewerRead = await request(
    "GET",
    basePath,
    undefined,
    "fixture-viewer",
  );
  expect(viewerRead.statusCode, viewerRead.body).toBe(200);
  expect(viewerRead.json().items).toHaveLength(1);
  expect(viewerRead.json().items[0].state).toEqual({
    htmlInputs: { headline: "재송출 대기 값", active: true },
    htmlStep: "first",
    publicationRef: { id: "standby-html", revision: 1 },
  });

  // Project source revision must remain untouched by standby state updates.
  const projectAfter = (
    await request("GET", `/playout-projects/${project.id}`)
  ).json().project as PlayoutProject;
  expect(projectAfter.revision).toBe(project.revision);

  const removed = await request("DELETE", `${basePath}/${block.id}`);
  expect(removed.statusCode, removed.body).toBe(200);
  expect(removed.json()).toEqual({ blockId: block.id, deleted: true });
  expect((await request("GET", basePath)).json()).toEqual({ items: [] });
});
