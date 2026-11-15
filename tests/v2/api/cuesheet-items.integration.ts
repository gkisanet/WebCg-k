import { randomUUID } from "node:crypto";
import {
  type CuesheetItem,
  fieldVersions,
  type GraphicUsage,
  graphicFieldEdit,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { newSection, newUsage } from "../../../apps/studio/src/services/usage";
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
const app = createApi({
  pool,
  authenticate: async (token) => {
    const a = await fixtureAuthentication(token);
    return a ? { ...a, label: `이름 ${a.id}` } : null;
  },
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const cue = () => `${fixture.base}/cuesheets/test-cue`;
async function request(
  method: "GET" | "PUT" | "POST",
  path: string,
  body?: unknown,
  token = "fixture-editor",
  key = randomUUID(),
) {
  const response = await app.inject({
    method,
    url: path,
    headers: { authorization: `Bearer ${token}`, "idempotency-key": key },
    ...(body ? { payload: body } : {}),
  });
  checkProductionWire(method, path, response);
  return response;
}
async function save(items: CuesheetItem[], token = "fixture-editor") {
  const record = (await request("GET", cue())).json();
  const r = await request(
    "PUT",
    cue(),
    {
      expectedRevision: record.cuesheet.revision,
      title: "작업표",
      airDate: null,
      items,
    },
    token,
  );
  expect(r.statusCode).toBe(200);
  return r.json();
}
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  expect(
    (await request("POST", `${fixture.base}/drafts`, { draft: fixture.draft }))
      .statusCode,
  ).toBe(201);
  const pub = (
    await request(
      "POST",
      `${fixture.base}/drafts/${fixture.draft.id}/publish`,
      { expectedRevision: 1 },
    )
  ).json().publication;
  expect(
    (
      await request("POST", `${fixture.base}/cuesheets`, {
        id: "test-cue",
        title: "작업표",
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  const item = newUsage(
    "test-cue",
    fixture.workspaceId,
    pub,
    "item-1",
    "첫 그래픽",
  );
  item.data.values["title-field"] = "첫 문구";
  const second = structuredClone(item);
  second.id = "item-2";
  second.instance.id = "instance-2";
  await save([
    newSection("test-cue", fixture.workspaceId, "section-1", "첫 꼭지"),
    item,
    newSection("test-cue", fixture.workspaceId, "section-2", "두 번째 꼭지"),
    second,
  ]);
});
afterAll(async () => {
  writeProductionWireCoverage("items");
  await app.close();
  await pool.end();
});

const get = async () => (await request("GET", cue())).json();
const patch = (
  base: Awaited<ReturnType<typeof get>>,
  id: string,
  text: string,
) => {
  const original = base.items.find((item: CuesheetItem) => item.id === id);
  const item = structuredClone(original);
  item.data.values["title-field"] = text;
  item.revision = 999; // Clients cannot pick the persisted concurrency token.
  return {
    expectedStructureRevision: base.cuesheet.structureRevision ?? 1,
    changes: [{ expectedRevision: original.revision, item }],
  };
};
const whole = (base: Awaited<ReturnType<typeof get>>, items = base.items) => ({
  expectedRevision: base.cuesheet.revision,
  title: base.cuesheet.title,
  airDate: base.cuesheet.airDate,
  programId: base.cuesheet.programId,
  items,
});
describe("item concurrency", () => {
  it("saves different items concurrently in either order with server-owned versions and actual workflow authors", async () => {
    for (const reverse of [false, true]) {
      const base = await get();
      const requests = [
        () =>
          request(
            "PUT",
            `${cue()}/items`,
            patch(base, "item-1", `A-${reverse}`),
          ),
        () =>
          request(
            "PUT",
            `${cue()}/items`,
            patch(base, "item-2", `B-${reverse}`),
            "fixture-other-editor",
          ),
      ];
      if (reverse) requests.reverse();
      const responses = await Promise.all(requests.map((r) => r()));
      expect(responses.map((r) => r.statusCode)).toEqual([200, 200]);
      const result = await get();
      expect(result.items[1].data.values["title-field"]).toBe(`A-${reverse}`);
      expect(result.items[3].data.values["title-field"]).toBe(`B-${reverse}`);
      expect(result.items[1].revision).toBe(base.items[1].revision + 1);
      expect(result.items[3].revision).toBe(base.items[3].revision + 1);
      expect(result.cuesheet.structureRevision).toBe(
        base.cuesheet.structureRevision,
      );
      const work = (await request("GET", `${cue()}/workflow`)).json();
      expect(work.sections[0].dataEditedBy.id).toBe("editor");
      expect(work.sections[1].dataEditedBy.id).toBe("other-editor");
    }
  });
  it("rejects concurrent same-item writes and atomically rejects a batch with one stale item", async () => {
    const base = await get();
    const results = await Promise.all([
      request("PUT", `${cue()}/items`, patch(base, "item-1", "A")),
      request(
        "PUT",
        `${cue()}/items`,
        patch(base, "item-1", "B"),
        "fixture-other-editor",
      ),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const before = await get(),
      batch = patch(base, "item-2", "must rollback");
    batch.changes.push(...patch(base, "item-1", "stale").changes);
    expect((await request("PUT", `${cue()}/items`, batch)).statusCode).toBe(
      409,
    );
    expect(await get()).toEqual(before);
  });
  it.each(["move", "delete", "parent", "metadata"])(
    "protects %s against stale item edits, including a structural change reverted to its old values",
    async (kind) => {
      const base = await get(),
        items = structuredClone(base.items);
      const body = whole(base, items);
      if (kind === "move") [items[1], items[3]] = [items[3], items[1]];
      if (kind === "delete") items.splice(1, 1);
      if (kind === "parent") items[3].parentId = "item-1";
      if (kind === "metadata") body.airDate = "2026-10-02";
      expect((await request("PUT", cue(), body)).statusCode).toBe(200);
      expect(
        (await request("PUT", `${cue()}/items`, patch(base, "item-1", "late")))
          .statusCode,
      ).toBe(409);
      const changed = await get();
      expect(
        (
          await request("PUT", cue(), {
            ...whole(base),
            expectedRevision: changed.cuesheet.revision,
          })
        ).statusCode,
      ).toBe(200);
      if (kind === "delete") {
        const restored = await get();
        expect(
          restored.items.find((item: CuesheetItem) => item.id === "item-1")
            .revision,
        ).toBe(base.items[1].revision + 1);
      }
      expect(
        (
          await request(
            "PUT",
            `${cue()}/items`,
            patch(base, "item-1", "late revert"),
          )
        ).statusCode,
      ).toBe(409);
    },
  );
  it("old full saves cannot erase a partial save; full saves advance changed tokens and retain unchanged tokens", async () => {
    const base = await get();
    expect(
      (await request("PUT", `${cue()}/items`, patch(base, "item-1", "partial")))
        .statusCode,
    ).toBe(200);
    expect((await request("PUT", cue(), whole(base))).statusCode).toBe(409);
    const current = await get(),
      full = whole(structuredClone(current));
    full.items[1].data.values["title-field"] = "legacy whole";
    full.items[1].revision = 1;
    expect((await request("PUT", cue(), full)).statusCode).toBe(200);
    const next = await get();
    expect(next.items[1].revision).toBe(current.items[1].revision + 1);
    expect(next.items[3]).toEqual(current.items[3]);
    expect(
      (await request("PUT", `${cue()}/items`, patch(current, "item-1", "late")))
        .statusCode,
    ).toBe(409);
    expect(
      (
        await request(
          "PUT",
          `${cue()}/items`,
          patch(current, "item-2", "independent"),
        )
      ).statusCode,
    ).toBe(200);
  });
  it("protects a stale delete when item save wins first", async () => {
    const base = await get();
    expect(
      (await request("PUT", `${cue()}/items`, patch(base, "item-1", "keep")))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await request(
          "PUT",
          cue(),
          whole(
            base,
            base.items.filter((i: CuesheetItem) => i.id !== "item-1"),
          ),
        )
      ).statusCode,
    ).toBe(409);
    expect((await get()).items[1].data.values["title-field"]).toBe("keep");
  });
  it("replays the original response, supports result lookup, and enforces permissions/validation", async () => {
    const base = await get(),
      body = patch(base, "item-1", "once"),
      key = randomUUID(),
      path = `${cue()}/items`;
    const first = await request("PUT", path, body, "fixture-editor", key);
    expect(first.statusCode).toBe(200);
    expect(
      (await request("PUT", path, body, "fixture-editor", key)).json(),
    ).toEqual(first.json());
    expect(
      (
        await request(
          "GET",
          `${fixture.base}/operations/cuesheet.items.save/${key}`,
        )
      ).json().result,
    ).toEqual(first.json());
    expect(
      (
        await request(
          "PUT",
          path,
          patch(base, "item-1", "different"),
          "fixture-editor",
          key,
        )
      ).statusCode,
    ).toBe(409);
    expect(
      (await request("PUT", path, body, "fixture-viewer")).statusCode,
    ).toBe(403);
    expect((await request("PUT", path, body, "bad-token")).statusCode).toBe(
      401,
    );
    expect(
      (
        await request(
          "PUT",
          path.replace(fixture.workspaceId, `${fixture.workspaceId}-other`),
          body,
        )
      ).statusCode,
    ).toBe(403);
    const valid = patch(await get(), "item-1", "invalid");
    const change = valid.changes[0];
    expect(change).toBeTruthy();
    if (change) change.item.data.values["title-field"] = 123;
    expect((await request("PUT", path, valid)).statusCode).toBe(400);
    expect(
      (
        await request("PUT", path, {
          ...body,
          changes: [...body.changes, ...body.changes],
        })
      ).statusCode,
    ).toBe(400);
  });
});

const fieldPatch = (
  base: Awaited<ReturnType<typeof get>>,
  edit: (item: GraphicUsage) => void,
) => {
  const local = structuredClone(base);
  const one: GraphicUsage = local.items[1];
  edit(one);
  const original = base.items.find(
    (item: CuesheetItem) => item.id === one.id,
  ) as GraphicUsage;
  const body = {
    expectedStructureRevision: base.cuesheet.structureRevision,
    changes: [
      {
        expectedRevision: original.revision,
        item: one,
        fields: graphicFieldEdit(
          original,
          one,
          fieldVersions(base.cuesheet.fieldVersions, one.id, original.revision),
        ),
      },
    ],
  };
  if (!body?.changes[0]?.fields) throw Error("expected field patch");
  return body;
};
describe("same graphic field concurrency", () => {
  it.each([false, true])(
    "keeps input and style in either save order (style first: %s), including verified authors",
    async (reverse) => {
      const base = await get();
      const edits = [
        {
          token: "fixture-editor",
          body: fieldPatch(base, (i) => {
            i.data.values["title-field"] = "기자 문구";
          }),
        },
        {
          token: "fixture-other-editor",
          body: fieldPatch(base, (i) => {
            i.instance.overrides["title-size"] = 72;
          }),
        },
      ];
      if (reverse) edits.reverse();
      for (const { token, body } of edits)
        expect(
          (await request("PUT", `${cue()}/items`, body, token)).statusCode,
        ).toBe(200);
      const result = await get();
      expect(result.items[1].data.values["title-field"]).toBe("기자 문구");
      expect(result.items[1].instance.overrides["title-size"]).toBe(72);
      expect(result.items[1].revision).toBe(base.items[1].revision + 2);
      const work = (await request("GET", `${cue()}/workflow`)).json();
      expect(work.sections[0].dataEditedBy.id).toBe("editor");
      expect(work.sections[0].graphicEditedBy.id).toBe("other-editor");
    },
  );
  it("atomically saves distinct properties concurrently and rejects the same property and old full saves", async () => {
    const base = await get();
    const size = fieldPatch(base, (i) => {
      i.instance.overrides["title-size"] = 72;
    });
    const color = fieldPatch(base, (i) => {
      i.instance.overrides["title-color"] = "#ff0000";
    });
    const results = await Promise.all([
      request("PUT", `${cue()}/items`, size),
      request("PUT", `${cue()}/items`, color, "fixture-other-editor"),
    ]);
    expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
    const saved = await get();
    expect(saved.items[1].instance.overrides).toMatchObject({
      "title-size": 72,
      "title-color": "#ff0000",
    });
    expect((await request("PUT", cue(), whole(base))).statusCode).toBe(409);
    const collision = fieldPatch(base, (i) => {
      i.instance.overrides["title-size"] = 80;
      i.data.values["title-field"] = "rollback";
    });
    expect((await request("PUT", `${cue()}/items`, collision)).statusCode).toBe(
      409,
    );
    expect(await get()).toEqual(saved);
    const sameInput = fieldPatch(saved, (i) => {
      i.data.values["title-field"] = "A";
    });
    const competingInput = fieldPatch(saved, (i) => {
      i.data.values["title-field"] = "B";
    });
    const race = await Promise.all([
      request("PUT", `${cue()}/items`, sameInput),
      request("PUT", `${cue()}/items`, competingInput),
    ]);
    expect(race.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });
  it("retains deletion tokens after a property reset and detects change then revert by full writers", async () => {
    const base = await get();
    const stale = fieldPatch(base, (i) => {
      i.instance.overrides["title-size"] = 80;
    });
    const changed = structuredClone(base.items);
    changed[1].instance.overrides["title-size"] = 72;
    await save(changed);
    const current = await get();
    const reset = fieldPatch(current, (i) => {
      delete i.instance.overrides["title-size"];
    });
    expect((await request("PUT", `${cue()}/items`, reset)).statusCode).toBe(
      200,
    );
    expect((await get()).items[1].instance.overrides).toEqual(
      base.items[1].instance.overrides,
    );
    expect((await request("PUT", `${cue()}/items`, stale)).statusCode).toBe(
      409,
    );
    const title = structuredClone(base.items);
    title[1].title = "새 항목 설정";
    await save(title);
    await save(base.items);
    expect(
      (
        await request(
          "PUT",
          `${cue()}/items`,
          fieldPatch(base, (i) => {
            i.data.values["title-field"] = "late";
          }),
        )
      ).statusCode,
    ).toBe(409);
  });
  it("rejects stale structural changes, forged context, invalid combined content, and unsupported partial formatting", async () => {
    const base = await get();
    const body = fieldPatch(base, (i) => {
      i.data.values["title-field"] = "new";
    });
    const first = body.changes[0];
    if (!first || "kind" in first.item) throw Error("fixture");
    const forged = structuredClone(body);
    if (forged.changes[0] && !("kind" in forged.changes[0].item))
      forged.changes[0].item.instance.definitionRef.revision++;
    expect((await request("PUT", `${cue()}/items`, forged)).statusCode).toBe(
      409,
    );
    const invalid = fieldPatch(base, (i) => {
      i.instance.overrides["not-exposed"] = 12;
    });
    expect((await request("PUT", `${cue()}/items`, invalid)).statusCode).toBe(
      422,
    );
    const formatting = {
      ...body,
      changes: [
        {
          ...first,
          item: {
            ...first.item,
            instance: {
              ...first.item.instance,
              overrides: {
                textFormatting: { sourceText: "new", runs: [] },
              },
            },
          },
        },
      ],
    };
    expect(
      (await request("PUT", `${cue()}/items`, formatting)).statusCode,
    ).toBe(400);
    const duplicate = structuredClone(body);
    duplicate.changes[0]?.fields?.data.push(...(first.fields?.data ?? []));
    expect((await request("PUT", `${cue()}/items`, duplicate)).statusCode).toBe(
      400,
    );
    expect(await get()).toEqual(base);
    const items = structuredClone(base.items);
    [items[1], items[3]] = [items[3], items[1]];
    await save(items);
    expect((await request("PUT", `${cue()}/items`, body)).statusCode).toBe(409);
  });
  it("replays and recovers the exact field command while retaining unrelated later edits and enforcing roles", async () => {
    const base = await get(),
      key = randomUUID();
    const body = fieldPatch(base, (i) => {
      i.data.values["title-field"] = "once";
    });
    const first = await request(
      "PUT",
      `${cue()}/items`,
      body,
      "fixture-editor",
      key,
    );
    expect(first.statusCode).toBe(200);
    const style = fieldPatch(base, (i) => {
      i.instance.overrides["title-size"] = 70;
    });
    expect(
      (await request("PUT", `${cue()}/items`, style, "fixture-other-editor"))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await request("PUT", `${cue()}/items`, body, "fixture-editor", key)
      ).json(),
    ).toEqual(first.json());
    expect(
      (
        await request(
          "GET",
          `${fixture.base}/operations/cuesheet.items.save/${key}`,
        )
      ).json().result,
    ).toEqual(first.json());
    expect((await get()).items[1].instance.overrides["title-size"]).toBe(70);
    expect(
      (await request("PUT", `${cue()}/items`, style, "fixture-viewer"))
        .statusCode,
    ).toBe(403);
  });
});

it("initializes legacy documents from their current item revision and rejects pre-upgrade stale input", async () => {
  const stale = await get();
  delete stale.cuesheet.fieldVersions;
  await request(
    "PUT",
    `${cue()}/items`,
    patch(stale, "item-1", "legacy change"),
  );
  await pool.query(
    "UPDATE v2_authoring.cuesheets SET document = document - 'fieldVersions' WHERE workspace_id=$1 AND id='test-cue'",
    [fixture.workspaceId],
  );
  expect(
    (
      await request(
        "PUT",
        `${cue()}/items`,
        fieldPatch(stale, (i) => {
          i.data.values["title-field"] = "stale before upgrade";
        }),
      )
    ).statusCode,
  ).toBe(409);
  const base = await get();
  const input = fieldPatch(base, (i) => {
    i.data.values["title-field"] = "new";
  });
  const style = fieldPatch(base, (i) => {
    i.instance.overrides["title-size"] = 72;
  });
  expect((await request("PUT", `${cue()}/items`, style)).statusCode).toBe(200);
  expect((await request("PUT", `${cue()}/items`, input)).statusCode).toBe(200);
  const saved = await get();
  expect(saved.items[1].data.values["title-field"]).toBe("new");
  expect(saved.items[1].instance.overrides["title-size"]).toBe(72);
});
it("field saves invalidate completed workflow approvals without restoring them on text revert", async () => {
  for (const stage of ["graphics", "data", "finish", "review"]) {
    const catalog = (await request("GET", `${cue()}/workflow`)).json();
    const section = catalog.sections[0];
    expect(
      (
        await request("PUT", `${cue()}/workflow/section-1/${stage}`, {
          expectedRevision: section.steps[stage]?.revision ?? 0,
          fingerprint: section.fingerprint,
          state: "done",
        })
      ).statusCode,
    ).toBe(200);
  }
  const base = await get();
  expect(
    (
      await request(
        "PUT",
        `${cue()}/items`,
        fieldPatch(base, (i) => {
          i.data.values["title-field"] = "updated";
        }),
      )
    ).statusCode,
  ).toBe(200);
  const catalog = (await request("GET", `${cue()}/workflow`)).json(),
    section = catalog.sections[0];
  expect(section.steps.graphics.fingerprint).toBe(
    section.fingerprints.graphics,
  );
  for (const stage of ["data", "finish", "review"])
    expect(section.steps[stage].fingerprint).not.toBe(
      section.fingerprints[stage],
    );
  expect(
    (
      await request(
        "PUT",
        `${cue()}/items`,
        fieldPatch(await get(), (i) => {
          i.data.values["title-field"] =
            base.items[1].data.values["title-field"];
        }),
      )
    ).statusCode,
  ).toBe(200);
  const restored = (await request("GET", `${cue()}/workflow`)).json()
    .sections[0];
  expect(restored.steps.review.fingerprint).not.toBe(
    restored.fingerprints.review,
  );
});
