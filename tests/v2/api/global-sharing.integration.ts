import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  authoringCapabilities,
  canonicalJson,
  htmlDocumentSchema,
} from "@webcg/contracts";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { sha256 } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { remapGlobalScene } from "../../../apps/api/src/global-sharing";
import { ResourceLifecycle } from "../../../apps/api/src/resource-lifecycle";
import { createHtmlDocument } from "../../../apps/studio/src/features/html-editor/html-graphic-document";
import { authoringRect, emptyAuthoringDraft } from "../fixtures/authoring";
import { imageFixture } from "./asset-fixtures";
import { fixtureDatabaseUrl, fixtureHtmlValidator } from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const bytes = new Map<string, Buffer>();
const files = {
  put: async (b: Buffer) => {
    const h = sha256(b);
    bytes.set(h, b);
    return h;
  },
  read: async (h: string) => {
    const b = bytes.get(h);
    if (!b) throw Error("missing fixture file");
    return b;
  },
  remove: async (h: string) => {
    bytes.delete(h);
  },
};
const app = createApi({
  pool,
  assetFiles: files,
  htmlValidator: fixtureHtmlValidator,
  authenticate: async (token) => ({ id: token }),
});
beforeAll(() => migrate(pool));
afterAll(async () => {
  await app.close();
  await pool.end();
});
const initial = {
  expectedShareRevision: 0,
  active: true,
  allowFork: true,
  allowReshare: false,
};
const grid = {
  kind: "grid",
  title: "공용 그리드",
  description: "공개 설명",
  width: 1920,
  height: 1080,
  columns: 12,
  rows: 8,
  safePercent: 5,
};
async function setup() {
  const a = randomUUID(),
    b = randomUUID(),
    owner = randomUUID(),
    manager = randomUUID(),
    consumer = randomUUID(),
    viewer = randomUUID();
  await pool.query(
    "INSERT INTO v2_authoring.workspaces(id,owner_actor_id) VALUES($1,$2),($3,$4)",
    [a, owner, b, consumer],
  );
  for (const [workspace, actor, caps] of [
    [a, owner, authoringCapabilities],
    [a, manager, authoringCapabilities],
    [b, consumer, authoringCapabilities],
    [b, viewer, ["draft.read", "asset.use"]],
  ] as const)
    await pool.query(
      "INSERT INTO v2_authoring.memberships(workspace_id,actor_id,actor_label,capabilities) VALUES($1,$2,$3,$4)",
      [workspace, actor, actor === owner ? "원작자" : "구성원", caps],
    );
  const call = (
    method: "GET" | "POST" | "PUT",
    workspace: string,
    path: string,
    body?: object,
    actor = workspace === a ? owner : consumer,
    key = randomUUID(),
  ) =>
    app.inject({
      method,
      url: `/api/v2/workspaces/${workspace}${path}`,
      headers: { authorization: `Bearer ${actor}`, "idempotency-key": key },
      ...(body ? { payload: body } : {}),
    });
  const create = async (value = grid) => {
    const id = randomUUID();
    const r = await call("POST", a, `/catalog/${value.kind}`, {
      id,
      scope: "private",
      value,
    });
    expect(r.statusCode, r.body).toBe(201);
    return id;
  };
  const path = (kind: string, id: string, rev = 1) =>
    `/global-shares/manage/${kind}/${id}/revisions/${rev}`;
  const activate = async (kind: string, id: string, changes = initial) => {
    const p = await call("POST", a, `${path(kind, id)}/prepare`, changes);
    expect(p.statusCode, p.body).toBe(200);
    const body = { ...changes, candidateDigest: p.json().candidateDigest };
    const result = await call("PUT", a, path(kind, id), body);
    expect(result.statusCode, result.body).toBe(200);
    return result.json();
  };
  const upload = async () => {
    const r = await app.inject({
      method: "POST",
      url: `/api/v2/workspaces/${a}/assets/images?name=공유사진&scope=private`,
      headers: {
        authorization: `Bearer ${owner}`,
        "idempotency-key": randomUUID(),
        "content-type": "image/png",
      },
      payload: await imageFixture(),
    });
    expect(r.statusCode, r.body).toBe(201);
    return r.json();
  };
  return {
    a,
    b,
    owner,
    manager,
    consumer,
    viewer,
    call,
    create,
    path,
    activate,
    upload,
  };
}
it("shares a frozen grid across workspaces without opening the private original, and requires current target authority", async () => {
  const s = await setup(),
    id = await s.create(),
    share = await s.activate("grid", id);
  expect((await s.call("GET", s.b, `/catalog/grid/${id}`)).statusCode).toBe(
    404,
  );
  const detail = await s.call("GET", s.b, `/global-shares/${share.id}`);
  expect(detail.statusCode, detail.body).toBe(200);
  expect(detail.body).not.toContain(s.a);
  expect(detail.body).not.toContain(s.owner);
  expect(detail.json().payload).toMatchObject({
    title: grid.title,
    programId: null,
  });
  const input = {
    expectedShareRevision: 1,
    scope: "workspace",
    title: "가져온 그리드",
  };
  expect(
    (
      await s.call(
        "POST",
        s.b,
        `/global-shares/${share.id}/imports`,
        input,
        s.viewer,
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await s.call(
        "GET",
        s.a,
        `/global-shares/${share.id}`,
        undefined,
        s.consumer,
      )
    ).statusCode,
  ).toBe(403);
  const imported = await s.call(
    "POST",
    s.b,
    `/global-shares/${share.id}/imports`,
    input,
  );
  expect(imported.statusCode, imported.body).toBe(200);
  const record = (
    await s.call("GET", s.b, `/catalog/grid/${imported.json().id}`)
  ).json();
  expect(record.value.title).toBe(input.title);
  expect(record.access.scope).toBe("workspace");
  expect(
    (
      await s.call("PUT", s.a, `/catalog/grid/${id}`, {
        expectedRevision: 1,
        value: { ...grid, title: "수정 원본" },
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await s.call("GET", s.b, `/global-shares/${share.id}`)).json().title,
  ).toBe(grid.title);
});
it("keeps releases after owner revocation, account suspension and workspace closure; a successor can withdraw after restoring", async () => {
  const s = await setup(),
    id = await s.create(),
    share = await s.activate("grid", id);
  await pool.query(
    "UPDATE v2_authoring.memberships SET revoked_at=now(),capabilities='{}' WHERE workspace_id=$1 AND actor_id=$2",
    [s.a, s.owner],
  );
  await pool.query(
    "INSERT INTO v2_authoring.account_suspensions(actor_id,operation_key,request_hash,result) VALUES($1,'fixture-owner-suspended','fixture','{}')",
    [s.owner],
  );
  await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id=$2,lifecycle_state='purged' WHERE id=$1",
    [s.a, s.manager],
  );
  expect(
    (await s.call("GET", s.b, `/global-shares/${share.id}`)).statusCode,
  ).toBe(200);
  const imported = await s.call(
    "POST",
    s.b,
    `/global-shares/${share.id}/imports`,
    { expectedShareRevision: 1, scope: "private", title: "소유자 없는 자료" },
  );
  expect(imported.statusCode, imported.body).toBe(200);
  await pool.query(
    "UPDATE v2_authoring.workspaces SET lifecycle_state='active' WHERE id=$1",
    [s.a],
  );
  const withdrawn = await s.call(
    "PUT",
    s.a,
    s.path("grid", id),
    { ...initial, expectedShareRevision: 1, active: false },
    s.manager,
  );
  expect(withdrawn.statusCode, withdrawn.body).toBe(200);
  expect(
    (await s.call("GET", s.b, `/catalog/grid/${imported.json().id}`))
      .statusCode,
  ).toBe(200);
});
it("withdraws only new reads and imports, and recovers a committed copy after withdrawal with the same key", async () => {
  const s = await setup(),
    id = await s.create(),
    share = await s.activate("grid", id),
    key = randomUUID();
  const input = {
    expectedShareRevision: 1,
    scope: "private",
    title: "복구할 원본",
  };
  const imported = await s.call(
    "POST",
    s.b,
    `/global-shares/${share.id}/imports`,
    input,
    undefined,
    key,
  );
  expect(imported.statusCode, imported.body).toBe(200);
  expect(
    (
      await s.call("PUT", s.a, s.path("grid", id), {
        ...initial,
        expectedShareRevision: 1,
        active: false,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await s.call("GET", s.b, `/global-shares/${share.id}`)).statusCode,
  ).toBe(404);
  expect(
    (await s.call("POST", s.b, `/global-shares/${share.id}/imports`, input))
      .statusCode,
  ).toBe(404);
  expect(
    (
      await s.call(
        "POST",
        s.b,
        `/global-shares/${share.id}/imports`,
        input,
        undefined,
        key,
      )
    ).json(),
  ).toEqual(imported.json());
  expect(
    (
      await s.call(
        "GET",
        s.b,
        `/global-shares/operations/global.share.import/${key}`,
      )
    ).json(),
  ).toMatchObject({ status: "committed", result: imported.json() });
  expect(
    (
      await s.call(
        "POST",
        s.b,
        `/global-shares/${share.id}/imports`,
        { ...input, title: "다른 요청" },
        undefined,
        key,
      )
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await s.call(
        "GET",
        s.b,
        `/catalog/grid/${imported.json().id}`,
        undefined,
        s.viewer,
      )
    ).statusCode,
  ).toBe(404);
});
it("preserves re-sharing restrictions through Save As and team fixed copies", async () => {
  const s = await setup(),
    id = await s.create(),
    share = await s.activate("grid", id);
  const imported = (
    await s.call("POST", s.b, `/global-shares/${share.id}/imports`, {
      expectedShareRevision: 1,
      scope: "private",
      title: "제한된 사본",
    })
  ).json();
  const original = (
    await s.call("GET", s.b, `/catalog/grid/${imported.id}`)
  ).json();
  const saved = randomUUID();
  expect(
    (
      await s.call("POST", s.b, "/catalog/grid", {
        id: saved,
        scope: "private",
        value: original.value,
        source: { id: imported.id, revision: 1 },
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (await s.call("POST", s.b, `${s.path("grid", saved)}/prepare`, initial))
      .statusCode,
  ).toBe(422);
  const team = randomUUID();
  expect(
    (
      await s.call("POST", s.b, `/catalog/grid/${saved}/shares`, {
        id: team,
        expectedRevision: 1,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await s.call("POST", s.b, `${s.path("grid", team)}/prepare`, initial))
      .statusCode,
  ).toBe(422);
});
it("requires an owner-approved exact file release; normal authors cannot grant transfer rights", async () => {
  const s = await setup(),
    asset = await s.upload(),
    path = s.path("image", asset.id);
  const p = await s.call("POST", s.a, `${path}/prepare`, initial);
  expect(p.statusCode, p.body).toBe(200);
  expect(p.json().assets[0].allowed).toBe(false);
  const body = { ...initial, candidateDigest: p.json().candidateDigest };
  expect((await s.call("PUT", s.a, path, body)).statusCode).toBe(422);
  expect(
    (
      await s.call(
        "POST",
        s.a,
        `${path}/approve-assets`,
        { ...body, basis: "직접 제작한 사진의 전체 공유 허가" },
        s.manager,
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await s.call("POST", s.a, `${path}/approve-assets`, {
        ...body,
        basis: "직접 제작한 사진의 전체 공유 허가",
      })
    ).statusCode,
  ).toBe(200);
  expect((await s.call("PUT", s.a, path, body)).statusCode).toBe(409);
  const share = await s.activate("image", asset.id),
    detail = await s.call("GET", s.b, `/global-shares/${share.id}`);
  expect(detail.body).not.toContain(asset.id);
  expect(detail.body).not.toContain("original");
  const file = detail.json().files[0];
  const response = await s.call("GET", s.b, file.url);
  expect(response.statusCode, response.body).toBe(200);
  expect(sha256(response.rawPayload)).toBe(asset.sha256);
  expect(
    (
      await s.call(
        "GET",
        s.b,
        `/global-shares/${share.id}/files/${randomUUID()}/content`,
      )
    ).statusCode,
  ).toBe(404);
  const imported = (
    await s.call("POST", s.b, `/global-shares/${share.id}/imports`, {
      expectedShareRevision: 1,
      scope: "workspace",
      title: "복사한 사진",
    })
  ).json();
  const target = (
    await s.call("GET", s.b, `/assets/${imported.id}/revisions/1`)
  ).json();
  expect(target.workspaceId).toBe(s.b);
  expect(target.id).not.toBe(asset.id);
  expect(target.sha256).toBe(asset.sha256);
  expect(target.original.sha256).toBe(asset.sha256);
  await pool.query(
    "UPDATE v2_authoring.workspaces SET lifecycle_state='purged' WHERE id=$1",
    [s.a],
  );
  expect(
    (await s.call("GET", s.b, `/assets/${imported.id}/revisions/1/content`))
      .statusCode,
  ).toBe(200);
});
it("pins release bytes against GC and blocks fresh access after explicit permission revocation without damaging imported copies", async () => {
  const s = await setup(),
    asset = await s.upload(),
    path = s.path("image", asset.id);
  const p = (await s.call("POST", s.a, `${path}/prepare`, initial)).json();
  expect(
    (
      await s.call("POST", s.a, `${path}/approve-assets`, {
        ...initial,
        candidateDigest: p.candidateDigest,
        basis: "시험 허가",
      })
    ).statusCode,
  ).toBe(200);
  const share = await s.activate("image", asset.id);
  const imported = (
    await s.call("POST", s.b, `/global-shares/${share.id}/imports`, {
      expectedShareRevision: 1,
      scope: "workspace",
      title: "유지할 파일",
    })
  ).json();
  await pool.query(
    "INSERT INTO v2_authoring.asset_garbage_collection(sha256) VALUES($1) ON CONFLICT DO NOTHING",
    [asset.sha256],
  );
  expect(await new ResourceLifecycle(pool, files).cleanupFiles()).toEqual({
    failed: 0,
  });
  expect(bytes.has(asset.sha256)).toBe(true);
  await pool.query(
    "INSERT INTO v2_authoring.asset_external_permissions(workspace_id,asset_id,asset_revision,revision,sha256,allow_preview,allow_transfer,allow_reshare,basis,approved_by) VALUES($1,$2,1,2,$3,false,false,false,'허가 회수',$4)",
    [s.a, asset.id, asset.sha256, s.owner],
  );
  expect(
    (await s.call("GET", s.b, `/global-shares/${share.id}`)).statusCode,
  ).toBe(404);
  const list = await s.call("GET", s.b, "/global-shares?kind=image");
  expect(list.json().items.some((x: { id: string }) => x.id === share.id)).toBe(
    false,
  );
  expect(
    (await s.call("GET", s.b, `/assets/${imported.id}/revisions/1/content`))
      .statusCode,
  ).toBe(200);
});
it("imports a native published scene with new identities and no private program or source-draft references", async () => {
  const s = await setup(),
    draft = emptyAuthoringDraft(s.a, "방송 그래픽 공유");
  draft.scene.elements.push(authoringRect());
  expect(
    (
      await s.call("POST", s.a, "/drafts", {
        draft,
        access: { scope: "workspace" },
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (
      await s.call("POST", s.a, `/drafts/${draft.id}/publish`, {
        expectedRevision: 1,
      })
    ).statusCode,
  ).toBe(201);
  const share = await s.activate("graphic", draft.graphicId);
  const detail = await s.call("GET", s.b, `/global-shares/${share.id}`);
  expect(detail.statusCode, detail.body).toBe(200);
  expect(detail.body).not.toContain(draft.id);
  const imported = await s.call(
    "POST",
    s.b,
    `/global-shares/${share.id}/imports`,
    { expectedShareRevision: 1, scope: "workspace", title: "독립 방송 그래픽" },
  );
  expect(imported.statusCode, imported.body).toBe(200);
  const target = (
    await s.call("GET", s.b, `/drafts/${imported.json().id}`)
  ).json().draft;
  expect(target.metadata).toEqual({
    title: "독립 방송 그래픽",
    programIds: [],
    purposeRef: null,
  });
  expect(target.basePublication).toBe(null);
  expect(target.graphicId).not.toBe(draft.graphicId);
  expect(target.scene.id).not.toBe(draft.scene.id);
  expect(
    (
      await s.call("POST", s.b, `/drafts/${target.id}/publish`, {
        expectedRevision: 1,
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (
      await s.call(
        "POST",
        s.b,
        `${s.path("graphic", target.graphicId)}/prepare`,
        initial,
      )
    ).statusCode,
  ).toBe(422);
});
it("does not modify user strings or node IDs while remapping typed image/font/family references", () => {
  const old = "old",
    asset = {
      id: "new",
      revision: 1,
      descriptor: { id: "new", revision: 1, url: "/target" },
    } as never;
  const mapped = remapGlobalScene(
    {
      scene: {
        assets: [{ id: old, revision: 1, url: "/source" }],
        elements: [
          {
            id: old,
            text: old,
            font: { id: old, revision: 1 },
            source: { type: "family", family: { id: "family", revision: 3 } },
          },
        ],
        fields: [
          {
            id: old,
            type: "image",
            default: { type: "asset", asset: { id: old, revision: 1 } },
          },
        ],
        assetFamilies: [
          {
            id: "family",
            revision: 3,
            variants: [{ id: old, asset: { id: old, revision: 1 } }],
          },
        ],
      },
    },
    new Map([[canonicalJson([old, 1]), asset]]),
  );
  expect(mapped.scene.elements[0]?.text).toBe(old);
  expect(mapped.scene.elements[0]?.id).toBe(old);
  expect(mapped.scene.elements[0]?.font.id).toBe("new");
  expect(mapped.scene.assets[0]?.url).toBe("/target");
  expect(mapped.scene.assetFamilies[0]?.id).toBe(
    mapped.scene.elements[0]?.source.family.id,
  );
});

it("fixes import and re-sharing rules on the server, including the legacy native endpoint", async () => {
  const s = await setup(),
    id = await s.create(),
    path = s.path("grid", id);
  const plain = { expectedShareRevision: 0, active: true };
  const prepared = await s.call("POST", s.a, `${path}/prepare`, plain);
  expect(prepared.statusCode, prepared.body).toBe(200);
  for (const extra of [{ allowFork: false }, { allowReshare: true }]) {
    expect(
      (await s.call("POST", s.a, `${path}/prepare`, { ...plain, ...extra }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await s.call(
          "POST",
          s.a,
          `/publications/${randomUUID()}/revisions/1/share/prepare`,
          { ...plain, ...extra },
        )
      ).statusCode,
    ).toBe(400);
  }
  const shared = await s.call("PUT", s.a, path, {
    ...plain,
    candidateDigest: prepared.json().candidateDigest,
  });
  expect(shared.statusCode, shared.body).toBe(200);
  expect(shared.json()).toMatchObject({
    active: true,
    allowFork: true,
    allowReshare: false,
  });
  expect(
    (
      await s.call(
        "GET",
        s.b,
        "/global-shares?kind=grid&managed=1",
        undefined,
        s.viewer,
      )
    ).statusCode,
  ).toBe(403);
  const records = await s.call(
    "GET",
    s.a,
    "/global-shares?kind=grid&managed=1",
  );
  expect(records.statusCode, records.body).toBe(200);
  expect(records.json().items).toMatchObject([
    { management: { id, revision: 1 } },
  ]);
});

async function sharedHtml() {
  const s = await setup(),
    image = await s.upload();
  const fontResponse = await app.inject({
    method: "POST",
    url: `/api/v2/workspaces/${s.a}/assets/fonts/upload?name=Share-font&scope=private&license=OFL&rightsConfirmed=true`,
    headers: {
      authorization: `Bearer ${s.owner}`,
      "idempotency-key": randomUUID(),
      "content-type": "application/octet-stream",
    },
    payload: await readFile(
      new URL("../fixtures/assets/SUIT-Regular.woff2", import.meta.url),
    ),
  });
  expect(fontResponse.statusCode, fontResponse.body).toBe(201);
  const font = fontResponse.json(),
    document = createHtmlDocument();
  document.html = '<h1 data-field="headline"></h1><img data-field="photo">';
  document.fields = [
    { id: "headline", key: "headline", label: "제목", type: "text" },
    { id: "photo", key: "photo", label: "사진", type: "image" },
  ];
  document.values = {
    headline: `${image.id} 그대로 유지할 문구`,
    photo: {
      kind: "image-asset",
      asset: image.descriptor,
      sha256: image.sha256,
      byteLength: image.byteLength,
      width: image.width,
      height: image.height,
    },
  };
  document.fonts = [
    {
      family: `WebCGAsset-${font.sha256}-${font.descriptor.weight}-${font.descriptor.style}`,
      font: font.descriptor,
      sha256: font.sha256,
      byteLength: font.byteLength,
    },
  ];
  document.defaultFont = document.fonts[0]?.family;
  document.layout.sourceId = "private-layout";
  document.layout.sourceSignature = "private-source-signature";
  const id = randomUUID(),
    value = {
      kind: "html",
      title: "파일 포함 공용 HTML",
      description: "고정 HTML",
      width: 1920,
      height: 1080,
      html: document.html,
      document: htmlDocumentSchema.parse(document),
    };
  const create = await s.call("POST", s.a, "/catalog/html", {
    id,
    scope: "private",
    value,
  });
  expect(create.statusCode, create.body).toBe(201);
  const path = s.path("html", id),
    prepared = (
      await s.call("POST", s.a, `${path}/prepare`, {
        expectedShareRevision: 0,
        active: true,
      })
    ).json();
  const approved = await s.call("POST", s.a, `${path}/approve-assets`, {
    expectedShareRevision: 0,
    active: true,
    candidateDigest: prepared.candidateDigest,
    basis: "검사용 이미지 및 OFL 서체 제공 확인",
  });
  expect(approved.statusCode, approved.body).toBe(200);
  const share = await s.activate("html", id);
  return { ...s, id, image, font, share };
}
it("copies HTML image and font bindings into independent target assets and checks target font privileges", async () => {
  const s = await sharedHtml(),
    body = { expectedShareRevision: 1, scope: "workspace", title: "독립 HTML" };
  const detail = await s.call("GET", s.b, `/global-shares/${s.share.id}`);
  expect(detail.statusCode, detail.body).toBe(200);
  expect(detail.body).not.toContain("private-layout");
  expect(detail.body).not.toContain("private-source-signature");
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'font.register') WHERE workspace_id=$1 AND actor_id=$2",
    [s.b, s.consumer],
  );
  expect(
    (await s.call("POST", s.b, `/global-shares/${s.share.id}/imports`, body))
      .statusCode,
  ).toBe(403);
  expect(
    (
      await pool.query(
        "SELECT count(*)::int AS count FROM v2_authoring.assets WHERE workspace_id=$1",
        [s.b],
      )
    ).rows[0].count,
  ).toBe(0);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'font.register') WHERE workspace_id=$1 AND actor_id=$2",
    [s.b, s.consumer],
  );
  const copied = await s.call(
    "POST",
    s.b,
    `/global-shares/${s.share.id}/imports`,
    body,
  );
  expect(copied.statusCode, copied.body).toBe(200);
  const value = (
    await s.call("GET", s.b, `/catalog/html/${copied.json().id}`)
  ).json().value;
  expect(value.document.values.headline).toBe(
    `${s.image.id} 그대로 유지할 문구`,
  );
  expect(value.document.values.photo.asset.id).not.toBe(s.image.id);
  expect(value.document.values.photo.asset.url).toContain(s.b);
  expect(value.document.fonts[0].font.id).not.toBe(s.font.id);
  expect(value.document.fonts[0].font.url).toContain(s.b);
  expect(
    (
      await s.call(
        "GET",
        s.b,
        `/assets/${value.document.fonts[0].font.id}/revisions/1/content`,
      )
    ).statusCode,
  ).toBe(200);
});
it("rolls back all target files and documents if a later dependency fails verification", async () => {
  const s = await sharedHtml();
  const assets = (
    await pool.query<{ document: { sha256: string } }>(
      "SELECT document FROM v2_authoring.global_resource_files WHERE share_id=$1 ORDER BY source_asset_id",
      [s.share.id],
    )
  ).rows;
  const digest = assets[1]?.document.sha256 as string,
    original = bytes.get(digest) as Buffer;
  bytes.delete(digest);
  try {
    const result = await s.call(
      "POST",
      s.b,
      `/global-shares/${s.share.id}/imports`,
      { expectedShareRevision: 1, scope: "private", title: "실패할 사본" },
    );
    expect(result.statusCode).toBe(503);
    for (const table of [
      "assets",
      "catalog_resources",
      "operations",
      "global_resource_origins",
    ])
      expect(
        (
          await pool.query(
            `SELECT count(*)::int AS count FROM v2_authoring.${table} WHERE workspace_id=$1`,
            [s.b],
          )
        ).rows[0].count,
      ).toBe(0);
  } finally {
    bytes.set(digest, original);
  }
});
it("keeps a frozen release after deleting its source and serializes withdrawal against concurrent imports", async () => {
  const s = await setup(),
    id = await s.create(),
    share = await s.activate("grid", id);
  for (const action of ["trash", "purge"]) {
    const state = (
      await s.call("GET", s.a, `/resources/grid/${id}/lifecycle`)
    ).json();
    const deleted = await s.call(
      "POST",
      s.a,
      `/resources/grid/${id}/${action}`,
      {
        expectedRevision: state.revision,
        lifecycleRevision: state.lifecycleRevision,
      },
    );
    expect(deleted.statusCode, deleted.body).toBe(200);
  }
  expect((await s.call("GET", s.a, `/catalog/grid/${id}`)).statusCode).toBe(
    404,
  );
  expect(
    (await s.call("GET", s.b, `/global-shares/${share.id}`)).statusCode,
  ).toBe(200);
  const [imported, withdrawn] = await Promise.all([
    s.call("POST", s.b, `/global-shares/${share.id}/imports`, {
      expectedShareRevision: 1,
      scope: "workspace",
      title: "경합 사본",
    }),
    s.call("PUT", s.a, s.path("grid", id), {
      expectedShareRevision: 1,
      active: false,
    }),
  ]);
  expect(withdrawn.statusCode, withdrawn.body).toBe(200);
  expect([200, 404]).toContain(imported.statusCode);
  if (imported.statusCode === 200)
    expect(
      (await s.call("GET", s.b, `/catalog/grid/${imported.json().id}`))
        .statusCode,
    ).toBe(200);
  expect(
    (await s.call("GET", s.b, `/global-shares/${share.id}`)).statusCode,
  ).toBe(404);
});
