import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPlayoutSequence,
  htmlPublicationSchema,
  isCuesheetHtml,
  type OutputSyncManifest,
  outputSyncManifestSchema,
  type PlayoutExecutionSession,
  type PlayoutProject,
  playoutLayoutSchema,
  playoutProjectSchema,
  prepareGraphicPublication,
} from "@webcg/contracts";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { type AssetFiles, sha256 } from "../../../apps/api/src/asset-files";
import type { StoredAsset } from "../../../apps/api/src/assets";
import { createPool, migrate } from "../../../apps/api/src/db";
import { SyncAgent } from "../../../apps/output-client/src/agent";
import { LocalCache } from "../../../apps/output-client/src/cache";
import { CentralClient } from "../../../apps/output-client/src/central";
import { configSchema } from "../../../apps/output-client/src/config";
import { createLocalServer } from "../../../apps/output-client/src/server";
import { newUsage } from "../../../apps/studio/src/services/usage";
import { htmlTransitionFixture } from "../fixtures/html-transitions";
import { nativeMotionStepFixture } from "../fixtures/native-motion-step";
import { approvedFonts, imageFixture } from "./asset-fixtures";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
// Validate actual HTTP data with the independent, checked-in client contract.
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({
  $id: "urn:webcg:output-sync",
  components: JSON.parse(
    readFileSync(
      new URL("../../../docs/v2/output-client.openapi.json", import.meta.url),
      "utf8",
    ),
  ).components,
});
function checkWire(
  name: "OutputSyncGrant" | "OutputSyncManifest" | "OutputSyncEvents",
  value: unknown,
) {
  const validate = ajv.getSchema(
    `urn:webcg:output-sync#/components/schemas/${name}`,
  );
  if (!validate) throw Error(`missing_wire_schema:${name}`);
  expect(validate(value), JSON.stringify(validate.errors)).toBe(true);
}
const content = new Map<string, Buffer>();
let readCount = 0;
let corrupt = false;
let beforeRead: (() => Promise<void>) | null = null;
const files: AssetFiles = {
  async put(bytes) {
    const digest = sha256(bytes);
    content.set(digest, Buffer.from(bytes));
    return digest;
  },
  async read(digest, length) {
    readCount++;
    await beforeRead?.();
    const bytes = content.get(digest);
    if (!bytes || bytes.length !== length) throw Error("fixture_missing");
    return corrupt ? Buffer.alloc(length) : Buffer.from(bytes);
  },
};
const app = createApi({
  pool,
  authenticate: fixtureAuthentication,
  assetFiles: files,
  registeredFonts: approvedFonts,
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let project: PlayoutProject;
let session: PlayoutExecutionSession;
let registration: string;
let clientId: string;
let token: string;
let image: Extract<StoredAsset, { kind: "image" }>;
let font: Extract<StoredAsset, { kind: "font" }>;
const request = (
  method: "GET" | "POST" | "PUT",
  url: string,
  credential: string,
  payload?: object,
  extra: Record<string, string> = {},
) =>
  app.inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${credential}`,
      "idempotency-key": randomUUID(),
      ...extra,
    },
    ...(payload === undefined ? {} : { payload }),
  });
const user = (method: "GET" | "POST" | "PUT", path: string, payload?: object) =>
  request(method, fixture.base + path, "fixture-editor", payload);
const external = (
  method: "GET" | "POST" | "PUT",
  path: string,
  credential = token,
  payload?: object,
  headers: Record<string, string> = {},
) =>
  request(method, `/api/v2/output-client${path}`, credential, payload, headers);
async function issue() {
  const response = await external("POST", "/sync-grants", registration, {
    expectedBindingRevision: 2,
  });
  expect(response.statusCode, response.body).toBe(200);
  checkWire("OutputSyncGrant", response.json());
  return response.json<{ token: string; expiresAtMs: number }>();
}
async function manifest() {
  const response = await external("GET", "/sync/manifest");
  expect(response.statusCode, response.body).toBe(200);
  checkWire("OutputSyncManifest", response.json());
  return outputSyncManifestSchema.parse(response.json());
}
function assetPath(bundle: OutputSyncManifest, digest = image.sha256) {
  return `/sync/assets/${digest}?bundleId=${bundle.bundleId}`;
}
async function saveProject() {
  await pool.query(
    "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb,revision=$4 WHERE workspace_id=$1 AND id=$2",
    [
      fixture.workspaceId,
      project.id,
      JSON.stringify(playoutProjectSchema.parse(project)),
      project.revision,
    ],
  );
}
async function revoke() {
  const response = await user("POST", `/output-clients/${clientId}/revoke`, {
    expectedRevision: 2,
  });
  expect(response.statusCode, response.body).toBe(200);
}
async function secondBoundGrant(target: typeof fixture) {
  const copy: PlayoutProject = JSON.parse(
    JSON.stringify(project).replaceAll(fixture.workspaceId, target.workspaceId),
  );
  copy.id = randomUUID();
  if (target.workspaceId !== fixture.workspaceId) {
    copy.sequences = [
      createPlayoutSequence([], playoutLayoutSchema.parse({}), randomUUID),
    ];
    copy.source.items = [];
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.rehearse') WHERE workspace_id=$1 AND actor_id='editor'",
      [target.workspaceId],
    );
  }
  await pool.query(
    "INSERT INTO v2_authoring.playout_preparations(workspace_id,id,revision,document) VALUES($1,$2,$3,$4::jsonb)",
    [
      target.workspaceId,
      copy.id,
      copy.revision,
      JSON.stringify(playoutProjectSchema.parse(copy)),
    ],
  );
  const created = await request(
    "POST",
    `${target.base}/playout-projects/${copy.id}/sessions`,
    "fixture-editor",
    { expectedRevision: copy.revision, profile: "hd" },
  );
  expect(created.statusCode, created.body).toBe(201);
  const enrolled = await request(
    "POST",
    `${target.base}/output-clients`,
    "fixture-editor",
    { id: randomUUID(), label: "다른 연결", outlets: ["1TV"] },
  );
  expect(enrolled.statusCode, enrolled.body).toBe(200);
  const credential = enrolled.json().credential;
  const bound = await external("PUT", "/binding", credential, {
    expectedRevision: 1,
    binding: {
      projectId: copy.id,
      sessionId: created.json().session.identity.sessionId,
      outlet: "1TV",
      profile: "hd",
    },
  });
  expect(bound.statusCode, bound.body).toBe(200);
  const grant = await external("POST", "/sync-grants", credential, {
    expectedBindingRevision: 2,
  });
  expect(grant.statusCode, grant.body).toBe(200);
  return grant.json().token as string;
}
beforeAll(() => migrate(pool));
beforeEach(async () => {
  corrupt = false;
  beforeRead = null;
  readCount = 0;
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.rehearse') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  const uploaded = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?scope=workspace&name=fixture&fileName=source.png`,
    headers: {
      authorization: "Bearer fixture-editor",
      "content-type": "image/png",
      "idempotency-key": randomUUID(),
    },
    payload: await imageFixture(),
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  image = uploaded.json();
  const registered = await user("POST", "/assets/fonts", {
    registeredKey: "suit-regular-v1",
  });
  expect(registered.statusCode, registered.body).toBe(201);
  font = registered.json();
  const base = htmlTransitionFixture();
  const data: typeof base = JSON.parse(
    JSON.stringify(base).replaceAll(
      base.project.workspaceId,
      fixture.workspaceId,
    ),
  );
  project = data.project;
  project.id = randomUUID();
  const publication = data.publication;
  publication.document.fields.push({
    id: "photo",
    key: "photo",
    label: "사진",
    type: "image",
  });
  publication.document.values.photo = {
    kind: "image-asset",
    asset: {
      id: image.id,
      revision: image.revision,
      url: image.descriptor.url,
    },
    sha256: image.sha256,
    byteLength: image.byteLength,
    width: image.width,
    height: image.height,
  };
  publication.document.fonts = [
    {
      family: `WebCGAsset-${font.sha256}-${font.descriptor.weight}-${font.descriptor.style}`,
      font: font.descriptor,
      sha256: font.sha256,
      byteLength: font.byteLength,
    },
  ];
  // Trusted fixture publication; this does not claim a real browser publish validation.
  await pool.query(
    "INSERT INTO v2_authoring.catalog_resources(workspace_id,id,kind,revision,document,access_scope,owner_actor_id) VALUES($1,$2,'html',1,$3::jsonb,'workspace','editor')",
    [
      fixture.workspaceId,
      publication.id,
      JSON.stringify({ kind: "html", ...publication }),
    ],
  );
  await pool.query(
    "INSERT INTO v2_authoring.html_catalog_publications(workspace_id,id,revision,source_revision,document) VALUES($1,$2,1,1,$3::jsonb)",
    [
      fixture.workspaceId,
      publication.id,
      JSON.stringify(htmlPublicationSchema.parse(publication)),
    ],
  );
  await pool.query(
    "INSERT INTO v2_authoring.playout_preparations(workspace_id,id,revision,document) VALUES($1,$2,1,$3::jsonb)",
    [fixture.workspaceId, project.id, JSON.stringify(project)],
  );
  const created = await user(
    "POST",
    `/playout-projects/${project.id}/sessions`,
    { expectedRevision: 1, profile: "hd" },
  );
  expect(created.statusCode, created.body).toBe(201);
  session = created.json().session;
  clientId = randomUUID();
  const enrolled = await user("POST", "/output-clients", {
    id: clientId,
    label: "동기화 검증",
    outlets: ["1TV"],
  });
  expect(enrolled.statusCode, enrolled.body).toBe(200);
  registration = enrolled.json().credential;
  const bound = await external("PUT", "/binding", registration, {
    expectedRevision: 1,
    binding: {
      projectId: project.id,
      sessionId: session.identity.sessionId,
      outlet: "1TV",
      profile: "hd",
    },
  });
  expect(bound.statusCode, bound.body).toBe(200);
  token = (await issue()).token;
  readCount = 0;
});
afterAll(async () => {
  app.server.closeAllConnections();
  await app.close();
  await pool.end();
});

describe("project-scoped immutable output synchronization", () => {
  it("separates registration, sync, user and renderer credentials without issuing output", async () => {
    expect(
      (await external("GET", "/sync/manifest", registration)).statusCode,
    ).toBe(401);
    expect((await external("GET", "/access", token)).statusCode).toBe(401);
    expect(
      (
        await external("POST", "/sync-grants", token, {
          expectedBindingRevision: 2,
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (await request("GET", "/api/v2/playout-renderer/sync", token)).statusCode,
    ).toBe(401);
    expect(
      (await request("GET", `${fixture.base}/playout-projects`, token))
        .statusCode,
    ).toBe(401);
    const row = (
      await pool.query(
        "SELECT token_hash,scope FROM v2_authoring.output_sync_grants WHERE workspace_id=$1",
        [fixture.workspaceId],
      )
    ).rows[0];
    expect(row.token_hash).toBe(sha256(Buffer.from(token)));
    expect(JSON.stringify(row)).not.toContain(token);
    const current = (
      await pool.query(
        "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2",
        [fixture.workspaceId, session.identity.sessionId],
      )
    ).rows[0].document;
    expect(current).toEqual(session);
  });
  it("captures fixed inputs and managed bytes, returns stable ETags without readiness claims", async () => {
    const bundle = await manifest();
    expect(bundle.assets.map((asset) => asset.sha256).sort()).toEqual(
      [font.sha256, image.sha256].sort(),
    );
    expect(bundle.dependencyStatus).toBe("runtime-check-required");
    expect(bundle.sequences[0]?.layers[0]?.input).toMatchObject({
      kind: "html",
      data: { headline: "HTML 자체 모션" },
    });
    expect(readCount).toBe(0);
    const fresh = await external("GET", "/sync/manifest", token, undefined, {
      "if-none-match": `"${bundle.bundleId}"`,
    });
    expect(fresh.statusCode, fresh.body).toBe(304);
    expect(fresh.body).toBe("");
    expect(fresh.headers.etag).toBe(`"${bundle.bundleId}"`);
    const counts = (
      await pool.query(
        "SELECT (SELECT count(*)::int FROM v2_authoring.output_sync_bundles WHERE workspace_id=$1) bundles,(SELECT count(*)::int FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1) commands",
        [fixture.workspaceId],
      )
    ).rows[0];
    expect(counts).toEqual({ bundles: 1, commands: 0 });
    expect(bundle).not.toHaveProperty("ready");
    expect(JSON.stringify(bundle)).not.toContain("ownerActorId");
  });
  it("reads complete verified files only from the authorized bundle and pins their records", async () => {
    const bundle = await manifest();
    const response = await external("GET", assetPath(bundle));
    expect(response.statusCode, response.body).toBe(200);
    expect(sha256(response.rawPayload)).toBe(image.sha256);
    expect(Number(response.headers["content-length"])).toBe(image.byteLength);
    expect(response.headers["content-type"]).toContain("image/png");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    const fontResponse = await external("GET", assetPath(bundle, font.sha256));
    expect(fontResponse.statusCode, fontResponse.body).toBe(200);
    expect(sha256(fontResponse.rawPayload)).toBe(font.sha256);
    expect(fontResponse.headers["content-type"]).toContain("font/woff2");
    expect(
      (await external("GET", assetPath(bundle, "a".repeat(64)))).statusCode,
    ).toBe(404);
    expect(
      (
        await external(
          "GET",
          `/sync/assets/${image.sha256}?bundleId=${"b".repeat(64)}`,
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (await external("GET", `/sync/assets/${image.sha256}`)).statusCode,
    ).toBe(400);
    await expect(
      pool.query(
        "DELETE FROM v2_authoring.assets WHERE workspace_id=$1 AND id=$2",
        [fixture.workspaceId, image.id],
      ),
    ).rejects.toMatchObject({ code: "23503" });
  });
  it("retains old snapshots when project text changes without changing current output", async () => {
    const before = await manifest();
    const sequence = project.sequences[0];
    const block = sequence?.blocks[0];
    if (!sequence || !block || !isCuesheetHtml(block.usage))
      throw Error("fixture_html");
    project.revision++;
    sequence.revision++;
    block.usage.htmlInputs.headline = "수정된 방송 문구";
    await saveProject();
    const next = await manifest();
    expect(next.bundleId).not.toBe(before.bundleId);
    expect(next.assets).toEqual(before.assets);
    expect(next.project.revision).toBe(2);
    expect(next.sequences[0]?.layers[0]?.input).toMatchObject({
      data: { headline: "수정된 방송 문구" },
    });
    const old = await external(
      "GET",
      `/sync/manifest?bundleId=${before.bundleId}`,
    );
    expect(old.json()).toEqual(before);
    const stale = await external(
      "GET",
      "/sync/manifest?expectedProjectRevision=1",
    );
    expect(stale.statusCode).toBe(409);
    const current = (
      await pool.query(
        "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2",
        [fixture.workspaceId, session.identity.sessionId],
      )
    ).rows[0].document;
    expect(current).toEqual(session);
  });
  it("leaves a pinned project unchanged when only the authoring draft changes", async () => {
    const before = await manifest();
    await pool.query(
      "UPDATE v2_authoring.catalog_resources SET document=jsonb_set(document,'{document,values,headline}','\"편집 중 초안\"'::jsonb),revision=revision+1 WHERE workspace_id=$1",
      [fixture.workspaceId],
    );
    expect(await manifest()).toEqual(before);
  });
  it("captures a new managed image without granting its bytes through the old bundle", async () => {
    const before = await manifest();
    const uploaded = await app.inject({
      method: "POST",
      url: `${fixture.base}/assets/images?scope=workspace&name=updated&fileName=updated.png`,
      headers: {
        authorization: "Bearer fixture-editor",
        "content-type": "image/png",
        "idempotency-key": randomUUID(),
      },
      payload: readFileSync(
        new URL("../fixtures/assets/media-hd.png", import.meta.url),
      ),
    });
    expect(uploaded.statusCode, uploaded.body).toBe(201);
    const updated = uploaded.json<typeof image>();
    expect(updated.sha256).not.toBe(image.sha256);
    const block = project.sequences[0]?.blocks[0];
    if (!block || !isCuesheetHtml(block.usage)) throw Error("fixture_html");
    block.usage.htmlInputs.photo = {
      kind: "image-asset",
      asset: updated.descriptor,
      sha256: updated.sha256,
      byteLength: updated.byteLength,
      width: updated.width,
      height: updated.height,
    };
    project.revision++;
    await saveProject();
    const next = await manifest();
    expect(next.bundleId).not.toBe(before.bundleId);
    // The immutable HTML's default image and font stay referenced alongside the override.
    expect(next.assets).toHaveLength(before.assets.length + 1);
    expect(next.sequences[0]?.layers[0]?.input).toMatchObject({
      data: { photo: { sha256: updated.sha256 } },
    });
    expect(
      (await external("GET", assetPath(before, updated.sha256))).statusCode,
    ).toBe(404);
    const bytes = await external("GET", assetPath(next, updated.sha256));
    expect(bytes.statusCode, bytes.body).toBe(200);
    expect(sha256(bytes.rawPayload)).toBe(updated.sha256);
    expect(
      (
        await external("GET", `/sync/manifest?bundleId=${before.bundleId}`)
      ).json(),
    ).toEqual(before);
  });
  it("rejects stale binding revisions and does not accept a workspace selector", async () => {
    expect(
      (
        await external("POST", "/sync-grants", registration, {
          expectedBindingRevision: 1,
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await external("POST", "/sync-grants", registration, {
          expectedBindingRevision: 2,
          workspaceId: "other",
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await external("GET", "/sync/manifest?workspaceId=other")).statusCode,
    ).toBe(400);
  });
  it("rotates and expires the separate grant while preserving its manifest", async () => {
    const before = await manifest();
    const issued = await issue();
    expect(issued.expiresAtMs).toBeLessThanOrEqual(Date.now() + 15 * 60 * 1000);
    expect((await external("GET", "/sync/manifest")).statusCode).toBe(401);
    token = issued.token;
    expect(await manifest()).toEqual(before);
    await pool.query(
      "UPDATE v2_authoring.output_sync_grants SET expires_at_ms=0 WHERE workspace_id=$1",
      [fixture.workspaceId],
    );
    expect(
      (
        await external("GET", "/sync/manifest", token, undefined, {
          "if-none-match": `"${before.bundleId}"`,
        })
      ).statusCode,
    ).toBe(401);
  });
  it("checks parent revocation even for conditional reads and retained file downloads", async () => {
    const bundle = await manifest();
    await revoke();
    expect(
      (
        await external("GET", "/sync/manifest", token, undefined, {
          "if-none-match": `"${bundle.bundleId}"`,
        })
      ).statusCode,
    ).toBe(401);
    expect((await external("GET", assetPath(bundle))).statusCode).toBe(401);
  });
  it("rechecks membership on both new and retained manifests", async () => {
    const bundle = await manifest();
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'asset.use') WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect((await external("GET", "/sync/manifest")).statusCode).toBe(403);
    expect(
      (await external("GET", `/sync/manifest?bundleId=${bundle.bundleId}`))
        .statusCode,
    ).toBe(403);
    expect((await external("GET", assetPath(bundle))).statusCode).toBe(403);
  });
  it("refuses a private image override while preserving the authorized old bundle", async () => {
    const bundle = await manifest();
    const uploaded = await app.inject({
      method: "POST",
      url: `${fixture.base}/assets/images?scope=private&name=private&fileName=private.png`,
      headers: {
        authorization: "Bearer fixture-editor",
        "content-type": "image/png",
        "idempotency-key": randomUUID(),
      },
      payload: await imageFixture(),
    });
    expect(uploaded.statusCode, uploaded.body).toBe(201);
    const privateImage = uploaded.json<typeof image>();
    const block = project.sequences[0]?.blocks[0];
    if (!block || !isCuesheetHtml(block.usage)) throw Error("fixture_html");
    block.usage.htmlInputs.photo = {
      kind: "image-asset",
      asset: privateImage.descriptor,
      sha256: privateImage.sha256,
      byteLength: privateImage.byteLength,
      width: privateImage.width,
      height: privateImage.height,
    };
    project.revision++;
    await saveProject();
    const retained = `/sync/manifest?bundleId=${bundle.bundleId}`;
    expect(
      (
        await external("GET", retained, token, undefined, {
          "if-none-match": `"${bundle.bundleId}"`,
        })
      ).statusCode,
    ).toBe(304);
    expect((await external("GET", assetPath(bundle))).statusCode).toBe(200);
    expect((await external("GET", "/sync/manifest")).statusCode).toBe(422);
  });
  it.each(["retired-session", "expired-client"])(
    "rejects %s even while the sync grant is unexpired",
    async (reason) => {
      const bundle = await manifest();
      if (reason === "retired-session") {
        await pool.query(
          "UPDATE v2_authoring.playout_sessions SET retired=true WHERE workspace_id=$1",
          [fixture.workspaceId],
        );
      } else {
        await pool.query(
          "UPDATE v2_authoring.output_clients SET document=jsonb_set(document,'{expiresAtMs}','1') WHERE workspace_id=$1",
          [fixture.workspaceId],
        );
      }
      expect(
        (await external("GET", `/sync/manifest?bundleId=${bundle.bundleId}`))
          .statusCode,
      ).toBe(401);
      expect((await external("GET", assetPath(bundle))).statusCode).toBe(401);
    },
  );
  it("fences the grant when its connection is cleared", async () => {
    const bundle = await manifest();
    const result = await external("PUT", "/binding", registration, {
      expectedRevision: 2,
      binding: null,
    });
    expect(result.statusCode, result.body).toBe(200);
    expect(
      (await external("GET", `/sync/manifest?bundleId=${bundle.bundleId}`))
        .statusCode,
    ).toBe(401);
    expect(
      (
        await external("POST", "/sync-grants", registration, {
          expectedBindingRevision: 3,
        })
      ).statusCode,
    ).toBe(409);
  });
  it("does not mix manifests across clients or workspaces even with shared file hashes", async () => {
    const bundle = await manifest();
    const other = await seedWorkspace(pool);
    for (const target of [fixture, other]) {
      const otherKey = await secondBoundGrant(target);
      const own = await external("GET", "/sync/manifest", otherKey);
      expect(own.statusCode, own.body).toBe(200);
      if (target === fixture) expect(own.json().assets).toEqual(bundle.assets);
      expect(
        (
          await external(
            "GET",
            `/sync/manifest?bundleId=${bundle.bundleId}`,
            otherKey,
          )
        ).statusCode,
      ).toBe(404);
      expect(
        (await external("GET", assetPath(bundle), otherKey)).statusCode,
      ).toBe(404);
    }
    await pool
      .query(
        "UPDATE v2_authoring.output_sync_bundles SET document=jsonb_set(document,'{scope,workspaceId}',to_jsonb($3::text)) WHERE workspace_id=$1 AND bundle_id=$2",
        [fixture.workspaceId, bundle.bundleId, other.workspaceId],
      )
      .then(
        () => {
          throw Error("missing_scope_constraint");
        },
        (error) => expect(error.code).toBe("23514"),
      );
  });
  it("rejects incomplete assets, duplicate blocks and incompatible output in the manifest contract", async () => {
    const bundle = await manifest();
    const mutations: ((value: OutputSyncManifest) => void)[] = [
      (value) => {
        value.assets = [];
      },
      (value) => {
        value.dependencyStatus = "managed-assets";
      },
      (value) => {
        value.scope.profile = "uhd";
      },
      (value) => {
        value.scope.projectId = "different-project";
      },
      (value) => {
        const sequence = value.sequences[0];
        if (sequence?.layers[0]) sequence.layers.push(sequence.layers[0]);
      },
      (value) => {
        const layer = value.sequences[0]?.layers[0];
        if (layer) layer.block.parentBlockId = "missing-parent";
      },
    ];
    for (const mutate of mutations) {
      const copy = structuredClone(bundle);
      mutate(copy);
      expect(outputSyncManifestSchema.safeParse(copy).success).toBe(false);
    }
  });
  it("rejects an oversized project without retaining a partial bundle", async () => {
    const original = project.sequences[0]?.blocks[0]?.usage;
    if (!original) throw Error("fixture_usage");
    project.sequences = Array.from({ length: 2 }, () =>
      createPlayoutSequence(
        Array.from({ length: 251 }, () => ({
          ...structuredClone(original),
          id: randomUUID(),
        })),
        playoutLayoutSchema.parse({}),
        randomUUID,
        () => [
          { id: "first", label: "첫 단계" },
          { id: "second", label: "다음 단계" },
        ],
      ),
    );
    project.revision++;
    await saveProject();
    const response = await external("GET", "/sync/manifest");
    expect(response.statusCode, response.body).toBe(413);
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM v2_authoring.output_sync_bundles WHERE workspace_id=$1",
          [fixture.workspaceId],
        )
      ).rows[0].n,
    ).toBe(0);
  });
  it("rejects corrupt content and authority revoked during file I/O without holding locks", async () => {
    const bundle = await manifest();
    corrupt = true;
    expect((await external("GET", assetPath(bundle))).statusCode).toBe(503);
    corrupt = false;
    beforeRead = async () => {
      beforeRead = null;
      await revoke();
    };
    const response = await external("GET", assetPath(bundle));
    expect(response.statusCode, response.body).toBe(401);
  });
  it("rolls back incomplete captures and retains the previous complete bundle", async () => {
    const before = await manifest();
    const block = project.sequences[0]?.blocks[0];
    if (!block || !isCuesheetHtml(block.usage)) throw Error("fixture_html");
    block.usage.ref.revision = 999;
    project.revision++;
    await saveProject();
    const response = await external("GET", "/sync/manifest");
    expect(response.statusCode, response.body).toBe(422);
    expect(
      (
        await external("GET", `/sync/manifest?bundleId=${before.bundleId}`)
      ).json(),
    ).toEqual(before);
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM v2_authoring.output_sync_bundles WHERE workspace_id=$1",
          [fixture.workspaceId],
        )
      ).rows[0].n,
    ).toBe(1);
  });
  it("wakes the scoped watcher after project commit and reconciles unknown cursors", async () => {
    const first = await external("GET", "/sync/events?waitMs=0");
    expect(first.statusCode, first.body).toBe(200);
    checkWire("OutputSyncEvents", first.json());
    expect(first.json().changed).toBe(true);
    const cursor = first.json().cursor;
    const unchanged = await external(
      "GET",
      `/sync/events?after=${cursor}&waitMs=0`,
    );
    expect(unchanged.json().changed).toBe(false);
    project.revision++;
    await saveProject();
    const updated = await external(
      "GET",
      `/sync/events?after=${cursor}&waitMs=1000`,
    );
    expect(updated.statusCode, updated.body).toBe(200);
    expect(updated.json().changed).toBe(true);
    const expired = await external(
      "GET",
      `/sync/events?after=${randomUUID()}&waitMs=0`,
    );
    expect(expired.json().changed).toBe(true);
    expect(
      (await external("GET", "/sync/events?workspaceId=other")).statusCode,
    ).toBe(400);
    expect(
      (await external("GET", "/sync/events?waitMs=0", registration)).statusCode,
    ).toBe(401);
  });
  it("does not emit hints for a rolled back project write", async () => {
    const first = await external("GET", "/sync/events?waitMs=0");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "UPDATE v2_authoring.playout_preparations SET revision=revision+1,document=jsonb_set(document,'{revision}',to_jsonb(revision+1)) WHERE workspace_id=$1",
        [fixture.workspaceId],
      );
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    const response = await external(
      "GET",
      `/sync/events?after=${first.json().cursor}&waitMs=60`,
    );
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().changed).toBe(false);
  });
  it("does not retain authority locks while waiting and checks revocation before returning", async () => {
    const first = await external("GET", "/sync/events?waitMs=0");
    const waiting = external(
      "GET",
      `/sync/events?after=${first.json().cursor}&waitMs=1000`,
    ).then((r) => r);
    await new Promise((done) => setTimeout(done, 30));
    await revoke();
    expect((await waiting).statusCode).toBe(401);
  });
  it("runs real HTTP central-to-local synchronization, event updates, access fencing and restart reuse", async () => {
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const directory = await mkdtemp(join(tmpdir(), "webcg-output-http-"));
    const config = configSchema.parse({
      apiUrl: `${address}/api/v2`,
      registrationKeyFile: "unused",
      dataDir: directory,
      minFreeBytes: 0,
      pollIntervalMs: 60_000,
    });
    let cache = await LocalCache.open(config);
    let agent = new SyncAgent(
      cache,
      new CentralClient(config.apiUrl, registration),
      { ...config, retryBaseMs: 50 },
    );
    const key = await cache.localKey();
    const local = createLocalServer(agent, key, 0);
    try {
      const localUrl = await local.listen({ host: "127.0.0.1", port: 0 });
      agent.start();
      await expect
        .poll(() => agent.status().downloaded?.project.revision, {
          timeout: 5000,
        })
        .toBe(1);
      const old = cache.downloaded();
      if (!old) throw Error("fixture_download_missing");
      const url = `${localUrl}/v1/bundles/${old.bundleId}/assets/${image.sha256}`;
      const served = await fetch(url, {
        headers: { authorization: `Bearer ${key}` },
      });
      expect(served.status).toBe(200);
      expect(sha256(Buffer.from(await served.arrayBuffer()))).toBe(
        image.sha256,
      );
      expect((await fetch(`${localUrl}/v1/status`)).status).toBe(401);
      expect(
        (
          await local.inject({
            url: "/v1/status",
            headers: {
              host: "malicious.example",
              authorization: `Bearer ${key}`,
            },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await fetch(`${localUrl}/v1/status`, {
            headers: {
              authorization: `Bearer ${key}`,
              origin: "https://untrusted.example",
            },
          })
        ).status,
      ).toBe(403);
      expect(JSON.stringify(agent.status())).not.toContain(registration);
      const block = project.sequences[0]?.blocks[0];
      if (!block || !isCuesheetHtml(block.usage)) throw Error("fixture_html");
      block.usage.htmlInputs.headline = "알림으로 갱신";
      project.revision++;
      readCount = 0;
      await saveProject();
      // The periodic interval is 60s; convergence here must come from event hints.
      await expect
        .poll(() => agent.status().downloaded?.project.revision, {
          timeout: 5000,
        })
        .toBe(2);
      expect(readCount).toBe(0);
      expect(agent.status()).not.toHaveProperty("ready");
      await agent.stop();
      await local.close();
      await cache.close();
      const keyFile = join(directory, "registration.key");
      const configFile = join(directory, "config.json");
      await writeFile(keyFile, registration, { mode: 0o600 });
      await writeFile(
        configFile,
        JSON.stringify({
          ...config,
          registrationKeyFile: keyFile,
          port: Number(new URL(localUrl).port),
        }),
        { mode: 0o600 },
      );
      for (let restart = 0; restart < 2; restart++) {
        const child = spawn(
          process.execPath,
          ["--import", "tsx", "src/main.ts", "--config", configFile],
          {
            cwd: fileURLToPath(
              new URL("../../../apps/output-client", import.meta.url),
            ),
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        const exited = once(child, "exit");
        let errors = "";
        child.stderr.on("data", (value) => {
          errors += value;
        });
        child.stdout.resume();
        try {
          await expect
            .poll(
              async () => {
                try {
                  const response = await fetch(`${localUrl}/v1/status`, {
                    headers: { authorization: `Bearer ${key}` },
                  });
                  const status = await response.json();
                  return status.freshness === "recently-checked"
                    ? status.downloaded?.project.revision
                    : null;
                } catch {
                  return null;
                }
              },
              { timeout: 5000 },
            )
            .toBe(2);
          expect(readCount).toBe(0);
        } finally {
          if (child.exitCode === null) child.kill("SIGTERM");
          const [code] = await exited;
          expect(code, errors).toBe(0);
        }
      }
      cache = await LocalCache.open(config);
      agent = new SyncAgent(
        cache,
        new CentralClient(config.apiUrl, registration),
        config,
      );
      expect(agent.status().freshness).toBe("unknown");
      expect(() => agent.readScope()).toThrow("central_authority_unconfirmed");
      await agent.syncOnce();
      expect(readCount).toBe(0);
      expect(agent.status().downloaded?.project.revision).toBe(2);
      await revoke();
      await expect(agent.syncOnce()).rejects.toThrow("unauthenticated");
      expect(agent.status().freshness).toBe("unknown");
      expect(() => agent.readScope()).toThrow("central_authority_unconfirmed");
      expect(cache.downloaded()?.project.revision).toBe(2);
    } finally {
      await agent.stop();
      await local.close();
      await cache.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("captures static parent and native motion child alongside HTML", async () => {
    const data = nativeMotionStepFixture(fixture.workspaceId);
    const staticDraft = structuredClone(data.draft);
    staticDraft.id = randomUUID();
    staticDraft.graphicId = randomUUID();
    if (!staticDraft.editorSource) throw Error("fixture_source");
    delete staticDraft.editorSource.document.motion;
    const staticPublication = prepareGraphicPublication(staticDraft, 1, 1);
    for (const entry of [
      { draft: staticDraft, publication: staticPublication },
      data,
    ]) {
      expect(
        (await user("POST", "/drafts", { draft: entry.draft })).statusCode,
      ).toBe(201);
      await pool.query(
        "INSERT INTO v2_authoring.publications(workspace_id,graphic_id,revision,source_draft_id,source_draft_revision,actor_id,document) VALUES($1,$2,1,$3,1,'editor',$4::jsonb)",
        [
          fixture.workspaceId,
          entry.draft.graphicId,
          entry.draft.id,
          JSON.stringify(entry.publication),
        ],
      );
    }
    const parent = newUsage(
      project.source.cuesheetId,
      fixture.workspaceId,
      staticPublication,
      "parent",
      "배경",
    );
    const usage = newUsage(
      project.source.cuesheetId,
      fixture.workspaceId,
      data.publication,
      "motion",
      "모션",
    );
    usage.parentId = parent.id;
    project.sequences.push(
      createPlayoutSequence(
        [parent, usage],
        playoutLayoutSchema.parse({}),
        randomUUID,
      ),
    );
    project.revision++;
    await saveProject();
    const bundle = await manifest();
    expect(bundle.sequences[1]?.layers).toHaveLength(2);
    expect(bundle.sequences[1]?.layers[0]?.input).not.toHaveProperty("kind");
    expect(bundle.sequences[1]?.layers[1]?.block.parentBlockId).toBe(
      bundle.sequences[1]?.layers[0]?.block.id,
    );
    expect(bundle.sequences[1]?.layers[1]?.input).toMatchObject({
      kind: "native-motion",
      step: "intro",
    });
  });
});
