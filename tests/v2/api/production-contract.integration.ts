import { randomUUID } from "node:crypto";
import type { HtmlCuesheetUsage } from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { eventItemValue } from "../../../apps/api/src/automation-event-values";
import { CuesheetStore } from "../../../apps/api/src/cuesheets";
import { createPool, migrate } from "../../../apps/api/src/db";
import { createHtmlDocument } from "../../../apps/studio/src/features/html-editor/html-graphic-document";
import {
  checkProductionWire,
  writeProductionWireCoverage,
} from "../fixtures/production-wire-contract";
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
const scope = () => ({ workspaceId: fixture.workspaceId, actorId: "editor" });
async function req(
  method: "GET" | "POST" | "PUT" | "PATCH",
  path: string,
  payload?: object,
  key = randomUUID(),
  token = "fixture-editor",
) {
  const url = fixture.base + path;
  const r = await app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}`, "idempotency-key": key },
    ...(payload ? { payload } : {}),
  });
  checkProductionWire(method, url, r);
  return r;
}
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  writeProductionWireCoverage("production");
  await app.close();
  await pool.end();
});
it("recovers all internal automation writes and metadata receipts through the authenticated public endpoint", async () => {
  const programKey = randomUUID();
  const programBody = { id: "p", title: "프로그램" };
  expect(
    (await req("POST", "/programs", programBody, programKey)).statusCode,
  ).toBe(201);
  expect(
    (await req("GET", `/operations/program.create/${programKey}`)).json()
      .status,
  ).toBe("committed");
  const saveKey = randomUUID();
  expect(
    (
      await req(
        "PUT",
        "/programs/p",
        { expectedRevision: 1, title: "수정", slots: [] },
        saveKey,
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (await req("GET", `/operations/program.save/${saveKey}`)).json().status,
  ).toBe("committed");
  const key = randomUUID();
  const body = { id: "c", title: "회차", airDate: null, programId: "p" };
  const made = await req("POST", "/cuesheets", body, key);
  expect(made.statusCode, made.body).toBe(201);
  expect(
    (await req("GET", `/operations/cuesheet.create/${key}`)).json().result,
  ).toEqual(made.json());
  const basicKey = randomUUID();
  const basic = await req(
    "PATCH",
    "/cuesheets/c/basic-info",
    {
      expectedRevision: 1,
      changes: {
        airDate: "2026-10-16",
        airTime: "09:00",
        assigneeActorId: "viewer",
      },
    },
    basicKey,
  );
  expect(basic.statusCode, basic.body).toBe(200);
  expect(
    (await req("GET", `/operations/cuesheet.basic-info/${basicKey}`)).json()
      .result,
  ).toEqual(basic.json());
  const document = createHtmlDocument();
  document.steps = [{ id: "intro", label: "시작" }];
  document.html = "<p>검증</p>";
  document.js = "";
  expect(
    (
      await req("POST", "/catalog/html", {
        id: "html",
        scope: "workspace",
        value: {
          kind: "html",
          title: "검증",
          description: "",
          width: document.layout.grid.width,
          height: document.layout.grid.height,
          html: document.html,
          document,
        },
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (
      await req("POST", "/catalog/html/html/publications", {
        expectedRevision: 1,
        programId: null,
      })
    ).statusCode,
  ).toBe(200);
  const item: HtmlCuesheetUsage = {
    schemaVersion: 1,
    kind: "html",
    workspaceId: fixture.workspaceId,
    cuesheetId: "c",
    id: "i",
    revision: 1,
    title: "사건",
    parentId: null,
    ref: { id: "html", revision: 1 },
    htmlInputs: {},
    htmlStep: "intro",
  };
  const store = new CuesheetStore(pool);
  const appendKey = randomUUID();
  const appended = await store.append(scope(), "c", appendKey, { item });
  expect(
    (await req("GET", `/operations/cuesheet.append/${appendKey}`)).json()
      .result,
  ).toEqual(appended);
  const eventKey = randomUUID();
  const appendedItem = appended.items.find((i) => i.id === item.id);
  if (!appendedItem) throw Error("missing appended item");
  const eventBody = {
    itemId: "i",
    expectedValue: eventItemValue(appendedItem),
    replacement: null,
  };
  const removed = await store.applyEvent(scope(), "c", eventKey, eventBody);
  expect(removed.items).toEqual(made.json().items);
  expect(
    (await req("GET", `/operations/cuesheet.event.apply/${eventKey}`)).json()
      .result,
  ).toEqual(removed);
  expect(await store.applyEvent(scope(), "c", eventKey, eventBody)).toEqual(
    removed,
  );
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect(
    (await req("GET", `/operations/cuesheet.append/${appendKey}`)).statusCode,
  ).toBe(403);
  expect((await req("POST", "/cuesheets", body, key)).statusCode).toBe(403);
});
it("checks historical result identity and audited revision on receipt and replay while preserving old omissions", async () => {
  for (const kind of ["program", "cuesheet"] as const) {
    const key = randomUUID();
    const id = kind;
    const body =
      kind === "program"
        ? { id, title: "과거" }
        : { id, title: "과거", airDate: null, items: [] };
    const path = `/${kind}s`;
    const made = await req("POST", path, body, key);
    expect(made.statusCode, made.body).toBe(201);
    const original = made.json();
    for (const patch of [
      { id: "wrong" },
      { workspaceId: "wrong" },
      { revision: 999 },
    ]) {
      await pool.query(
        "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
        [
          fixture.workspaceId,
          key,
          JSON.stringify({
            ...original,
            [kind]: { ...original[kind], ...patch },
          }),
        ],
      );
      for (const response of [
        await req("GET", `/operations/${kind}.create/${key}`),
        await req("POST", path, body, key),
      ]) {
        expect(response.statusCode).toBe(503);
        expect(response.json()).toEqual({
          error: { code: "temporarily_unavailable" },
        });
      }
    }
    const legacy = structuredClone(original);
    if (kind === "program") {
      delete legacy.program.slots;
      delete legacy.program.assigneeActorId;
    } else {
      delete legacy.cuesheet.structureRevision;
      delete legacy.cuesheet.fieldVersions;
      delete legacy.cuesheet.assigneeActorId;
      delete legacy.cuesheet.airTime;
      delete legacy.cuesheet.designRef;
    }
    await pool.query(
      "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
      [fixture.workspaceId, key, JSON.stringify(legacy)],
    );
    expect(
      (await req("GET", `/operations/${kind}.create/${key}`)).json().result,
    ).toEqual(legacy);
    expect((await req("POST", path, body, key)).json()).toEqual(legacy);
  }
});
it("rejects stored cuesheet identity, item identity and revision corruption without changing constrained database rows", async () => {
  const made = await req("POST", "/cuesheets", {
    id: "c",
    title: "회차",
    airDate: null,
    items: [
      {
        schemaVersion: 1,
        kind: "section",
        workspaceId: fixture.workspaceId,
        cuesheetId: "c",
        id: "s",
        revision: 1,
        title: "섹션",
        parentId: null,
      },
    ],
  });
  expect(made.statusCode, made.body).toBe(201);
  let patch: Record<string, unknown> = {};
  let items = false;
  const proxy = new Proxy(pool, {
    get(target, name) {
      if (name === "connect")
        return async () => {
          const client = await target.connect();
          return new Proxy(client, {
            get(connection, property) {
              if (property === "query")
                return async (sql: string, parameters?: unknown[]) => {
                  const result = await connection.query(sql, parameters);
                  if (
                    items
                      ? sql.includes(
                          "SELECT document,id FROM v2_authoring.cuesheet_items",
                        )
                      : sql.startsWith("SELECT") &&
                        sql.includes("FROM v2_authoring.cuesheets")
                  )
                    for (const row of result.rows)
                      row.document = { ...row.document, ...patch };
                  return result;
                };
              const value = Reflect.get(connection, property, connection);
              return typeof value === "function"
                ? value.bind(connection)
                : value;
            },
          });
        };
      const value = Reflect.get(target, name, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const reader = createApi({
    pool: proxy,
    authenticate: fixtureAuthentication,
  });
  try {
    for (const value of [
      { id: "wrong" },
      { workspaceId: "wrong" },
      { revision: 999 },
      { schemaVersion: 99 },
    ]) {
      patch = value;
      for (const path of ["/cuesheets", "/cuesheets/c"]) {
        const r = await reader.inject({
          url: fixture.base + path,
          headers: { authorization: "Bearer fixture-editor" },
        });
        expect(r.statusCode, r.body).toBe(503);
        expect(r.json()).toEqual({
          error: { code: "temporarily_unavailable" },
        });
      }
    }
    items = true;
    for (const value of [
      { id: "wrong" },
      { cuesheetId: "wrong" },
      { parentId: "s" },
    ]) {
      patch = value;
      const r = await reader.inject({
        url: `${fixture.base}/cuesheets/c`,
        headers: { authorization: "Bearer fixture-editor" },
      });
      expect(r.statusCode, r.body).toBe(503);
    }
  } finally {
    await reader.close();
  }
  expect((await req("GET", "/cuesheets/c")).statusCode).toBe(200);
});
it("retains exact program identifiers accepted by the existing create API", async () => {
  for (const id of [" p ", " "]) {
    const made = await req("POST", "/programs", { id, title: "프로그램" });
    expect(made.statusCode, made.body).toBe(201);
    expect(
      (await req("GET", `/programs/${encodeURIComponent(id)}`)).json(),
    ).toEqual(made.json());
  }
});
