import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import {
  canonicalJson,
  compileStaticEditor,
  createPlayoutSequence,
  findElement,
  type GraphicPublication,
  type GraphicUsage,
  type PlayoutOutputPreparation,
  type PlayoutProject,
  parseGraphicPublication,
  playoutOutputPreparationPayload,
  playoutProjectSchema,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import {
  type AssetFiles,
  LocalAssetFiles,
  sha256,
} from "../../../apps/api/src/asset-files";
import type { StoredAsset } from "../../../apps/api/src/assets";
import { createPool, migrate } from "../../../apps/api/src/db";
import { createRequest } from "../../../apps/api/src/drafts";
import { newSection, newUsage } from "../../../apps/studio/src/services/usage";
import {
  checkPlayoutSessionWire,
  writePlayoutSessionWireCoverage,
} from "../fixtures/playout-session-wire-contract";
import { staticEditorFixture } from "../fixtures/static-editor";
import {
  nativePlayoutInput,
  nativePlayoutUsage,
} from "../helpers/native-playout";
import { approvedFonts, imageFixture } from "./asset-fixtures";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const content = new Map<string, Buffer>();
let corruptDigest = "";
const files: AssetFiles = {
  async put(bytes) {
    const digest = sha256(bytes);
    content.set(digest, Buffer.from(bytes));
    return digest;
  },
  async read(digest, length) {
    const bytes = content.get(digest);
    if (!bytes || bytes.length !== length)
      throw Error("missing fixture content");
    return digest === corruptDigest ? Buffer.alloc(length) : Buffer.from(bytes);
  },
};
const options = {
  pool,
  authenticate: fixtureAuthentication,
  assetFiles: files,
  registeredFonts: approvedFonts,
};
const app = createApi(options);
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let publication: GraphicPublication;
let image: Extract<StoredAsset, { kind: "image" }>;
let project: PlayoutProject;
const headers = (actor = "editor", key = randomUUID()) => ({
  authorization: `Bearer fixture-${actor}`,
  "idempotency-key": key,
});
const request = async (
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
  actor = "editor",
  key = randomUUID(),
  server = app,
) => {
  const response = await server.inject({
    method,
    url: fixture.base + path,
    headers: headers(actor, key),
    payload,
  });
  checkPlayoutSessionWire(method, fixture.base + path, response);
  return response;
};
const endpoint = () => `/playout-projects/${project.id}/output-preparations`;
const body = (profile: "hd" | "uhd" = "hd") => ({
  expectedRevision: project.revision,
  sequenceId: must(project.sequences[0]).id,
  blockId: must(project.sequences[0]?.blocks[1]).id,
  profile,
});
const prepare = async (profile: "hd" | "uhd" = "hd", actor = "editor") => {
  const response = await request("POST", endpoint(), body(profile), actor);
  expect(response.statusCode, response.body).toBe(201);
  return response.json<{ preparation: PlayoutOutputPreparation }>().preparation;
};
const storedProject = async (mutate: (value: PlayoutProject) => void) => {
  const next = structuredClone(project);
  mutate(next);
  await pool.query(
    "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, project.id, JSON.stringify(next)],
  );
};
const counts = async () =>
  (
    await pool.query(
      `SELECT
       (SELECT count(*)::int FROM v2_authoring.playout_output_preparations WHERE workspace_id=$1) AS candidates,
       (SELECT count(*)::int FROM v2_authoring.operations WHERE workspace_id=$1 AND action='playout.output.prepare') AS receipts,
       (SELECT count(*)::int FROM v2_authoring.audit WHERE workspace_id=$1 AND action='playout.output.prepare') AS audits`,
      [fixture.workspaceId],
    )
  ).rows[0];

beforeAll(() => migrate(pool));
beforeEach(async () => {
  corruptDigest = "";
  fixture = await seedWorkspace(pool);
  await pool.query(
    `UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.edit')
     WHERE workspace_id=$1 AND actor_id IN ('editor','other-editor')`,
    [fixture.workspaceId],
  );
  const upload = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?scope=private&name=PrivatePhoto&fileName=private-original.png&description=PrivateDescription`,
    headers: { ...headers(), "content-type": "image/png" },
    payload: await imageFixture(),
  });
  expect(upload.statusCode, upload.body).toBe(201);
  const uploaded = upload.json<StoredAsset>();
  if (uploaded.kind !== "image") throw Error("fixture image");
  image = uploaded;
  const fonts: Extract<StoredAsset, { kind: "font" }>[] = [];
  for (const registeredKey of ["suit-regular-v1", "suit-bold-v1"]) {
    const registered = await request("POST", "/assets/fonts", {
      registeredKey,
    });
    expect(registered.statusCode, registered.body).toBe(201);
    const font = registered.json<StoredAsset>();
    if (font.kind !== "font") throw Error("fixture font");
    fonts.push(font);
  }
  const { draft, source } = staticEditorFixture();
  for (const node of source.document.elements)
    if (node.type === "image") node.source = image.descriptor.url;
  const headline = source.document.fields?.find(
    (field) => field.id === "headline",
  );
  if (!headline) throw Error("fixture headline");
  headline.required = true;
  source.fonts = fonts.map((font) => {
    const weight = font.descriptor.weight;
    if (weight !== 400 && weight !== 700) throw Error("fixture font weight");
    return {
      family: "suit",
      weight,
      font: { id: font.id, revision: font.revision },
    };
  });
  fixture.draft = {
    ...draft,
    workspaceId: fixture.workspaceId,
    editorSource: source,
    scene: compileStaticEditor(source, {
      ...draft.scene,
      assets: [image.descriptor],
      fonts: fonts.map((font) => font.descriptor),
      assetFamilies: [],
    }),
    editorExposedProperties: [
      { id: "name.fontSize", nodeId: "name", property: "fontSize" },
    ],
    exposedProperties: [
      { id: "backdrop.opacity", nodeId: "backdrop", property: "opacity" },
    ],
  };
  // Validate the complete HTTP fixture shape locally so a malformed source or
  // access envelope reports its Zod issue path instead of a generic HTTP 400.
  const createBody = createRequest.parse({
    draft: fixture.draft,
    access: { scope: "private" },
  });
  const createdDraft = await request("POST", "/drafts", createBody);
  expect(createdDraft.statusCode, createdDraft.body).toBe(201);
  const pending = await request(
    "POST",
    `/drafts/${fixture.draft.id}/publish/prepare`,
    {
      expectedRevision: 1,
    },
  );
  expect(pending.statusCode, pending.body).toBe(200);
  const published = await request(
    "POST",
    `/drafts/${fixture.draft.id}/publish`,
    {
      expectedRevision: 1,
      disclosure: { candidateDigest: pending.json().candidateDigest },
    },
  );
  expect(published.statusCode, published.body).toBe(201);
  publication = published.json().publication;
  expect(
    (
      await request("POST", "/cuesheets", {
        id: "cue",
        title: "정적 큐",
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  const parent = newUsage(
    "cue",
    fixture.workspaceId,
    publication,
    "parent",
    "부모 유지",
  );
  parent.data.values.headline = "고정 부모 문구";
  const child: GraphicUsage = {
    ...structuredClone(parent),
    id: "child",
    title: "선택 자막",
    parentId: parent.id,
  };
  child.instance.id = child.id;
  child.data.values.headline = "고정 자막 문구";
  child.instance.overrides = { "backdrop.opacity": 0.8 };
  child.instance.editorOverrides = { "name.fontSize": 92 };
  const sibling = {
    ...structuredClone(child),
    id: "sibling",
    title: "다음 자막",
  };
  sibling.instance.id = sibling.id;
  expect(
    (
      await request("PUT", "/cuesheets/cue", {
        expectedRevision: 1,
        title: "정적 큐",
        airDate: null,
        items: [
          newSection("cue", fixture.workspaceId, "section", "첫 꼭지"),
          parent,
          child,
          sibling,
        ],
      })
    ).statusCode,
  ).toBe(200);
  const created = await request("POST", "/playout-projects", {
    id: "project",
    title: "실제 준비 프로젝트",
    outlet: "1TV",
    cuesheet: { id: "cue", expectedRevision: 2 },
    layout: {},
  });
  expect(created.statusCode, created.body).toBe(201);
  project = created.json().project;
});
afterAll(async () => {
  writePlayoutSessionWireCoverage("preparations");
  await app.close();
  await pool.end();
});

describe("immutable static output preparation API", () => {
  it("prepares a whole GU position or an empty position, rejecting mixed targets and stale revisions", async () => {
    const { blockId: _, ...requestBody } = body();
    const gu = must(project.sequences[0]?.blocks[1]).startGu;
    const result = await request("POST", endpoint(), {
      ...requestBody,
      positionGu: gu,
    });
    expect(result.statusCode, result.body).toBe(201);
    expect(result.json().preparation.candidate).toMatchObject({
      targetBlockId: null,
      positionGu: gu,
    });
    expect(result.json().preparation.candidate.layers.length).toBeGreaterThan(
      1,
    );
    const blank = await request("POST", endpoint(), {
      ...requestBody,
      positionGu: 100000,
    });
    expect(blank.statusCode, blank.body).toBe(201);
    expect(blank.json().preparation.candidate.layers).toEqual([]);
    expect(blank.json().preparation.assets).toEqual([]);
    expect(
      (await request("POST", endpoint(), { ...body(), positionGu: gu }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await request("POST", endpoint(), {
          ...requestBody,
          expectedRevision: project.revision + 1,
          positionGu: gu,
        })
      ).statusCode,
    ).toBe(409);
  });
  it("stores selected and parent layers with exact pinned values and strict native HD/UHD profiles", async () => {
    for (const profile of ["hd", "uhd"] as const) {
      const preparation = await prepare(profile);
      const candidate = preparation.candidate;
      expect(preparation.status).toBe("candidate");
      expect(candidate.project).toEqual({
        id: project.id,
        revision: project.revision,
      });
      expect(candidate.sequence).toEqual({
        id: project.sequences[0]?.id,
        revision: project.sequences[0]?.revision,
      });
      expect(candidate.output).toEqual({
        width: profile === "hd" ? 1920 : 3840,
        height: profile === "hd" ? 1080 : 2160,
        imageQuality: "strict",
      });
      const controllerBlocks = must(project.sequences[0]).blocks.slice(0, 2);
      for (const block of controllerBlocks)
        expect(block.sourceCheckpoint).toBeDefined();
      const expected = controllerBlocks.map(
        ({ sourceCheckpoint: _checkpoint, ...block }) => block,
      );
      expect(candidate.layers.map((layer) => layer.block)).toEqual(expected);
      for (const layer of candidate.layers)
        expect(Object.hasOwn(layer.block, "sourceCheckpoint")).toBe(false);
      expect(candidate.paintOrder).toEqual(expected.map((block) => block.id));
      expect(
        nativePlayoutInput(candidate.layers[1]?.input).data.values.headline,
      ).toBe("고정 자막 문구");
      expect(
        nativePlayoutUsage(candidate.layers[1]?.block.usage).instance
          .editorOverrides,
      ).toEqual({ "name.fontSize": 92 });
      expect(
        findElement(
          nativePlayoutInput(must(candidate.layers[1]).input).document.elements,
          "name",
        ),
      ).toMatchObject({ type: "text", fontSize: 92 });
      expect(preparation.digest).toBe(
        sha256(Buffer.from(playoutOutputPreparationPayload(preparation))),
      );
      expect(
        (await request("GET", `${endpoint()}/${preparation.id}`)).json(),
      ).toEqual({ preparation });
      expect(Object.keys(preparation).sort()).toEqual([
        "assets",
        "candidate",
        "createdAt",
        "digest",
        "id",
        "status",
      ]);
      expect(JSON.stringify(preparation)).not.toContain('"applied"');
      expect(JSON.stringify(preparation)).not.toContain('"lease"');
    }
    expect(
      (await request("GET", `/playout-projects/${project.id}`)).json().project,
    ).toEqual(project);
  });

  it("deduplicates concurrent calls and recovers the exact stored receipt across API instances", async () => {
    const key = randomUUID();
    const results = await Promise.all([
      request("POST", endpoint(), body(), "editor", key),
      request("POST", endpoint(), body(), "editor", key),
    ]);
    expect(results.map((result) => result.statusCode)).toEqual([201, 201]);
    expect(results[0]?.json()).toEqual(results[1]?.json());
    expect(await counts()).toEqual({ candidates: 1, receipts: 1, audits: 1 });
    const recovered = await request(
      "GET",
      `/operations/playout.output.prepare/${key}`,
    );
    expect(recovered.json()).toMatchObject({
      status: "committed",
      action: "playout.output.prepare",
      key,
      result: results[0]?.json(),
    });
    const restarted = createApi(options);
    try {
      const retry = await request(
        "POST",
        endpoint(),
        body(),
        "editor",
        key,
        restarted,
      );
      expect(retry.statusCode).toBe(201);
      expect(retry.json()).toEqual(results[0]?.json());
      const id = results[0]?.json().preparation.id;
      expect(
        (
          await request(
            "GET",
            `${endpoint()}/${id}`,
            undefined,
            "editor",
            randomUUID(),
            restarted,
          )
        ).json(),
      ).toEqual(results[0]?.json());
    } finally {
      await restarted.close();
    }
    expect(
      (await request("POST", endpoint(), body("uhd"), "editor", key)).json(),
    ).toMatchObject({ error: { code: "idempotency_conflict" } });
    expect(await counts()).toEqual({ candidates: 1, receipts: 1, audits: 1 });
  });

  it("keeps a stored candidate immutable after cue changes, project text changes and new publication revisions", async () => {
    const preparation = await prepare();
    const cue = (await request("GET", "/cuesheets/cue")).json();
    cue.items[2].data.values.headline = "기자 최신 수정";
    expect(
      (
        await request("PUT", "/cuesheets/cue", {
          expectedRevision: 2,
          title: "정적 큐",
          airDate: null,
          items: cue.items,
        })
      ).statusCode,
    ).toBe(200);
    const edited = await request(
      "POST",
      `/playout-projects/${project.id}/commands`,
      {
        expectedRevision: project.revision,
        edit: {
          kind: "block.text",
          sequenceId: project.sequences[0]?.id,
          blockId: project.sequences[0]?.blocks[1]?.id,
          fieldId: "headline",
          value: "다음 후보 문구",
        },
      },
    );
    expect(edited.statusCode, edited.body).toBe(200);
    const current = (await request("GET", `/drafts/${fixture.draft.id}`)).json()
      .draft;
    const pending = await request(
      "POST",
      `/drafts/${fixture.draft.id}/publish/prepare`,
      { expectedRevision: current.revision },
    );
    expect(
      (
        await request("POST", `/drafts/${fixture.draft.id}/publish`, {
          expectedRevision: current.revision,
          disclosure: { candidateDigest: pending.json().candidateDigest },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (await request("GET", `${endpoint()}/${preparation.id}`)).json(),
    ).toEqual({ preparation });
    const key = randomUUID();
    expect(
      (await request("POST", endpoint(), body(), "editor", key)).json(),
    ).toMatchObject({ error: { code: "revision_conflict" } });
    expect(
      (
        await request("GET", `/operations/playout.output.prepare/${key}`)
      ).json(),
    ).toEqual({ status: "unknown" });
    const next = edited.json().project as PlayoutProject;
    const response = await request("POST", endpoint(), {
      ...body(),
      expectedRevision: next.revision,
    });
    expect(response.statusCode, response.body).toBe(201);
    expect(
      nativePlayoutInput(response.json().preparation.candidate.layers[1].input)
        .data.values.headline,
    ).toBe("다음 후보 문구");
    expect(
      nativePlayoutUsage(
        response.json().preparation.candidate.layers[1].block.usage,
      ).instance.definitionRef,
    ).toEqual({
      id: publication.definition.id,
      revision: publication.definition.revision,
    });
  });

  it("serializes a preparation against a concurrent project edit without mixing revisions", async () => {
    const key = randomUUID();
    const [candidate, edited] = await Promise.all([
      request("POST", endpoint(), body(), "editor", key),
      request("POST", `/playout-projects/${project.id}/commands`, {
        expectedRevision: project.revision,
        edit: {
          kind: "block.text",
          sequenceId: project.sequences[0]?.id,
          blockId: project.sequences[0]?.blocks[1]?.id,
          fieldId: "headline",
          value: "동시 새 문구",
        },
      }),
    ]);
    expect(edited.statusCode, edited.body).toBe(200);
    if (candidate.statusCode === 201) {
      const preparation = candidate.json<{
        preparation: PlayoutOutputPreparation;
      }>().preparation;
      expect(preparation.candidate.project.revision).toBe(project.revision);
      expect(
        nativePlayoutInput(preparation.candidate.layers[1]?.input).data.values
          .headline,
      ).toBe("고정 자막 문구");
      expect(
        nativePlayoutUsage(preparation.candidate.layers[1]?.block.usage).data
          .values.headline,
      ).toBe("고정 자막 문구");
      expect(
        (await request("GET", `${endpoint()}/${preparation.id}`)).json(),
      ).toEqual({ preparation });
    } else {
      expect(candidate.statusCode, candidate.body).toBe(409);
      expect(candidate.json()).toMatchObject({
        error: {
          code: "revision_conflict",
          currentRevision: edited.json().project.revision,
        },
      });
      expect(
        (
          await request("GET", `/operations/playout.output.prepare/${key}`)
        ).json(),
      ).toEqual({ status: "unknown" });
    }
  });

  it("requires explicit GU conversion and an existing pinned publication", async () => {
    const legacy = {
      ...structuredClone(project),
      schemaVersion: 1,
      sequences: project.sequences.map((sequence) => ({
        ...sequence,
        layout: {
          fps: "30",
          gapFrames: 15,
          paddingFrames: 15,
          blockFrames: 150,
        },
        blocks: sequence.blocks.map(
          ({ startGu, widthGu, steps: _steps, ...block }) => ({
            ...block,
            startFrame: startGu * 150,
            durationFrames: widthGu * 150,
          }),
        ),
      })),
    };
    await pool.query(
      "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, project.id, JSON.stringify(legacy)],
    );
    expect((await request("POST", endpoint(), body())).json()).toMatchObject({
      error: { code: "playout_conversion_required" },
    });
    await storedProject((value) => {
      nativePlayoutUsage(
        must(value.sequences[0]?.blocks[1]).usage,
      ).instance.definitionRef.revision = 99;
    });
    expect((await request("POST", endpoint(), body())).json()).toMatchObject({
      error: { code: "publication_missing" },
    });
    expect(await counts()).toEqual({ candidates: 0, receipts: 0, audits: 0 });
  });

  it("uses only published output grants and never exposes private originals or resource metadata", async () => {
    const preparation = await prepare("hd", "other-editor");
    expect(preparation.assets).toHaveLength(3);
    for (const asset of preparation.assets)
      expect(Object.keys(asset).sort()).toEqual([
        "byteLength",
        "descriptor",
        "id",
        "kind",
        "revision",
        "sha256",
      ]);
    expect(
      preparation.assets.find((asset) => asset.id === image.id),
    ).toMatchObject({ descriptor: image.descriptor, sha256: image.sha256 });
    const encoded = JSON.stringify(preparation);
    expect(encoded).not.toContain("private-original.png");
    expect(encoded).not.toContain("PrivateDescription");
    expect(encoded).not.toContain('"original"');
    expect(encoded).not.toContain('"derivedFrom"');
    expect(
      (
        await request(
          "GET",
          `/assets/${image.id}/revisions/1/original`,
          undefined,
          "other-editor",
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await request(
          "GET",
          `/drafts/${fixture.draft.id}`,
          undefined,
          "other-editor",
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await request(
          "GET",
          `${endpoint()}/${preparation.id}`,
          undefined,
          "viewer",
        )
      ).statusCode,
    ).toBe(200);
    expect(
      (await request("POST", endpoint(), body(), "viewer")).statusCode,
    ).toBe(403);
  });

  it("reauthorizes create, result read and receipt read after capability or membership revocation", async () => {
    const key = randomUUID();
    const created = await request("POST", endpoint(), body(), "editor", key);
    expect(created.statusCode).toBe(201);
    const id = created.json().preparation.id;
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect(
      (await request("POST", endpoint(), body(), "editor", key)).statusCode,
    ).toBe(403);
    expect(
      (await request("GET", `/operations/playout.output.prepare/${key}`))
        .statusCode,
    ).toBe(403);
    expect((await request("GET", `${endpoint()}/${id}`)).statusCode).toBe(200);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'asset.use') WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    for (const [method, path, payload] of [
      ["POST", endpoint(), body()],
      ["GET", `${endpoint()}/${id}`, undefined],
      ["GET", `/operations/playout.output.prepare/${key}`, undefined],
    ] as const)
      expect(
        (await request(method, path, payload, "editor", key)).statusCode,
      ).toBe(403);
    await pool.query(
      "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id='other-editor'",
      [fixture.workspaceId],
    );
    expect(
      (await request("GET", `${endpoint()}/${id}`, undefined, "other-editor"))
        .statusCode,
    ).toBe(403);
    expect(await counts()).toEqual({ candidates: 1, receipts: 1, audits: 1 });
  });

  it("isolates project and workspace identities and rejects malformed requests or missing timeline targets", async () => {
    const preparation = await prepare();
    const other = await seedWorkspace(pool);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${other.base}/playout-projects/${project.id}/output-preparations/${preparation.id}`,
          headers: headers(),
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await request(
          "GET",
          `/playout-projects/unknown/output-preparations/${preparation.id}`,
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (await request("POST", endpoint(), { ...body(), profile: "preview" }))
        .statusCode,
    ).toBe(400);
    expect(
      (await request("POST", endpoint(), { ...body(), lease: true }))
        .statusCode,
    ).toBe(400);
    for (const patch of [{ sequenceId: "unknown" }, { blockId: "unknown" }])
      expect(
        (await request("POST", endpoint(), { ...body(), ...patch })).json(),
      ).toMatchObject({ error: { code: "timeline_invalid" } });
    expect(await counts()).toEqual({ candidates: 1, receipts: 1, audits: 1 });
  });

  it("blocks incomplete required data and unpublished or locked overrides atomically", async () => {
    await storedProject((value) => {
      delete nativePlayoutUsage(must(value.sequences[0]?.blocks[1]).usage).data
        .values.headline;
    });
    const key = randomUUID();
    expect(
      (await request("POST", endpoint(), body(), "editor", key)).json(),
    ).toMatchObject({ error: { code: "usage_invalid" } });
    expect(await counts()).toEqual({ candidates: 0, receipts: 0, audits: 0 });
    expect(
      (
        await request("GET", `/operations/playout.output.prepare/${key}`)
      ).json(),
    ).toEqual({ status: "unknown" });
    await storedProject((value) => {
      nativePlayoutUsage(
        must(value.sequences[0]?.blocks[1]).usage,
      ).instance.editorOverrides = {
        "rule.rotation": 15,
      };
    });
    expect((await request("POST", endpoint(), body())).json()).toMatchObject({
      error: { code: "usage_invalid" },
    });
    await storedProject((value) => {
      nativePlayoutUsage(
        must(value.sequences[0]?.blocks[1]).usage,
      ).instance.overrides = {
        "unpublished-property": 0.5,
      };
    });
    expect((await request("POST", endpoint(), body())).json()).toMatchObject({
      error: { code: "usage_invalid" },
    });
    expect(await counts()).toEqual({ candidates: 0, receipts: 0, audits: 0 });
  });

  it("blocks HTML steps and unverifiable external descriptors without storing a partial candidate", async () => {
    await storedProject((value) => {
      must(value.sequences[0]?.blocks[1]).steps = [
        { id: "step", label: "HTML 단계" },
      ];
    });
    expect((await request("POST", endpoint(), body())).json()).toMatchObject({
      error: { code: "playout_output_static_only" },
    });
    await storedProject(() => {});
    const source = structuredClone(publication);
    source.definition.revision++;
    source.definition.base.fonts[0] = {
      ...must(source.definition.base.fonts[0]),
      url: "https://external.invalid/forged.woff2",
    };
    // Append a separate deliberately unverifiable fixture revision. Existing
    // publications and their append-only trigger stay intact.
    await pool.query(
      `INSERT INTO v2_authoring.publications
       (workspace_id,graphic_id,revision,source_draft_id,source_draft_revision,actor_id,document)
       VALUES($1,$2,$3,$4,$5,'editor',$6::jsonb)`,
      [
        fixture.workspaceId,
        source.definition.id,
        source.definition.revision,
        source.sourceDraft.id,
        source.sourceDraft.revision,
        JSON.stringify(source),
      ],
    );
    await storedProject((value) => {
      nativePlayoutUsage(
        must(value.sequences[0]?.blocks[1]).usage,
      ).instance.definitionRef = {
        id: source.definition.id,
        revision: source.definition.revision,
      };
    });
    expect((await request("POST", endpoint(), body())).json()).toMatchObject({
      error: { code: "usage_invalid" },
    });
    expect(await counts()).toEqual({ candidates: 0, receipts: 0, audits: 0 });
    expect(
      (
        await request(
          "GET",
          `/publications/${publication.definition.id}/revisions/${publication.definition.revision}`,
        )
      ).json(),
    ).toEqual(publication);
  });

  it("checks actual stored font/photo byte integrity and descriptor equality before committing", async () => {
    for (const asset of [
      image,
      must((await prepare()).assets.find((asset) => asset.kind === "font")),
    ]) {
      const before = await counts();
      corruptDigest = asset.sha256;
      const key = randomUUID();
      const response = await request("POST", endpoint(), body(), "editor", key);
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({
        error: { code: "asset_unavailable" },
      });
      expect(await counts()).toEqual(before);
      expect(
        (
          await request("GET", `/operations/playout.output.prepare/${key}`)
        ).json(),
      ).toEqual({ status: "unknown" });
      corruptDigest = "";
    }
    await pool.query(
      "UPDATE v2_authoring.assets SET document=jsonb_set(document,'{descriptor,url}',to_jsonb('https://external.invalid/alias.png'::text)) WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, image.id],
    );
    expect((await request("POST", endpoint(), body())).json()).toMatchObject({
      error: { code: "usage_invalid" },
    });
  });

  it("resolves a workspace data photo and rejects an owner-only private photo", async () => {
    for (const scope of ["workspace", "private"]) {
      const response = await app.inject({
        method: "POST",
        url: `${fixture.base}/assets/images?scope=${scope}&name=Additional`,
        headers: { ...headers(), "content-type": "image/png" },
        payload: await imageFixture(),
      });
      expect(response.statusCode).toBe(201);
      const extra = response.json<StoredAsset>();
      await storedProject((value) => {
        nativePlayoutUsage(
          must(value.sequences[0]?.blocks[1]).usage,
        ).data.values.image = {
          type: "asset",
          asset: { id: extra.id, revision: extra.revision },
        };
      });
      const prepared = await request("POST", endpoint(), body());
      if (scope === "workspace") {
        expect(prepared.statusCode, prepared.body).toBe(201);
        const candidate = prepared.json<{
          preparation: PlayoutOutputPreparation;
        }>().preparation;
        expect(candidate.assets.some((asset) => asset.id === extra.id)).toBe(
          true,
        );
        expect(
          nativePlayoutInput(must(candidate.candidate.layers[1]).input).document
            .assets,
        ).toContainEqual(extra.descriptor);
      } else
        expect(prepared.json()).toMatchObject({
          error: { code: "usage_invalid" },
        });
    }
    expect(await counts()).toEqual({ candidates: 1, receipts: 1, audits: 1 });
  });

  it("verifies stored candidate and replay/operation receipt digests on every result read", async () => {
    const key = randomUUID();
    const created = await request("POST", endpoint(), body(), "editor", key);
    expect(created.statusCode).toBe(201);
    const preparation = created.json<{
      preparation: PlayoutOutputPreparation;
    }>().preparation;
    const forged = { ...preparation, digest: "0".repeat(64) };
    await pool.query(
      "UPDATE v2_authoring.playout_output_preparations SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, preparation.id, JSON.stringify(forged)],
    );
    expect(
      (await request("GET", `${endpoint()}/${preparation.id}`)).statusCode,
    ).toBe(503);
    await pool.query(
      "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND actor_id='editor' AND action='playout.output.prepare' AND key=$2",
      [fixture.workspaceId, key, JSON.stringify({ preparation: forged })],
    );
    expect(
      (await request("GET", `/operations/playout.output.prepare/${key}`))
        .statusCode,
    ).toBe(503);
    expect(
      (await request("POST", endpoint(), body(), "editor", key)).statusCode,
    ).toBe(503);
    expect(
      canonicalJson(
        nativePlayoutUsage(preparation.candidate.layers[1]?.block.usage)
          .instance.definitionRef,
      ),
    ).toBe(
      canonicalJson({
        id: publication.definition.id,
        revision: publication.definition.revision,
      }),
    );
  });

  it("rejects an oversized stored result without candidate, receipt or audit writes", async () => {
    const source = structuredClone(fixture.draft);
    source.id = "large-draft";
    source.graphicId = "large-graphic";
    delete source.editorSource;
    delete source.editorExposedProperties;
    source.form = [];
    source.elementMetadata = [];
    source.exposedProperties = [];
    source.scene.fields = [];
    source.scene.assets = [];
    source.scene.assetFamilies = [];
    const text = findElement(source.scene.elements, "name");
    if (text?.type !== "text") throw Error("fixture text");
    source.scene.elements = Array.from({ length: 90 }, (_, index) => ({
      ...structuredClone(text),
      id: `large-text-${index}`,
      fieldId: null,
      text: "x".repeat(12_000),
      appearance: undefined,
    }));
    expect(
      (await request("POST", "/drafts", { draft: source })).statusCode,
    ).toBe(201);
    const published = await request("POST", `/drafts/${source.id}/publish`, {
      expectedRevision: 1,
    });
    expect(published.statusCode, published.body).toBe(201);
    const large = published.json().publication as GraphicPublication;
    await request("POST", "/cuesheets", {
      id: "large-cue",
      title: "큰 출력 후보",
      airDate: null,
    });
    const parent = newUsage(
      "large-cue",
      fixture.workspaceId,
      large,
      "large-parent",
      "유지",
    );
    const child = {
      ...structuredClone(parent),
      id: "large-child",
      parentId: parent.id,
    };
    child.instance.id = child.id;
    expect(
      (
        await request("PUT", "/cuesheets/large-cue", {
          expectedRevision: 1,
          title: "큰 출력 후보",
          airDate: null,
          items: [parent, child],
        })
      ).statusCode,
    ).toBe(200);
    const created = await request("POST", "/playout-projects", {
      id: "large-project",
      title: "큰 준비 프로젝트",
      outlet: "1TV",
      cuesheet: { id: "large-cue", expectedRevision: 2 },
      layout: {},
    });
    expect(created.statusCode, created.body).toBe(201);
    const target = created.json().project as PlayoutProject;
    const key = randomUUID();
    const response = await request(
      "POST",
      `/playout-projects/${target.id}/output-preparations`,
      {
        expectedRevision: target.revision,
        sequenceId: target.sequences[0]?.id,
        blockId: target.sequences[0]?.blocks[1]?.id,
        profile: "hd",
      },
      "editor",
      key,
    );
    expect(response.statusCode, response.body).toBe(413);
    expect(response.json()).toMatchObject({
      error: { code: "payload_too_large" },
    });
    expect(await counts()).toEqual({ candidates: 0, receipts: 0, audits: 0 });
    expect(
      (
        await request("GET", `/operations/playout.output.prepare/${key}`)
      ).json(),
    ).toEqual({ status: "unknown" });
  });
});

function must<T>(value: T | null | undefined): T {
  if (value == null) throw Error("missing fixture value");
  return value;
}

it("prepares through the session-scoped rehearsal route and recovers its existing operation receipt", async () => {
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.rehearse') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  const created = await request(
    "POST",
    `/playout-projects/${project.id}/sessions`,
    { expectedRevision: project.revision, profile: "hd" },
  );
  expect(created.statusCode, created.body).toBe(201);
  const key = randomUUID();
  const path = `/playout-projects/${project.id}/sessions/${created.json().session.identity.sessionId}/output-preparations`;
  const prepared = await request("POST", path, body(), "editor", key);
  expect(prepared.statusCode, prepared.body).toBe(201);
  const recovered = await request(
    "GET",
    `/operations/playout.rehearsal.prepare/${key}`,
  );
  expect(recovered.statusCode).toBe(200);
  expect(recovered.json()).toMatchObject({
    status: "committed",
    result: prepared.json(),
  });
  expect((await request("POST", path, body(), "editor", key)).json()).toEqual(
    prepared.json(),
  );
});

it("checks valid-digest output receipts against the audited project revision", async () => {
  const key = randomUUID();
  const payload = body();
  const created = await request("POST", endpoint(), payload, "editor", key);
  expect(created.statusCode, created.body).toBe(201);
  const original = created.json();
  const forged = structuredClone(original);
  forged.preparation.candidate.project.revision += 1;
  forged.preparation.digest = sha256(
    Buffer.from(playoutOutputPreparationPayload(forged.preparation)),
  );
  await pool.query(
    "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
    [fixture.workspaceId, key, JSON.stringify(forged)],
  );
  for (const response of [
    await request("GET", `/operations/playout.output.prepare/${key}`),
    await request("POST", endpoint(), payload, "editor", key),
  ]) {
    expect(response.statusCode, response.body).toBe(503);
    expect(response.json()).toEqual({
      error: { code: "temporarily_unavailable" },
    });
  }
  await pool.query(
    "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
    [fixture.workspaceId, key, JSON.stringify(original)],
  );
  expect(
    (await request("POST", endpoint(), payload, "editor", key)).json(),
  ).toEqual(original);
});

it("rejects corrupted stored project snapshots before preparing any output", async () => {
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
                    sql.startsWith("SELECT document,") &&
                    sql.includes("FROM v2_authoring.playout_preparations")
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
  const reader = createApi({ ...options, pool: proxy });
  try {
    for (const value of [
      { id: "wrong" },
      { workspaceId: "wrong" },
      { revision: 999 },
      { schemaVersion: 99 },
    ]) {
      patch = value;
      const response = await request(
        "POST",
        endpoint(),
        body(),
        "editor",
        randomUUID(),
        reader,
      );
      expect(response.statusCode, response.body).toBe(503);
      expect(response.json()).toEqual({
        error: { code: "temporarily_unavailable" },
      });
    }
  } finally {
    await reader.close();
  }
  expect(await counts()).toEqual({ candidates: 0, receipts: 0, audits: 0 });
});

function queryGuard(deny: (sql: string) => boolean) {
  const visited: string[] = [];
  const proxy = new Proxy(pool, {
    get(target, name) {
      if (name === "connect")
        return async () => {
          const client = await target.connect();
          return new Proxy(client, {
            get(connection, property) {
              if (property === "query")
                return async (sql: string, parameters?: unknown[]) => {
                  visited.push(sql);
                  if (deny(sql)) throw Error("unexpected_document_transfer");
                  return connection.query(sql, parameters);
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
  return { server: createApi({ ...options, pool: proxy }), visited };
}
async function legacyPublication(nodes: number) {
  const value = structuredClone(publication);
  value.definition.id = randomUUID();
  delete value.definition.editorSource;
  delete value.definition.editorExposedProperties;
  const text = findElement(value.definition.base.elements, "name");
  if (text?.type !== "text") throw Error("fixture text");
  value.definition.base.elements.push(
    ...Array.from({ length: nodes }, (_, i) => ({
      ...structuredClone(text),
      id: `budget-text-${i}`,
      fieldId: null,
      text: "한".repeat(20000),
    })),
  );
  parseGraphicPublication(value);
  await pool.query(
    `INSERT INTO v2_authoring.publications(workspace_id,graphic_id,revision,source_draft_id,source_draft_revision,actor_id,document)
    VALUES($1,$2,$3,$4,$5,'editor',$6::jsonb)`,
    [
      fixture.workspaceId,
      value.definition.id,
      value.definition.revision,
      value.sourceDraft.id,
      value.sourceDraft.revision,
      JSON.stringify(value),
    ],
  );
  return value;
}
it("checks project bytes before transferring the document and preserves an earlier committed key", async () => {
  const key = randomUUID();
  const saved = await request("POST", endpoint(), body(), "editor", key);
  expect(saved.statusCode, saved.body).toBe(201);
  const next = structuredClone(project);
  for (let i = 0; i < 145; i++) {
    const item = newUsage(
      "cue",
      fixture.workspaceId,
      publication,
      `large-unused-${i}`,
      "추가 원본",
    );
    item.data.values.headline = "한".repeat(20000);
    next.source.items.push(item);
  }
  playoutProjectSchema.parse(next);
  expect(Buffer.byteLength(JSON.stringify(next))).toBeGreaterThan(
    8 * 1024 * 1024,
  );
  await storedProject((value) => Object.assign(value, next));
  const gate = queryGuard(
    (sql) =>
      sql.startsWith("SELECT document,") &&
      sql.includes("FROM v2_authoring.playout_preparations"),
  );
  try {
    expect(
      (
        await request("POST", endpoint(), body(), "editor", key, gate.server)
      ).json(),
    ).toEqual(saved.json());
    const rejected = await request(
      "POST",
      endpoint(),
      body(),
      "editor",
      randomUUID(),
      gate.server,
    );
    expect(rejected.statusCode, rejected.body).toBe(413);
    expect(gate.visited.some((sql) => sql.startsWith("SELECT document,"))).toBe(
      false,
    );
    expect(await counts()).toEqual({ candidates: 1, receipts: 1, audits: 1 });
  } finally {
    await gate.server.close();
  }
});
it("rejects one oversized valid legacy publication before transferring it", async () => {
  const large = await legacyPublication(160);
  expect(Buffer.byteLength(JSON.stringify(large))).toBeGreaterThan(
    8 * 1024 * 1024,
  );
  await storedProject((next) => {
    for (const block of must(next.sequences[0]).blocks) {
      const usage = nativePlayoutUsage(block.usage);
      usage.instance.definitionRef = {
        id: large.definition.id,
        revision: large.definition.revision,
      };
      usage.instance.editorOverrides = undefined;
    }
  });
  const gate = queryGuard(
    (sql) =>
      sql.startsWith("SELECT document") &&
      sql.includes("FROM v2_authoring.publications"),
  );
  try {
    const response = await request(
      "POST",
      endpoint(),
      body(),
      "editor",
      randomUUID(),
      gate.server,
    );
    expect(response.statusCode, response.body).toBe(413);
    expect(
      gate.visited.some(
        (sql) =>
          sql.startsWith("SELECT document") &&
          sql.includes("FROM v2_authoring.publications"),
      ),
    ).toBe(false);
    expect(await counts()).toEqual({ candidates: 0, receipts: 0, audits: 0 });
  } finally {
    await gate.server.close();
  }
}, 60000);
it("checks the aggregate of distinct publications before loading any of them", async () => {
  const materials = [];
  for (let i = 0; i < 6; i++) materials.push(await legacyPublication(100));
  for (const value of materials)
    expect(Buffer.byteLength(JSON.stringify(value))).toBeLessThan(
      8 * 1024 * 1024,
    );
  expect(
    materials.reduce(
      (sum, value) => sum + Buffer.byteLength(JSON.stringify(value)),
      0,
    ),
  ).toBeGreaterThan(32 * 1024 * 1024);
  const items = materials.map((value, i) => {
    const item = newUsage(
      "cue",
      fixture.workspaceId,
      value,
      `chain-${i}`,
      `자막 ${i}`,
    );
    item.parentId = i ? `chain-${i - 1}` : null;
    item.data.values.headline = "문구";
    return item;
  });
  const sequence = createPlayoutSequence(
    items,
    must(project.sequences[0]).layout,
    randomUUID,
  );
  await storedProject((next) => {
    next.source.items = items;
    next.sequences = [sequence];
  });
  const gate = queryGuard(
    (sql) =>
      sql.startsWith("SELECT document") &&
      sql.includes("FROM v2_authoring.publications"),
  );
  try {
    const response = await request(
      "POST",
      endpoint(),
      {
        expectedRevision: project.revision,
        sequenceId: sequence.id,
        blockId: must(sequence.blocks.at(-1)).id,
        profile: "hd",
      },
      "editor",
      randomUUID(),
      gate.server,
    );
    expect(response.statusCode, response.body).toBe(413);
    expect(
      gate.visited.some(
        (sql) =>
          sql.startsWith("SELECT document") &&
          sql.includes("FROM v2_authoring.publications"),
      ),
    ).toBe(false);
    expect(await counts()).toEqual({ candidates: 0, receipts: 0, audits: 0 });
  } finally {
    await gate.server.close();
  }
}, 60000);
it("verifies each distinct local file with a stream and keeps the prepared payload identical", async () => {
  const baseline = await prepare();
  const root = await mkdtemp(join(tmpdir(), "webcg-preparation-stream-"));
  const local = new LocalAssetFiles(root),
    seen: string[] = [];
  for (const asset of baseline.assets) {
    const bytes = content.get(asset.sha256);
    if (!bytes) throw Error("fixture bytes");
    await local.put(bytes);
  }
  const streamed: AssetFiles = {
    put: (bytes) => local.put(bytes),
    read: async () => {
      throw Error("buffer read forbidden");
    },
    stream: async (digest, length, signal) => {
      seen.push(digest);
      return local.stream(digest, length, signal);
    },
  };
  const server = createApi({ ...options, assetFiles: streamed });
  try {
    const response = await request(
      "POST",
      endpoint(),
      body(),
      "editor",
      randomUUID(),
      server,
    );
    expect(response.statusCode, response.body).toBe(201);
    expect(playoutOutputPreparationPayload(response.json().preparation)).toBe(
      playoutOutputPreparationPayload(baseline),
    );
    expect(seen.sort()).toEqual(
      [...new Set(baseline.assets.map((asset) => asset.sha256))].sort(),
    );
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
it("cancels a stalled verification on HTTP disconnect and can retry the original key", async () => {
  let started: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  let closed: () => void = () => {};
  const destroyed = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const blocking: AssetFiles = {
    ...files,
    stream: async () => {
      const stream = new Readable({ read() {} });
      stream.once("close", closed);
      started();
      return stream;
    },
  };
  const server = createApi({ ...options, assetFiles: blocking }),
    key = randomUUID();
  const origin = await server.listen({ host: "127.0.0.1", port: 0 });
  const abort = new AbortController();
  try {
    const response = fetch(`${origin}${fixture.base}${endpoint()}`, {
      method: "POST",
      headers: {
        ...headers("editor", key),
        "content-type": "application/json",
      },
      body: JSON.stringify(body()),
      signal: abort.signal,
    }).catch((error) => error);
    await ready;
    abort.abort();
    await response;
    await destroyed;
    const retry = await request("POST", endpoint(), body(), "editor", key);
    expect(retry.statusCode, retry.body).toBe(201);
    expect(await counts()).toEqual({ candidates: 1, receipts: 1, audits: 1 });
  } finally {
    abort.abort();
    server.server.closeAllConnections();
    await server.close();
  }
});

it("rejects aggregate asset bytes before file I/O using synthetic metadata only", async () => {
  // Deliberately no 272 MiB files: this tests metadata admission, not image decoding.
  const value = structuredClone(publication);
  value.definition.id = randomUUID();
  delete value.definition.editorSource;
  delete value.definition.editorExposedProperties;
  for (let i = 0; i < 4; i++) {
    const asset = structuredClone(image);
    asset.id = randomUUID();
    asset.sha256 = sha256(Buffer.from(`synthetic-budget-${i}`));
    asset.byteLength = 68 * 1024 * 1024;
    asset.descriptor.id = asset.id;
    asset.descriptor.url = `${fixture.base}/assets/${asset.id}/revisions/1/content`;
    delete asset.original;
    delete asset.derivedFrom;
    await pool.query(
      `INSERT INTO v2_authoring.assets(workspace_id,id,revision,kind,document,access_scope,owner_actor_id)
       VALUES($1,$2,1,'image',$3::jsonb,'workspace',NULL)`,
      [fixture.workspaceId, asset.id, JSON.stringify(asset)],
    );
    value.definition.base.assets.push(asset.descriptor);
  }
  parseGraphicPublication(value);
  await pool.query(
    `INSERT INTO v2_authoring.publications(workspace_id,graphic_id,revision,source_draft_id,source_draft_revision,actor_id,document)
     VALUES($1,$2,$3,$4,$5,'editor',$6::jsonb)`,
    [
      fixture.workspaceId,
      value.definition.id,
      value.definition.revision,
      value.sourceDraft.id,
      value.sourceDraft.revision,
      JSON.stringify(value),
    ],
  );
  await storedProject((next) => {
    for (const block of must(next.sequences[0]).blocks) {
      const usage = nativePlayoutUsage(block.usage);
      usage.instance.definitionRef.id = value.definition.id;
      usage.instance.editorOverrides = undefined;
    }
  });
  let reads = 0;
  const rejectRead = async (): Promise<never> => {
    reads++;
    throw Error("file I/O before budget");
  };
  const server = createApi({
    ...options,
    assetFiles: { ...files, read: rejectRead, stream: rejectRead },
  });
  try {
    const response = await request(
      "POST",
      endpoint(),
      body(),
      "editor",
      randomUUID(),
      server,
    );
    expect(response.statusCode, response.body).toBe(413);
    expect(reads).toBe(0);
    expect(await counts()).toEqual({ candidates: 0, receipts: 0, audits: 0 });
  } finally {
    await server.close();
  }
});
it("rejects corrupt stream adapter bytes without committing a preparation", async () => {
  const server = createApi({
    ...options,
    assetFiles: {
      ...files,
      stream: async () => Readable.from([Buffer.from("corrupt")]),
    },
  });
  try {
    const response = await request(
      "POST",
      endpoint(),
      body(),
      "editor",
      randomUUID(),
      server,
    );
    expect(response.statusCode, response.body).toBe(503);
    expect(response.json()).toEqual({ error: { code: "asset_unavailable" } });
    expect(await counts()).toEqual({ candidates: 0, receipts: 0, audits: 0 });
  } finally {
    await server.close();
  }
});
