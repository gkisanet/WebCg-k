import { randomUUID } from "node:crypto";
import {
  findElement,
  type GraphicDraft,
  type GraphicPublication,
  type GraphicUsage,
  type ProgramDesignMapping,
  walkElements,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  checkDesignLibraryWire,
  designLibraryReceiptAction,
  writeDesignLibraryWireCoverage,
} from "../fixtures/design-library-wire-contract";
import { checkWorkspaceOperationWire } from "../fixtures/operation-wire-contract";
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
const base = "/programs/weekend";
async function published() {
  const draft = { ...fixture.draft, id: randomUUID(), graphicId: randomUUID() };
  expect((await request("POST", "/drafts", { draft })).statusCode).toBe(201);
  const response = await request("POST", `/drafts/${draft.id}/publish`, {
    expectedRevision: 1,
  });
  expect(response.statusCode).toBe(201);
  return response.json() as {
    draft: GraphicDraft;
    publication: GraphicPublication;
  };
}
async function renamedPublication(
  first: Awaited<ReturnType<typeof published>>,
) {
  const draft = structuredClone(first.draft);
  const rename = (id: string) =>
    id === "title-field" ? "name-v2" : id === "photo-field" ? "photo-v2" : id;
  draft.scene.fields.forEach((field) => {
    field.id = rename(field.id);
  });
  draft.form.forEach((field) => {
    field.fieldId = rename(field.fieldId);
  });
  for (const { node } of walkElements(draft.scene.elements)) {
    if ((node.type === "text" || node.type === "image") && node.fieldId)
      node.fieldId = rename(node.fieldId);
  }
  expect(
    (
      await request("PUT", `/drafts/${draft.id}`, {
        expectedRevision: 2,
        draft,
      })
    ).statusCode,
  ).toBe(200);
  const result = await request("POST", `/drafts/${draft.id}/publish`, {
    expectedRevision: 3,
  });
  expect(result.statusCode).toBe(201);
  return result.json().publication as GraphicPublication;
}
async function design(mappings: ProgramDesignMapping[], title = "추석 특집") {
  const id = randomUUID();
  expect(
    (await request("POST", `${base}/designs`, { id, title })).statusCode,
  ).toBe(201);
  expect(
    (
      await request("PUT", `${base}/designs/${id}`, {
        expectedRevision: 1,
        title,
        mappings,
      })
    ).statusCode,
  ).toBe(200);
  const released = await request("POST", `${base}/designs/${id}/releases`, {
    expectedRevision: 2,
  });
  expect(released.statusCode).toBe(201);
  return { id, revision: 1 };
}
// Deliberately incompatible historical releases: created before strict input checks.
// Keep old-cue provenance and atomic-conversion regression coverage independent of new publishing policy.
async function legacyDesign(mappings: ProgramDesignMapping[]) {
  const id = randomUUID();
  expect(
    (await request("POST", `${base}/designs`, { id, title: "이전 게시본" }))
      .statusCode,
  ).toBe(201);
  expect(
    (
      await request("PUT", `${base}/designs/${id}`, {
        expectedRevision: 1,
        title: "이전 게시본",
        mappings,
      })
    ).statusCode,
  ).toBe(200);
  const document = {
    id,
    programId: "weekend",
    title: "이전 게시본",
    revision: 1,
    mappings,
  };
  await pool.query(
    "INSERT INTO v2_authoring.program_design_releases(workspace_id,program_id,design_id,revision,document,actor_id) VALUES ($1,'weekend',$2,1,$3::jsonb,'editor')",
    [fixture.workspaceId, id, JSON.stringify(document)],
  );
  await pool.query(
    "UPDATE v2_authoring.program_designs SET published_revision=1, revision=3 WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, id],
  );
  return { id, revision: 1 };
}
const mapping = (
  publication: GraphicPublication,
  key = "자유로운 이름",
): ProgramDesignMapping => ({
  key,
  title: "원하는 역할 이름",
  graphicId: publication.definition.id,
  revision: publication.definition.revision,
});
async function cue(publication: GraphicPublication, includePhoto = false) {
  const id = randomUUID();
  expect(
    (
      await request("POST", "/cuesheets", {
        id,
        title: "이번 회차",
        airDate: null,
        programId: "weekend",
      })
    ).statusCode,
  ).toBe(201);
  const itemId = randomUUID();
  const item: GraphicUsage = {
    schemaVersion: 1,
    workspaceId: fixture.workspaceId,
    cuesheetId: id,
    id: itemId,
    revision: 1,
    title: "유지할 항목 이름",
    parentId: null,
    instance: {
      id: itemId,
      revision: 1,
      definitionRef: {
        id: publication.definition.id,
        revision: publication.definition.revision,
      },
      variantId: null,
      overrides: { "title-size": 48 },
    },
    data: { revision: 1, values: { "title-field": "보존할 실제 문구" } },
  };
  if (includePhoto) {
    const photo = findElement(publication.definition.base.elements, "photo");
    if (photo?.type !== "image") throw new Error("fixture photo missing");
    item.data.values["photo-field"] = structuredClone(photo.source);
  }
  // Conversion fixtures explicitly attach their source theme to inserted items.
  // Creating the cuesheet itself leaves its designRef unassigned.
  const catalog = (await request("GET", `${base}/designs`)).json();
  const source = catalog.defaultDesign;
  expect(
    (
      await request("PUT", `/cuesheets/${id}`, {
        expectedRevision: 1,
        title: "이번 회차",
        airDate: null,
        items: [item],
        ...(source
          ? {
              itemDesignSources: {
                [item.id]: { programId: "weekend", design: source },
              },
            }
          : {}),
      })
    ).statusCode,
  ).toBe(200);
  return { id, item };
}
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  writeDesignLibraryWireCoverage("designs");
  await app.close();
  await pool.end();
});

describe("program design releases and atomic cuesheet conversion", () => {
  it("accepts authoritative source hints only for new graphic IDs and preserves branch, free and unknown origins", async () => {
    const first = await published();
    const source = await design([
      {
        ...mapping(first.publication),
        fieldBindings: {
          "title-field": "person-name",
          "photo-field": "person-photo",
        },
      },
    ]);
    await request("PUT", `${base}/design-default`, {
      expectedRevision: 1,
      design: source,
    });
    const current = await cue(first.publication, true);
    const other = await legacyDesign([
      {
        ...mapping(first.publication),
        fieldBindings: {
          "title-field": "other-name",
          "photo-field": "other-photo",
        },
      },
    ]);
    await request("POST", `/cuesheets/${current.id}/design-apply`, {
      expectedRevision: 2,
      design: other,
      choices: [
        { itemId: current.item.id, mappingKey: null, keepOverrides: false },
      ],
    });
    const branch = { ...structuredClone(current.item), id: randomUUID() };
    branch.instance.id = branch.id;
    // The transport rejects __proto__ keys before route validation. constructor
    // with a null value remains a useful own-key regression for the source ledger.
    const free = { ...structuredClone(current.item), id: "constructor" };
    free.instance.id = free.id;
    const unknown = { ...structuredClone(current.item), id: randomUUID() };
    unknown.instance.id = unknown.id;
    const sourceRef = { programId: "weekend", design: source };
    const payload = {
      expectedRevision: 3,
      title: "독립 신규 항목",
      airDate: null,
      items: [current.item, branch, free, unknown],
      itemDesignSources: Object.fromEntries([
        [branch.id, sourceRef],
        [free.id, null],
        [unknown.id, "unknown"],
      ]),
    };
    const transportRejected = await request("PUT", `/cuesheets/${current.id}`, {
      ...payload,
      itemDesignSources: Object.fromEntries([["__proto__", null]]),
    });
    expect(transportRejected.statusCode).toBe(400);
    expect(
      (await request("GET", `/cuesheets/${current.id}`)).json().cuesheet
        .revision,
    ).toBe(3);
    const key = randomUUID();
    const saved = await request(
      "PUT",
      `/cuesheets/${current.id}`,
      payload,
      key,
    );
    expect(saved.statusCode).toBe(200);
    expect(
      (await request("PUT", `/cuesheets/${current.id}`, payload, key)).json(),
    ).toEqual(saved.json());
    const head = saved.json().cuesheet;
    expect(head.designSourceRefs[branch.id]).toEqual(sourceRef);
    expect(Object.hasOwn(head.designSourceRefs, free.id)).toBe(true);
    expect(head.designSourceRefs[free.id]).toBeNull();
    expect(Object.hasOwn(head.designSourceRefs, unknown.id)).toBe(false);
    expect(head.designExcludedItemIds).toContain(unknown.id);
    const plan = await request("POST", `/cuesheets/${current.id}/design-plan`, {
      expectedRevision: 4,
      design: source,
    });
    expect(plan.statusCode).toBe(200);
    expect(plan.json().itemSourceDesigns[branch.id].id).toBe(source.id);
    expect(plan.json().itemSourceDesigns[free.id]).toBeNull();
    expect(plan.json().sourceIssues[unknown.id]).toContain("출처");
    expect(
      plan
        .json()
        .rows.find((row: { itemId: string }) => row.itemId === branch.id)
        .resetValid,
    ).toBe(true);
    expect(
      plan.json().rows.find((row: { itemId: string }) => row.itemId === free.id)
        .resetValid,
    ).toBe(false);
  });

  it("refuses old IDs, nonexistent IDs, foreign releases and nonmatching publication provenance on ordinary save", async () => {
    const first = await published();
    const source = await design([mapping(first.publication)]);
    const different = await published();
    const wrongPublication = await design([mapping(different.publication)]);
    const current = await cue(first.publication);
    const branch = { ...structuredClone(current.item), id: randomUUID() };
    branch.instance.id = branch.id;
    const otherWorkspace = await seedWorkspace(pool);
    const foreignId = randomUUID();
    const foreignRelease = {
      id: foreignId,
      programId: "weekend",
      title: "다른 작업공간",
      revision: 1,
      mappings: [mapping(first.publication)],
    };
    await pool.query(
      "INSERT INTO v2_authoring.program_designs(workspace_id,program_id,id,title) VALUES($1,'weekend',$2,'다른 작업공간')",
      [otherWorkspace.workspaceId, foreignId],
    );
    await pool.query(
      "INSERT INTO v2_authoring.program_design_releases(workspace_id,program_id,design_id,revision,document,actor_id) VALUES($1,'weekend',$2,1,$3::jsonb,'editor')",
      [otherWorkspace.workspaceId, foreignId, JSON.stringify(foreignRelease)],
    );
    for (const itemDesignSources of [
      { [current.item.id]: null },
      { missing: null },
      {
        [branch.id]: {
          programId: "weekend",
          design: { id: foreignId, revision: 1 },
        },
      },
      { [branch.id]: { programId: "weekend", design: wrongPublication } },
      { [branch.id]: { programId: "missing", design: source } },
    ]) {
      const result = await request("PUT", `/cuesheets/${current.id}`, {
        expectedRevision: 2,
        title: "거부",
        airDate: null,
        items: [current.item, branch],
        itemDesignSources,
      });
      expect(result.statusCode).toBe(400);
    }
    const stored = (await request("GET", `/cuesheets/${current.id}`)).json();
    expect(stored.cuesheet.revision).toBe(2);
    expect(stored.items).toEqual([current.item]);
  });

  it("retains each excluded item's original bindings across later conversion, ordinary save and copy", async () => {
    const first = await published();
    const source = await design([
      {
        ...mapping(first.publication),
        fieldBindings: {
          "title-field": "person-name",
          "photo-field": "person-photo",
        },
      },
    ]);
    await request("PUT", `${base}/design-default`, {
      expectedRevision: 1,
      design: source,
    });
    const current = await cue(first.publication, true);
    const other = await legacyDesign([
      {
        ...mapping(first.publication),
        fieldBindings: {
          "title-field": "other-name",
          "photo-field": "other-photo",
        },
      },
    ]);
    const excluded = await request(
      "POST",
      `/cuesheets/${current.id}/design-apply`,
      {
        expectedRevision: 2,
        design: other,
        choices: [
          { itemId: current.item.id, mappingKey: null, keepOverrides: false },
        ],
      },
    );
    expect(excluded.statusCode).toBe(200);
    expect(excluded.json().cuesheet.designSourceRefs[current.item.id]).toEqual({
      programId: "weekend",
      design: source,
    });
    expect(
      (
        await request("PUT", `/cuesheets/${current.id}`, {
          expectedRevision: 3,
          title: "출처 유지",
          airDate: null,
          items: [current.item],
        })
      ).json().cuesheet.designSourceRefs,
    ).toEqual(excluded.json().cuesheet.designSourceRefs);
    const copy = await request("POST", "/cuesheets/copies", {
      id: randomUUID(),
      sourceId: current.id,
      title: "독립 복제",
      airDate: null,
    });
    expect(copy.statusCode).toBe(201);
    const copyItem = copy.json().items[0] as GraphicUsage;
    expect(copyItem.id).not.toBe(current.item.id);
    expect(copy.json().cuesheet.designSourceRefs).toEqual({
      [copyItem.id]: { programId: "weekend", design: source },
    });
    const second = await renamedPublication(first);
    const target = await design([
      {
        ...mapping(second),
        fieldBindings: { "name-v2": "person-name", "photo-v2": "person-photo" },
      },
    ]);
    const plan = await request(
      "POST",
      `/cuesheets/${copy.json().cuesheet.id}/design-plan`,
      { expectedRevision: 1, design: target },
    );
    expect(plan.json().itemSourceDesigns[copyItem.id].id).toBe(source.id);
    expect(plan.json().rows[0]).toMatchObject({
      suggestedMappingKey: "자유로운 이름",
      resetValid: true,
    });
    const applied = await request(
      "POST",
      `/cuesheets/${copy.json().cuesheet.id}/design-apply`,
      {
        expectedRevision: 1,
        design: target,
        choices: [
          {
            itemId: copyItem.id,
            mappingKey: "자유로운 이름",
            keepOverrides: false,
          },
        ],
      },
    );
    expect(applied.statusCode).toBe(200);
    expect(applied.json().items[0].data.values["name-v2"]).toBe(
      current.item.data.values["title-field"],
    );
    expect(applied.json().cuesheet.designSourceRefs).toEqual({});
    expect(applied.json().cuesheet.designExcludedItemIds).toEqual([]);
    const removed = await request("PUT", `/cuesheets/${current.id}`, {
      expectedRevision: 4,
      title: "항목 삭제",
      airDate: null,
      items: [],
    });
    expect(removed.json().cuesheet.designSourceRefs).toEqual({});
    expect(removed.json().cuesheet.designExcludedItemIds).toEqual([]);
  });

  it("preserves original per-item design provenance when changing or copying into another program", async () => {
    const first = await published();
    const source = await design([
      {
        ...mapping(first.publication),
        fieldBindings: {
          "title-field": "person-name",
          "photo-field": "person-photo",
        },
      },
    ]);
    await request("PUT", `${base}/design-default`, {
      expectedRevision: 1,
      design: source,
    });
    const current = await cue(first.publication, true);
    await request("POST", "/programs", {
      id: "other-program",
      title: "다른 프로그램",
    });
    const nextDesign = randomUUID();
    await request("POST", "/programs/other-program/designs", {
      id: nextDesign,
      title: "새 기준",
    });
    await request("PUT", `/programs/other-program/designs/${nextDesign}`, {
      expectedRevision: 1,
      title: "새 기준",
      mappings: [
        {
          ...mapping(first.publication),
          fieldBindings: {
            "title-field": "different-name",
            "photo-field": "different-photo",
          },
        },
      ],
    });
    await request(
      "POST",
      `/programs/other-program/designs/${nextDesign}/releases`,
      { expectedRevision: 2 },
    );
    await request("PUT", "/programs/other-program/design-default", {
      expectedRevision: 1,
      design: { id: nextDesign, revision: 1 },
    });
    const copy = await request("POST", "/cuesheets/copies", {
      id: randomUUID(),
      sourceId: current.id,
      title: "프로그램 변경 복제",
      airDate: null,
      programId: "other-program",
    });
    expect(copy.statusCode).toBe(201);
    expect(
      copy.json().cuesheet.designSourceRefs[copy.json().items[0].id],
    ).toEqual({ programId: "weekend", design: source });
    const changed = await request("PUT", `/cuesheets/${current.id}`, {
      expectedRevision: 2,
      title: "프로그램 변경",
      airDate: null,
      programId: "other-program",
      items: [current.item],
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().cuesheet.designSourceRefs[current.item.id]).toEqual({
      programId: "weekend",
      design: source,
    });
    const plan = await request("POST", `/cuesheets/${current.id}/design-plan`, {
      expectedRevision: 3,
      design: { id: nextDesign, revision: 1 },
    });
    expect(plan.statusCode).toBe(200);
    expect(plan.json().itemSourceDesigns[current.item.id].id).toBe(source.id);
    // Same graphic/revision does not make two different common input meanings interchangeable.
    expect(plan.json().rows[0]).toMatchObject({
      resetValid: false,
      keepValid: false,
    });
    expect(
      (
        await request("POST", `/cuesheets/${current.id}/design-apply`, {
          expectedRevision: 3,
          design: { id: nextDesign, revision: 1 },
          choices: [
            {
              itemId: current.item.id,
              mappingKey: "자유로운 이름",
              keepOverrides: false,
            },
          ],
        })
      ).statusCode,
    ).toBe(422);
  });

  it("blocks legacy excluded items with unknown provenance instead of treating the new head design as their source", async () => {
    const first = await published();
    const current = await cue(first.publication);
    const target = await design([mapping(first.publication)]);
    await pool.query(
      "UPDATE v2_authoring.cuesheets SET document=jsonb_set(document, '{designExcludedItemIds}', $3::jsonb) WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, current.id, JSON.stringify([current.item.id])],
    );
    const body = { expectedRevision: 2, design: target };
    const plan = await request(
      "POST",
      `/cuesheets/${current.id}/design-plan`,
      body,
    );
    expect(plan.statusCode).toBe(200);
    expect(plan.json().sourceIssues[current.item.id]).toContain("출처");
    expect(plan.json().rows[0]).toMatchObject({
      resetValid: false,
      keepValid: false,
    });
    expect(
      (
        await request("POST", `/cuesheets/${current.id}/design-apply`, {
          ...body,
          choices: [
            {
              itemId: current.item.id,
              mappingKey: "자유로운 이름",
              keepOverrides: false,
            },
          ],
        })
      ).statusCode,
    ).toBe(422);
    const excluded = await request(
      "POST",
      `/cuesheets/${current.id}/design-apply`,
      {
        ...body,
        choices: [
          { itemId: current.item.id, mappingKey: null, keepOverrides: false },
        ],
      },
    );
    expect(excluded.statusCode).toBe(200);
    expect(excluded.json().cuesheet.designSourceRefs).toEqual({});
    expect(excluded.json().cuesheet.designExcludedItemIds).toEqual([
      current.item.id,
    ]);
  });

  it("preserves renamed text/photo across forward and reverse conversion with immutable source bindings and retry", async () => {
    const first = await published();
    const original = await design([
      {
        ...mapping(first.publication),
        fieldBindings: {
          "title-field": "person-name",
          "photo-field": "person-photo",
        },
      },
    ]);
    await request("PUT", `${base}/design-default`, {
      expectedRevision: 1,
      design: original,
    });
    const current = await cue(first.publication, true);
    const second = await renamedPublication(first);
    const target = await design([
      {
        ...mapping(second),
        fieldBindings: { "name-v2": "person-name", "photo-v2": "person-photo" },
      },
    ]);
    // Later draft edits cannot alter the pinned source release used by conversion.
    expect(
      (
        await request("PUT", `${base}/designs/${original.id}`, {
          expectedRevision: 3,
          title: "바뀐 초안",
          mappings: [mapping(first.publication)],
        })
      ).statusCode,
    ).toBe(200);
    const body = {
      expectedRevision: 2,
      design: target,
      choices: [
        {
          itemId: current.item.id,
          mappingKey: "자유로운 이름",
          keepOverrides: true,
        },
      ],
    };
    const plan = await request(
      "POST",
      `/cuesheets/${current.id}/design-plan`,
      body,
    );
    expect(
      plan.json().itemSourceDesigns[current.item.id].mappings[0].fieldBindings[
        "title-field"
      ],
    ).toBe("person-name");
    expect(plan.json().rows[0]).toMatchObject({
      resetValid: true,
      keepValid: true,
    });
    const key = randomUUID();
    const applied = await request(
      "POST",
      `/cuesheets/${current.id}/design-apply`,
      body,
      key,
    );
    expect(applied.statusCode).toBe(200);
    const next = applied.json().items[0] as GraphicUsage;
    expect(next.data).toEqual({
      revision: current.item.data.revision + 1,
      values: {
        "name-v2": current.item.data.values["title-field"],
        "photo-v2": current.item.data.values["photo-field"],
      },
    });
    expect(next).toMatchObject({
      id: current.item.id,
      title: current.item.title,
      parentId: current.item.parentId,
    });
    expect(
      (
        await request(
          "POST",
          `/cuesheets/${current.id}/design-apply`,
          body,
          key,
        )
      ).json(),
    ).toEqual(applied.json());
    expect(
      (await request("POST", `/cuesheets/${current.id}/design-apply`, body))
        .statusCode,
    ).toBe(409);
    const back = await request(
      "POST",
      `/cuesheets/${current.id}/design-apply`,
      { ...body, expectedRevision: 3, design: original },
    );
    expect(back.statusCode).toBe(200);
    expect(back.json().items[0].data).toEqual({
      ...current.item.data,
      revision: current.item.data.revision + 2,
    });
    expect(back.json().cuesheet.revision).toBe(4);
    const audit = await pool.query(
      "SELECT count(*)::int AS count FROM v2_authoring.audit WHERE workspace_id=$1 AND action='cuesheet.design.apply'",
      [fixture.workspaceId],
    );
    expect(audit.rows[0].count).toBe(2);
  });

  it("rejects missing fields and duplicate effective common keys at design save and publish", async () => {
    const { publication } = await published();
    const id = randomUUID();
    await request("POST", `${base}/designs`, { id, title: "입력 검사" });
    const invalid: Record<string, string>[] = [
      { missing: "name" },
      { "title-field": "same", "photo-field": "same" },
      { "title-field": "photo-field" },
    ];
    for (const fieldBindings of invalid) {
      expect(
        (
          await request("PUT", `${base}/designs/${id}`, {
            expectedRevision: 1,
            title: "입력 검사",
            mappings: [{ ...mapping(publication), fieldBindings }],
          })
        ).statusCode,
      ).toBe(400);
    }
    // Fixture-only corrupted draft must still be refused by the publication boundary.
    await pool.query(
      "UPDATE v2_authoring.program_designs SET mappings=$3::jsonb WHERE workspace_id=$1 AND id=$2",
      [
        fixture.workspaceId,
        id,
        JSON.stringify([
          { ...mapping(publication), fieldBindings: { missing: "name" } },
        ]),
      ],
    );
    expect(
      (
        await request("POST", `${base}/designs/${id}/releases`, {
          expectedRevision: 1,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await request("GET", `${base}/designs`)).json().versions[0],
    ).toMatchObject({ revision: 1, publishedRevision: null });
  });

  it("blocks missing destinations and text/photo type swaps without committing an earlier valid item", async () => {
    const first = await published();
    const source = await design([
      {
        ...mapping(first.publication),
        fieldBindings: {
          "title-field": "person-name",
          "photo-field": "person-photo",
        },
      },
    ]);
    await request("PUT", `${base}/design-default`, {
      expectedRevision: 1,
      design: source,
    });
    const current = await cue(first.publication, true);
    const child = {
      ...structuredClone(current.item),
      id: randomUUID(),
      parentId: current.item.id,
    };
    child.instance.id = child.id;
    expect(
      (
        await request("PUT", `/cuesheets/${current.id}`, {
          expectedRevision: 2,
          title: "두 항목",
          airDate: null,
          items: [current.item, child],
        })
      ).statusCode,
    ).toBe(200);
    const second = await renamedPublication(first);
    for (const fieldBindings of [
      { "name-v2": "missing", "photo-v2": "person-photo" },
      { "name-v2": "person-photo", "photo-v2": "person-name" },
    ]) {
      const target = await legacyDesign([
        {
          ...mapping(second, "valid"),
          fieldBindings: {
            "name-v2": "person-name",
            "photo-v2": "person-photo",
          },
        },
        { ...mapping(second, "invalid"), fieldBindings },
      ]);
      const body = {
        expectedRevision: 3,
        design: target,
        choices: [
          {
            itemId: current.item.id,
            mappingKey: "valid",
            keepOverrides: false,
          },
          { itemId: child.id, mappingKey: "invalid", keepOverrides: false },
        ],
      };
      const plan = await request(
        "POST",
        `/cuesheets/${current.id}/design-plan`,
        body,
      );
      expect(
        plan.json().rows.map((row: { resetValid: boolean }) => row.resetValid),
      ).toEqual([true, false]);
      expect(
        (await request("POST", `/cuesheets/${current.id}/design-apply`, body))
          .statusCode,
      ).toBe(422);
      const stored = (await request("GET", `/cuesheets/${current.id}`)).json();
      expect(stored.cuesheet.revision).toBe(3);
      expect(stored.items).toEqual([current.item, child]);
    }
    const operations = await pool.query(
      "SELECT count(*)::int AS count FROM v2_authoring.operations WHERE workspace_id=$1 AND action='cuesheet.design.apply'",
      [fixture.workspaceId],
    );
    expect(operations.rows[0].count).toBe(0);
  });

  it("offers reset when the new publication removed a previously exposed adjustment", async () => {
    const first = await published();
    const current = await cue(first.publication);
    const draft = {
      ...first.draft,
      exposedProperties: first.draft.exposedProperties.filter(
        (property) => property.id !== "title-size",
      ),
    };
    expect(
      (
        await request("PUT", `/drafts/${draft.id}`, {
          expectedRevision: 2,
          draft,
        })
      ).statusCode,
    ).toBe(200);
    const response = await request("POST", `/drafts/${draft.id}/publish`, {
      expectedRevision: 3,
    });
    expect(response.statusCode).toBe(201);
    const target = await design([mapping(response.json().publication)]);
    const body = { expectedRevision: 2, design: target };
    const plan = await request(
      "POST",
      `/cuesheets/${current.id}/design-plan`,
      body,
    );
    expect(plan.json().rows[0]).toMatchObject({
      resetValid: true,
      keepValid: false,
    });
    const choices = [
      {
        itemId: current.item.id,
        mappingKey: "자유로운 이름",
        keepOverrides: true,
      },
    ];
    expect(
      (
        await request("POST", `/cuesheets/${current.id}/design-apply`, {
          ...body,
          choices,
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await request("POST", `/cuesheets/${current.id}/design-apply`, {
          ...body,
          choices: choices.map((choice) => ({
            ...choice,
            keepOverrides: false,
          })),
        })
      ).statusCode,
    ).toBe(200);
  });
  it("requires publication authority and rejects another program's release as a default", async () => {
    const { publication } = await published();
    const ref = await design([mapping(publication)]);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities, 'graphic.publish') WHERE workspace_id=$1 AND actor_id='other-editor'",
      [fixture.workspaceId],
    );
    expect(
      (
        await request(
          "POST",
          `${base}/designs/${ref.id}/releases`,
          { expectedRevision: 3 },
          randomUUID(),
          "fixture-other-editor",
        )
      ).statusCode,
    ).toBe(403);
    await request("POST", "/programs", {
      id: "another",
      title: "다른 프로그램",
    });
    expect(
      (
        await request("PUT", "/programs/another/design-default", {
          expectedRevision: 1,
          design: ref,
        })
      ).statusCode,
    ).toBe(400);
    const current = await cue(publication);
    const foreign = await seedWorkspace(pool);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${foreign.base}/cuesheets/${current.id}/design-plan`,
          headers: { authorization: "Bearer fixture-editor" },
          payload: { expectedRevision: 2, design: ref },
        })
      ).statusCode,
    ).toBe(404);
  });

  it("uses fixed source role correspondence across graphic IDs and never guesses ambiguous matches", async () => {
    const first = await published(),
      second = await published();
    const source = await design(
      [mapping(first.publication, "임의 대응 키")],
      "기존",
    );
    await request("PUT", `${base}/design-default`, {
      expectedRevision: 1,
      design: source,
    });
    const current = await cue(first.publication);
    const target = await design(
      [mapping(second.publication, "임의 대응 키")],
      "특집",
    );
    const plan = await request("POST", `/cuesheets/${current.id}/design-plan`, {
      expectedRevision: 2,
      design: target,
    });
    expect(plan.json().rows[0]).toMatchObject({
      reason: "matched",
      suggestedMappingKey: "임의 대응 키",
      resetValid: true,
    });
    await request("PUT", `${base}/design-default`, {
      expectedRevision: 2,
      design: null,
    });
    const unpinned = await cue(first.publication);
    const ambiguous = await design([
      mapping(first.publication, "임의 A"),
      mapping(first.publication, "임의 B"),
    ]);
    const unresolved = await request(
      "POST",
      `/cuesheets/${unpinned.id}/design-plan`,
      { expectedRevision: 2, design: ambiguous },
    );
    expect(unresolved.json().rows[0]).toMatchObject({
      reason: "ambiguous",
      suggestedMappingKey: null,
      excluded: false,
    });
  });

  it("blocks newly required input before application", async () => {
    const first = await published();
    const current = await cue(first.publication);
    const draft = structuredClone(first.draft);
    const field = draft.scene.fields.find(
      (entry) => entry.id === "photo-field",
    );
    if (!field) throw new Error("fixture photo field missing");
    field.required = true;
    delete field.default;
    expect(
      (
        await request("PUT", `/drafts/${draft.id}`, {
          expectedRevision: 2,
          draft,
        })
      ).statusCode,
    ).toBe(200);
    const next = (
      await request("POST", `/drafts/${draft.id}/publish`, {
        expectedRevision: 3,
      })
    ).json().publication as GraphicPublication;
    const ref = await design([mapping(next)]);
    const body = { expectedRevision: 2, design: ref };
    const plan = await request(
      "POST",
      `/cuesheets/${current.id}/design-plan`,
      body,
    );
    expect(plan.json().rows[0]).toMatchObject({
      resetValid: false,
      keepValid: false,
    });
    expect(
      (
        await request("POST", `/cuesheets/${current.id}/design-apply`, {
          ...body,
          choices: [
            {
              itemId: current.item.id,
              mappingKey: "자유로운 이름",
              keepOverrides: false,
            },
          ],
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (await request("GET", `/cuesheets/${current.id}`)).json().cuesheet
        .revision,
    ).toBe(2);
  });
  it("creates once, recovers actor-specific results, checks keys, permissions and program/workspace boundaries", async () => {
    const id = randomUUID(),
      key = randomUUID(),
      payload = { id, title: "명절 자유 이름" };
    const [a, b] = await Promise.all([
      request("POST", `${base}/designs`, payload, key),
      request("POST", `${base}/designs`, payload, key),
    ]);
    expect(a.statusCode).toBe(201);
    expect(b.json()).toEqual(a.json());
    expect(
      (await request("GET", `/operations/program.design.create/${key}`)).json(),
    ).toMatchObject({ status: "committed", result: a.json() });
    expect(
      (
        await request(
          "GET",
          `/operations/program.design.create/${key}`,
          undefined,
          randomUUID(),
          "fixture-other-editor",
        )
      ).json(),
    ).toEqual({ status: "unknown" });
    expect(
      (
        await request(
          "POST",
          `${base}/designs`,
          { ...payload, title: "다름" },
          key,
        )
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await request(
          "POST",
          `${base}/designs`,
          { id: randomUUID(), title: "권한 없음" },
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
          url: `${other.base}${base}/designs`,
          headers: { authorization: "Bearer fixture-editor" },
        })
      ).json().versions,
    ).toEqual([]);
    expect(
      (
        await request("POST", "/programs/missing/designs", {
          id: randomUUID(),
          title: "없음",
        })
      ).statusCode,
    ).toBe(404);
  });
  it("validates publication/variant/unique roles, rejects empty publication, keeps snapshots/defaults pinned", async () => {
    const { publication } = await published();
    const id = randomUUID();
    await request("POST", `${base}/designs`, { id, title: "기본" });
    expect(
      (
        await request("POST", `${base}/designs/${id}/releases`, {
          expectedRevision: 1,
        })
      ).statusCode,
    ).toBe(400);
    const save = (mappings: ProgramDesignMapping[]) =>
      request("PUT", `${base}/designs/${id}`, {
        expectedRevision: 1,
        title: "기본",
        mappings,
      });
    expect(
      (await save([mapping(publication), mapping(publication)])).statusCode,
    ).toBe(400);
    expect(
      (await save([{ ...mapping(publication), revision: 99 }])).statusCode,
    ).toBe(400);
    expect(
      (await save([{ ...mapping(publication), variantId: "missing" }]))
        .statusCode,
    ).toBe(400);
    expect((await save([mapping(publication)])).statusCode).toBe(200);
    const key = randomUUID();
    const first = await request(
      "POST",
      `${base}/designs/${id}/releases`,
      { expectedRevision: 2 },
      key,
    );
    expect(first.statusCode).toBe(201);
    expect(
      (
        await request(
          "POST",
          `${base}/designs/${id}/releases`,
          { expectedRevision: 2 },
          key,
        )
      ).json(),
    ).toEqual(first.json());
    expect(
      (
        await request("PUT", `${base}/design-default`, {
          expectedRevision: 1,
          design: { id, revision: 1 },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await request("PUT", `${base}/designs/${id}`, {
          expectedRevision: 3,
          title: "추석",
          mappings: [{ ...mapping(publication), title: "변경" }],
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await request("POST", `${base}/designs/${id}/releases`, {
          expectedRevision: 4,
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (await request("GET", `${base}/designs/${id}/releases/1`)).json().design
        .title,
    ).toBe("기본");
    expect((await request("GET", `${base}/designs`)).json()).toMatchObject({
      defaultDesign: { id, revision: 1 },
      programRevision: 2,
      versions: [{ revision: 5, publishedRevision: 2 }],
    });
    expect(
      (
        await request("PUT", `${base}/design-default`, {
          expectedRevision: 1,
          design: null,
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await request("PUT", `${base}/design-default`, {
          expectedRevision: 2,
          design: { id, revision: 99 },
        })
      ).statusCode,
    ).toBe(400);
    await expect(
      pool.query(
        "UPDATE v2_authoring.program_design_releases SET document=document WHERE workspace_id=$1",
        [fixture.workspaceId],
      ),
    ).rejects.toThrow();
  });
  it("keeps display defaults independent from new, existing and copied cues", async () => {
    const { publication } = await published();
    const first = await design([mapping(publication)], "기본");
    const second = await design([mapping(publication)], "명절");
    await request("PUT", `${base}/design-default`, {
      expectedRevision: 1,
      design: first,
    });
    const original = await cue(publication);
    await request("PUT", `${base}/design-default`, {
      expectedRevision: 2,
      design: second,
    });
    expect(
      (await request("GET", `/cuesheets/${original.id}`)).json().cuesheet
        .designRef,
    ).toBeNull();
    const copy = await request("POST", "/cuesheets/copies", {
      id: randomUUID(),
      sourceId: original.id,
      title: "복제",
      airDate: null,
    });
    expect(copy.statusCode).toBe(201);
    expect(copy.json().cuesheet.designRef).toBeNull();
    const fresh = await cue(publication);
    expect(
      (await request("GET", `/cuesheets/${fresh.id}`)).json().cuesheet
        .designRef,
    ).toBeNull();
    const save = await request("PUT", `/cuesheets/${original.id}`, {
      expectedRevision: 2,
      title: "수정",
      airDate: null,
      items: [original.item],
    });
    expect(save.json().cuesheet.designRef).toBeNull();
  });
  it("converts same graphic r1 to r2 atomically, preserving data/title/IDs and keeping old publication unchanged", async () => {
    const first = await published();
    const current = await cue(first.publication, true);
    const beforeItems = (
      await request("GET", `/cuesheets/${current.id}`)
    ).json();
    const draft = {
      ...first.draft,
      metadata: { ...first.draft.metadata, title: "명절 그래픽" },
    };
    expect(
      (
        await request("PUT", `/drafts/${draft.id}`, {
          expectedRevision: 2,
          draft,
        })
      ).statusCode,
    ).toBe(200);
    const second = (
      await request("POST", `/drafts/${draft.id}/publish`, {
        expectedRevision: 3,
      })
    ).json().publication as GraphicPublication;
    const target = await design([mapping(second)]);
    const body = { expectedRevision: 2, design: target };
    const plan = await request(
      "POST",
      `/cuesheets/${current.id}/design-plan`,
      body,
    );
    expect(plan.statusCode).toBe(200);
    expect(plan.json().rows[0]).toMatchObject({
      suggestedMappingKey: "자유로운 이름",
      resetValid: true,
      keepValid: true,
      excluded: false,
    });
    const apply = {
      ...body,
      choices: [
        {
          itemId: current.item.id,
          mappingKey: "자유로운 이름",
          keepOverrides: false,
        },
      ],
    };
    const key = randomUUID();
    const [a, b] = await Promise.all([
      request("POST", `/cuesheets/${current.id}/design-apply`, apply, key),
      request("POST", `/cuesheets/${current.id}/design-apply`, apply, key),
    ]);
    expect(a.statusCode).toBe(200);
    expect(b.json()).toEqual(a.json());
    expect(a.json().items[0].revision).toBe(beforeItems.items[0].revision + 1);
    expect(a.json().cuesheet.structureRevision).toBe(
      (beforeItems.cuesheet.structureRevision ?? 1) + 1,
    );
    expect(
      (
        await request("PUT", `/cuesheets/${current.id}/items`, {
          expectedStructureRevision:
            beforeItems.cuesheet.structureRevision ?? 1,
          changes: [
            {
              expectedRevision: beforeItems.items[0].revision,
              item: beforeItems.items[0],
            },
          ],
        })
      ).statusCode,
    ).toBe(409);

    expect(a.json().items[0]).toMatchObject({
      id: current.item.id,
      title: current.item.title,
      data: current.item.data,
      instance: {
        definitionRef: { id: second.definition.id, revision: 2 },
        overrides: {},
      },
    });
    expect(a.json().cuesheet).toMatchObject({
      revision: 3,
      designRef: target,
      designExcludedItemIds: [],
    });
    expect(
      (
        await request(
          "GET",
          `/publications/${second.definition.id}/revisions/1`,
        )
      ).json().metadata.title,
    ).toBe(first.publication.metadata.title);
    expect(
      (await request("POST", `/cuesheets/${current.id}/design-apply`, apply))
        .statusCode,
    ).toBe(409);
    expect(
      (await request("GET", `/operations/cuesheet.design.apply/${key}`)).json(),
    ).toMatchObject({ status: "committed", result: a.json() });
    const transferPath = `/operations/cuesheet.design.apply/${key}/result`;
    const manifest = await request("GET", transferPath);
    expect(manifest.statusCode, manifest.body).toBe(200);
    checkWorkspaceOperationWire("GET", fixture.base + transferPath, manifest);
    const chunkPath = `${transferPath}/chunks?sha256=${manifest.json().sha256}`;
    const chunk = await request("GET", chunkPath);
    expect(chunk.statusCode, chunk.body).toBe(200);
    checkWorkspaceOperationWire("GET", fixture.base + chunkPath, chunk);
    expect(
      JSON.parse(Buffer.from(chunk.json().data, "base64").toString()),
    ).toMatchObject({
      status: "committed",
      action: "cuesheet.design.apply",
      key,
      result: a.json(),
    });
    const audit = await pool.query(
      "SELECT changed_sections FROM v2_authoring.audit WHERE workspace_id=$1 AND action='cuesheet.design.apply'",
      [fixture.workspaceId],
    );
    expect(audit.rows).toHaveLength(1);
    expect(JSON.stringify(audit.rows)).not.toContain(
      current.item.data.values["title-field"],
    );
  });
  it("requires explicit choices, supports manual mapping/exclusion, preserves section and hierarchy", async () => {
    const first = await published(),
      other = await published();
    const current = await cue(first.publication);
    const child = {
      ...structuredClone(current.item),
      id: randomUUID(),
      parentId: current.item.id,
    };
    child.instance.id = child.id;
    const divider = {
      schemaVersion: 1,
      kind: "section",
      workspaceId: fixture.workspaceId,
      cuesheetId: current.id,
      id: randomUUID(),
      revision: 1,
      title: "구분선",
      parentId: null,
    };
    expect(
      (
        await request("PUT", `/cuesheets/${current.id}`, {
          expectedRevision: 2,
          title: "이번 회차",
          airDate: null,
          items: [divider, current.item, child],
        })
      ).statusCode,
    ).toBe(200);
    const target = await design([mapping(other.publication)]);
    const body = { expectedRevision: 3, design: target };
    const plan = (
      await request("POST", `/cuesheets/${current.id}/design-plan`, body)
    ).json();
    expect(plan.rows).toHaveLength(2);
    expect(plan.rows[0]).toMatchObject({
      reason: "unmapped",
      excluded: false,
      resetValid: false,
    });
    expect(
      (
        await request("POST", `/cuesheets/${current.id}/design-apply`, {
          ...body,
          choices: [],
        })
      ).statusCode,
    ).toBe(400);
    const choices = [
      {
        itemId: current.item.id,
        mappingKey: "자유로운 이름",
        keepOverrides: true,
      },
      { itemId: child.id, mappingKey: null, keepOverrides: false },
    ];
    expect(
      (
        await request("POST", `/cuesheets/${current.id}/design-plan`, {
          ...body,
          choices,
        })
      ).json().rows[0].keepValid,
    ).toBe(true);
    const applied = await request(
      "POST",
      `/cuesheets/${current.id}/design-apply`,
      {
        ...body,
        choices,
      },
    );
    expect(applied.statusCode).toBe(200);
    expect(applied.json().items[0]).toEqual(divider);
    expect(applied.json().items[2]).toEqual(child);
    expect(applied.json().items[1].instance.overrides).toEqual(
      current.item.instance.overrides,
    );
    expect(applied.json().cuesheet.designExcludedItemIds).toEqual([child.id]);
  });
  it("rejects incompatible field data without partial writes and prevents read-only application", async () => {
    const first = await published();
    const current = await cue(first.publication);
    const target = await design([mapping(first.publication)]);
    const malformed = { ...structuredClone(current.item), id: randomUUID() };
    malformed.instance.id = malformed.id;
    // Fixture-only legacy corruption verifies full-set rollback even after an earlier valid item.
    malformed.data.values["missing-field"] = "반드시 보존";
    await pool.query(
      `INSERT INTO v2_authoring.cuesheet_items(workspace_id,cuesheet_id,id,position,parent_id,kind,graphic_id,graphic_revision,document) VALUES($1,$2,$3,1,NULL,'graphic',$4,1,$5::jsonb)`,
      [
        fixture.workspaceId,
        current.id,
        malformed.id,
        first.publication.definition.id,
        JSON.stringify(malformed),
      ],
    );
    const payload = {
      expectedRevision: 2,
      design: target,
      choices: [current.item, malformed].map((item) => ({
        itemId: item.id,
        mappingKey: "자유로운 이름",
        keepOverrides: false,
      })),
    };
    expect(
      (await request("POST", `/cuesheets/${current.id}/design-apply`, payload))
        .statusCode,
    ).toBe(422);
    const stored = (await request("GET", `/cuesheets/${current.id}`)).json();
    expect(stored.cuesheet.revision).toBe(2);
    expect(stored.items[0]).toEqual(current.item);
    expect(stored.items[1]).toEqual(malformed);
    expect(
      (
        await request(
          "POST",
          `/cuesheets/${current.id}/design-apply`,
          payload,
          randomUUID(),
          "fixture-viewer",
        )
      ).statusCode,
    ).toBe(403);
  });
});

it("pages immutable theme releases in descending order without exposing a different program", async () => {
  const { publication } = await published();
  const ref = await design([mapping(publication)]);
  const path = `${base}/designs/${ref.id}`;
  const current = (await request("GET", `${base}/designs`))
    .json()
    .versions.find((v: { id: string }) => v.id === ref.id);
  expect(
    (
      await request("POST", `${path}/releases`, {
        expectedRevision: current.revision,
      })
    ).statusCode,
  ).toBe(201);
  const first = await request(
    "GET",
    `${path}/releases?limit=1`,
    undefined,
    randomUUID(),
    "fixture-viewer",
  );
  expect(first.statusCode).toBe(200);
  expect(
    first.json().items.map((r: { revision: number }) => r.revision),
  ).toEqual([2]);
  expect(first.json().nextCursor).toBe(2);
  const second = (
    await request("GET", `${path}/releases?limit=1&before=2`)
  ).json();
  expect(second.items.map((r: { revision: number }) => r.revision)).toEqual([
    1,
  ]);
  expect(second.nextCursor).toBeNull();
  expect(second.items[0].mappings).toEqual([mapping(publication)]);
  expect((await request("GET", `${path}/releases?before=0`)).statusCode).toBe(
    400,
  );
  expect(
    (await request("GET", `${base}/designs/missing/releases`)).statusCode,
  ).toBe(404);
  const other = await seedWorkspace(pool);
  expect(
    (
      await app.inject({
        method: "GET",
        url: `${other.base}${path}/releases`,
        headers: { authorization: "Bearer fixture-editor" },
      })
    ).statusCode,
  ).toBe(404);
});

it("checks every design receipt against its audited target/revision and preserves historical defaults", async () => {
  const pub = await published();
  const id = randomUUID();
  const writes = [
    {
      action: "program.design.create",
      method: "POST" as const,
      path: `${base}/designs`,
      payload: { id, title: "검증" },
    },
    {
      action: "program.design.save",
      method: "PUT" as const,
      path: `${base}/designs/${id}`,
      payload: {
        expectedRevision: 1,
        title: "검증",
        mappings: [mapping(pub.publication)],
      },
    },
    {
      action: "program.design.publish",
      method: "POST" as const,
      path: `${base}/designs/${id}/releases`,
      payload: { expectedRevision: 2 },
    },
    {
      action: "program.design.default",
      method: "PUT" as const,
      path: `${base}/design-default`,
      payload: { expectedRevision: 1, design: { id, revision: 1 } },
    },
  ];
  for (const write of writes) {
    const key = randomUUID();
    const made = await request(write.method, write.path, write.payload, key);
    expect(made.statusCode, made.body).toBeLessThan(300);
    const original = made.json();
    const altered = structuredClone(original);
    if (altered.design) altered.design.revision += 100;
    else altered.programRevision += 100;
    await pool.query(
      "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
      [fixture.workspaceId, key, JSON.stringify(altered)],
    );
    for (const response of [
      await request("GET", `/operations/${write.action}/${key}`),
      await request(write.method, write.path, write.payload, key),
    ]) {
      expect(response.statusCode, response.body).toBe(503);
      expect(response.json()).toEqual({
        error: { code: "temporarily_unavailable" },
      });
    }
    const legacy = structuredClone(original);
    if (legacy.design) delete legacy.design.pendingMappings;
    await pool.query(
      "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
      [fixture.workspaceId, key, JSON.stringify(legacy)],
    );
    expect(
      (await request(write.method, write.path, write.payload, key)).json(),
    ).toEqual(legacy);
  }
  const current = await cue(pub.publication);
  const payload = {
    expectedRevision: 2,
    design: { id, revision: 1 },
    choices: [
      { itemId: current.item.id, mappingKey: null, keepOverrides: false },
    ],
  };
  const key = randomUUID();
  const applied = await request(
    "POST",
    `/cuesheets/${current.id}/design-apply`,
    payload,
    key,
  );
  expect(applied.statusCode, applied.body).toBe(200);
  const original = applied.json();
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
          cuesheet: { ...original.cuesheet, ...patch },
        }),
      ],
    );
    for (const response of [
      await request("GET", `/operations/cuesheet.design.apply/${key}`),
      await request("GET", `/operations/cuesheet.design.apply/${key}/result`),
      await request(
        "POST",
        `/cuesheets/${current.id}/design-apply`,
        payload,
        key,
      ),
    ])
      expect(response.statusCode, response.body).toBe(503);
  }
  await pool.query(
    "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
    [fixture.workspaceId, key, JSON.stringify(original)],
  );
  expect(
    (
      await request(
        "POST",
        `/cuesheets/${current.id}/design-apply`,
        payload,
        key,
      )
    ).json(),
  ).toEqual(original);
});
it("blocks fresh design changes to archived originals but preserves exact release and historical receipt access", async () => {
  const pub = await published(),
    theme = await design([mapping(pub.publication)]),
    current = await cue(pub.publication);
  const payload = {
    expectedRevision: 2,
    design: theme,
    choices: [
      { itemId: current.item.id, mappingKey: null, keepOverrides: false },
    ],
  };
  const key = randomUUID();
  const applied = await request(
    "POST",
    `/cuesheets/${current.id}/design-apply`,
    payload,
    key,
  );
  expect(applied.statusCode, applied.body).toBe(200);
  for (const [kind, id] of [
    ["graphic", pub.draft.id],
    ["cuesheet", current.id],
    ["program", "weekend"],
  ]) {
    const status = (
      await request("GET", `/resources/${kind}/${id}/lifecycle`)
    ).json();
    const archived = await request("POST", `/resources/${kind}/${id}/archive`, {
      expectedRevision: status.revision,
      lifecycleRevision: status.lifecycleRevision,
    });
    expect(archived.statusCode, `${kind}: ${archived.body}`).toBe(200);
  }
  for (const action of ["design-plan", "design-apply"]) {
    const response = await request(
      "POST",
      `/cuesheets/${current.id}/${action}`,
      { ...payload, expectedRevision: 3 },
    );
    expect(response.statusCode, response.body).toBe(404);
  }
  expect(
    (
      await request("POST", `${base}/designs/${theme.id}/releases`, {
        expectedRevision: 3,
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (await request("GET", `${base}/designs/${theme.id}/releases/1`)).statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        "POST",
        `/cuesheets/${current.id}/design-apply`,
        payload,
        key,
      )
    ).json(),
  ).toEqual(applied.json());
});

it("checks exact design release identity in reads, history and cue planning", async () => {
  const pub = await published(),
    theme = await design([mapping(pub.publication)]),
    current = await cue(pub.publication);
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
                    sql.includes("v2_authoring.program_design_releases")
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
      { programId: "wrong" },
      { revision: 999 },
    ]) {
      patch = value;
      for (const path of [
        `${base}/designs/${theme.id}/releases/1`,
        `${base}/designs/${theme.id}/releases`,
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
      const planned = await reader.inject({
        method: "POST",
        url: `${fixture.base}/cuesheets/${current.id}/design-plan`,
        headers: { authorization: "Bearer fixture-editor" },
        payload: { expectedRevision: 2, design: theme },
      });
      expect(planned.statusCode, planned.body).toBe(503);
    }
  } finally {
    await reader.close();
  }
  expect(
    (await request("GET", `${base}/designs/${theme.id}/releases/1`)).statusCode,
  ).toBe(200);
});

it("rejects damaged native source publications before saving, publishing, planning or bundling", async () => {
  const { publication: pub } = await published();
  const theme = await design([mapping(pub)]),
    current = await cue(pub);
  const mappings = [mapping(pub)];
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
                    sql.includes("FROM v2_authoring.publications ")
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
  const bundleId = randomUUID();
  try {
    for (const value of [
      { workspaceId: "wrong" },
      { definition: { ...pub.definition, id: "wrong" } },
      { definition: { ...pub.definition, revision: 999 } },
      { schemaVersion: 999 },
    ]) {
      patch = value;
      for (const [method, path, payload] of [
        [
          "PUT",
          `/programs/weekend/designs/${theme.id}`,
          { expectedRevision: 3, title: "검사", mappings },
        ],
        [
          "POST",
          `/programs/weekend/designs/${theme.id}/releases`,
          { expectedRevision: 3 },
        ],
        [
          "POST",
          `/cuesheets/${current.id}/design-plan`,
          { expectedRevision: 2, design: theme },
        ],
        [
          "POST",
          `/cuesheets/${current.id}/design-apply`,
          {
            expectedRevision: 2,
            design: theme,
            choices: [
              {
                itemId: current.item.id,
                mappingKey: mappings[0]?.key,
                keepOverrides: false,
              },
            ],
          },
        ],
        [
          "POST",
          "/bundles",
          {
            id: bundleId,
            title: "검사",
            programId: null,
            designRef: null,
            slotKeys: {},
            items: [current.item],
          },
        ],
      ] as const) {
        const response = await reader.inject({
          method,
          url: fixture.base + path,
          headers: {
            authorization: "Bearer fixture-editor",
            "idempotency-key": randomUUID(),
          },
          payload,
        });
        expect(response.statusCode, response.body).toBe(503);
        expect(response.json()).toEqual({
          error: { code: "temporarily_unavailable" },
        });
      }
    }
  } finally {
    await reader.close();
  }
  expect(
    (await request("GET", `/cuesheets/${current.id}`)).json().cuesheet.revision,
  ).toBe(2);
  expect((await request("GET", `/bundles/${bundleId}`)).statusCode).toBe(404);
  const versions = (await request("GET", "/programs/weekend/designs")).json();
  expect(
    versions.versions.find((item: { id: string }) => item.id === theme.id)
      .revision,
  ).toBe(3);
});

it("automatically checks the first published role, saves incompatible drafts, and blocks publication", async () => {
  const first = await published();
  await design([mapping(first.publication)]);
  const id = randomUUID();
  expect(
    (await request("POST", `${base}/designs`, { id, title: "입력 변경" }))
      .statusCode,
  ).toBe(201);
  const mappings = [
    {
      ...mapping(first.publication),
      fieldBindings: { "title-field": "new-input" },
    },
  ];
  const saved = await request("PUT", `${base}/designs/${id}`, {
    expectedRevision: 1,
    title: "입력 변경",
    mappings,
  });
  expect(saved.statusCode).toBe(200);
  expect(saved.json().design.inputIssues[0].messages.join(" ")).toContain(
    "누락",
  );
  expect(
    (
      await request("POST", `${base}/designs/${id}/releases`, {
        expectedRevision: 2,
      })
    ).statusCode,
  ).toBe(422);
  const listed = (await request("GET", `${base}/designs`)).json();
  expect(
    listed.versions.find((d: { id: string }) => d.id === id).inputIssues[0]
      .messages,
  ).toEqual(saved.json().design.inputIssues[0].messages);
  const repaired = await request("PUT", `${base}/designs/${id}`, {
    expectedRevision: 2,
    title: "입력 변경",
    mappings: [mapping(first.publication)],
  });
  expect(repaired.json().design.inputIssues[0].messages).toEqual([]);
  expect(
    (
      await request("POST", `${base}/designs/${id}/releases`, {
        expectedRevision: 3,
      })
    ).statusCode,
  ).toBe(201);
});
