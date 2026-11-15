import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type {
  CuesheetItem,
  CuesheetSection,
  GraphicDraft,
  GraphicPublication,
  GraphicUsage,
} from "@webcg/contracts";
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

const headers = (key = randomUUID(), token = "fixture-editor") => ({
  authorization: `Bearer ${token}`,
  "idempotency-key": key,
});
async function request(
  method: "GET" | "POST" | "PUT",
  url: string,
  payload?: object,
  key = randomUUID(),
  token = "fixture-editor",
) {
  const options = {
    method,
    url: `${fixture.base}${url}`,
    headers: headers(key, token),
  };
  const response = await (payload === undefined
    ? app.inject(options)
    : app.inject({ ...options, payload }));
  checkProductionWire(method, options.url, response);
  return response;
}
/** A published graphic to reference, plus its publication document. */
async function publishedGraphic() {
  const draft = { ...fixture.draft, id: randomUUID(), graphicId: randomUUID() };
  const created = await request("POST", "/drafts", { draft });
  expect(created.statusCode).toBe(201);
  const released = await request("POST", `/drafts/${draft.id}/publish`, {
    expectedRevision: 1,
  });
  expect(released.statusCode).toBe(201);
  return released.json() as {
    publication: GraphicPublication;
    draft: GraphicDraft;
  };
}
function usage(
  cuesheetId: string,
  publication: GraphicPublication,
  overrides: Partial<GraphicUsage> = {},
): GraphicUsage {
  const id = overrides.id ?? randomUUID();
  return {
    schemaVersion: 1,
    workspaceId: fixture.workspaceId,
    cuesheetId,
    id,
    revision: 1,
    title: "큐 항목",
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
    ...overrides,
  } as GraphicUsage;
}
function section(
  cuesheetId: string,
  overrides: Partial<CuesheetSection> = {},
): CuesheetSection {
  return {
    schemaVersion: 1,
    kind: "section",
    workspaceId: fixture.workspaceId,
    cuesheetId,
    id: randomUUID(),
    revision: 1,
    title: "1부",
    parentId: null,
    ...overrides,
  };
}
async function cuesheet(airDate: string | null = null) {
  const id = randomUUID();
  const created = await request("POST", "/cuesheets", {
    id,
    title: "큐시트",
    airDate,
  });
  expect(created.statusCode).toBe(201);
  return id;
}
const itemCount = async (cuesheetId: string) =>
  (
    await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM v2_authoring.cuesheet_items
       WHERE workspace_id = $1 AND cuesheet_id = $2`,
      [fixture.workspaceId, cuesheetId],
    )
  ).rows[0]?.n;

beforeAll(async () => {
  await migrate(pool);
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  writeProductionWireCoverage("cuesheets");
  await pool.end();
});

describe("cuesheet storage", () => {
  it.each([undefined, []])(
    "creates a persisted default section with omitted/empty items: %j",
    async (items) => {
      const id = randomUUID(),
        key = randomUUID();
      const body = {
        id,
        title: "기본 구성",
        airDate: null,
        ...(items ? { items } : {}),
      };
      const created = await request("POST", "/cuesheets", body, key);
      expect(created.statusCode).toBe(201);
      expect(created.json().items).toMatchObject([
        {
          schemaVersion: 1,
          kind: "section",
          title: "기본 섹션",
          revision: 1,
          workspaceId: fixture.workspaceId,
          cuesheetId: id,
          parentId: null,
        },
      ]);
      expect(created.json().items).toHaveLength(1);
      expect((await request("GET", `/cuesheets/${id}`)).json()).toEqual(
        created.json(),
      );
      expect((await request("POST", "/cuesheets", body, key)).json()).toEqual(
        created.json(),
      );
      expect(
        (await request("GET", `/operations/cuesheet.create/${key}`)).json()
          .result,
      ).toEqual(created.json());
      expect(await itemCount(id)).toBe(1);
    },
  );
  it("puts graphics-only creation inside a default section and preserves nesting and inputs", async () => {
    const { publication } = await publishedGraphic();
    const id = randomUUID();
    const parent = usage(id, publication),
      child = usage(id, publication, { parentId: parent.id });
    const created = await request("POST", "/cuesheets", {
      id,
      title: "자동 생성",
      airDate: null,
      items: [parent, child],
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().items[0]).toMatchObject({
      kind: "section",
      title: "기본 섹션",
    });
    expect(created.json().items.slice(1)).toEqual([parent, child]);
    expect((await request("GET", `/cuesheets/${id}`)).json()).toEqual(
      created.json(),
    );
  });
  it("rejects sectionless creation that would exceed the item limit without a partial cue", async () => {
    const { publication } = await publishedGraphic();
    const id = randomUUID();
    const created = await request("POST", "/cuesheets", {
      id,
      title: "항목 제한",
      airDate: null,
      items: Array.from({ length: 500 }, () => usage(id, publication)),
    });
    expect(created.statusCode).toBe(400);
    expect((await request("GET", `/cuesheets/${id}`)).statusCode).toBe(404);
    expect(await itemCount(id)).toBe(0);
  });
  it("creates reviewed imported items in one transaction and recovers the creation receipt", async () => {
    const { publication } = await publishedGraphic();
    const id = randomUUID(),
      first = usage(id, publication),
      key = randomUUID();
    const body = {
      id,
      title: "JSON·CSV에서 생성",
      airDate: null,
      items: [section(id), first],
      itemDesignSources: { [first.id]: null },
    };
    const result = await request("POST", "/cuesheets", body, key);
    expect(result.statusCode).toBe(201);
    expect(result.json().items).toEqual(body.items);
    expect(result.json().cuesheet.revision).toBe(2);
    const reopened = await request("GET", `/cuesheets/${id}`);
    expect(reopened.json()).toEqual(result.json());
    expect((await request("POST", "/cuesheets", body, key)).json()).toEqual(
      result.json(),
    );
  });
  it("leaves no empty cue or item when imported references fail validation", async () => {
    const { publication } = await publishedGraphic();
    const id = randomUUID(),
      valid = usage(id, publication),
      missing = usage(id, publication);
    missing.instance.definitionRef.revision = 999;
    const result = await request("POST", "/cuesheets", {
      id,
      title: "실패한 가져오기",
      airDate: null,
      items: [section(id), valid, missing],
    });
    expect(result.statusCode).toBe(422);
    expect((await request("GET", `/cuesheets/${id}`)).statusCode).toBe(404);
    expect(await itemCount(id)).toBe(0);
  });
  it("rejects imported items for another cue and read-only actors before creating anything", async () => {
    const { publication } = await publishedGraphic();
    const id = randomUUID(),
      first = usage("wrong-cue", publication);
    const body = {
      id,
      title: "검토할 가져오기",
      airDate: null,
      items: [first],
    };
    expect((await request("POST", "/cuesheets", body)).statusCode).toBe(400);
    expect(
      (
        await request(
          "POST",
          "/cuesheets",
          body,
          randomUUID(),
          "fixture-viewer",
        )
      ).statusCode,
    ).toBe(403);
    expect((await request("GET", `/cuesheets/${id}`)).statusCode).toBe(404);
  });
  it("creates a cuesheet with a default section and saves ordered items", async () => {
    const { publication } = await publishedGraphic();
    const id = await cuesheet();
    const opened = await request("GET", `/cuesheets/${id}`);
    expect(opened.json().cuesheet.revision).toBe(1);
    expect(opened.json().items).toMatchObject([
      { kind: "section", title: "기본 섹션", parentId: null },
    ]);
    const first = usage(id, publication, { title: "첫 항목" });
    const second = usage(id, publication, { title: "둘째 항목" });
    const saved = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "저녁 뉴스",
      airDate: null,
      items: [first, second],
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().cuesheet.revision).toBe(2);
    expect(saved.json().cuesheet.title).toBe("저녁 뉴스");
    const reopened = await request("GET", `/cuesheets/${id}`);
    expect(
      (reopened.json().items as GraphicUsage[]).map((item) => item.title),
    ).toEqual(["첫 항목", "둘째 항목"]);
    // Reordering is a plain whole-set save.
    const reordered = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 2,
      title: "저녁 뉴스",
      airDate: null,
      items: [second, first],
    });
    expect(reordered.statusCode).toBe(200);
    const after = await request("GET", `/cuesheets/${id}`);
    expect(
      (after.json().items as GraphicUsage[]).map((item) => item.title),
    ).toEqual(["둘째 항목", "첫 항목"]);
  });

  it("keeps two items on the same graphic independent", async () => {
    const { publication } = await publishedGraphic();
    const field = publication.definition.base.fields.find(
      (entry) => entry.type === "string",
    );
    const id = await cuesheet();
    const left = usage(id, publication, { title: "왼쪽" });
    const right = usage(id, publication, { title: "오른쪽" });
    if (field) {
      left.data = { revision: 1, values: { [field.id]: "왼쪽 문구" } };
      right.data = { revision: 1, values: { [field.id]: "오른쪽 문구" } };
    }
    await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "큐시트",
      airDate: null,
      items: [left, right],
    });
    const items = (await request("GET", `/cuesheets/${id}`)).json()
      .items as GraphicUsage[];
    expect(items).toHaveLength(2);
    expect(items[0]?.id).not.toBe(items[1]?.id);
    expect(items[0]?.instance.definitionRef).toEqual(
      items[1]?.instance.definitionRef,
    );
    if (field) {
      expect(items[0]?.data.values[field.id]).toBe("왼쪽 문구");
      expect(items[1]?.data.values[field.id]).toBe("오른쪽 문구");
    }
  });

  it("isolates an existing item from a later release of the same graphic", async () => {
    const released = await publishedGraphic();
    const id = await cuesheet();
    const pinned = usage(id, released.publication, { title: "r1 고정" });
    await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "큐시트",
      airDate: null,
      items: [pinned],
    });
    const second = await request(
      "POST",
      `/drafts/${released.draft.id}/publish`,
      { expectedRevision: released.draft.revision },
    );
    expect(second.json().publication.definition.revision).toBe(2);
    const items = (await request("GET", `/cuesheets/${id}`)).json()
      .items as GraphicUsage[];
    expect(items[0]?.instance.definitionRef.revision).toBe(1);
  });

  it("refuses an item whose referenced revision was never published", async () => {
    const { publication } = await publishedGraphic();
    const id = await cuesheet();
    const future = usage(id, publication);
    future.instance.definitionRef = {
      id: publication.definition.id,
      revision: 9,
    };
    const response = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "큐시트",
      airDate: null,
      items: [future],
    });
    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe("publication_missing");
    expect(await itemCount(id)).toBe(1);
  });

  it("refuses an unknown field and leaves no partial item set", async () => {
    const { publication } = await publishedGraphic();
    const id = await cuesheet();
    const good = usage(id, publication, { title: "정상" });
    const bad = usage(id, publication, { title: "잘못된 필드" });
    bad.data = { revision: 1, values: { "not-a-field": "값" } };
    const response = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "큐시트",
      airDate: null,
      items: [good, bad],
    });
    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe("usage_invalid");
    expect(await itemCount(id)).toBe(1);
  });

  it("stores a parent before its child and rejects a cycle", async () => {
    const { publication } = await publishedGraphic();
    const id = await cuesheet();
    const parent = usage(id, publication, { title: "부모" });
    const child = usage(id, publication, {
      title: "자식",
      parentId: parent.id,
    });
    // The child is listed first on purpose: storage must order parents itself.
    const saved = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "큐시트",
      airDate: null,
      items: [child, parent],
    });
    expect(saved.statusCode).toBe(200);
    const items = (await request("GET", `/cuesheets/${id}`)).json()
      .items as GraphicUsage[];
    expect(items.map((item) => item.title)).toEqual(["부모", "자식"]);
    const cycle = usage(id, publication, { title: "고리", id: parent.id });
    cycle.parentId = child.id;
    const rejected = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 2,
      title: "큐시트",
      airDate: null,
      items: [cycle, { ...child, parentId: parent.id }],
    });
    expect(rejected.statusCode).toBe(400);
    const unchanged = (await request("GET", `/cuesheets/${id}`)).json()
      .items as GraphicUsage[];
    expect(unchanged.map((item) => item.title)).toEqual(["부모", "자식"]);
  });

  it("keeps sections in the same ordered list as the graphics they divide", async () => {
    const { publication } = await publishedGraphic();
    const id = await cuesheet();
    const opening = section(id, { title: "1부 여는 꼭지" });
    const first = usage(id, publication, { title: "첫 그래픽" });
    const closing = section(id, { title: "2부" });
    const second = usage(id, publication, { title: "둘째 그래픽" });
    const saved = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "구분선 있는 큐시트",
      airDate: null,
      items: [opening, first, closing, second],
    });
    expect(saved.statusCode).toBe(200);
    const items = (await request("GET", `/cuesheets/${id}`)).json()
      .items as CuesheetItem[];
    expect(items.map((item) => item.title)).toEqual([
      "1부 여는 꼭지",
      "첫 그래픽",
      "2부",
      "둘째 그래픽",
    ]);
    expect(
      items.map((item) => ("kind" in item ? item.kind : "graphic")),
    ).toEqual(["section", "graphic", "section", "graphic"]);
    // A section names no publication, so its columns stay empty.
    const rows = await pool.query<{ kind: string; graphic_id: string | null }>(
      `SELECT kind, graphic_id FROM v2_authoring.cuesheet_items
       WHERE workspace_id = $1 AND cuesheet_id = $2 ORDER BY position`,
      [fixture.workspaceId, id],
    );
    expect(rows.rows.map((row) => [row.kind, row.graphic_id === null])).toEqual(
      [
        ["section", true],
        ["graphic", false],
        ["section", true],
        ["graphic", false],
      ],
    );
    // A section is not reachable through the publication reverse lookup.
    const used = await request(
      "GET",
      `/publications/${publication.definition.id}/usage`,
    );
    expect(
      (used.json().items as { itemId: string }[]).map((row) => row.itemId),
    ).toEqual([first.id, second.id]);
  });

  it("refuses a section that carries graphic values or nests under a parent", async () => {
    const { publication } = await publishedGraphic();
    const id = await cuesheet();
    const parent = usage(id, publication, { title: "부모" });
    await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "큐시트",
      airDate: null,
      items: [parent],
    });
    // A section has no instance or data: the union has no branch that accepts both.
    const hybrid = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 2,
      title: "큐시트",
      airDate: null,
      items: [parent, { ...section(id), data: { revision: 1, values: {} } }],
    });
    expect(hybrid.statusCode).toBe(400);
    // Hierarchy is between graphics, so a section cannot be a child.
    const nested = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 2,
      title: "큐시트",
      airDate: null,
      items: [parent, { ...section(id), parentId: parent.id }],
    });
    expect(nested.statusCode).toBe(400);
    // Nor a parent.
    const divider = section(id);
    const under = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 2,
      title: "큐시트",
      airDate: null,
      items: [
        divider,
        usage(id, publication, { title: "자식", parentId: divider.id }),
      ],
    });
    expect(under.statusCode).toBe(400);
    const unchanged = (await request("GET", `/cuesheets/${id}`)).json()
      .items as CuesheetItem[];
    expect(unchanged.map((item) => item.title)).toEqual(["부모"]);
  });

  it("rejects a stale revision, a foreign cuesheet id and a duplicate item id", async () => {
    const { publication } = await publishedGraphic();
    const id = await cuesheet();
    const item = usage(id, publication);
    await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "큐시트",
      airDate: null,
      items: [item],
    });
    const stale = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "큐시트",
      airDate: null,
      items: [],
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toEqual({
      code: "revision_conflict",
      currentRevision: 2,
    });
    const foreign = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 2,
      title: "큐시트",
      airDate: null,
      items: [usage("another-cuesheet", publication)],
    });
    expect(foreign.statusCode).toBe(400);
    const duplicate = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 2,
      title: "큐시트",
      airDate: null,
      items: [item, { ...item, title: "같은 ID" }],
    });
    expect(duplicate.statusCode).toBe(400);
    expect(await itemCount(id)).toBe(1);
  });

  it("replays a repeated save key and conflicts on a changed payload", async () => {
    const { publication } = await publishedGraphic();
    const id = await cuesheet();
    const item = usage(id, publication);
    const key = randomUUID();
    const first = await request(
      "PUT",
      `/cuesheets/${id}`,
      { expectedRevision: 1, title: "큐시트", airDate: null, items: [item] },
      key,
    );
    const repeat = await request(
      "PUT",
      `/cuesheets/${id}`,
      { expectedRevision: 1, title: "큐시트", airDate: null, items: [item] },
      key,
    );
    expect(repeat.json()).toEqual(first.json());
    expect(await itemCount(id)).toBe(1);
    const changed = await request(
      "PUT",
      `/cuesheets/${id}`,
      { expectedRevision: 1, title: "다른 제목", airDate: null, items: [item] },
      key,
    );
    expect(changed.statusCode).toBe(409);
    expect(changed.json().error.code).toBe("idempotency_conflict");
    const lookup = await request("GET", `/operations/cuesheet.save/${key}`);
    expect(lookup.json().status).toBe("committed");
    expect(lookup.json().result.cuesheet.revision).toBe(2);
  });

  it("reports which cuesheet items depend on a published graphic", async () => {
    const { publication } = await publishedGraphic();
    const other = await publishedGraphic();
    const id = await cuesheet();
    await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "큐시트",
      airDate: null,
      items: [
        usage(id, publication, { title: "사용 1" }),
        usage(id, publication, { title: "사용 2" }),
      ],
    });
    const used = await request(
      "GET",
      `/publications/${publication.definition.id}/usage`,
    );
    expect(used.json().items).toHaveLength(2);
    expect(used.json().items[0]).toMatchObject({
      cuesheetId: id,
      revision: 1,
      title: "사용 1",
    });
    const unused = await request(
      "GET",
      `/publications/${other.publication.definition.id}/usage`,
    );
    expect(unused.json().items).toEqual([]);
  });

  it("requires cuesheet.edit to write and draft.read to browse", async () => {
    const { publication } = await publishedGraphic();
    const id = await cuesheet();
    await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "큐시트",
      airDate: null,
      items: [usage(id, publication)],
    });
    const forbidden = await request(
      "PUT",
      `/cuesheets/${id}`,
      {
        expectedRevision: 2,
        title: "읽기 전용 시도",
        airDate: null,
        items: [],
      },
      randomUUID(),
      "fixture-viewer",
    );
    expect(forbidden.statusCode).toBe(403);
    const readable = await request(
      "GET",
      `/cuesheets/${id}`,
      undefined,
      randomUUID(),
      "fixture-viewer",
    );
    expect(readable.statusCode).toBe(200);
    expect(readable.json().items).toHaveLength(1);
    expect(await itemCount(id)).toBe(1);
  });

  it("lists cuesheets with item counts and isolates workspaces", async () => {
    const { publication } = await publishedGraphic();
    const first = await cuesheet();
    await cuesheet();
    await request("PUT", `/cuesheets/${first}`, {
      expectedRevision: 1,
      title: "항목 있는 큐시트",
      airDate: null,
      items: [usage(first, publication)],
    });
    const list = await request("GET", "/cuesheets?limit=100");
    const items = list.json().items as {
      id: string;
      itemCount: number;
      revision: number;
    }[];
    expect(items).toHaveLength(2);
    expect(items.find((row) => row.id === first)).toMatchObject({
      itemCount: 1,
      revision: 2,
    });
    const other = await seedWorkspace(pool);
    const foreign = await app.inject({
      method: "GET",
      url: `/api/v2/workspaces/${other.workspaceId}/cuesheets/${first}`,
      headers: { authorization: "Bearer fixture-editor" },
    });
    expect(foreign.statusCode).toBe(404);
  });

  it("copies an episode with fresh item IDs and the same pinned releases", async () => {
    const { publication } = await publishedGraphic();
    const source = await cuesheet("2026-09-21");
    const opening = section(source, { title: "1부" });
    const parent = usage(source, publication, { title: "부모" });
    parent.data.values["title-field"] = "복제할 문구";
    parent.instance.overrides["title-size"] = 56;
    const child = usage(source, publication, {
      title: "자식",
      parentId: parent.id,
    });
    const saved = await request("PUT", `/cuesheets/${source}`, {
      expectedRevision: 1,
      title: "지난 회차",
      airDate: "2026-09-21",
      items: [opening, parent, child],
    });
    expect(saved.statusCode).toBe(200);
    const id = randomUUID();
    const copied = await request("POST", "/cuesheets/copies", {
      id,
      sourceId: source,
      title: "이번 회차",
      airDate: "2026-09-28",
    });
    expect(copied.statusCode).toBe(201);
    const made = copied.json() as {
      cuesheet: { id: string; revision: number; airDate: string };
      items: CuesheetItem[];
    };
    expect(made.cuesheet.revision).toBe(1);
    expect(made.cuesheet.airDate).toBe("2026-09-28");
    expect(made.items.map((item) => item.title)).toEqual([
      "1부",
      "부모",
      "자식",
    ]);
    // Independent identities, same broadcast content.
    expect(made.items.map((item) => item.id)).not.toEqual([
      opening.id,
      parent.id,
      child.id,
    ]);
    for (const item of made.items) expect(item.cuesheetId).toBe(id);
    const copiedParent = made.items[1];
    const copiedChild = made.items[2];
    if (!copiedParent || !copiedChild) throw new Error("copy missing");
    expect(copiedChild.parentId).toBe(copiedParent.id);
    if ("instance" in copiedParent) {
      expect(copiedParent.data).toEqual(parent.data);
      expect(copiedParent.instance.overrides).toEqual(
        parent.instance.overrides,
      );
      expect(copiedParent.instance.id).toBe(copiedParent.id);
      expect(copiedParent.instance.definitionRef).toEqual(
        parent.instance.definitionRef,
      );
    }
    // Reading it back gives the same order, and the source is untouched.
    const reopened = (await request("GET", `/cuesheets/${id}`)).json();
    expect((reopened.items as CuesheetItem[]).map((item) => item.id)).toEqual(
      made.items.map((item) => item.id),
    );
    const original = (await request("GET", `/cuesheets/${source}`)).json();
    expect((original.items as CuesheetItem[]).map((item) => item.id)).toEqual([
      opening.id,
      parent.id,
      child.id,
    ]);
    expect(original.cuesheet.airDate).toBe("2026-09-21");
    // The same key replays; a missing or self-referencing source is refused.
    const key = randomUUID();
    const first = await request(
      "POST",
      "/cuesheets/copies",
      {
        id: randomUUID(),
        sourceId: source,
        title: "다시 한 번",
        airDate: null,
      },
      key,
    );
    expect(first.statusCode).toBe(201);
    const replay = await request(
      "POST",
      "/cuesheets/copies",
      {
        id: first.json().cuesheet.id,
        sourceId: source,
        title: "다시 한 번",
        airDate: null,
      },
      key,
    );
    expect(replay.statusCode).toBe(201);
    expect(replay.json()).toEqual(first.json());
    const changedRetry = await request(
      "POST",
      "/cuesheets/copies",
      {
        id: first.json().cuesheet.id,
        sourceId: source,
        title: "다른 요청",
        airDate: null,
      },
      key,
    );
    expect(changedRetry.statusCode).toBe(409);
    const again = await request("POST", "/cuesheets/copies", {
      id: randomUUID(),
      sourceId: randomUUID(),
      title: "없는 원본",
      airDate: null,
    });
    expect(again.statusCode).toBe(404);
    const itself = randomUUID();
    const self = await request("POST", "/cuesheets/copies", {
      id: itself,
      sourceId: itself,
      title: "자기 복사",
      airDate: null,
    });
    expect(self.statusCode).toBe(400);
  });

  it("pins reviewed episode copies and checks source revision only before the first commit", async () => {
    const source = await cuesheet();
    const payload = {
      id: randomUUID(),
      sourceId: source,
      sourceRevision: 1,
      title: "검토한 회차",
      airDate: null,
    };
    const changed = await request("PUT", `/cuesheets/${source}`, {
      expectedRevision: 1,
      title: "원본 수정",
      airDate: null,
      items: [],
    });
    expect(changed.statusCode).toBe(200);
    const key = randomUUID();
    const stale = await request("POST", "/cuesheets/copies", payload, key);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe("revision_conflict");
    expect((await request("GET", `/cuesheets/${payload.id}`)).statusCode).toBe(
      404,
    );
    const reviewed = { ...payload, sourceRevision: 2 };
    const made = await request("POST", "/cuesheets/copies", reviewed, key);
    expect(made.statusCode).toBe(201);
    expect(
      (
        await request("PUT", `/cuesheets/${source}`, {
          expectedRevision: 2,
          title: "검토 이후 수정",
          airDate: null,
          items: [],
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await request("POST", "/cuesheets/copies", reviewed, key)).json(),
    ).toEqual(made.json());
    expect(
      (await request("GET", `/operations/cuesheet.duplicate/${key}`)).json()
        .result,
    ).toEqual(made.json());
  });

  it("commits concurrent copy retries once and recovers only the actor's original result", async () => {
    const source = await cuesheet("2026-09-21");
    const opening = section(source, { title: "복제 당시 문구" });
    const saved = await request("PUT", `/cuesheets/${source}`, {
      expectedRevision: 1,
      title: "원본 회차",
      airDate: "2026-09-21",
      items: [opening],
    });
    expect(saved.statusCode).toBe(200);
    const key = randomUUID();
    const payload = {
      id: randomUUID(),
      sourceId: source,
      title: "새 회차",
      airDate: "2026-09-28",
    };
    const [first, concurrent] = await Promise.all([
      request("POST", "/cuesheets/copies", payload, key),
      request("POST", "/cuesheets/copies", payload, key),
    ]);
    expect(first.statusCode).toBe(201);
    expect(concurrent.statusCode).toBe(201);
    expect(concurrent.json()).toEqual(first.json());
    expect(await itemCount(payload.id)).toBe(1);
    const audit = await pool.query(
      `SELECT target_id FROM v2_authoring.audit
       WHERE workspace_id = $1 AND actor_id = 'editor'
         AND action = 'cuesheet.duplicate' AND key = $2`,
      [fixture.workspaceId, key],
    );
    expect(audit.rows).toEqual([{ target_id: payload.id }]);

    // A lost response still names the committed snapshot even if the source changed.
    const changed = await request("PUT", `/cuesheets/${source}`, {
      expectedRevision: 2,
      title: "원본 회차",
      airDate: "2026-09-21",
      items: [{ ...opening, title: "나중에 바뀐 문구" }],
    });
    expect(changed.statusCode).toBe(200);
    const recovered = await request(
      "GET",
      `/operations/cuesheet.duplicate/${key}`,
    );
    expect(recovered.statusCode).toBe(200);
    expect(recovered.json()).toEqual({
      status: "committed",
      action: "cuesheet.duplicate",
      key,
      result: first.json(),
    });
    const replay = await request("POST", "/cuesheets/copies", payload, key);
    expect(replay.statusCode).toBe(201);
    expect(replay.json()).toEqual(first.json());
    const anotherActor = await request(
      "GET",
      `/operations/cuesheet.duplicate/${key}`,
      undefined,
      randomUUID(),
      "fixture-other-editor",
    );
    expect(anotherActor.statusCode).toBe(200);
    expect(anotherActor.json()).toEqual({ status: "unknown" });
  });

  it("refuses copying across workspaces or without edit permission", async () => {
    const source = await cuesheet();
    const payload = {
      id: randomUUID(),
      sourceId: source,
      title: "권한 검사",
      airDate: null,
    };
    expect(
      (
        await request(
          "POST",
          "/cuesheets/copies",
          payload,
          randomUUID(),
          "fixture-viewer",
        )
      ).statusCode,
    ).toBe(403);
    const other = await seedWorkspace(pool);
    const foreign = await app.inject({
      method: "POST",
      url: `${other.base}/cuesheets/copies`,
      headers: headers(),
      payload,
    });
    expect(foreign.statusCode).toBe(404);
    expect((await request("GET", `/cuesheets/${payload.id}`)).statusCode).toBe(
      404,
    );
  });

  it("normalises a legacy document without changing its revision and allows saving", async () => {
    const id = await cuesheet();
    // Only synthetic data in the isolated fixture DB; never pick a developer's row.
    await pool.query(
      `UPDATE v2_authoring.cuesheets SET document = document - 'airDate'
      WHERE workspace_id = $1 AND id = $2`,
      [fixture.workspaceId, id],
    );
    const sql = await readFile(
      new URL(
        "../../../apps/api/migrations/006-cuesheet-air-date.sql",
        import.meta.url,
      ),
      "utf8",
    );
    await pool.query(sql);
    await pool.query(sql);
    const opened = (await request("GET", `/cuesheets/${id}`)).json();
    expect(opened.cuesheet.airDate).toBe(null);
    expect(opened.cuesheet.revision).toBe(1);
    const saved = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: opened.cuesheet.title,
      airDate: opened.cuesheet.airDate,
      items: opened.items,
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().cuesheet.revision).toBe(2);
  });

  it("keeps date filtering while following the cursor", async () => {
    const expected = [
      await cuesheet("2026-10-01"),
      await cuesheet("2026-10-01"),
    ].sort();
    await cuesheet("2026-10-02");
    await cuesheet();
    const first = (
      await request("GET", "/cuesheets?date=2026-10-01&limit=1")
    ).json();
    expect(first.items.map((item: { id: string }) => item.id)).toEqual([
      expected[0],
    ]);
    const next = (
      await request(
        "GET",
        `/cuesheets?date=2026-10-01&limit=1&after=${first.nextCursor}`,
      )
    ).json();
    expect(next.items.map((item: { id: string }) => item.id)).toEqual([
      expected[1],
    ]);
    expect(next.nextCursor).toBe(null);
  });

  it("finds cuesheets by broadcast date and refuses a date the calendar has not", async () => {
    const day = await cuesheet("2026-10-01");
    const other = await cuesheet("2026-10-02");
    const undated = await cuesheet();
    const onDay = (await request("GET", "/cuesheets?date=2026-10-01")).json();
    expect((onDay.items as { id: string }[]).map((row) => row.id)).toEqual([
      day,
    ]);
    const all = (await request("GET", "/cuesheets")).json() as {
      items: { id: string; airDate: string | null }[];
    };
    const mine: string[] = [day, other, undated];
    expect(all.items.filter((row) => mine.includes(row.id)).length).toBe(3);
    expect(all.items.find((row) => row.id === undated)?.airDate).toBe(null);
    expect(
      (await request("GET", "/cuesheets?date=2026-13-01")).statusCode,
    ).toBe(400);
    const impossible = await request("POST", "/cuesheets", {
      id: randomUUID(),
      title: "없는 날",
      airDate: "2026-02-31",
    });
    expect(impossible.statusCode).toBe(400);
    // A save carries the date, and the audit notes that it changed.
    const moved = await request("PUT", `/cuesheets/${day}`, {
      expectedRevision: 1,
      title: "큐시트",
      airDate: "2026-10-03",
      items: [],
    });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().cuesheet.airDate).toBe("2026-10-03");
    const audit = await pool.query<{ changed_sections: string[] }>(
      `SELECT changed_sections FROM v2_authoring.audit
       WHERE workspace_id = $1 AND target_id = $2 AND action = 'cuesheet.save'`,
      [fixture.workspaceId, day],
    );
    expect(audit.rows[0]?.changed_sections).toContain("airDate");
  });

  it("records cuesheet audit separately from draft history", async () => {
    const { publication } = await publishedGraphic();
    const id = await cuesheet();
    const initial = (await request("GET", `/cuesheets/${id}`)).json().items[0];
    const item = usage(id, publication);
    await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "감사 확인",
      airDate: null,
      items: [item],
    });
    const audit = await pool.query<{
      action: string;
      target_id: string;
      changed_sections: string[];
    }>(
      `SELECT action, target_id, changed_sections FROM v2_authoring.audit
       WHERE workspace_id = $1 AND action LIKE 'cuesheet.%' ORDER BY id`,
      [fixture.workspaceId],
    );
    expect(audit.rows.map((row) => row.action)).toEqual([
      "cuesheet.create",
      "cuesheet.save",
    ]);
    expect(audit.rows.every((row) => row.target_id === id)).toBe(true);
    expect(audit.rows[1]?.changed_sections).toEqual([
      "title",
      "items",
      `items/${item.id}/added`,
      `items/${initial.id}/removed`,
    ]);
  });

  it("audits one multi-item commit with the real actor, server time and content-free change paths", async () => {
    const { publication } = await publishedGraphic();
    const id = await cuesheet();
    const divider = section(id);
    const left = usage(id, publication);
    const right = usage(id, publication);
    const untouched = usage(id, publication);
    const initial = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "큐시트",
      airDate: null,
      items: [divider, left, right, untouched],
    });
    expect(initial.statusCode).toBe(200);
    const editedLeft = structuredClone(left);
    const editedRight = structuredClone(right);
    editedLeft.data.values["title-field"] = "감사에 남기지 않을 왼쪽 문구";
    editedRight.data.values["title-field"] = "감사에 남기지 않을 오른쪽 문구";
    editedRight.instance.overrides["title-size"] = 57;
    const payload = {
      expectedRevision: 2,
      title: "큐시트",
      airDate: null,
      items: [divider, editedLeft, editedRight, untouched],
    };
    const key = randomUUID();
    const started = (
      await pool.query<{ at: Date }>("SELECT clock_timestamp() AS at")
    ).rows[0]?.at;
    const saved = await request(
      "PUT",
      `/cuesheets/${id}`,
      payload,
      key,
      "fixture-other-editor",
    );
    expect(saved.statusCode).toBe(200);
    expect(saved.json().cuesheet.revision).toBe(3);
    expect((await request("GET", `/cuesheets/${id}`)).json().items).toEqual(
      payload.items.map((item) => ({
        ...item,
        revision:
          item.id === left.id || item.id === right.id ? 2 : item.revision,
      })),
    );
    const replay = await request(
      "PUT",
      `/cuesheets/${id}`,
      payload,
      key,
      "fixture-other-editor",
    );
    expect(replay.json()).toEqual(saved.json());
    const audit = await pool.query<{
      actor_id: string;
      before_revision: number;
      after_revision: number;
      changed_sections: string[];
      within_server_window: boolean;
    }>(
      `SELECT actor_id, before_revision::int, after_revision::int, changed_sections,
        created_at >= $3 AND created_at <= clock_timestamp() AS within_server_window
       FROM v2_authoring.audit
       WHERE workspace_id = $1 AND action = 'cuesheet.save' AND key = $2`,
      [fixture.workspaceId, key, started],
    );
    expect(audit.rows).toEqual([
      {
        actor_id: "other-editor",
        before_revision: 2,
        after_revision: 3,
        changed_sections: [
          "items",
          `items/${left.id}/revision`,
          `items/${left.id}/data`,
          `items/${right.id}/revision`,
          `items/${right.id}/overrides`,
          `items/${right.id}/data`,
        ],
        within_server_window: true,
      },
    ]);
    const auditText = JSON.stringify(audit.rows);
    expect(auditText).not.toContain("감사에 남기지 않을");
    expect(auditText).not.toContain("title-field");
    expect(auditText).not.toContain("title-size");
    expect(auditText).not.toContain(untouched.id);
    expect(auditText).not.toContain(divider.id);
  });

  it("leaves the entire saved set, operation and audit unchanged after a rejected multi-item save", async () => {
    const { publication } = await publishedGraphic();
    const id = await cuesheet();
    const left = usage(id, publication);
    const right = usage(id, publication);
    const initial = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "큐시트",
      airDate: null,
      items: [left, right],
    });
    expect(initial.statusCode).toBe(200);
    const changed = structuredClone(left);
    changed.data.values["title-field"] = "부분 저장되면 안 되는 문구";
    const invalid = structuredClone(right);
    invalid.data.values["unknown-field"] = "잘못된 값";
    const invalidKey = randomUUID();
    const rejected = await request(
      "PUT",
      `/cuesheets/${id}`,
      {
        expectedRevision: 2,
        title: "부분 저장되면 안 되는 제목",
        airDate: "2026-10-04",
        items: [changed, invalid],
      },
      invalidKey,
    );
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json().error.code).toBe("usage_invalid");
    const staleKey = randomUUID();
    const stale = await request(
      "PUT",
      `/cuesheets/${id}`,
      {
        expectedRevision: 1,
        title: "오래된 변경",
        airDate: null,
        items: [changed, right],
      },
      staleKey,
    );
    expect(stale.statusCode).toBe(409);
    expect((await request("GET", `/cuesheets/${id}`)).json()).toEqual(
      initial.json(),
    );
    for (const key of [invalidKey, staleKey]) {
      expect(
        (await request("GET", `/operations/cuesheet.save/${key}`)).json(),
      ).toEqual({ status: "unknown" });
      const audit = await pool.query(
        `SELECT id FROM v2_authoring.audit WHERE workspace_id = $1 AND key = $2`,
        [fixture.workspaceId, key],
      );
      expect(audit.rows).toEqual([]);
    }
  });

  it("ignores client-only counter changes and compares the stored parent order", async () => {
    const { publication } = await publishedGraphic();
    const id = await cuesheet();
    const parent = usage(id, publication);
    const child = usage(id, publication, { parentId: parent.id });
    const initial = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "큐시트",
      airDate: null,
      items: [parent, child],
    });
    expect(initial.statusCode).toBe(200);
    const orderKey = randomUUID();
    const normalized = await request(
      "PUT",
      `/cuesheets/${id}`,
      {
        expectedRevision: 2,
        title: "큐시트",
        airDate: null,
        items: [child, parent],
      },
      orderKey,
    );
    expect(normalized.statusCode).toBe(200);
    const revised = structuredClone(parent);
    revised.revision++;
    revised.instance.revision++;
    revised.data.revision++;
    const revisionKey = randomUUID();
    const saved = await request(
      "PUT",
      `/cuesheets/${id}`,
      {
        expectedRevision: 3,
        title: "큐시트",
        airDate: null,
        items: [revised, child],
      },
      revisionKey,
    );
    expect(saved.statusCode).toBe(200);
    const audit = await pool.query<{ key: string; changed_sections: string[] }>(
      `SELECT key, changed_sections FROM v2_authoring.audit
       WHERE workspace_id = $1 AND key = ANY($2::text[]) ORDER BY id`,
      [fixture.workspaceId, [orderKey, revisionKey]],
    );
    expect(audit.rows).toEqual([
      { key: orderKey, changed_sections: ["saved"] },
      {
        key: revisionKey,
        changed_sections: ["saved"],
      },
    ]);
  });

  it("identifies additions, removals and stored order changes while escaping item IDs", async () => {
    const { publication } = await publishedGraphic();
    const id = await cuesheet();
    const divider = section(id, { id: "section/a~b" });
    const left = usage(id, publication);
    const removed = usage(id, publication);
    const right = usage(id, publication);
    const added = usage(id, publication);
    const initial = await request("PUT", `/cuesheets/${id}`, {
      expectedRevision: 1,
      title: "큐시트",
      airDate: null,
      items: [divider, left, removed, right],
    });
    expect(initial.statusCode).toBe(200);
    const key = randomUUID();
    const saved = await request(
      "PUT",
      `/cuesheets/${id}`,
      {
        expectedRevision: 2,
        title: "큐시트",
        airDate: null,
        items: [{ ...divider, title: "바뀐 구분선 문구" }, right, left, added],
      },
      key,
    );
    expect(saved.statusCode).toBe(200);
    const audit = await pool.query<{ changed_sections: string[] }>(
      `SELECT changed_sections FROM v2_authoring.audit
       WHERE workspace_id = $1 AND action = 'cuesheet.save' AND key = $2`,
      [fixture.workspaceId, key],
    );
    expect(audit.rows).toEqual([
      {
        changed_sections: [
          "items",
          "items/section~1a~0b/title",
          "items/section~1a~0b/revision",
          `items/${right.id}/position`,
          `items/${left.id}/position`,
          `items/${added.id}/added`,
          `items/${removed.id}/removed`,
        ],
      },
    ]);
  });
});
