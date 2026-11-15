import { randomUUID } from "node:crypto";
import {
  type ManagedResourceKind,
  managedResourceKindSchema,
  type ResourceLifecycleStatus,
  resourceLifecycleStatusSchema,
} from "@webcg/contracts";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { type AssetFiles, sha256 } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { ResourceLifecycle } from "../../../apps/api/src/resource-lifecycle";
import { newUsage } from "../../../apps/studio/src/services/usage";
import { emptyAuthoringDraft } from "../fixtures/authoring";
import {
  checkLifecycleWire,
  writeLifecycleWireCoverage,
} from "../fixtures/lifecycle-wire-contract";
import { approvedFonts, imageFixture } from "./asset-fixtures";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const bytes = new Map<string, Buffer>();
const files: AssetFiles = {
  async remove(digest) {
    bytes.delete(digest);
  },
  async put(data) {
    const digest = sha256(data);
    bytes.set(digest, Buffer.from(data));
    return digest;
  },
  async read(digest, length) {
    const data = bytes.get(digest);
    if (!data || data.length !== length) throw new Error("fixture_missing");
    return Buffer.from(data);
  },
};
const app = createApi({
  pool,
  authenticate: fixtureAuthentication,
  assetFiles: files,
  registeredFonts: approvedFonts,
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
async function request(
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
  key = randomUUID(),
  actor = "editor",
) {
  const response = await app.inject({
    method,
    url: fixture.base + path,
    headers: {
      authorization: `Bearer fixture-${actor}`,
      "idempotency-key": key,
    },
    ...(payload ? { payload } : {}),
  });
  checkLifecycleWire(method, fixture.base + path, response);
  return response;
}
const lifecycle = (kind: ManagedResourceKind, id: string) =>
  `/resources/${kind}/${encodeURIComponent(id)}`;
const grid = {
  kind: "grid",
  title: "폐기 가능한 가이드",
  description: "",
  width: 1920,
  height: 1080,
  columns: 12,
  rows: 8,
  safePercent: 5,
};
async function create(kind: ManagedResourceKind) {
  let id = randomUUID();
  let result: Awaited<ReturnType<typeof request>>;
  if (kind === "graphic")
    result = await request("POST", "/drafts", {
      draft: emptyAuthoringDraft(fixture.workspaceId, "삭제 검증 그래픽"),
    });
  else if (kind === "grid" || kind === "html")
    result = await request("POST", `/catalog/${kind}`, {
      id,
      scope: "private",
      value:
        kind === "grid"
          ? grid
          : {
              kind: "html",
              title: "삭제 검증 HTML",
              description: "",
              width: 1920,
              height: 1080,
              html: "<p>검증</p>",
            },
    });
  else if (kind === "font")
    result = await request("POST", "/assets/fonts", {
      registeredKey: "suit-regular-v1",
    });
  else if (kind === "image")
    result = await app.inject({
      method: "POST",
      url: `${fixture.base}/assets/images?name=ArchiveFixture`,
      headers: {
        authorization: "Bearer fixture-editor",
        "idempotency-key": randomUUID(),
        "content-type": "image/png",
      },
      payload: await imageFixture(),
    });
  else if (kind === "program")
    result = await request("POST", "/programs", {
      id,
      title: "삭제 검증 프로그램",
    });
  else if (kind === "cuesheet")
    result = await request("POST", "/cuesheets", {
      id,
      title: "삭제 검증 큐시트",
      airDate: null,
    });
  else if (kind === "project") {
    const cue = randomUUID();
    expect(
      (
        await request("POST", "/cuesheets", {
          id: cue,
          title: "프로젝트 원천",
          airDate: null,
        })
      ).statusCode,
    ).toBe(201);
    result = await request("POST", "/playout-projects", {
      id,
      title: "삭제 검증 프로젝트",
      outlet: "1TV",
      cuesheet: { id: cue, expectedRevision: 1 },
      layout: {},
    });
  } else {
    const draft = emptyAuthoringDraft(fixture.workspaceId, "묶음 원본");
    expect((await request("POST", "/drafts", { draft })).statusCode).toBe(201);
    const released = await request("POST", `/drafts/${draft.id}/publish`, {
      expectedRevision: 1,
    });
    expect(released.statusCode).toBe(201);
    result = await request("POST", "/bundles", {
      id,
      title: "삭제 검증 묶음",
      programId: null,
      designRef: null,
      slotKeys: {},
      items: [
        newUsage(
          randomUUID(),
          fixture.workspaceId,
          released.json().publication,
          randomUUID(),
          "검증 항목",
        ),
      ],
    });
  }
  expect(result.statusCode, result.body).toBe(201);
  if (kind === "graphic") id = result.json().draft.id;
  if (kind === "font" || kind === "image") id = result.json().id;
  return id;
}
async function inspect(kind: ManagedResourceKind, id: string) {
  const result = await request("GET", `${lifecycle(kind, id)}/lifecycle`);
  expect(result.statusCode, result.body).toBe(200);
  return resourceLifecycleStatusSchema.parse(result.json());
}
async function change(
  kind: ManagedResourceKind,
  id: string,
  action: "archive" | "trash" | "restore" | "purge",
  state?: ResourceLifecycleStatus,
  key = randomUUID(),
) {
  const status = state ?? (await inspect(kind, id));
  return request(
    "POST",
    `${lifecycle(kind, id)}/${action}`,
    {
      expectedRevision: status.revision,
      lifecycleRevision: status.lifecycleRevision,
    },
    key,
  );
}
const activePath = (kind: ManagedResourceKind) =>
  kind === "graphic"
    ? "/drafts?scope=all"
    : kind === "image" || kind === "font"
      ? `/assets?kind=${kind}&scope=all`
      : kind === "grid" || kind === "html"
        ? `/catalog/${kind}`
        : kind === "bundle"
          ? "/bundles"
          : kind === "project"
            ? "/playout-projects"
            : `/${kind === "cuesheet" ? "cuesheets" : "programs"}`;
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id='editor' WHERE id=$1",
    [fixture.workspaceId],
  );
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=capabilities||ARRAY['playout.edit','playout.rehearse'] WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
});
afterAll(async () => {
  writeLifecycleWireCoverage("resources");
  await app.close();
  await pool.end();
});

it.each(managedResourceKindSchema.options)(
  "archives, restores and permanently removes %s with replayable receipts",
  async (kind) => {
    const id = await create(kind),
      initial = await inspect(kind, id);
    expect(initial.title).toBeTruthy();
    const key = randomUUID(),
      archived = await change(kind, id, "archive", initial, key);
    expect(archived.statusCode, archived.body).toBe(200);
    const archivedState = resourceLifecycleStatusSchema.parse(archived.json());
    expect(archivedState.lifecycleRevision).toBe(1);
    expect(archivedState.purgeAfter).toBeNull();
    expect((await change(kind, id, "archive", initial, key)).json()).toEqual(
      archivedState,
    );
    expect(
      (
        await request("GET", `/resources/${kind}/operations/archive/${key}`)
      ).json().result,
    ).toEqual(archivedState);
    expect(
      (await request("GET", activePath(kind)))
        .json()
        .items.map((row: { id: string }) => row.id),
    ).not.toContain(id);
    expect(
      (await request("GET", `/resources/${kind}/trash`))
        .json()
        .items.map((row: { id: string }) => row.id),
    ).toContain(id);
    const restoreKey = randomUUID();
    const restored = await change(
      kind,
      id,
      "restore",
      archivedState,
      restoreKey,
    );
    expect(restored.statusCode, restored.body).toBe(200);
    expect(
      (
        await request(
          "GET",
          `/resources/${kind}/operations/restore/${restoreKey}`,
        )
      ).json().result,
    ).toEqual(restored.json());
    expect(
      (await request("GET", activePath(kind)))
        .json()
        .items.map((row: { id: string }) => row.id),
    ).toContain(id);
    const trashKey = randomUUID();
    const again = await change(kind, id, "trash", restored.json(), trashKey);
    expect(again.statusCode).toBe(200);
    expect(
      (
        await request("GET", `/resources/${kind}/operations/trash/${trashKey}`)
      ).json().result,
    ).toEqual(again.json());
    const purgeKey = randomUUID(),
      removed = await change(kind, id, "purge", again.json(), purgeKey);
    expect(removed.statusCode, removed.body).toBe(200);
    expect(removed.json().purgedAt).toBeTruthy();
    expect(
      (
        await request("GET", `/resources/${kind}/operations/purge/${purgeKey}`)
      ).json().result,
    ).toEqual(removed.json());
    expect(
      (await change(kind, id, "purge", again.json(), purgeKey)).json(),
    ).toEqual(removed.json());
    expect(
      (await request("GET", `/resources/${kind}/trash`)).json().items,
    ).toEqual([]);
    expect(
      (await request("GET", `${lifecycle(kind, id)}/lifecycle`)).statusCode,
    ).toBe(404);
    expect((await change(kind, id, "restore", removed.json())).statusCode).toBe(
      404,
    );
  },
);

it("enforces authentication, private ownership, workspace isolation and CAS", async () => {
  const id = await create("grid"),
    state = await inspect("grid", id);
  expect(
    (
      await app.inject({
        url: `${fixture.base}${lifecycle("grid", id)}/lifecycle`,
      })
    ).statusCode,
  ).toBe(401);
  expect(
    (
      await request(
        "POST",
        `${lifecycle("grid", id)}/archive`,
        { expectedRevision: 1, lifecycleRevision: 0 },
        randomUUID(),
        "viewer",
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        "GET",
        `${lifecycle("grid", id)}/lifecycle`,
        undefined,
        randomUUID(),
        "other-editor",
      )
    ).statusCode,
  ).toBe(404);
  const other = await seedWorkspace(pool);
  expect(
    (
      await app.inject({
        url: `${other.base}${lifecycle("grid", id)}/lifecycle`,
        headers: { authorization: "Bearer fixture-editor" },
      })
    ).statusCode,
  ).toBe(404);
  const concurrent = await Promise.all([
    change("grid", id, "archive", state),
    change("grid", id, "archive", state),
  ]);
  expect(concurrent.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(
    (
      await request(
        "GET",
        "/resources/grid/trash",
        undefined,
        randomUUID(),
        "other-editor",
      )
    ).json().items,
  ).toEqual([]);
  expect(
    (
      await request("PUT", `/catalog/grid/${id}`, {
        expectedRevision: 1,
        value: grid,
      })
    ).statusCode,
  ).toBe(404);
  const archived = await inspect("grid", id);
  expect((await change("grid", id, "trash", archived)).statusCode).toBe(200);
  expect((await change("grid", id, "purge")).statusCode).toBe(200);
  expect(
    (
      await request("POST", "/catalog/grid", {
        id,
        scope: "private",
        value: grid,
      })
    ).statusCode,
  ).toBe(404);
});

it("automatically purges expired archives, audits the job, and skips restored or recent resources", async () => {
  const expired = await create("grid"),
    restored = await create("grid"),
    recent = await create("grid");
  for (const id of [expired, restored, recent])
    expect((await change("grid", id, "trash")).statusCode).toBe(200);
  await pool.query(
    "UPDATE v2_authoring.resource_lifecycle SET deletion_requested_at=now()-interval '31 days' WHERE workspace_id=$1 AND resource_id=ANY($2)",
    [fixture.workspaceId, [expired, restored]],
  );
  expect((await change("grid", restored, "restore")).statusCode).toBe(200);
  expect(
    (await new ResourceLifecycle(pool).sweep()).purged,
  ).toBeGreaterThanOrEqual(1);
  expect(
    (await request("GET", "/resources/grid/trash"))
      .json()
      .items.map((r: { id: string }) => r.id),
  ).toEqual([recent]);
  expect((await inspect("grid", restored)).archivedAt).toBeNull();
  expect(
    (
      await pool.query(
        "SELECT action FROM v2_authoring.audit WHERE workspace_id=$1 AND target_id=$2 AND actor_id='system.archive'",
        [fixture.workspaceId, expired],
      )
    ).rows,
  ).toEqual([{ action: "resource.grid.auto-purge" }]);
  expect((await new ResourceLifecycle(pool).sweep()).purged).toBe(0);
});

it("keeps fixed publications available after source deletion and protects linked programs/projects", async () => {
  const id = await create("graphic");
  const published = await request("POST", `/drafts/${id}/publish`, {
    expectedRevision: 1,
  });
  expect(published.statusCode, published.body).toBe(201);
  const graphicId = published.json().publication.definition.id;
  expect((await change("graphic", id, "trash")).statusCode).toBe(200);
  expect((await change("graphic", id, "purge")).statusCode).toBe(200);
  const fixed = await request("GET", `/publications/${graphicId}/revisions/1`);
  expect(fixed.statusCode, fixed.body).toBe(200);
  expect(fixed.json()).toEqual(published.json().publication);
  expect((await request("GET", "/publications")).json().items).toEqual([]);
  const project = await create("project"),
    record = (await request("GET", `/playout-projects/${project}`)).json()
      .project;
  const cue = record.source.cuesheetId;
  expect((await change("cuesheet", cue, "archive")).json().error.code).toBe(
    "resource_in_use",
  );
  expect((await change("project", project, "archive")).statusCode).toBe(200);
  expect(
    (
      await request("POST", `/playout-projects/${project}/sessions`, {
        expectedRevision: 1,
        profile: "hd",
      })
    ).statusCode,
  ).toBe(404);
  expect((await change("cuesheet", cue, "archive")).statusCode).toBe(200);
  const program = "weekend";
  await request("POST", "/cuesheets", {
    id: randomUUID(),
    title: "프로그램 연결",
    programId: program,
    airDate: null,
  });
  expect((await change("program", program, "archive")).json().error.code).toBe(
    "resource_in_use",
  );
});

it("blocks archive while a real rehearsal lease is held and blocks rejoining an archived project", async () => {
  const id = await create("project"),
    base = `/playout-projects/${id}/sessions`;
  const created = await request("POST", base, {
    expectedRevision: 1,
    profile: "hd",
  });
  expect(created.statusCode, created.body).toBe(201);
  const session = created.json().session.identity.sessionId;
  const joined = await request("POST", `${base}/${session}/lease`, {
    kind: "join",
    controllerId: "archive-test-controller",
  });
  expect(joined.statusCode, joined.body).toBe(200);
  expect((await change("project", id, "archive")).json().error.code).toBe(
    "resource_in_use",
  );
  const released = await request("POST", `${base}/${session}/lease`, {
    kind: "release",
    controllerId: "archive-test-controller",
    expectedEpoch: joined.json().session.lease.epoch,
  });
  expect(released.statusCode, released.body).toBe(200);
  expect((await change("project", id, "archive")).statusCode).toBe(200);
  expect(
    (
      await request("POST", `${base}/${session}/lease`, {
        kind: "join",
        controllerId: "archive-test-controller",
      })
    ).statusCode,
  ).toBe(404);
});

it("deletes unreferenced files, preserves shared bytes, and retries failed file removal", async () => {
  const pixel = Buffer.from(
    randomUUID().replaceAll("-", "").slice(0, 8),
    "hex",
  );
  const data = await sharp(pixel, { raw: { width: 1, height: 1, channels: 4 } })
    .png()
    .toBuffer();
  const upload = () =>
    app.inject({
      method: "POST",
      url: `${fixture.base}/assets/images?name=GarbageCollectionFixture`,
      headers: {
        authorization: "Bearer fixture-editor",
        "idempotency-key": randomUUID(),
        "content-type": "image/png",
      },
      payload: data,
    });
  const first = await upload(),
    second = await upload();
  expect(first.statusCode, first.body).toBe(201);
  expect(second.statusCode).toBe(201);
  const digest = first.json().sha256;
  expect(bytes.has(digest)).toBe(true);
  const secondOriginal = second.json().original.sha256;
  expect((await change("image", first.json().id, "trash")).statusCode).toBe(
    200,
  );
  expect((await change("image", first.json().id, "purge")).statusCode).toBe(
    200,
  );
  expect(bytes.has(digest)).toBe(true);
  expect(
    (await request("GET", `/assets/${second.json().id}/revisions/1/content`))
      .statusCode,
  ).toBe(200);
  expect((await change("image", second.json().id, "trash")).statusCode).toBe(
    200,
  );
  const remove = files.remove;
  files.remove = async () => {
    throw new Error("fixture disk unavailable");
  };
  try {
    expect((await change("image", second.json().id, "purge")).statusCode).toBe(
      200,
    );
    expect(bytes.has(digest)).toBe(true);
    expect(
      (
        await pool.query(
          "SELECT 1 FROM v2_authoring.asset_garbage_collection WHERE sha256=$1",
          [digest],
        )
      ).rowCount,
    ).toBe(1);
  } finally {
    files.remove = remove;
  }
  await new ResourceLifecycle(pool, files).cleanupFiles();
  expect(bytes.has(digest)).toBe(false);
  expect(bytes.has(secondOriginal)).toBe(false);
});

it("allows registering the same font after permanent removal with a new identity", async () => {
  const id = await create("font");
  expect((await change("font", id, "archive")).statusCode).toBe(200);
  expect(
    (
      await request("POST", "/assets/fonts", {
        registeredKey: "suit-regular-v1",
      })
    ).statusCode,
  ).toBe(409);
  expect((await change("font", id, "trash")).statusCode).toBe(200);
  expect((await change("font", id, "purge")).statusCode).toBe(200);
  const replacement = await request("POST", "/assets/fonts", {
    registeredKey: "suit-regular-v1",
  });
  expect(replacement.statusCode, replacement.body).toBe(201);
  expect(replacement.json().id).not.toBe(id);
  expect(
    (await request("GET", `${lifecycle("font", id)}/lifecycle`)).statusCode,
  ).toBe(404);
});

it("continues expiry batches past protected resources instead of starving later archives", async () => {
  const program = await create("program"),
    cue = randomUUID();
  expect(
    (
      await request("POST", "/cuesheets", {
        id: cue,
        title: "보호 자료",
        programId: program,
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  expect((await change("cuesheet", cue, "archive")).statusCode).toBe(200);
  expect((await change("program", program, "trash")).statusCode).toBe(200);
  expect((await change("cuesheet", cue, "restore")).statusCode).toBe(200);
  const grid = await create("grid");
  expect((await change("grid", grid, "trash")).statusCode).toBe(200);
  await pool.query(
    "UPDATE v2_authoring.resource_lifecycle SET deletion_requested_at=now()-interval '32 days' WHERE workspace_id=$1 AND resource_id=$2",
    [fixture.workspaceId, program],
  );
  await pool.query(
    "UPDATE v2_authoring.resource_lifecycle SET deletion_requested_at=now()-interval '31 days' WHERE workspace_id=$1 AND resource_id=$2",
    [fixture.workspaceId, grid],
  );
  const maintenance = new ResourceLifecycle(pool);
  expect((await maintenance.sweep(1, fixture.workspaceId)).purged).toBe(0);
  expect((await maintenance.sweep(1, fixture.workspaceId)).purged).toBe(1);
  expect((await inspect("program", program)).purgedAt).toBeNull();
  expect(
    (await request("GET", `${lifecycle("grid", grid)}/lifecycle`)).statusCode,
  ).toBe(404);
});

it("keeps image bytes referenced only by HTML URLs and respects explicit original sharing", async () => {
  const uploaded = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?name=PrivateImage&scope=private`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
      "content-type": "image/png",
    },
    payload: await imageFixture(),
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  let image = uploaded.json();
  const html = randomUUID();
  expect(
    (
      await request("POST", "/catalog/html", {
        id: html,
        scope: "private",
        value: {
          kind: "html",
          title: "이미지 사용 HTML",
          description: "",
          width: 1920,
          height: 1080,
          html: `<img src="${image.descriptor.url}"/>`,
        },
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (
      await request(
        "GET",
        `${lifecycle("image", image.id)}/lifecycle`,
        undefined,
        randomUUID(),
        "other-editor",
      )
    ).statusCode,
  ).toBe(404);
  expect((await change("image", image.id, "trash")).statusCode).toBe(200);
  expect((await change("image", image.id, "purge")).statusCode).toBe(200);
  expect(
    (await request("GET", `/assets/${image.id}/revisions/1/content`))
      .statusCode,
  ).toBe(200);
  const nextImage = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?name=SharedImage&scope=private`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
      "content-type": "image/png",
    },
    payload: await imageFixture(),
  });
  expect(nextImage.statusCode).toBe(201);
  image = nextImage.json();
  const shared = await app.inject({
    method: "PATCH",
    url: `${fixture.base}/assets/${image.id}/revisions/1/metadata`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
    },
    payload: { expectedRevision: 1, changes: { scope: "workspace" } },
  });
  expect(shared.statusCode, shared.body).toBe(200);
  const state = await request(
    "GET",
    `${lifecycle("image", image.id)}/lifecycle`,
    undefined,
    randomUUID(),
    "other-editor",
  );
  expect(state.statusCode, state.body).toBe(200);
  const archived = await request(
    "POST",
    `${lifecycle("image", image.id)}/archive`,
    { expectedRevision: 1, lifecycleRevision: 0 },
    randomUUID(),
    "other-editor",
  );
  expect(archived.statusCode, archived.body).toBe(200);
  expect(
    (await change("image", image.id, "trash", archived.json())).statusCode,
  ).toBe(200);
  expect((await change("image", image.id, "purge")).statusCode).toBe(200);
  expect(
    (await request("GET", `/assets/${image.id}/revisions/1/content`))
      .statusCode,
  ).toBe(200);
});

it("does not expose inaccessible private IDs through archive pagination cursors", async () => {
  const own = await create("grid"),
    hidden = await create("grid");
  await change("grid", own, "archive");
  await change("grid", hidden, "archive");
  const privateOnly = await request(
    "GET",
    "/resources/grid/trash?limit=1",
    undefined,
    randomUUID(),
    "other-editor",
  );
  expect(privateOnly.statusCode).toBe(200);
  expect(privateOnly.json()).toEqual({ items: [], nextCursor: null });
  const first = await request("GET", "/resources/grid/trash?limit=1");
  const second = await request(
    "GET",
    `/resources/grid/trash?limit=1&after=${first.json().nextCursor}`,
  );
  expect([first.json().items[0].id, second.json().items[0].id].sort()).toEqual(
    [own, hidden].sort(),
  );
  expect(second.json().nextCursor).toBeNull();
  expect(
    (await request("GET", "/resources/grid/trash?limit=101")).statusCode,
  ).toBe(400);
});
it("recovers historical state after purge, keeps actor isolation and rechecks capabilities", async () => {
  const id = await create("grid"),
    state = await inspect("grid", id),
    key = randomUUID();
  const archived = await change("grid", id, "archive", state, key);
  expect((await change("grid", id, "trash", archived.json())).statusCode).toBe(
    200,
  );
  expect((await change("grid", id, "purge")).statusCode).toBe(200);
  const url = `/resources/grid/operations/archive/${key}`;
  expect((await request("GET", url)).json().result).toEqual(archived.json());
  expect(
    (await request("GET", url, undefined, randomUUID(), "other-editor")).json(),
  ).toEqual({ status: "unknown" });
  expect(
    (
      await request("GET", `/resources/grid/operations/archive/${randomUUID()}`)
    ).json(),
  ).toEqual({ status: "unknown" });
  expect((await change("grid", id, "archive", state, key)).json()).toEqual(
    archived.json(),
  );
  expect(
    (
      await change(
        "grid",
        id,
        "archive",
        { ...state, revision: state.revision + 1 },
        key,
      )
    ).statusCode,
  ).toBe(409);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'draft.edit') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect((await request("GET", url)).statusCode).toBe(403);
  expect((await change("grid", id, "archive", state, key)).statusCode).toBe(
    403,
  );
});
it("rejects a corrupted lifecycle receipt kind/target/state rather than returning a false recovered success", async () => {
  const id = await create("grid"),
    state = await inspect("grid", id),
    key = randomUUID();
  const archived = (await change("grid", id, "archive", state, key)).json();
  for (const patch of [
    { kind: "html" },
    { id: "wrong-target" },
    { purgeAfter: archived.archivedAt },
    { archivedAt: "bad-date" },
    { purgedAt: archived.archivedAt },
  ]) {
    await pool.query(
      "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
      [fixture.workspaceId, key, JSON.stringify({ ...archived, ...patch })],
    );
    const receipt = await request(
      "GET",
      `/resources/grid/operations/archive/${key}`,
    );
    expect(receipt.statusCode).toBe(503);
    expect(receipt.json()).toEqual({
      error: { code: "temporarily_unavailable" },
    });
    expect((await change("grid", id, "archive", state, key)).statusCode).toBe(
      503,
    );
  }
});
