import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GraphicDraft, GraphicPublication } from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import type { AssetRecord } from "../../../apps/api/src/resource-access";
import { authoringRect, emptyAuthoringDraft } from "../fixtures/authoring";
import { imageFixture } from "./asset-fixtures";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let app: ReturnType<typeof createApi>;
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let root: string;
let bytes: Buffer;
const headers = (actor = "editor", key = randomUUID()) => ({
  authorization: `Bearer fixture-${actor}`,
  "idempotency-key": key,
});
const request = (
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
  actor = "editor",
  key = randomUUID(),
) =>
  app.inject({
    method,
    url: fixture.base + path,
    headers: headers(actor, key),
    payload,
  });
const create = (
  draft = fixture.draft,
  scope: "private" | "workspace" = "private",
  key = randomUUID(),
) => request("POST", "/drafts", { draft, access: { scope } }, "editor", key);
const upload = (scope = "private", key = randomUUID()) =>
  app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?name=Private&scope=${scope}`,
    headers: { ...headers("editor", key), "content-type": "image/png" },
    payload: bytes,
  });

beforeAll(async () => {
  await migrate(pool);
  root = await mkdtemp(join(tmpdir(), "webcg-v2-private-resources-"));
  bytes = await imageFixture();
  app = createApi({
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: new LocalAssetFiles(root),
  });
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  if (app) await app.close();
  await pool.end();
  if (root) await rm(root, { recursive: true, force: true });
});

describe("private authoring resources", () => {
  it("protects every draft read/write/inspection path from another fully privileged member", async () => {
    const created = await create();
    expect(created.statusCode).toBe(201);
    expect(created.json().access).toEqual({
      scope: "private",
      ownerActorId: "editor",
    });
    const path = `/drafts/${fixture.draft.id}`;
    const cases = [
      ["GET", path, undefined],
      ["GET", `${path}/history`, undefined],
      ["POST", `${path}/inspect`, { revision: 1 }],
      ["POST", `${path}/assets/inspect`, { revision: 1 }],
      ["POST", `${path}/archive`, { expectedRevision: 1 }],
      ["POST", `${path}/publish`, { expectedRevision: 1 }],
      ["POST", `${path}/publish/prepare`, { expectedRevision: 1 }],
      ["PUT", path, { expectedRevision: 1, draft: fixture.draft }],
    ] as const;
    for (const [method, url, payload] of cases) {
      const denied = await request(method, url, payload, "other-editor");
      expect(denied.statusCode, url).toBe(404);
      expect(denied.json()).toEqual({ error: { code: "not_found" } });
    }
    expect(
      (
        await request("POST", `${path}/publish`, { expectedRevision: 1 })
      ).json(),
    ).toEqual({ error: { code: "publication_confirmation_required" } });
    const saved = await request("PUT", path, {
      expectedRevision: 1,
      draft: {
        ...fixture.draft,
        metadata: { ...fixture.draft.metadata, title: "비공개 수정" },
      },
    });
    expect(saved.statusCode).toBe(200);
    expect((await request("GET", path)).json()).toEqual(saved.json());
    expect(
      (await request("POST", `${path}/archive`, { expectedRevision: 2 }))
        .statusCode,
    ).toBe(200);
    expect((await request("GET", path)).statusCode).toBe(404);
    expect(
      (
        await request("GET", `/resources/graphic/${fixture.draft.id}/lifecycle`)
      ).json().archivedAt,
    ).toBeTruthy();
  });

  it("filters before pagination and never emits a hidden draft as the cursor", async () => {
    for (const [id, scope] of [
      ["a", "workspace"],
      ["b-hidden", "private"],
      ["c", "workspace"],
    ] as const) {
      expect(
        (
          await create(
            { ...fixture.draft, id, graphicId: `graphic-${id}` },
            scope,
          )
        ).statusCode,
      ).toBe(201);
    }
    const first = (
      await request("GET", "/drafts?limit=1", undefined, "other-editor")
    ).json();
    expect(first.items.map((item: { id: string }) => item.id)).toEqual(["a"]);
    expect(first.nextCursor).toBe("a");
    const second = (
      await request("GET", "/drafts?limit=1&after=a", undefined, "other-editor")
    ).json();
    expect(second.items.map((item: { id: string }) => item.id)).toEqual(["c"]);
    expect(second.nextCursor).toBeNull();
    expect(
      (
        await request("GET", "/drafts?scope=private", undefined, "other-editor")
      ).json().items,
    ).toEqual([]);
    expect(
      (await request("GET", "/drafts?scope=private"))
        .json()
        .items.map((item: { id: string }) => item.id),
    ).toEqual(["b-hidden"]);
  });

  it("rejects owner forgery and audience edits while preserving an immutable retry receipt", async () => {
    expect(
      (
        await request("POST", "/drafts", {
          draft: fixture.draft,
          access: { scope: "private", ownerActorId: "other-editor" },
        })
      ).statusCode,
    ).toBe(400);
    const key = randomUUID();
    const created = await create(fixture.draft, "private", key);
    expect(created.statusCode).toBe(201);
    expect((await create(fixture.draft, "private", key)).json()).toEqual(
      created.json(),
    );
    expect((await create(fixture.draft, "workspace", key)).statusCode).toBe(
      409,
    );
    expect(
      (
        await request("PUT", `/drafts/${fixture.draft.id}`, {
          expectedRevision: 1,
          draft: fixture.draft,
          access: { scope: "workspace" },
        })
      ).statusCode,
    ).toBe(400);
    const status = await request("GET", `/operations/draft.create/${key}`);
    expect(status.json().result).toEqual(created.json());
    const stored = await pool.query(
      "SELECT result FROM v2_authoring.operations WHERE workspace_id=$1 AND action='draft.create'",
      [fixture.workspaceId],
    );
    expect(stored.rows[0].result).not.toHaveProperty("access");
    await expect(
      pool.query(
        "UPDATE v2_authoring.drafts SET access_scope='workspace' WHERE workspace_id=$1",
        [fixture.workspaceId],
      ),
    ).rejects.toThrow("resource access is immutable");
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities='{}' WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect(
      (await request("GET", `/operations/draft.create/${key}`)).statusCode,
    ).toBe(403);
    expect((await create(fixture.draft, "private", key)).statusCode).toBe(403);
  });

  it("protects image metadata, content, batch resolution, lists and recovery", async () => {
    const key = randomUUID();
    const uploaded = await upload("private", key);
    expect(uploaded.statusCode).toBe(201);
    const asset = uploaded.json<AssetRecord>();
    expect(asset.access).toEqual({
      scope: "private",
      ownerActorId: "editor",
      workspaceUsable: false,
    });
    for (const suffix of ["", "/content"]) {
      const path = `/assets/${asset.id}/revisions/1${suffix}`;
      expect((await request("GET", path)).statusCode).toBe(200);
      expect(
        (await request("GET", path, undefined, "other-editor")).statusCode,
      ).toBe(404);
      const anonymous = await app.inject({
        method: "GET",
        url: fixture.base + path,
      });
      expect(anonymous.statusCode).toBe(401);
    }
    const refs = { images: [{ id: asset.id, revision: 1 }], fonts: [] };
    expect((await request("POST", "/assets/resolve", refs)).statusCode).toBe(
      200,
    );
    expect(
      (await request("POST", "/assets/resolve", refs, "other-editor")).json(),
    ).toEqual({ error: { code: "not_found" } });
    expect(
      (
        await request("POST", "/assets/resolve", {
          ...refs,
          usage: "workspace",
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await request("GET", "/assets", undefined, "other-editor")).json().items,
    ).toEqual([]);
    expect(
      (await request("GET", "/assets?scope=workspace")).json().items,
    ).toEqual([]);
    expect(
      (await request("GET", "/assets?scope=private")).json().items,
    ).toEqual([asset]);
    expect((await upload("private", key)).json()).toEqual(asset);
    expect((await upload("workspace", key)).statusCode).toBe(409);
    expect(
      (await request("GET", `/operations/asset.image.upload/${key}`)).json()
        .result,
    ).toEqual(asset);
    expect(
      (
        await request(
          "GET",
          `/operations/asset.image.upload/${key}`,
          undefined,
          "other-editor",
        )
      ).json(),
    ).toEqual({ status: "unknown" });
    await pool.query(
      "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect(
      (await request("GET", `/assets/${asset.id}/revisions/1/content`))
        .statusCode,
    ).toBe(403);
    expect(
      (await request("GET", `/operations/asset.image.upload/${key}`))
        .statusCode,
    ).toBe(403);
    expect((await upload("private", key)).statusCode).toBe(403);
  });

  it("keeps personal assets unavailable to team inspection/publication, including URL aliases", async () => {
    const asset = (await upload()).json<AssetRecord>();
    if (asset.kind !== "image") throw new Error("image required");
    const personal = structuredClone(fixture.draft);
    personal.scene.assets.push(asset.descriptor);
    expect((await create(personal)).statusCode).toBe(201);
    const privateInspection = (
      await request("POST", `/drafts/${personal.id}/assets/inspect`, {
        revision: 1,
      })
    ).json();
    const addedIndex = personal.scene.assets.length - 1;
    expect(
      privateInspection.diagnostics.some(
        (entry: { path: unknown[] }) =>
          JSON.stringify(entry.path) ===
          JSON.stringify(["scene", "assets", addedIndex]),
      ),
    ).toBe(false);
    for (const alias of [false, true]) {
      const team = structuredClone(personal);
      team.id = randomUUID();
      team.graphicId = randomUUID();
      if (alias)
        team.scene.assets[addedIndex] = {
          ...asset.descriptor,
          id: "forged-alias",
        };
      expect((await create(team, "workspace")).statusCode).toBe(201);
      expect(
        (
          await request("POST", `/drafts/${team.id}/publish`, {
            expectedRevision: 1,
          })
        ).json(),
      ).toEqual({ error: { code: "publication_blocked" } });
    }
  });

  it("rejects the owner's personal photo in a shared cuesheet without changing it", async () => {
    const asset = (await upload()).json<AssetRecord>();
    expect((await create(fixture.draft, "workspace")).statusCode).toBe(201);
    const published = await request(
      "POST",
      `/drafts/${fixture.draft.id}/publish`,
      { expectedRevision: 1 },
    );
    expect(published.statusCode).toBe(201);
    const publication = published.json().publication as GraphicPublication;
    const id = randomUUID();
    const created = await request("POST", "/cuesheets", {
      id,
      title: "팀 큐시트",
      airDate: null,
    });
    expect(created.statusCode).toBe(201);
    const original = created.json();
    expect(original.items).toMatchObject([
      { kind: "section", title: "기본 섹션" },
    ]);
    const itemId = randomUUID();
    const body = {
      expectedRevision: 1,
      title: "팀 큐시트",
      airDate: null,
      items: [
        {
          schemaVersion: 1,
          workspaceId: fixture.workspaceId,
          cuesheetId: id,
          id: itemId,
          revision: 1,
          title: "사진",
          parentId: null,
          instance: {
            id: itemId,
            revision: 1,
            definitionRef: { id: publication.definition.id, revision: 1 },
            variantId: null,
            overrides: {},
          },
          data: {
            revision: 1,
            values: {
              "photo-field": {
                type: "asset",
                asset: { id: asset.id, revision: 1 },
              },
            },
          },
        },
      ],
    };
    const saved = await request("PUT", `/cuesheets/${id}`, body);
    expect(saved.statusCode).toBe(422);
    expect(saved.json()).toEqual({ error: { code: "usage_invalid" } });
    expect((await request("GET", `/cuesheets/${id}`)).json()).toEqual(original);
    // The same document succeeds with a workspace photo: rejection above must
    // come from the private asset boundary, not an unrelated invalid fixture.
    const shared = await upload("workspace");
    expect(shared.statusCode).toBe(201);
    for (const item of body.items) {
      item.data.values["photo-field"].asset.id = shared.json<AssetRecord>().id;
    }
    expect((await request("PUT", `/cuesheets/${id}`, body)).statusCode).toBe(
      200,
    );
  });

  it("preserves legacy workspace rows and old receipt hashes without fabricating an owner", async () => {
    const draft: GraphicDraft = fixture.draft;
    await pool.query(
      "INSERT INTO v2_authoring.drafts(workspace_id,id,graphic_id,revision,document) VALUES($1,$2,$3,1,$4::jsonb)",
      [fixture.workspaceId, draft.id, draft.graphicId, JSON.stringify(draft)],
    );
    const read = await request(
      "GET",
      `/drafts/${draft.id}`,
      undefined,
      "other-editor",
    );
    expect(read.json().access).toEqual({
      scope: "workspace",
      ownerActorId: null,
    });
    expect(
      (
        await request(
          "PUT",
          `/drafts/${draft.id}`,
          { expectedRevision: 1, draft },
          "other-editor",
        )
      ).statusCode,
    ).toBe(200);
    const next = { ...draft, id: randomUUID(), graphicId: randomUUID() };
    const key = randomUUID();
    const legacyRequest = { draft: next };
    const created = await request(
      "POST",
      "/drafts",
      legacyRequest,
      "editor",
      key,
    );
    expect(created.statusCode).toBe(201);
    expect(
      (await request("POST", "/drafts", legacyRequest, "editor", key)).json(),
    ).toEqual(created.json());
  });
});

async function privateCandidate() {
  const image = (await upload()).json<AssetRecord>();
  if (image.kind !== "image") throw new Error("image expected");
  const draft = emptyAuthoringDraft(fixture.workspaceId, "개인 게시 후보");
  draft.scene.elements.push(authoringRect());
  // The unused catalog entry must be disclosed and granted as well.
  draft.scene.assets.push(image.descriptor);
  expect((await create(draft)).statusCode).toBe(201);
  const path = `/drafts/${draft.id}`;
  const prepared = await request("POST", `${path}/publish/prepare`, {
    expectedRevision: 1,
  });
  expect(prepared.statusCode).toBe(200);
  const body = {
    expectedRevision: 1,
    disclosure: { candidateDigest: prepared.json().candidateDigest },
  };
  return { draft, image, path, prepared: prepared.json(), body };
}

it("publishes only confirmed dependencies for the team while the source and other images remain private", async () => {
  const f = await privateCandidate();
  const hidden = (await upload()).json<AssetRecord>();
  expect(f.prepared.assets).toMatchObject([
    { id: f.image.id, workspaceUsable: false },
  ]);
  expect(
    (
      await request(
        "GET",
        `/assets/${f.image.id}/revisions/1/content`,
        undefined,
        "other-editor",
      )
    ).statusCode,
  ).toBe(404);
  const key = randomUUID();
  const published = await request(
    "POST",
    `${f.path}/publish`,
    f.body,
    "editor",
    key,
  );
  expect(published.statusCode).toBe(201);
  expect(
    (await request("POST", `${f.path}/publish`, f.body, "editor", key)).json(),
  ).toEqual(published.json());
  expect(
    (await request("GET", `/operations/publication.create/${key}`)).json()
      .result,
  ).toEqual(published.json());
  expect((await request("GET", f.path)).json().access.scope).toBe("private");
  expect(
    (await request("GET", f.path, undefined, "other-editor")).statusCode,
  ).toBe(404);
  expect(
    (await request("GET", `${f.path}/history`, undefined, "other-editor"))
      .statusCode,
  ).toBe(404);
  expect(
    (
      await request(
        "GET",
        `/assets/${f.image.id}/revisions/1/content`,
        undefined,
        "other-editor",
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        "GET",
        `/assets/${hidden.id}/revisions/1/content`,
        undefined,
        "other-editor",
      )
    ).statusCode,
  ).toBe(404);
  const teamAssets = (
    await request("GET", "/assets?scope=workspace", undefined, "other-editor")
  ).json().items;
  expect(teamAssets).toHaveLength(1);
  expect(teamAssets[0]).toMatchObject({
    id: f.image.id,
    access: { scope: "private", workspaceUsable: true },
  });
  expect(
    (
      await request(
        "POST",
        "/assets/resolve",
        {
          images: [{ id: f.image.id, revision: 1 }],
          fonts: [],
          usage: "workspace",
        },
        "other-editor",
      )
    ).statusCode,
  ).toBe(200);
  const list = (
    await request("GET", "/publications", undefined, "other-editor")
  ).json().items;
  expect(list[0].sourceDraftAccessible).toBe(false);
  expect(
    (await request("GET", "/publications")).json().items[0]
      .sourceDraftAccessible,
  ).toBe(true);
  const team = emptyAuthoringDraft(fixture.workspaceId, "게시 이미지 재사용");
  team.scene.elements.push(authoringRect());
  team.scene.assets.push(f.image.descriptor);
  expect(
    (await request("POST", "/drafts", { draft: team }, "other-editor"))
      .statusCode,
  ).toBe(201);
  expect(
    (
      await request(
        "POST",
        `/drafts/${team.id}/publish`,
        { expectedRevision: 1 },
        "other-editor",
      )
    ).statusCode,
  ).toBe(201);
  expect(
    (await request("POST", `${f.path}/archive`, { expectedRevision: 2 }))
      .statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        "GET",
        `/assets/${f.image.id}/revisions/1/content`,
        undefined,
        "other-editor",
      )
    ).statusCode,
  ).toBe(200);
});

it("rejects stale confirmation without granting assets or recording a publication", async () => {
  const f = await privateCandidate();
  const bad = { ...f.body, disclosure: { candidateDigest: "0".repeat(64) } };
  expect(
    (await request("POST", `${f.path}/publish`, bad)).json().error.code,
  ).toBe("publication_candidate_changed");
  expect(
    (
      await request("PUT", f.path, {
        draft: {
          ...f.draft,
          metadata: { ...f.draft.metadata, title: "다음 수정" },
        },
        expectedRevision: 1,
      })
    ).statusCode,
  ).toBe(200);
  expect((await request("POST", `${f.path}/publish`, f.body)).statusCode).toBe(
    409,
  );
  expect((await request("GET", "/publications")).json().items).toEqual([]);
  expect(
    (
      await request("GET", "/assets?scope=workspace", undefined, "other-editor")
    ).json().items,
  ).toEqual([]);
});

it("rechecks membership and asset permission at confirmation and operation recovery", async () => {
  const f = await privateCandidate();
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities = array_remove(capabilities, 'asset.use') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect((await request("POST", `${f.path}/publish`, f.body)).statusCode).toBe(
    403,
  );
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities = array_append(capabilities, 'asset.use') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  const key = randomUUID();
  expect(
    (await request("POST", `${f.path}/publish`, f.body, "editor", key))
      .statusCode,
  ).toBe(201);
  await pool.query(
    "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect(
    (await request("GET", `/operations/publication.create/${key}`)).statusCode,
  ).toBe(403);
  expect(
    (await request("POST", `${f.path}/publish`, f.body, "editor", key))
      .statusCode,
  ).toBe(403);
});

it("blocks missing bytes and forged descriptors before granting team access", async () => {
  const f = await privateCandidate();
  const unavailable = createApi({
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: {
      put: async () => {
        throw new Error("unused");
      },
      read: async () => {
        throw new Error("missing bytes");
      },
    },
  });
  try {
    const response = await unavailable.inject({
      method: "POST",
      url: `${fixture.base}${f.path}/publish`,
      headers: headers(),
      payload: f.body,
    });
    expect(response.statusCode).toBe(422);
    expect(
      (
        await request(
          "GET",
          "/assets?scope=workspace",
          undefined,
          "other-editor",
        )
      ).json().items,
    ).toEqual([]);
  } finally {
    await unavailable.close();
  }
  const forged = structuredClone(f.draft);
  forged.scene.assets[0] = {
    ...f.image.descriptor,
    url: "https://example.invalid/private.png",
  };
  expect(
    (await request("PUT", f.path, { draft: forged, expectedRevision: 1 }))
      .statusCode,
  ).toBe(200);
  expect(
    (
      await request("POST", `${f.path}/publish/prepare`, {
        expectedRevision: 2,
      })
    ).statusCode,
  ).toBe(422);
});

it("rolls back publication, asset grants and baseline if receipt persistence fails", async () => {
  const f = await privateCandidate();
  // A narrowly targeted fixture trigger fails after publication/dependencies/baseline were written.
  const suffix = randomUUID().replaceAll("-", "");
  const name = `fixture_receipt_${suffix}`;
  const key = randomUUID();
  await pool.query(`CREATE FUNCTION v2_authoring.${name}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.key = '${key}' THEN RAISE EXCEPTION 'fixture receipt failure'; END IF; RETURN NEW; END; $$`);
  await pool.query(
    `CREATE TRIGGER ${name} BEFORE INSERT ON v2_authoring.operations FOR EACH ROW EXECUTE FUNCTION v2_authoring.${name}()`,
  );
  try {
    const failed = await request(
      "POST",
      `${f.path}/publish`,
      f.body,
      "editor",
      key,
    );
    expect(failed.statusCode).toBe(503);
    expect(failed.json()).toEqual({
      error: { code: "temporarily_unavailable" },
    });
    expect((await request("GET", "/publications")).json().items).toEqual([]);
    expect((await request("GET", f.path)).json().draft.revision).toBe(1);
    expect(
      (
        await request(
          "GET",
          "/assets?scope=workspace",
          undefined,
          "other-editor",
        )
      ).json().items,
    ).toEqual([]);
    expect(
      (await request("GET", `/operations/publication.create/${key}`)).json()
        .status,
    ).toBe("unknown");
  } finally {
    await pool.query(`DROP TRIGGER ${name} ON v2_authoring.operations`);
    await pool.query(`DROP FUNCTION v2_authoring.${name}()`);
  }
  expect(
    (await request("POST", `${f.path}/publish`, f.body, "editor", key))
      .statusCode,
  ).toBe(201);
});
