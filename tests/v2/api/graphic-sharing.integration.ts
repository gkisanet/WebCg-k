import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GraphicDraft } from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { recordExternalPermission } from "../../../apps/api/src/external-permissions";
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
    payload,
    headers: headers(actor, key),
  });
const settings = {
  expectedShareRevision: 0,
  active: true,
  allowFork: true,
  allowReshare: false,
};
const sharePath = (draft: GraphicDraft) =>
  `/publications/${draft.graphicId}/revisions/1/share`;
async function publish(
  asset?: AssetRecord,
  scope: "workspace" | "private" = "workspace",
) {
  const draft = emptyAuthoringDraft(fixture.workspaceId, "공유 후보");
  draft.scene.elements.push(authoringRect());
  if (asset?.kind === "image") draft.scene.assets.push(asset.descriptor);
  expect(
    (await request("POST", "/drafts", { draft, access: { scope } })).statusCode,
  ).toBe(201);
  const body: {
    expectedRevision: number;
    disclosure?: { candidateDigest: string };
  } = { expectedRevision: 1 };
  if (scope === "private") {
    const prepared = await request(
      "POST",
      `/drafts/${draft.id}/publish/prepare`,
      body,
    );
    expect(prepared.statusCode).toBe(200);
    body.disclosure = { candidateDigest: prepared.json().candidateDigest };
  }
  expect(
    (await request("POST", `/drafts/${draft.id}/publish`, body)).statusCode,
  ).toBe(201);
  return draft;
}
async function activate(draft: GraphicDraft, changes = settings) {
  const prepared = await request(
    "POST",
    `${sharePath(draft)}/prepare`,
    changes,
  );
  expect(prepared.statusCode).toBe(200);
  const body = { ...changes, candidateDigest: prepared.json().candidateDigest };
  const key = randomUUID();
  const result = await request("PUT", sharePath(draft), body, "editor", key);
  expect(result.statusCode).toBe(200);
  return { body, key, result: result.json() };
}
beforeAll(async () => {
  await migrate(pool);
  root = await mkdtemp(join(tmpdir(), "webcg-v2-sharing-"));
  app = createApi({
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: new LocalAssetFiles(root),
  });
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  // Fixture-only explicit grant; production/local memberships are not upgraded.
  await pool.query(
    `UPDATE v2_authoring.memberships SET capabilities = array_append(capabilities, 'graphic.share')
    WHERE workspace_id = $1 AND actor_id = 'editor'`,
    [fixture.workspaceId],
  );
});
afterAll(async () => {
  if (app) await app.close();
  await pool.end();
  if (root) await rm(root, { recursive: true, force: true });
});

it("requires a separate share grant and explicit confirmation without exposing a private source", async () => {
  const draft = await publish(undefined, "private");
  expect((await request("GET", sharePath(draft))).json()).toMatchObject({
    revision: 0,
    active: false,
  });
  expect(
    (await request("GET", sharePath(draft), undefined, "other-editor"))
      .statusCode,
  ).toBe(403);
  expect(
    (await request("PUT", sharePath(draft), settings)).json().error.code,
  ).toBe("share_confirmation_required");
  expect(
    (
      await request("PUT", sharePath(draft), {
        ...settings,
        allowFork: false,
        allowReshare: true,
      })
    ).statusCode,
  ).toBe(400);
  const shared = await activate(draft);
  expect(shared.result).toMatchObject({
    revision: 1,
    active: true,
    allowReshare: false,
  });
  expect(
    (await request("GET", `/drafts/${draft.id}`, undefined, "other-editor"))
      .statusCode,
  ).toBe(404);
  const actor = await pool.query(
    `SELECT capabilities FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id='other-editor'`,
    [fixture.workspaceId],
  );
  expect(actor.rows[0].capabilities).not.toContain("graphic.share");
});

it("orders simultaneous settings, preserves old receipts and never republishes a later withdrawal on retry", async () => {
  const draft = await publish();
  const first = await activate(draft);
  const withdrawn = await request("PUT", sharePath(draft), {
    ...settings,
    expectedShareRevision: 1,
    active: false,
  });
  expect(withdrawn.json()).toMatchObject({ revision: 2, active: false });
  expect(
    (
      await request("PUT", sharePath(draft), first.body, "editor", first.key)
    ).json(),
  ).toEqual(first.result);
  expect((await request("GET", sharePath(draft))).json()).toMatchObject({
    revision: 2,
    active: false,
  });
  expect(
    (
      await request("GET", `/operations/graphic.share.update/${first.key}`)
    ).json().result,
  ).toEqual(first.result);
  const prepared = await request("POST", `${sharePath(draft)}/prepare`, {
    ...settings,
    expectedShareRevision: 2,
  });
  const body = {
    ...settings,
    expectedShareRevision: 2,
    candidateDigest: prepared.json().candidateDigest,
  };
  const simultaneous = await Promise.all([
    request("PUT", sharePath(draft), body),
    request("PUT", sharePath(draft), body),
  ]);
  expect(simultaneous.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(
    (
      await request(
        "PUT",
        sharePath(draft),
        { ...body, active: false },
        "editor",
        first.key,
      )
    ).statusCode,
  ).toBe(409);
});

it("requires exact asset permission, invalidates stale review and lets withdrawal bypass unavailable assets", async () => {
  const upload = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?name=unused`,
    headers: { ...headers(), "content-type": "image/png" },
    payload: await imageFixture(),
  });
  expect(upload.statusCode).toBe(201);
  const asset = upload.json<AssetRecord>();
  const draft = await publish(asset);
  expect(
    (await request("POST", `${sharePath(draft)}/prepare`, settings)).statusCode,
  ).toBe(422);
  const permission = {
    workspaceId: fixture.workspaceId,
    assetId: asset.id,
    assetRevision: 1,
    expectedPermissionRevision: 0,
    sha256: asset.sha256,
    allowPreview: true,
    allowTransfer: true,
    allowReshare: false,
    basis: "fixture explicit rights",
    approvedBy: "fixture-operator",
  };
  await recordExternalPermission(pool, permission);
  const prepared = await request(
    "POST",
    `${sharePath(draft)}/prepare`,
    settings,
  );
  expect(prepared.statusCode).toBe(200);
  await recordExternalPermission(pool, {
    ...permission,
    expectedPermissionRevision: 1,
  });
  expect(
    (
      await request("PUT", sharePath(draft), {
        ...settings,
        candidateDigest: prepared.json().candidateDigest,
      })
    ).json().error.code,
  ).toBe("share_candidate_changed");
  await activate(draft);
  await recordExternalPermission(pool, {
    ...permission,
    expectedPermissionRevision: 2,
    allowPreview: false,
    allowTransfer: false,
  });
  const noFiles = createApi({ pool, authenticate: fixtureAuthentication });
  try {
    const revoke = await noFiles.inject({
      method: "PUT",
      url: fixture.base + sharePath(draft),
      headers: headers(),
      payload: { ...settings, expectedShareRevision: 1, active: false },
    });
    expect(revoke.json()).toMatchObject({ revision: 2, active: false });
  } finally {
    await noFiles.close();
  }
  expect(
    (
      await request("POST", `${sharePath(draft)}/prepare`, {
        ...settings,
        expectedShareRevision: 2,
      })
    ).statusCode,
  ).toBe(422);
});

it("atomically copies server content and origins, replays one identity, and protects private copy recovery", async () => {
  const draft = await publish();
  const path = `/publications/${draft.graphicId}/revisions/1/copies`;
  const key = randomUUID(),
    body = { title: "개인 사본", scope: "private", programId: null };
  expect(
    (await request("POST", path, { ...body, origin: { allowReshare: true } }))
      .statusCode,
  ).toBe(400);
  const pair = await Promise.all([
    request("POST", path, body, "editor", key),
    request("POST", path, body, "editor", key),
  ]);
  expect(pair.map((r) => r.statusCode)).toEqual([201, 201]);
  expect(pair[0]?.json()).toEqual(pair[1]?.json());
  const copied = pair[0]?.json().draft as GraphicDraft;
  expect(copied.id).not.toBe(draft.id);
  expect(copied.graphicId).not.toBe(draft.graphicId);
  expect(copied.scene.id).not.toBe(draft.scene.id);
  expect(copied.basePublication).toBeNull();
  const origin = await pool.query(
    `SELECT * FROM v2_authoring.graphic_origins WHERE workspace_id=$1 AND draft_id=$2`,
    [fixture.workspaceId, copied.id],
  );
  expect(origin.rows[0]).toMatchObject({
    source_graphic_id: draft.graphicId,
    allow_reshare: true,
  });
  expect(
    (await request("GET", `/drafts/${copied.id}`, undefined, "other-editor"))
      .statusCode,
  ).toBe(404);
  expect(
    (
      await request(
        "GET",
        `/operations/publication.copy/${key}`,
        undefined,
        "other-editor",
      )
    ).json().status,
  ).toBe("unknown");
  expect(
    (
      await request(
        "POST",
        path,
        { ...body, title: "다른 내용" },
        "editor",
        key,
      )
    ).statusCode,
  ).toBe(409);
  await pool.query(
    `UPDATE v2_authoring.memberships SET capabilities = ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'`,
    [fixture.workspaceId],
  );
  expect(
    (await request("GET", `/operations/publication.copy/${key}`)).statusCode,
  ).toBe(403);
});

it("preserves inherited reshare prohibition through another internal copy and publication, including edits", async () => {
  const original = await publish();
  const first = await request(
    "POST",
    `/publications/${original.graphicId}/revisions/1/copies`,
    { title: "제한 출처", scope: "workspace", programId: null },
  );
  const restricted = first.json().draft as GraphicDraft;
  // Model an ES-3 imported origin on a distinct fixture draft, never mutate an immutable origin.
  const imported = emptyAuthoringDraft(fixture.workspaceId, "가져온 제한 사본");
  imported.scene.elements.push(authoringRect());
  expect(
    (await request("POST", "/drafts", { draft: imported })).statusCode,
  ).toBe(201);
  await pool.query(
    `INSERT INTO v2_authoring.graphic_origins(workspace_id,draft_id,graphic_id,source_workspace_id,source_graphic_id,source_revision,allow_reshare,permission_snapshot,actor_id)
    VALUES ($1,$2,$3,$1,$4,1,false,'{"fixture":true}','editor')`,
    [fixture.workspaceId, imported.id, imported.graphicId, original.graphicId],
  );
  const changed = structuredClone(imported);
  changed.metadata.title = "편집해도 제한 유지";
  expect(
    (
      await request("PUT", `/drafts/${imported.id}`, {
        expectedRevision: 1,
        draft: changed,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request("POST", `/drafts/${imported.id}/publish`, {
        expectedRevision: 2,
      })
    ).statusCode,
  ).toBe(201);
  const second = await request(
    "POST",
    `/publications/${imported.graphicId}/revisions/1/copies`,
    { title: "다시 복사", scope: "workspace", programId: null },
  );
  expect(second.statusCode).toBe(201);
  const copied = second.json().draft as GraphicDraft;
  expect(
    (
      await request("POST", `/drafts/${copied.id}/publish`, {
        expectedRevision: 1,
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (await request("POST", `${sharePath(copied)}/prepare`, settings))
      .statusCode,
  ).toBe(422);
  expect((await request("GET", sharePath(copied))).json().active).toBe(false);
  expect((await request("GET", `/drafts/${restricted.id}`)).statusCode).toBe(
    200,
  );
});

it("rolls back invalid copy requests and refuses changes to immutable permission/origin records", async () => {
  const draft = await publish();
  const path = `/publications/${draft.graphicId}/revisions/1/copies`;
  const key = randomUUID();
  expect(
    (
      await request(
        "POST",
        path,
        { title: "실패 사본", scope: "workspace", programId: "missing" },
        "editor",
        key,
      )
    ).statusCode,
  ).toBe(400);
  expect(
    (await request("GET", `/operations/publication.copy/${key}`)).json().status,
  ).toBe("unknown");
  expect(
    (
      await pool.query(
        `SELECT count(*)::int AS n FROM v2_authoring.graphic_origins WHERE workspace_id=$1`,
        [fixture.workspaceId],
      )
    ).rows[0].n,
  ).toBe(0);
  const result = await request("POST", path, {
    title: "정상 사본",
    scope: "workspace",
    programId: null,
  });
  expect(result.statusCode).toBe(201);
  await expect(
    pool.query(
      `UPDATE v2_authoring.graphic_origins SET allow_reshare=false WHERE workspace_id=$1`,
      [fixture.workspaceId],
    ),
  ).rejects.toThrow();
  const other = await seedWorkspace(pool);
  expect(
    (
      await app.inject({
        method: "POST",
        url: other.base + path,
        payload: { title: "다른 공간", scope: "workspace", programId: null },
        headers: headers(),
      })
    ).statusCode,
  ).toBe(404);
});
