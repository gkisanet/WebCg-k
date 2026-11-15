import { randomUUID } from "node:crypto";
import {
  type GraphicBundle,
  type GraphicPublication,
  type GraphicUsage,
  instantiateGraphicBundle,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  checkDesignLibraryWire,
  designLibraryReceiptAction,
  writeDesignLibraryWireCoverage,
} from "../fixtures/design-library-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("missing fixture value");
  return value;
}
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
    ...(payload ? { payload } : {}),
  });
  const url = fixture.base + path;
  checkDesignLibraryWire(method, url, response);
  const action = designLibraryReceiptAction(method, url);
  if (action && response.statusCode < 300) {
    const receiptUrl = `${fixture.base}/operations/${action}/${key}`;
    const receipt = await app.inject({
      url: receiptUrl,
      headers: { authorization: `Bearer ${token}` },
    });
    checkDesignLibraryWire("GET", receiptUrl, receipt);
    expect(receipt.statusCode, receipt.body).toBe(200);
    expect(receipt.json().result).toEqual(response.json());
  }
  return response;
}
async function recipe() {
  const draft = { ...fixture.draft, id: randomUUID(), graphicId: randomUUID() };
  expect((await request("POST", "/drafts", { draft })).statusCode).toBe(201);
  const published = await request("POST", `/drafts/${draft.id}/publish`, {
    expectedRevision: 1,
  });
  expect(published.statusCode).toBe(201);
  const publication = published.json().publication as GraphicPublication;
  const id = randomUUID();
  const item: GraphicUsage = {
    schemaVersion: 1,
    workspaceId: fixture.workspaceId,
    cuesheetId: randomUUID(),
    id,
    revision: 1,
    title: "부모 그래픽",
    parentId: null,
    instance: {
      id,
      revision: 1,
      definitionRef: {
        id: publication.definition.id,
        revision: publication.definition.revision,
      },
      variantId: null,
      overrides: {},
    },
    data: { revision: 1, values: {} },
  };
  const child = structuredClone(item);
  child.id = randomUUID();
  child.instance.id = child.id;
  child.parentId = item.id;
  child.title = "자식 그래픽";
  return {
    id: randomUUID(),
    title: "현장 연결",
    programId: null,
    designRef: null,
    slotKeys: {},
    items: [item, child],
  };
}
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  writeDesignLibraryWireCoverage("bundles");
  await app.close();
  await pool.end();
});
describe("published graphic bundles", () => {
  it("publishes once, isolates workspaces and rejects readers, altered retries and mutable snapshots", async () => {
    const body = await recipe();
    const key = randomUUID();
    const [first, retry] = await Promise.all([
      request("POST", "/bundles", body, key),
      request("POST", "/bundles", body, key),
    ]);
    expect(first.statusCode).toBe(201);
    expect(retry.json()).toEqual(first.json());
    expect((await request("GET", `/bundles/${body.id}`)).json()).toEqual(
      first.json(),
    );
    expect(
      (await request("POST", "/bundles", { ...body, title: "변경" }, key))
        .statusCode,
    ).toBe(409);
    expect(
      (
        await request(
          "POST",
          "/bundles",
          { ...body, id: randomUUID() },
          randomUUID(),
          "fixture-viewer",
        )
      ).statusCode,
    ).toBe(403);
    const other = await seedWorkspace(pool);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${other.base}/bundles/${body.id}`,
          headers: { authorization: "Bearer fixture-editor" },
        })
      ).statusCode,
    ).toBe(404);
    await expect(
      pool.query(
        "UPDATE v2_authoring.graphic_bundles SET document = document WHERE workspace_id=$1 AND id=$2",
        [fixture.workspaceId, body.id],
      ),
    ).rejects.toThrow();
    const audit = await pool.query(
      "SELECT count(*)::int AS n FROM v2_authoring.audit WHERE workspace_id=$1 AND action='bundle.publish'",
      [fixture.workspaceId],
    );
    expect(audit.rows[0].n).toBe(1);
  });
  it("rejects foreign, missing publication and broken hierarchy without storing a partial bundle", async () => {
    const body = await recipe();
    for (const mutate of [
      (items: GraphicUsage[]) => {
        required(items[0]).workspaceId = "foreign";
      },
      (items: GraphicUsage[]) => {
        required(items[1]).parentId = "missing";
      },
      (items: GraphicUsage[]) => {
        required(items[0]).instance.definitionRef.id = "missing";
      },
      (items: GraphicUsage[]) => {
        required(items[0]).parentId = required(items[1]).id;
      },
    ]) {
      const copy = structuredClone(body);
      mutate(copy.items);
      expect([400, 422]).toContain(
        (await request("POST", "/bundles", copy)).statusCode,
      );
    }
    expect((await request("GET", "/bundles")).json().items).toEqual([]);
  });
  it("inserts independent fresh identities then saves and reopens the exact pinned tree", async () => {
    const body = await recipe();
    const bundle = (await request("POST", "/bundles", body)).json()
      .bundle as GraphicBundle;
    const cuesheetId = randomUUID();
    expect(
      (
        await request("POST", "/cuesheets", {
          id: cuesheetId,
          title: "재사용 회차",
          airDate: null,
        })
      ).statusCode,
    ).toBe(201);
    const first = instantiateGraphicBundle(
      bundle,
      fixture.workspaceId,
      cuesheetId,
      randomUUID,
    );
    const second = instantiateGraphicBundle(
      bundle,
      fixture.workspaceId,
      cuesheetId,
      randomUUID,
    );
    expect(
      new Set([...first, ...second, ...bundle.items].map((item) => item.id))
        .size,
    ).toBe(6);
    expect(first[1]?.parentId).toBe(first[0]?.id);
    expect(second[1]?.parentId).toBe(second[0]?.id);
    required(first[0]).title = "이번 회차만 변경";
    expect(bundle.items[0]?.title).toBe("부모 그래픽");
    expect(second[0]?.title).toBe("부모 그래픽");
    const saved = await request("PUT", `/cuesheets/${cuesheetId}`, {
      expectedRevision: 1,
      title: "재사용 회차",
      airDate: null,
      items: [...first, ...second],
    });
    expect(saved.statusCode).toBe(200);
    const reopened = (await request("GET", `/cuesheets/${cuesheetId}`)).json();
    expect(
      reopened.items.map((item: GraphicUsage) => item.instance.definitionRef),
    ).toEqual(
      [...first, ...second].map(
        (item) => (item as GraphicUsage).instance.definitionRef,
      ),
    );
    expect(reopened.items[1].parentId).toBe(first[0]?.id);
  });
  it("filters before pagination and validates design correspondence against the fixed release", async () => {
    const body = await recipe();
    const programId = randomUUID();
    expect(
      (
        await request("POST", "/programs", {
          id: programId,
          title: "저녁 뉴스",
        })
      ).statusCode,
    ).toBe(201);
    const designId = randomUUID();
    const ref = required(body.items[0]).instance.definitionRef;
    const design = {
      id: designId,
      programId,
      title: "추석",
      revision: 1,
      mappings: [
        {
          key: "headline",
          title: "제목",
          graphicId: ref.id,
          revision: ref.revision,
        },
      ],
    };
    await pool.query(
      "INSERT INTO v2_authoring.program_designs(workspace_id,program_id,id,title) VALUES ($1,$2,$3,$4)",
      [fixture.workspaceId, programId, designId, "추석"],
    );
    await pool.query(
      "INSERT INTO v2_authoring.program_design_releases(workspace_id,program_id,design_id,revision,document,actor_id) VALUES ($1,$2,$3,1,$4::jsonb,$5)",
      [
        fixture.workspaceId,
        programId,
        designId,
        JSON.stringify(design),
        "fixture-editor",
      ],
    );
    const linked = {
      ...body,
      programId,
      designRef: { id: designId, revision: 1 },
      slotKeys: { [required(body.items[0]).id]: "headline" },
    };
    expect(
      (
        await request("POST", "/bundles", {
          ...linked,
          slotKeys: { [required(body.items[0]).id]: "missing" },
        })
      ).statusCode,
    ).toBe(422);
    expect((await request("POST", "/bundles", linked)).statusCode).toBe(201);
    expect(
      (
        await request("POST", "/bundles", {
          ...linked,
          id: randomUUID(),
          title: "현장 연결 둘",
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (await request("POST", "/bundles", { ...body, id: randomUUID() }))
        .statusCode,
    ).toBe(201);
    const filter = `/bundles?programId=${programId}&q=${encodeURIComponent("현장")}&limit=1`;
    const first = (await request("GET", filter)).json();
    const next = (
      await request("GET", `${filter}&after=${first.nextCursor}`)
    ).json();
    expect(first.items).toHaveLength(1);
    expect(next.items).toHaveLength(1);
    expect(next.nextCursor).toBeNull();
    expect(first.items[0].id).not.toBe(next.items[0].id);
    const bundle = first.items[0] as GraphicBundle;
    const changed = instantiateGraphicBundle(
      bundle,
      fixture.workspaceId,
      randomUUID(),
      randomUUID,
      {
        ...design,
        mappings: [
          {
            ...required(design.mappings[0]),
            graphicId: "new-graphic",
            revision: 2,
          },
        ],
      },
    );
    expect((changed[0] as GraphicUsage).instance.definitionRef).toEqual({
      id: "new-graphic",
      revision: 2,
    });
    expect((changed[1] as GraphicUsage).instance.definitionRef).toEqual(ref);
    expect(() =>
      instantiateGraphicBundle(
        bundle,
        fixture.workspaceId,
        randomUUID(),
        randomUUID,
        { ...design, mappings: [] },
      ),
    ).toThrow("bundle_mapping_missing");
  });
});

it("checks all bundle action receipts, preserving draft/release counters and historical content", async () => {
  const source = await recipe();
  const writes = [
    {
      action: "bundle.publish",
      method: "POST" as const,
      path: "/bundles",
      payload: source,
    },
    {
      action: "bundle.draft.open",
      method: "POST" as const,
      path: `/bundles/${source.id}/draft`,
      payload: { sourceRevision: 1, expectedRevision: null },
    },
    {
      action: "bundle.draft.save",
      method: "PUT" as const,
      path: `/bundles/${source.id}/draft`,
      payload: {
        expectedRevision: 1,
        title: source.title,
        items: source.items,
        slotKeys: {},
      },
    },
    {
      action: "bundle.release.publish",
      method: "POST" as const,
      path: `/bundles/${source.id}/releases`,
      payload: { expectedDraftRevision: 2 },
    },
  ];
  for (const write of writes) {
    const key = randomUUID();
    const response = await request(
      write.method,
      write.path,
      write.payload,
      key,
    );
    expect(response.statusCode, response.body).toBeLessThan(300);
    const original = response.json();
    for (const change of ["revision", "id", "workspaceId"]) {
      const altered = structuredClone(original);
      const record = altered.bundle ?? altered.draft;
      record[change] = change === "revision" ? 999 : "wrong";
      await pool.query(
        "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
        [fixture.workspaceId, key, JSON.stringify(altered)],
      );
      for (const failed of [
        await request("GET", `/operations/${write.action}/${key}`),
        await request(write.method, write.path, write.payload, key),
      ]) {
        expect(failed.statusCode, failed.body).toBe(503);
        expect(failed.json()).toEqual({
          error: { code: "temporarily_unavailable" },
        });
      }
    }
    await pool.query(
      "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
      [fixture.workspaceId, key, JSON.stringify(original)],
    );
    expect(
      (await request(write.method, write.path, write.payload, key)).json(),
    ).toEqual(original);
  }
  const draftRead = await request("GET", `/bundles/${source.id}/draft`);
  expect(draftRead.statusCode, draftRead.body).toBe(200);
  expect(draftRead.json().draft).toMatchObject({
    revision: 3,
    sourceRevision: 2,
  });
  const first = await request("GET", `/bundles/${source.id}/releases?limit=1`);
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json().nextCursor).toBe("2");
  const last = await request(
    "GET",
    `/bundles/${source.id}/releases?after=${first.json().nextCursor}&limit=1`,
  );
  expect(last.statusCode, last.body).toBe(200);
  expect(last.json().items[0].revision).toBe(1);
  expect(last.json().nextCursor).toBeNull();
  const status = (
    await request("GET", `/resources/bundle/${source.id}/lifecycle`)
  ).json();
  expect(
    (
      await request("POST", `/resources/bundle/${source.id}/archive`, {
        expectedRevision: status.revision,
        lifecycleRevision: status.lifecycleRevision,
      })
    ).statusCode,
  ).toBe(200);
  expect((await request("GET", `/bundles/${source.id}`)).statusCode).toBe(404);
  expect((await request("GET", `/bundles/${source.id}/draft`)).statusCode).toBe(
    404,
  );
  expect(
    (await request("GET", `/bundles/${source.id}?revision=1`)).statusCode,
  ).toBe(200);
});
it("checks bundle storage row identity, revision and scope without changing immutable releases", async () => {
  const source = await recipe();
  expect((await request("POST", "/bundles", source)).statusCode).toBe(201);
  expect(
    (
      await request("POST", `/bundles/${source.id}/draft`, {
        sourceRevision: 1,
        expectedRevision: null,
      })
    ).statusCode,
  ).toBe(200);
  let patch: Record<string, unknown> = {};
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
                    sql.startsWith("SELECT document") &&
                    (sql.includes("v2_authoring.graphic_bundles") ||
                      sql.includes("v2_authoring.graphic_bundle_drafts"))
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
      for (const path of [
        "/bundles",
        `/bundles/${source.id}?revision=1`,
        `/bundles/${source.id}/releases`,
        `/bundles/${source.id}/draft`,
      ]) {
        const response = await reader.inject({
          url: fixture.base + path,
          headers: { authorization: "Bearer fixture-editor" },
        });
        expect(response.statusCode, response.body).toBe(503);
        expect(response.json()).toEqual({
          error: { code: "temporarily_unavailable" },
        });
      }
    }
    patch = { sourceRevision: 999 };
    const badSource = await reader.inject({
      url: `${fixture.base}/bundles/${source.id}/draft`,
      headers: { authorization: "Bearer fixture-editor" },
    });
    expect(badSource.statusCode, badSource.body).toBe(503);
  } finally {
    await reader.close();
  }
  expect(
    (await request("GET", `/bundles/${source.id}?revision=1`)).statusCode,
  ).toBe(200);
});
