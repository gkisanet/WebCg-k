import { randomUUID } from "node:crypto";
import {
  bundleInsertionSources,
  type GraphicUsage,
  type HtmlCuesheetUsage,
  type HtmlGraphicPublication,
  type ProgramDesignMapping,
  parseGraphicBundle,
  prepareGraphicBundleInsertion,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { createHtmlDocument } from "../../../apps/studio/src/features/html-editor/html-graphic-document";
import {
  checkDesignLibraryWire,
  designLibraryReceiptAction,
  writeDesignLibraryWireCoverage,
} from "../fixtures/design-library-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl()),
  app = createApi({
    htmlValidator: fixtureHtmlValidator,
    pool,
    authenticate: fixtureAuthentication,
  });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const request = async (
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
  key = randomUUID(),
  token = "fixture-editor",
) => {
  const response = await app.inject({
    method,
    url: fixture.base + path,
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
};
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  writeDesignLibraryWireCoverage("html");
  await app.close();
  await pool.end();
});

it("publishes and edits mixed role bundles, then saves fresh HTML theme provenance atomically", async () => {
  const source = await html(),
    target = await html("next-title", "new-stage");
  const sourceDesign = await design(source),
    targetDesign = await design(target, "title", { htmlStep: "new-stage" });
  const nativeDraft = {
    ...fixture.draft,
    id: randomUUID(),
    graphicId: randomUUID(),
  };
  expect(
    (await request("POST", "/drafts", { draft: nativeDraft })).statusCode,
  ).toBe(201);
  const nativePub = (
    await request("POST", `/drafts/${nativeDraft.id}/publish`, {
      expectedRevision: 1,
    })
  ).json().publication;
  const sourceCue = randomUUID(),
    nativeId = randomUUID();
  const native: GraphicUsage = {
    schemaVersion: 1,
    workspaceId: fixture.workspaceId,
    cuesheetId: sourceCue,
    id: nativeId,
    revision: 1,
    title: "정적 자유 항목",
    parentId: null,
    instance: {
      id: nativeId,
      revision: 1,
      definitionRef: { id: nativePub.definition.id, revision: 1 },
      variantId: null,
      overrides: {},
    },
    data: { revision: 1, values: {} },
  };
  const child: HtmlCuesheetUsage = {
    schemaVersion: 1,
    kind: "html",
    workspaceId: fixture.workspaceId,
    cuesheetId: sourceCue,
    id: randomUUID(),
    revision: 1,
    title: "HTML 용도",
    parentId: nativeId,
    ref: { id: source.id, revision: 1 },
    htmlInputs: { "old-title": "현장 문구" },
    htmlStep: "detail",
  };
  const body = {
    id: randomUUID(),
    title: "혼합 묶음",
    programId: "weekend",
    designRef: sourceDesign,
    slotKeys: { [child.id]: "title" },
    items: [native, child],
  };
  const published = await request("POST", "/bundles", body);
  expect(published.statusCode, published.body).toBe(201);
  const original = parseGraphicBundle(published.json().bundle);
  const opened = await request("POST", `/bundles/${body.id}/draft`, {
    sourceRevision: 1,
    expectedRevision: null,
  });
  expect(opened.statusCode, opened.body).toBe(200);
  const saved = await request("PUT", `/bundles/${body.id}/draft`, {
    expectedRevision: opened.json().draft.revision,
    title: "편집한 혼합 묶음",
    items: body.items,
    slotKeys: body.slotKeys,
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const pubKey = randomUUID(),
    publishBody = { expectedDraftRevision: saved.json().draft.revision };
  const release = await request(
    "POST",
    `/bundles/${body.id}/releases`,
    publishBody,
    pubKey,
  );
  expect(release.statusCode, release.body).toBe(201);
  expect(
    (
      await request("POST", `/bundles/${body.id}/releases`, publishBody, pubKey)
    ).json(),
  ).toEqual(release.json());
  const bundle = parseGraphicBundle(release.json().bundle);
  expect(bundle.revision).toBe(2);
  expect(bundle.slotKeys).toEqual(body.slotKeys);
  expect(
    (await request("GET", `/bundles/${body.id}?revision=1`)).json().bundle,
  ).toEqual(original);
  const destination = randomUUID();
  expect(
    (
      await request("POST", "/cuesheets", {
        id: destination,
        title: "다른 테마 회차",
        airDate: null,
        programId: "weekend",
      })
    ).statusCode,
  ).toBe(201);
  const fixedTarget = (
    await request(
      "GET",
      `/programs/weekend/designs/${targetDesign.id}/releases/1`,
    )
  ).json().design;
  const items = await prepareGraphicBundleInsertion(
    bundle,
    fixture.workspaceId,
    destination,
    randomUUID,
    {
      design: fixedTarget,
      readDesign: async (programId, ref) =>
        (
          await request(
            "GET",
            `/programs/${programId}/designs/${ref.id}/releases/${ref.revision}`,
          )
        ).json().design,
      readPublication: async (ref) =>
        (
          await request(
            "GET",
            `/publications/${ref.id}/revisions/${ref.revision}`,
          )
        ).json(),
      readHtmlPublication: async (ref) =>
        (
          await request(
            "GET",
            `/html-publications/${ref.id}/revisions/${ref.revision}`,
          )
        ).json(),
    },
  );
  const saveBody = {
      expectedRevision: 1,
      title: "다른 테마 회차",
      airDate: null,
      programId: "weekend",
      items,
      itemDesignSources: bundleInsertionSources(bundle, items, fixedTarget),
    },
    key = randomUUID();
  const applied = await request(
    "PUT",
    `/cuesheets/${destination}`,
    saveBody,
    key,
  );
  expect(applied.statusCode, applied.body).toBe(200);
  expect(applied.json().items[1]).toMatchObject({
    parentId: items[0]?.id,
    ref: { id: target.id, revision: 1 },
    htmlStep: "new-stage",
    htmlInputs: { "next-title": "현장 문구" },
  });
  expect(applied.json().cuesheet.designSourceRefs[items[1]?.id ?? ""]).toEqual({
    programId: "weekend",
    design: targetDesign,
  });
  expect(
    applied.json().cuesheet.designSourceRefs[items[0]?.id ?? ""],
  ).toBeNull();
  expect(
    (await request("PUT", `/cuesheets/${destination}`, saveBody, key)).json(),
  ).toEqual(applied.json());
});
it("rejects a forged managed photo in an HTML bundle without publishing partial contents", async () => {
  const pub = await html("photo", "detail", "image");
  const id = randomUUID();
  const item: HtmlCuesheetUsage = {
    schemaVersion: 1,
    kind: "html",
    workspaceId: fixture.workspaceId,
    cuesheetId: randomUUID(),
    id: randomUUID(),
    revision: 1,
    title: "사진 템플릿",
    parentId: null,
    ref: { id: pub.id, revision: 1 },
    htmlStep: "detail",
    htmlInputs: {
      photo: {
        kind: "image-asset",
        asset: { id: randomUUID(), revision: 1, url: "/managed-photo" },
        sha256: "a".repeat(64),
        byteLength: 100,
        width: 640,
        height: 360,
      },
    },
  };
  const body = {
    id,
    title: "사진 묶음",
    programId: null,
    designRef: null,
    slotKeys: {},
    items: [item],
  };
  const rejected = await request("POST", "/bundles", body);
  expect(rejected.statusCode, rejected.body).toBe(422);
  expect((await request("GET", `/bundles/${id}`)).statusCode).toBe(404);
  const template = await request("POST", "/bundles", {
    ...body,
    items: [{ ...item, htmlInputs: {} }],
  });
  expect(template.statusCode, template.body).toBe(201);
  expect(template.json().bundle.items[0].htmlInputs).toEqual({});
});

async function html(
  field = "old-title",
  step = "detail",
  type: "text" | "image" = "text",
) {
  const document = createHtmlDocument();
  document.html = '<h1 data-field="headline"></h1>';
  document.fields = [{ id: field, key: "headline", label: "제목", type }];
  document.values = { headline: type === "text" ? "기본" : "" };
  document.steps = [{ id: step, label: "시작" }];
  const id = randomUUID();
  expect(
    (
      await request("POST", "/catalog/html", {
        id,
        scope: "private",
        value: {
          kind: "html",
          title: "HTML 테마 원본",
          description: "",
          width: 1920,
          height: 1080,
          html: document.html,
          document,
        },
      })
    ).statusCode,
  ).toBe(201);
  const response = await request("POST", `/catalog/html/${id}/publications`, {
    expectedRevision: 1,
    programId: "weekend",
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json<HtmlGraphicPublication>();
}
async function design(pub: HtmlGraphicPublication, key = "title", extra = {}) {
  const id = randomUUID();
  const mapping: ProgramDesignMapping = {
    kind: "html",
    key,
    title: "제목",
    graphicId: pub.id,
    revision: pub.revision,
    fieldBindings: { [pub.document.fields[0]?.id ?? ""]: "headline" },
    ...extra,
  };
  const base = `/programs/weekend/designs/${id}`;
  expect(
    (
      await request("POST", "/programs/weekend/designs", {
        id,
        title: "HTML 테마",
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (
      await request("PUT", base, {
        expectedRevision: 1,
        title: "HTML 테마",
        mappings: [mapping],
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await request("POST", `${base}/releases`, { expectedRevision: 2 }))
      .statusCode,
  ).toBe(201);
  return { id, revision: 1 };
}
async function cue(
  pub: HtmlGraphicPublication,
  ref: { id: string; revision: number },
) {
  expect(
    (
      await request("PUT", "/programs/weekend/design-default", {
        expectedRevision: 1,
        design: ref,
      })
    ).statusCode,
  ).toBe(200);
  const id = randomUUID(),
    item = {
      schemaVersion: 1,
      kind: "html",
      workspaceId: fixture.workspaceId,
      cuesheetId: id,
      id: "html-item",
      revision: 1,
      title: "실제 문구",
      parentId: null,
      ref: { id: pub.id, revision: pub.revision },
      htmlInputs: { [pub.document.fields[0]?.id ?? ""]: "보존할 문구" },
      htmlStep: pub.document.steps[0]?.id,
    };
  expect(
    (
      await request("POST", "/cuesheets", {
        id,
        title: "테마 회차",
        airDate: null,
        programId: "weekend",
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (
      await request("PUT", `/cuesheets/${id}`, {
        expectedRevision: 1,
        title: "테마 회차",
        airDate: null,
        items: [item],
        itemDesignSources: { [item.id]: { programId: "weekend", design: ref } },
      })
    ).statusCode,
  ).toBe(200);
  return { id, item };
}
it("applies fixed HTML themes with stable typed input, step, one receipt and excluded lineage", async () => {
  const source = await html(),
    target = await html("new-title"),
    old = await design(source),
    next = await design(target),
    c = await cue(source, old);
  const plan = await request("POST", `/cuesheets/${c.id}/design-plan`, {
    expectedRevision: 2,
    design: next,
  });
  expect(plan.statusCode, plan.body).toBe(200);
  expect(plan.json().rows[0]).toMatchObject({
    current: { kind: "html", htmlStep: "detail" },
    resetValid: true,
    keepValid: true,
    reason: "matched",
  });
  const body = {
      expectedRevision: 2,
      design: next,
      choices: [
        { itemId: c.item.id, mappingKey: "title", keepOverrides: true },
      ],
    },
    key = randomUUID();
  const first = await request(
    "POST",
    `/cuesheets/${c.id}/design-apply`,
    body,
    key,
  );
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json().items[0]).toMatchObject({
    id: c.item.id,
    kind: "html",
    ref: { id: target.id, revision: 1 },
    htmlStep: "detail",
    htmlInputs: { "new-title": "보존할 문구" },
  });
  expect(
    (
      await request("POST", `/cuesheets/${c.id}/design-apply`, body, key)
    ).json(),
  ).toEqual(first.json());
  expect(
    (await request("GET", `/operations/cuesheet.design.apply/${key}`)).json(),
  ).toMatchObject({ status: "committed", result: first.json() });
  expect(
    (await request("POST", `/cuesheets/${c.id}/design-apply`, body)).statusCode,
  ).toBe(409);
});
it("keeps HTML unchanged for older native-only clients and preserves its original input lineage", async () => {
  const source = await html(),
    target = await html("new-title"),
    old = await design(source),
    next = await design(target),
    c = await cue(source, old);
  const r = await request("POST", `/cuesheets/${c.id}/design-apply`, {
    expectedRevision: 2,
    design: next,
    choices: [],
  });
  expect(r.statusCode, r.body).toBe(200);
  expect(r.json().items).toEqual([c.item]);
  expect(r.json().cuesheet.designSourceRefs[c.item.id]).toEqual({
    programId: "weekend",
    design: old,
  });
  const plan = (
    await request("POST", `/cuesheets/${c.id}/design-plan`, {
      expectedRevision: 3,
      design: next,
    })
  ).json();
  expect(plan.rows[0].resetValid).toBe(true);
  expect(plan.itemSourceDesigns[c.item.id].id).toBe(old.id);
});
it("blocks a missing HTML stage and rejects native namespace/variant confusion before changing a theme", async () => {
  const source = await html(),
    target = await html("new-title", "intro"),
    old = await design(source),
    next = await design(target),
    c = await cue(source, old);
  const plan = (
    await request("POST", `/cuesheets/${c.id}/design-plan`, {
      expectedRevision: 2,
      design: next,
    })
  ).json();
  expect(plan.rows[0].resetValid).toBe(false);
  expect(
    (
      await request("POST", `/cuesheets/${c.id}/design-apply`, {
        expectedRevision: 2,
        design: next,
        choices: [
          { itemId: c.item.id, mappingKey: "title", keepOverrides: false },
        ],
      })
    ).statusCode,
  ).toBe(422);
  expect(
    (await request("GET", `/cuesheets/${c.id}`)).json().cuesheet.revision,
  ).toBe(2);
  const explicit = await design(target, "title", { htmlStep: "intro" });
  expect(
    (
      await request("POST", `/cuesheets/${c.id}/design-apply`, {
        expectedRevision: 2,
        design: explicit,
        choices: [
          { itemId: c.item.id, mappingKey: "title", keepOverrides: false },
        ],
      })
    ).json().items[0].htmlStep,
  ).toBe("intro");
  const catalog = (await request("GET", "/programs/weekend/designs"))
    .json()
    .versions.find((v: { id: string }) => v.id === next.id);
  expect(
    (
      await request("PUT", `/programs/weekend/designs/${next.id}`, {
        expectedRevision: catalog.revision,
        title: "금지",
        mappings: [
          {
            key: "title",
            title: "제목",
            kind: "html",
            graphicId: target.id,
            revision: 1,
            variantId: "native",
          },
        ],
      })
    ).statusCode,
  ).toBe(400);
});
it("reads only same-workspace immutable HTML history and enforces read/edit grants separately", async () => {
  const pub = await html();
  const r = await request(
    "GET",
    `/html-publications/${pub.id}/revisions?limit=1`,
    undefined,
    randomUUID(),
    "fixture-viewer",
  );
  expect(r.statusCode).toBe(200);
  expect(r.json().items[0]).toEqual(pub);
  expect(r.json().nextCursor).toBeNull();
  expect(
    (await request("GET", `/html-publications/${pub.id}/revisions?before=0`))
      .statusCode,
  ).toBe(400);
  const other = await seedWorkspace(pool);
  expect(
    (
      await app.inject({
        method: "GET",
        url: `${other.base}/html-publications/${pub.id}/revisions`,
        headers: { authorization: "Bearer fixture-editor" },
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await request(
        "POST",
        "/programs/weekend/designs",
        { id: randomUUID(), title: "읽기 전용 시도" },
        randomUUID(),
        "fixture-viewer",
      )
    ).statusCode,
  ).toBe(403);
});

it("rejects damaged html source publications before saving, publishing, planning or bundling", async () => {
  const pub = await html();
  const theme = await design(pub),
    current = await cue(pub, theme);
  const mappings = [
    {
      kind: "html",
      key: "title",
      title: "제목",
      graphicId: pub.id,
      revision: pub.revision,
    },
  ];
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
                    sql.includes("FROM v2_authoring.html_catalog_publications ")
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
      { id: "wrong" },
      { revision: 999 },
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
