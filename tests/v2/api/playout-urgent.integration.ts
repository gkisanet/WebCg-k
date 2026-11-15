import { randomUUID } from "node:crypto";
import {
  canonicalJson,
  createPlayoutLease,
  createPlayoutOutputSnapshot,
  findElement,
  type GraphicDraft,
  type GraphicPublication,
  type GraphicUsage,
  type HtmlGraphicPublication,
  htmlCuesheetUsageSchema,
  htmlDocumentSchema,
  inspectGraphicDraft,
  isCuesheetHtml,
  type PlayoutExecutionSession,
  type PlayoutOutputPreparation,
  type PlayoutProject,
  type PlayoutUrgentPlacement,
  type PlayoutUrgentPreviewRequest,
  type PlayoutUrgentPreviewResponse,
  playoutOutputSnapshotKey,
  playoutUrgentPreviewResponseSchema,
  takePlayoutOutputSnapshot,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { type AssetFiles, sha256 } from "../../../apps/api/src/asset-files";
import type { StoredAsset } from "../../../apps/api/src/assets";
import { createPool, migrate } from "../../../apps/api/src/db";
import type { CuesheetRecord } from "../../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../../apps/studio/src/services/usage";
import {
  checkProjectWorkflowWire,
  writeProjectWorkflowWireCoverage,
} from "../fixtures/project-workflow-wire-contract";
import {
  nativePlayoutInput,
  nativePlayoutUsage,
} from "../helpers/native-playout";
import { approvedFonts, imageFixture } from "./asset-fixtures";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const content = new Map<string, Buffer>();
let byteReads = 0;
const files: AssetFiles = {
  async put(bytes) {
    const hash = sha256(bytes);
    content.set(hash, Buffer.from(bytes));
    return hash;
  },
  async read(hash, length) {
    byteReads++;
    const bytes = content.get(hash);
    if (!bytes || bytes.length !== length)
      throw Error("missing isolated fixture bytes");
    return Buffer.from(bytes);
  },
};
const app = createApi({
  htmlValidator: fixtureHtmlValidator,
  pool,
  authenticate: fixtureAuthentication,
  assetFiles: files,
  registeredFonts: approvedFonts,
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let publication: GraphicPublication;
let project: PlayoutProject;
let extraPhoto: Extract<StoredAsset, { kind: "image" }>;
function must<T>(value: T | undefined): T {
  if (value === undefined) throw Error("fixture value missing");
  return value;
}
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
) => {
  const response = await app.inject({
    method,
    url: fixture.base + path,
    headers: headers(actor, key),
    payload,
  });
  checkProjectWorkflowWire(method, fixture.base + path, response);
  if (
    method === "POST" &&
    response.statusCode === 200 &&
    (path.endsWith("/urgent-add") || path.endsWith("/waiting-place"))
  ) {
    const receiptPath =
      fixture.base +
      "/operations/" +
      (path.endsWith("/urgent-add")
        ? "playout.urgent.add"
        : "playout.waiting.place") +
      "/" +
      key;
    const recovered = await app.inject({
      url: receiptPath,
      headers: headers(actor),
    });
    checkProjectWorkflowWire("GET", receiptPath, recovered);
    expect(recovered.json().result).toEqual(response.json());
  }
  return response;
};
const base = () => `/playout-projects/${project.id}`;
const sequence = () => must(project.sequences[0]);
const block = (sourceId = "child") =>
  must(sequence().blocks.find((entry) => entry.sourceItemId === sourceId));
const rootPlacement = (): PlayoutUrgentPlacement => ({
  afterBlockId: null,
  parentBlockId: null,
  trackId: null,
});
const blockedPlacement = (): PlayoutUrgentPlacement => ({
  afterBlockId: block().id,
  parentBlockId: block().parentBlockId,
  trackId: block().trackId,
});
const pubRequest = (
  placement = rootPlacement(),
  inputs?: PlayoutUrgentPreviewRequest["inputs"],
): PlayoutUrgentPreviewRequest => ({
  expectedRevision: project.revision,
  sequenceId: sequence().id,
  source: {
    kind: "publication",
    definitionRef: {
      id: publication.definition.id,
      revision: publication.definition.revision,
    },
  },
  placement,
  ...(inputs === undefined ? {} : { inputs }),
});
async function preview(body = pubRequest(), actor = "editor") {
  const response = await request(
    "POST",
    `${base()}/urgent-preview`,
    body,
    actor,
  );
  expect(response.statusCode, response.body).toBe(200);
  return playoutUrgentPreviewResponseSchema.parse(response.json());
}
async function add(body = pubRequest(), key = randomUUID()) {
  const reviewed = await preview(body);
  const response = await request(
    "POST",
    `${base()}/urgent-add`,
    { ...body, reviewToken: reviewed.reviewToken },
    "editor",
    key,
  );
  expect(response.statusCode, response.body).toBe(200);
  const result = response.json<{
    project: PlayoutProject;
    entryId: string;
    proposal: PlayoutUrgentPreviewResponse["proposal"];
  }>();
  project = result.project;
  return result;
}
async function loadProject() {
  const response = await request("GET", base());
  expect(response.statusCode, response.body).toBe(200);
  return response.json<{ project: PlayoutProject }>().project;
}
async function counts() {
  return (
    await pool.query(
      `SELECT
    (SELECT count(*)::int FROM v2_authoring.operations WHERE workspace_id=$1 AND action IN ('playout.urgent.add','playout.waiting.place')) AS receipts,
    (SELECT count(*)::int FROM v2_authoring.audit WHERE workspace_id=$1 AND action IN ('playout.urgent.add','playout.waiting.place')) AS audits,
    (SELECT count(*)::int FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1) AS commands,
    (SELECT count(*)::int FROM v2_authoring.playout_output_preparations WHERE workspace_id=$1) AS preparations`,
      [fixture.workspaceId],
    )
  ).rows[0];
}
async function cue() {
  const response = await request("GET", "/cuesheets/cue");
  expect(response.statusCode, response.body).toBe(200);
  return response.json<CuesheetRecord>();
}
async function saveCue(change: (record: CuesheetRecord) => void) {
  const current = await cue();
  change(current);
  const response = await request("PUT", "/cuesheets/cue", {
    expectedRevision: current.cuesheet.revision,
    title: current.cuesheet.title,
    airDate: current.cuesheet.airDate,
    items: current.items,
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json<CuesheetRecord>();
}
async function newCueItem(
  id = "urgent-source",
  parentId: string | null = null,
) {
  const saved = await saveCue((record) => {
    const item = newUsage(
      "cue",
      fixture.workspaceId,
      publication,
      id,
      "기자 긴급 항목",
    );
    item.parentId = parentId;
    item.data.values["title-field"] = "원천 긴급 문구";
    record.items.push(item);
  });
  const item = must(saved.items.find((entry) => entry.id === id));
  return {
    expectedRevision: project.revision,
    sequenceId: sequence().id,
    source: {
      kind: "cue" as const,
      sourceItemId: id,
      expectedCuesheetRevision: saved.cuesheet.revision,
      expectedItemRevision: item.revision,
    },
    placement: rootPlacement(),
  };
}
async function edit(edit: object, actor = "editor") {
  const response = await request(
    "POST",
    `${base()}/commands`,
    { expectedRevision: project.revision, edit },
    actor,
  );
  if (response.statusCode === 200)
    project = response.json<{ project: PlayoutProject }>().project;
  return response;
}
async function prepare(entryId: string) {
  return request("POST", `${base()}/output-preparations`, {
    expectedRevision: project.revision,
    sequenceId: sequence().id,
    blockId: entryId,
    profile: "hd",
  });
}
async function seedSession(preparation?: PlayoutOutputPreparation) {
  const empty = createPlayoutOutputSnapshot({
    workspaceId: fixture.workspaceId,
    projectId: project.id,
    profile: "hd",
  });
  const snapshot = preparation
    ? takePlayoutOutputSnapshot(empty, preparation)
    : empty;
  const hash = sha256(Buffer.from(playoutOutputSnapshotKey(snapshot)));
  const now = Date.now();
  const session: PlayoutExecutionSession = {
    identity: {
      workspaceId: fixture.workspaceId,
      projectId: project.id,
      sessionId: randomUUID(),
      runId: randomUUID(),
      outputId: randomUUID(),
      profile: "hd",
      kind: "rehearsal",
      bindingRevision: 1,
    },
    revision: 1,
    sequence: 0,
    progress: 0,
    lease: {
      ...createPlayoutLease(),
      claimed: true,
      epoch: 1,
      holder: { actorId: "editor", controllerId: "main" },
      expiresAtMs: now + 20_000,
    },
    armedSequence: {
      id: sequence().id,
      revision: sequence().revision,
      projectRevision: project.revision,
    },
    desired: { hash, snapshot: structuredClone(snapshot) },
    observed: {
      hash,
      snapshot,
      sequence: 0,
      bootId: "urgent-boot",
      confirmedAtMs: now,
    },
    pendingCommandId: null,
    reconciliationRequired: false,
    renderer: {
      bootId: "urgent-boot",
      generation: 1,
      lastSeenAtMs: now,
      restored: true,
    },
    createdAtMs: now,
  };
  await pool.query(
    "INSERT INTO v2_authoring.playout_sessions(workspace_id,project_id,id,profile,document) VALUES($1,$2,$3,$4,$5::jsonb)",
    [
      fixture.workspaceId,
      project.id,
      session.identity.sessionId,
      "hd",
      JSON.stringify(session),
    ],
  );
  return session;
}
async function saveSession(session: PlayoutExecutionSession) {
  await pool.query(
    "UPDATE v2_authoring.playout_sessions SET document=$3::jsonb WHERE workspace_id=$1 AND project_id=$2",
    [fixture.workspaceId, project.id, JSON.stringify(session)],
  );
}
async function sessionDocument() {
  return must(
    (
      await pool.query<{ document: PlayoutExecutionSession }>(
        "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND project_id=$2",
        [fixture.workspaceId, project.id],
      )
    ).rows[0],
  ).document;
}
async function uploadPhoto(scope: "private" | "workspace", actor = "editor") {
  const response = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?scope=${scope}&name=UrgentPhoto`,
    headers: { ...headers(actor), "content-type": "image/png" },
    payload: await imageFixture(),
  });
  expect(response.statusCode, response.body).toBe(201);
  const image = response.json<StoredAsset>();
  if (image.kind !== "image") throw Error("fixture photo missing");
  return image;
}

async function publishDraft(draft: GraphicDraft) {
  expect(
    inspectGraphicDraft(draft).filter(
      (diagnostic) => diagnostic.severity === "error",
    ),
  ).toEqual([]);
  const created = await request("POST", "/drafts", {
    draft,
    access: { scope: "private" },
  });
  expect(created.statusCode, created.body).toBe(201);
  const pending = await request("POST", `/drafts/${draft.id}/publish/prepare`, {
    expectedRevision: 1,
  });
  expect(pending.statusCode, pending.body).toBe(200);
  const released = await request("POST", `/drafts/${draft.id}/publish`, {
    expectedRevision: 1,
    disclosure: { candidateDigest: pending.json().candidateDigest },
  });
  expect(released.statusCode, released.body).toBe(201);
  return released.json<{ publication: GraphicPublication }>().publication;
}

beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=capabilities || ARRAY['playout.edit','playout.rehearse']::text[] WHERE workspace_id=$1 AND actor_id IN ('editor','other-editor')",
    [fixture.workspaceId],
  );
  const image = await uploadPhoto("private");
  extraPhoto = await uploadPhoto("workspace");
  const fontResponse = await request("POST", "/assets/fonts", {
    registeredKey: "suit-regular-v1",
  });
  expect(fontResponse.statusCode, fontResponse.body).toBe(201);
  const font = fontResponse.json<StoredAsset>();
  if (font.kind !== "font") throw Error("fixture font missing");
  const photoRef = {
    type: "asset" as const,
    asset: { id: image.id, revision: image.revision },
  };
  fixture.draft.scene.assets = [image.descriptor];
  fixture.draft.scene.assetFamilies = [];
  fixture.draft.scene.fonts = [font.descriptor];
  const photo = findElement(fixture.draft.scene.elements, "photo");
  const title = findElement(fixture.draft.scene.elements, "title");
  if (photo?.type !== "image" || title?.type !== "text")
    throw Error("fixture nodes missing");
  photo.source = photoRef;
  title.font = { id: font.id, revision: font.revision };
  const titleField = must(
    fixture.draft.scene.fields.find((field) => field.id === "title-field"),
  );
  titleField.required = true;
  delete titleField.default;
  const photoField = must(
    fixture.draft.scene.fields.find((field) => field.id === "photo-field"),
  );
  photoField.default = photoRef;
  publication = await publishDraft(fixture.draft);
  expect(
    (
      await request("POST", "/cuesheets", {
        id: "cue",
        title: "긴급 대응 큐",
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  const parent = newUsage(
    "cue",
    fixture.workspaceId,
    publication,
    "hold",
    "유지",
  );
  parent.data.values["title-field"] = "기존 문구";
  const child: GraphicUsage = {
    ...structuredClone(parent),
    id: "child",
    title: "첫 항목",
    parentId: parent.id,
  };
  child.instance.id = child.id;
  const second: GraphicUsage = {
    ...structuredClone(child),
    id: "second",
    title: "다음 항목",
  };
  second.instance.id = second.id;
  await saveCue((record) => {
    record.items = [
      newSection("cue", fixture.workspaceId, "section", "첫 꼭지"),
      parent,
      child,
      second,
    ];
  });
  const createdProject = await request("POST", "/playout-projects", {
    id: "project",
    title: "긴급 리허설",
    outlet: "1TV",
    cuesheet: { id: "cue", expectedRevision: 2 },
    layout: {},
  });
  expect(createdProject.statusCode, createdProject.body).toBe(201);
  project = createdProject.json<{ project: PlayoutProject }>().project;
  byteReads = 0;
});
afterAll(async () => {
  writeProjectWorkflowWireCoverage("urgent");
  await app.close();
  await pool.end();
});

describe("urgent add and frozen waiting placement API", () => {
  it("previews exact published material without writes, generated identities or byte reads", async () => {
    const before = await loadProject();
    const receipts = await counts();
    const first = await preview();
    const second = await preview();
    expect(first.reviewToken).toBe(second.reviewToken);
    expect(first.sourceOrigin).toEqual({
      kind: "publication",
      workspaceId: fixture.workspaceId,
      definitionRef: {
        id: publication.definition.id,
        revision: publication.definition.revision,
      },
    });
    expect(nativePlayoutUsage(first.usage).data.values).toEqual({});
    expect(first.proposal.kind).toBe("placed");
    expect(await loadProject()).toEqual(before);
    expect(await counts()).toEqual(receipts);
    expect(byteReads).toBe(0);
  });
  it("adds a standalone publication with null cue provenance and preserves every existing block", async () => {
    const before = structuredClone(project);
    const result = await add();
    expect(result.proposal.kind).toBe("placed");
    const added = must(
      sequence().blocks.find((entry) => entry.id === result.entryId),
    );
    expect(added.sourceItemId).toBeNull();
    expect(added.sourceItemRevision).toBeNull();
    expect(added.sourceSectionId).toBeNull();
    expect(added.sourceSeed).toBeUndefined();
    expect(added.sourceCheckpoint).toBeUndefined();
    expect(added.sourceOrigin?.kind).toBe("publication");
    expect(added.usage.id).toBe(added.id);
    expect(nativePlayoutUsage(added.usage).instance.id).not.toBe(added.id);
    expect(sequence().blocks.filter((entry) => entry.id !== added.id)).toEqual(
      must(before.sequences[0]).blocks,
    );
    expect(project.source).toEqual(before.source);
    expect(byteReads).toBe(0);
  });
  it("allows blank required input to be stored, but prepares only after explicit inspector input", async () => {
    const added = await add();
    const before = await counts();
    const incomplete = await prepare(added.entryId);
    expect(incomplete.statusCode, incomplete.body).toBe(422);
    expect(await counts()).toEqual(before);
    const edited = await edit({
      kind: "block.text",
      sequenceId: sequence().id,
      blockId: added.entryId,
      fieldId: "title-field",
      value: "출력 준비 완료",
    });
    expect(edited.statusCode, edited.body).toBe(200);
    const prepared = await prepare(added.entryId);
    expect(prepared.statusCode, prepared.body).toBe(201);
    const output = prepared.json<{ preparation: PlayoutOutputPreparation }>()
      .preparation;
    expect(
      nativePlayoutInput(output.candidate.layers[0]?.input).data.values[
        "title-field"
      ],
    ).toBe("출력 준비 완료");
    expect(output.candidate.layers[0]?.block.sourceOrigin?.kind).toBe(
      "publication",
    );
    expect(byteReads).toBeGreaterThan(0);
  });
  it("stores collisions as waiting material without ripple, resizing or preparing it", async () => {
    const before = structuredClone(sequence());
    const result = await add(pubRequest(blockedPlacement()));
    expect(result.proposal).toMatchObject({
      kind: "waiting",
      reason: "no-space",
    });
    expect(sequence().blocks).toEqual(before.blocks);
    expect(sequence().tracks).toEqual(before.tracks);
    const waiting = must(
      sequence().waiting?.find((entry) => entry.id === result.entryId),
    );
    expect(waiting.usage.parentId).toBeNull();
    expect(waiting.sourceOrigin?.kind).toBe("publication");
    const beforeCounts = await counts();
    const blocked = await prepare(waiting.id);
    expect(blocked.statusCode, blocked.body).toBe(422);
    expect(await counts()).toEqual(beforeCounts);
    expect(byteReads).toBe(0);
  });
  it("edits waiting text and an authorized photo, clears a photo, then places the same frozen identities", async () => {
    const added = await add(pubRequest(blockedPlacement()));
    const waitingId = added.entryId;
    expect(
      (
        await edit({
          kind: "waiting.input",
          sequenceId: sequence().id,
          waitingId,
          fieldId: "title-field",
          value: "긴급 입력",
        })
      ).statusCode,
    ).toBe(200);
    const photo = {
      type: "asset",
      asset: { id: extraPhoto.id, revision: extraPhoto.revision },
    };
    expect(
      (
        await edit({
          kind: "waiting.input",
          sequenceId: sequence().id,
          waitingId,
          fieldId: "photo-field",
          value: photo,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      nativePlayoutUsage(must(sequence().waiting?.[0]).usage).data.values[
        "photo-field"
      ],
    ).toEqual(photo);
    expect(
      (
        await edit({
          kind: "waiting.input",
          sequenceId: sequence().id,
          waitingId,
          fieldId: "photo-field",
        })
      ).statusCode,
    ).toBe(200);
    const frozen = structuredClone(must(sequence().waiting?.[0]));
    const before = structuredClone(sequence().blocks);
    const p: PlayoutUrgentPreviewRequest = {
      expectedRevision: project.revision,
      sequenceId: sequence().id,
      source: { kind: "waiting", waitingId },
      placement: rootPlacement(),
    };
    const reviewed = await preview(p);
    expect(reviewed.proposal.kind).toBe("placed");
    const response = await request("POST", `${base()}/waiting-place`, {
      expectedRevision: project.revision,
      sequenceId: sequence().id,
      waitingId,
      placement: p.placement,
      reviewToken: reviewed.reviewToken,
    });
    expect(response.statusCode, response.body).toBe(200);
    project = response.json<{ project: PlayoutProject }>().project;
    const placed = must(
      sequence().blocks.find((entry) => entry.id === waitingId),
    );
    expect(nativePlayoutUsage(placed.usage).instance).toEqual(
      nativePlayoutUsage(frozen.usage).instance,
    );
    expect(nativePlayoutUsage(placed.usage).data).toEqual(
      nativePlayoutUsage(frozen.usage).data,
    );
    expect(sequence().waiting).toEqual([]);
    expect(sequence().blocks.filter((entry) => entry.id !== waitingId)).toEqual(
      before,
    );
    expect(byteReads).toBe(0);
    expect((await prepare(waitingId)).statusCode).toBe(201);
  });
  it("refuses waiting placement when the fresh proposal still has no space", async () => {
    const added = await add(pubRequest(blockedPlacement()));
    const before = await loadProject();
    const receipts = await counts();
    const p: PlayoutUrgentPreviewRequest = {
      expectedRevision: project.revision,
      sequenceId: sequence().id,
      source: { kind: "waiting", waitingId: added.entryId },
      placement: blockedPlacement(),
    };
    const reviewed = await preview(p);
    expect(reviewed.proposal.kind).toBe("waiting");
    const response = await request("POST", `${base()}/waiting-place`, {
      expectedRevision: project.revision,
      sequenceId: sequence().id,
      waitingId: added.entryId,
      placement: p.placement,
      reviewToken: reviewed.reviewToken,
    });
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json().error.code).toBe("playout_urgent_no_space");
    expect(await loadProject()).toEqual(before);
    expect(await counts()).toEqual(receipts);
  });
  it("preserves a public __proto__ field through preview, waiting edits, clear and actual output preparation", async () => {
    const draft = structuredClone(fixture.draft);
    draft.id = randomUUID();
    draft.graphicId = randomUUID();
    const field = must(
      draft.scene.fields.find((entry) => entry.id === "title-field"),
    );
    field.id = "__proto__";
    must(draft.form.find((entry) => entry.fieldId === "title-field")).fieldId =
      "__proto__";
    const title = findElement(draft.scene.elements, "title");
    if (title?.type !== "text") throw Error("fixture title missing");
    title.fieldId = "__proto__";
    const released = await publishDraft(draft);
    const body = pubRequest(blockedPlacement());
    body.source = {
      kind: "publication",
      definitionRef: {
        id: released.definition.id,
        revision: released.definition.revision,
      },
    };
    const before = await counts();
    const malformed = await request("POST", `${base()}/urgent-preview`, {
      ...body,
      inputs: { values: Object.fromEntries([["__proto__", "직접 JSON 입력"]]) },
    });
    expect(malformed.statusCode, malformed.body).toBe(400);
    expect(await counts()).toEqual(before);
    const inspected = await preview(body);
    expect(
      Object.hasOwn(
        nativePlayoutUsage(inspected.usage).data.values,
        "__proto__",
      ),
    ).toBe(false);
    const added = await add(body);
    const change = (value?: string) =>
      edit({
        kind: "waiting.input",
        sequenceId: sequence().id,
        waitingId: added.entryId,
        fieldId: "__proto__",
        ...(value === undefined ? {} : { value }),
      });
    const changed = await change("최종 입력");
    expect(changed.statusCode, changed.body).toBe(200);
    expect(
      Object.getOwnPropertyDescriptor(
        nativePlayoutUsage(must(sequence().waiting?.[0]).usage).data.values,
        "__proto__",
      )?.value,
    ).toBe("최종 입력");
    const cleared = await change();
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(
      Object.hasOwn(
        nativePlayoutUsage(must(sequence().waiting?.[0]).usage).data.values,
        "__proto__",
      ),
    ).toBe(false);
    const restored = await change("방송 입력");
    expect(restored.statusCode, restored.body).toBe(200);
    const waitingReview: PlayoutUrgentPreviewRequest = {
      expectedRevision: project.revision,
      sequenceId: sequence().id,
      source: { kind: "waiting", waitingId: added.entryId },
      placement: rootPlacement(),
    };
    const reviewed = await preview(waitingReview);
    const placed = await request("POST", `${base()}/waiting-place`, {
      expectedRevision: project.revision,
      sequenceId: sequence().id,
      waitingId: added.entryId,
      placement: waitingReview.placement,
      reviewToken: reviewed.reviewToken,
    });
    expect(placed.statusCode, placed.body).toBe(200);
    project = placed.json<{ project: PlayoutProject }>().project;
    const prepared = await prepare(added.entryId);
    expect(prepared.statusCode, prepared.body).toBe(201);
    const output = prepared.json<{ preparation: PlayoutOutputPreparation }>()
      .preparation;
    const values = nativePlayoutInput(must(output.candidate.layers[0]).input)
      .data.values;
    expect(Object.getOwnPropertyDescriptor(values, "__proto__")?.value).toBe(
      "방송 입력",
    );
    expect(Object.getPrototypeOf(values)).toBe(Object.prototype);
  });
  it("allows clearing a required waiting photo while preventing output until an authorized photo is restored", async () => {
    const draft = structuredClone(fixture.draft);
    draft.id = randomUUID();
    draft.graphicId = randomUUID();
    const photo = must(
      draft.scene.fields.find((entry) => entry.id === "photo-field"),
    );
    photo.required = true;
    delete photo.default;
    const released = await publishDraft(draft);
    const value = {
      type: "asset" as const,
      asset: { id: extraPhoto.id, revision: extraPhoto.revision },
    };
    const body = pubRequest(blockedPlacement(), {
      values: { "title-field": "필수 사진", "photo-field": value },
    });
    body.source = {
      kind: "publication",
      definitionRef: {
        id: released.definition.id,
        revision: released.definition.revision,
      },
    };
    const added = await add(body);
    const cleared = await edit({
      kind: "waiting.input",
      sequenceId: sequence().id,
      waitingId: added.entryId,
      fieldId: "photo-field",
    });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(
      Object.hasOwn(
        nativePlayoutUsage(must(sequence().waiting?.[0]).usage).data.values,
        "photo-field",
      ),
    ).toBe(false);
    const waitingReview: PlayoutUrgentPreviewRequest = {
      expectedRevision: project.revision,
      sequenceId: sequence().id,
      source: { kind: "waiting", waitingId: added.entryId },
      placement: rootPlacement(),
    };
    const reviewed = await preview(waitingReview);
    const placed = await request("POST", `${base()}/waiting-place`, {
      expectedRevision: project.revision,
      sequenceId: sequence().id,
      waitingId: added.entryId,
      placement: waitingReview.placement,
      reviewToken: reviewed.reviewToken,
    });
    expect(placed.statusCode, placed.body).toBe(200);
    project = placed.json<{ project: PlayoutProject }>().project;
    const before = await counts();
    const unavailable = await prepare(added.entryId);
    expect(unavailable.statusCode, unavailable.body).toBe(422);
    expect(await counts()).toEqual(before);
    const restored = await edit({
      kind: "block.input",
      sequenceId: sequence().id,
      blockId: added.entryId,
      fieldId: "photo-field",
      value,
    });
    expect(restored.statusCode, restored.body).toBe(200);
    const available = await prepare(added.entryId);
    expect(available.statusCode, available.body).toBe(201);
  });
  it("captures a new cue item seed before local input edits without rewriting the original snapshot", async () => {
    const original = structuredClone(project.source);
    const p = await newCueItem();
    p.placement = rootPlacement();
    const result = await add({
      ...p,
      inputs: { values: { "title-field": "프로젝트 긴급 문구" } },
    });
    const inserted = must(
      sequence().blocks.find((entry) => entry.id === result.entryId),
    );
    expect(inserted.sourceOrigin).toEqual({
      kind: "cue",
      workspaceId: fixture.workspaceId,
      cuesheetId: "cue",
      sourceItemId: "urgent-source",
    });
    expect(inserted.sourceSeed?.version.cuesheetRevision).toBe(
      p.source.expectedCuesheetRevision,
    );
    expect(inserted.sourceCheckpoint?.seed.itemRevision).toBe(
      p.source.expectedItemRevision,
    );
    expect(
      inserted.sourceSeed?.facets.find(
        (facet) =>
          facet.facet.kind === "data" && facet.facet.key === "title-field",
      )?.cell,
    ).toEqual({ state: "value", value: "원천 긴급 문구" });
    expect(nativePlayoutUsage(inserted.usage).data.values["title-field"]).toBe(
      "프로젝트 긴급 문구",
    );
    expect(project.source).toEqual(original);
    const review = await request(
      "GET",
      `${base()}/source-review?sequenceId=${sequence().id}`,
    );
    expect(review.statusCode, review.body).toBe(200);
    expect(
      review
        .json()
        .review.blocks.find(
          (entry: { blockId: string }) => entry.blockId === inserted.id,
        )
        .rows.find(
          (row: { facet: { kind: string; key?: string } }) =>
            row.facet.kind === "data" && row.facet.key === "title-field",
        ).comparison,
    ).toBe("project-only");
  });
  it("rejects duplicate cue imports but permits multiple standalone copies of one publication", async () => {
    const p = await newCueItem();
    await add(p);
    const before = await loadProject();
    const receipts = await counts();
    const duplicate = await request("POST", `${base()}/urgent-preview`, {
      ...p,
      expectedRevision: project.revision,
    });
    expect(duplicate.statusCode, duplicate.body).toBe(409);
    expect(duplicate.json().error.code).toBe("playout_urgent_source_duplicate");
    expect(await loadProject()).toEqual(before);
    expect(await counts()).toEqual(receipts);
    const first = await add();
    const second = await add();
    expect(first.entryId).not.toBe(second.entryId);
  });
  it("keeps a cue child waiting when its actual source parent has not been imported", async () => {
    await newCueItem("urgent-parent");
    const p = await newCueItem("urgent-child", "urgent-parent");
    const reviewed = await preview(p);
    expect(reviewed.proposal).toMatchObject({
      kind: "waiting",
      reason: "parent-missing",
    });
    const result = await add(p);
    const waiting = must(
      sequence().waiting?.find((entry) => entry.id === result.entryId),
    );
    expect(
      waiting.sourceSeed?.facets.find((facet) => facet.facet.kind === "parent")
        ?.cell,
    ).toEqual({ state: "value", value: "urgent-parent" });
    expect(waiting.usage.parentId).toBeNull();
  });
  it("rejects stale project revisions and edited preview payloads without a receipt", async () => {
    const p = pubRequest();
    const reviewed = await preview(p);
    const before = await counts();
    const tampered = await request("POST", `${base()}/urgent-add`, {
      ...p,
      inputs: { values: { "title-field": "다른 입력" } },
      reviewToken: reviewed.reviewToken,
    });
    expect(tampered.statusCode, tampered.body).toBe(409);
    expect(tampered.json().error.code).toBe("playout_urgent_review_stale");
    expect(await counts()).toEqual(before);
    expect(
      (
        await edit({
          kind: "sequence.rename",
          sequenceId: sequence().id,
          title: "다른 순서 이름",
        })
      ).statusCode,
    ).toBe(200);
    const state = await loadProject();
    const stale = await request("POST", `${base()}/urgent-add`, {
      ...p,
      reviewToken: reviewed.reviewToken,
    });
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().error.code).toBe("revision_conflict");
    expect(await loadProject()).toEqual(state);
    expect(await counts()).toEqual(before);
  });
  it("rejects a changed cue head after preview and a physical item ledger mismatch", async () => {
    const p = await newCueItem();
    const reviewed = await preview(p);
    const receipts = await counts();
    await saveCue((record) => {
      record.cuesheet.title = "수정된 큐시트";
    });
    const before = await loadProject();
    const stale = await request("POST", `${base()}/urgent-add`, {
      ...p,
      reviewToken: reviewed.reviewToken,
    });
    expect(stale.statusCode, stale.body).toBe(409);
    expect(await loadProject()).toEqual(before);
    expect(await counts()).toEqual(receipts);
    await pool.query(
      "UPDATE v2_authoring.cuesheet_item_identities SET last_revision=last_revision+1 WHERE workspace_id=$1 AND cuesheet_id='cue' AND item_id=$2",
      [fixture.workspaceId, p.source.sourceItemId],
    );
    const nextCue = await cue();
    const response = await request("POST", `${base()}/urgent-preview`, {
      ...p,
      source: {
        ...p.source,
        expectedCuesheetRevision: nextCue.cuesheet.revision,
      },
    });
    expect(response.statusCode, response.body).toBe(503);
    expect(response.json().error.code).toBe("playout_urgent_integrity");
  });
  it("returns one exact committed result for concurrent and lost responses, and fences changed payloads under the same key", async () => {
    const p = pubRequest();
    const reviewed = await preview(p);
    const key = randomUUID();
    const body = { ...p, reviewToken: reviewed.reviewToken };
    const responses = await Promise.all([
      request("POST", `${base()}/urgent-add`, body, "editor", key),
      request("POST", `${base()}/urgent-add`, body, "editor", key),
    ]);
    for (const response of responses)
      expect(response.statusCode, response.body).toBe(200);
    expect(responses[0]?.json()).toEqual(responses[1]?.json());
    const recovery = await request(
      "GET",
      `/operations/playout.urgent.add/${key}`,
    );
    expect(recovery.statusCode, recovery.body).toBe(200);
    expect(recovery.json()).toMatchObject({
      status: "committed",
      result: must(responses[0]).json(),
    });
    expect(await counts()).toMatchObject({ receipts: 1, audits: 1 });
    const retry = await request(
      "POST",
      `${base()}/urgent-add`,
      body,
      "editor",
      key,
    );
    expect(retry.json()).toEqual(recovery.json().result);
    const changed = await request(
      "POST",
      `${base()}/urgent-add`,
      { ...body, inputs: { title: "다른 제목" } },
      "editor",
      key,
    );
    expect(changed.statusCode, changed.body).toBe(409);
    expect(changed.json().error.code).toBe("idempotency_conflict");
    expect(await counts()).toMatchObject({ receipts: 1, audits: 1 });
  });
  it("ignores heartbeat metadata while preserving the entire output, lease and command state during an add", async () => {
    const prepared = await prepare(block().id);
    expect(prepared.statusCode, prepared.body).toBe(201);
    const session = await seedSession(
      prepared.json<{ preparation: PlayoutOutputPreparation }>().preparation,
    );
    expect(
      session.observed.snapshot.layers.map((layer) => layer.block.id),
    ).toEqual([block("hold").id, block().id]);
    byteReads = 0;
    const p = pubRequest();
    const reviewed = await preview(p);
    session.revision++;
    session.observed.confirmedAtMs = Date.now() + 1;
    must(session.renderer ?? undefined).lastSeenAtMs += 1;
    await saveSession(session);
    const next = await preview(p);
    expect(next.reviewToken).toBe(reviewed.reviewToken);
    const response = await request("POST", `${base()}/urgent-add`, {
      ...p,
      reviewToken: reviewed.reviewToken,
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(await sessionDocument()).toEqual(session);
    expect(await counts()).toMatchObject({ commands: 0 });
    expect(byteReads).toBe(0);
  });
  it("fences session creation and issued output changes that occurred after preview", async () => {
    const p = pubRequest();
    const reviewed = await preview(p);
    const session = await seedSession();
    const before = await loadProject();
    const receipts = await counts();
    const created = await request("POST", `${base()}/urgent-add`, {
      ...p,
      reviewToken: reviewed.reviewToken,
    });
    expect(created.statusCode, created.body).toBe(409);
    expect(created.json().error.code).toBe("playout_urgent_review_stale");
    const current = await preview(p);
    session.sequence++;
    session.revision++;
    await saveSession(session);
    const issued = await request("POST", `${base()}/urgent-add`, {
      ...p,
      reviewToken: current.reviewToken,
    });
    expect(issued.statusCode, issued.body).toBe(409);
    expect(issued.json().error.code).toBe("playout_urgent_review_stale");
    expect(await loadProject()).toEqual(before);
    expect(await counts()).toEqual(receipts);
  });
  it("enforces current write authority for add, waiting edits and operation recovery", async () => {
    const p = pubRequest();
    const reviewed = await preview(p, "viewer");
    const before = await loadProject();
    const receipts = await counts();
    const blocked = await request(
      "POST",
      `${base()}/urgent-add`,
      { ...p, reviewToken: reviewed.reviewToken },
      "viewer",
    );
    expect(blocked.statusCode, blocked.body).toBe(403);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    const revoked = await request("POST", `${base()}/urgent-add`, {
      ...p,
      reviewToken: reviewed.reviewToken,
    });
    expect(revoked.statusCode, revoked.body).toBe(403);
    const recovery = await request(
      "GET",
      `/operations/playout.urgent.add/${randomUUID()}`,
    );
    expect(recovery.statusCode, recovery.body).toBe(403);
    expect(await loadProject()).toEqual(before);
    expect(await counts()).toEqual(receipts);
  });
  it("requires asset.use for external waiting photo input and rejects private photos from another owner", async () => {
    const added = await add(pubRequest(blockedPlacement()));
    const privatePhoto = await uploadPhoto("private", "other-editor");
    const before = await loadProject();
    const inaccessible = await edit({
      kind: "waiting.input",
      sequenceId: sequence().id,
      waitingId: added.entryId,
      fieldId: "photo-field",
      value: {
        type: "asset",
        asset: { id: privatePhoto.id, revision: privatePhoto.revision },
      },
    });
    expect(inaccessible.statusCode, inaccessible.body).toBe(422);
    expect(await loadProject()).toEqual(before);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'asset.use') WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    const denied = await edit({
      kind: "waiting.input",
      sequenceId: sequence().id,
      waitingId: added.entryId,
      fieldId: "photo-field",
      value: {
        type: "asset",
        asset: { id: extraPhoto.id, revision: extraPhoto.revision },
      },
    });
    expect(denied.statusCode, denied.body).toBe(403);
    expect(await loadProject()).toEqual(before);
  });
  it("validates public overrides and external preview photo access without taking write locks", async () => {
    const before = await loadProject();
    const receipts = await counts();
    const bad = await request(
      "POST",
      `${base()}/urgent-preview`,
      pubRequest(rootPlacement(), { overrides: { hidden: "#ff0000" } }),
    );
    expect(bad.statusCode, bad.body).toBe(422);
    expect(bad.json().error.code).toBe("usage_invalid");
    const good = await preview(
      pubRequest(rootPlacement(), {
        values: {
          "photo-field": {
            type: "asset",
            asset: { id: extraPhoto.id, revision: extraPhoto.revision },
          },
        },
        overrides: { "title-color": "#ff0000" },
      }),
    );
    expect(nativePlayoutUsage(good.usage).instance.overrides).toEqual({
      "title-color": "#ff0000",
    });
    expect(await loadProject()).toEqual(before);
    expect(await counts()).toEqual(receipts);
    expect(byteReads).toBe(0);
  });
  it("does not attribute a private original publication to a cue row even when output uses its rendering context", async () => {
    const result = await add(
      pubRequest(rootPlacement(), { values: { "title-field": "게시본 출력" } }),
    );
    const prepared = await prepare(result.entryId);
    expect(prepared.statusCode, prepared.body).toBe(201);
    await seedSession(
      prepared.json<{ preparation: PlayoutOutputPreparation }>().preparation,
    );
    const status = await request("GET", "/cuesheets/cue/playout-status");
    expect(status.statusCode, status.body).toBe(200);
    expect(status.json().sessions[0].observed.totalOutputCount).toBe(1);
    expect(status.json().sessions[0].observed.layers).toEqual([]);
    const privateDraft = await request(
      "GET",
      `/drafts/${fixture.draft.id}`,
      undefined,
      "viewer",
    );
    expect(privateDraft.statusCode, privateDraft.body).toBe(404);
    const sourceReview = await request(
      "GET",
      `${base()}/source-review?sequenceId=${sequence().id}`,
    );
    expect(sourceReview.statusCode, sourceReview.body).toBe(200);
    expect(
      sourceReview
        .json()
        .review.blocks.some(
          (entry: { blockId: string }) => entry.blockId === result.entryId,
        ),
    ).toBe(false);
    expect(
      canonicalJson((await sessionDocument()).observed.snapshot),
    ).toContain('"kind":"publication"');
  });
});

async function publishHtml(stepCount = 3) {
  const document = htmlDocumentSchema.parse({
    revision: "urgent-html-v1",
    layout: {
      sourceId: null,
      sourceTitle: "전체",
      sourceSignature: "",
      sourceDraft: false,
      grid: {
        width: 1920,
        height: 1080,
        root: {
          kind: "layout",
          cells: [
            {
              kind: "area",
              id: "all",
              name: "전체",
              x: 0,
              y: 0,
              width: 1,
              height: 1,
            },
          ],
        },
        safe: 5,
        showSafe: false,
        guide: 0,
        reference: null,
      },
      selectedIds: ["all"],
      mode: "combined",
    },
    html: '<h1 data-field="headline"></h1><img data-field="photo">',
    css: "",
    js: "export default () => ({ show() {} });",
    playoutMotion: { in: true, out: false },
    fields: [
      { id: "headline", key: "headline", label: "제목", type: "text" },
      { id: "photo", key: "photo", label: "사진", type: "image" },
    ],
    values: {
      headline: "게시 기본값",
      photo: {
        kind: "image-asset",
        asset: extraPhoto.descriptor,
        sha256: extraPhoto.sha256,
        byteLength: extraPhoto.byteLength,
        width: extraPhoto.width,
        height: extraPhoto.height,
      },
    },
    steps: Array.from({ length: stepCount }, (_, i) => ({
      id: `step-${i}`,
      label: `단계 ${i + 1}`,
    })),
  });
  const id = randomUUID();
  const created = await request("POST", "/catalog/html", {
    id,
    scope: "private",
    value: {
      kind: "html",
      title: "HTML 긴급",
      description: "",
      width: 1920,
      height: 1080,
      html: document.html,
      document,
    },
  });
  expect(created.statusCode, created.body).toBe(201);
  const released = await request("POST", `/catalog/html/${id}/publications`, {
    expectedRevision: 1,
    programId: null,
  });
  expect(released.statusCode, released.body).toBe(200);
  return released.json<HtmlGraphicPublication>();
}
function htmlRequest(
  pub: HtmlGraphicPublication,
  placement = rootPlacement(),
): PlayoutUrgentPreviewRequest {
  return {
    expectedRevision: project.revision,
    sequenceId: sequence().id,
    source: {
      kind: "html-publication",
      definitionRef: { id: pub.id, revision: pub.revision },
    },
    placement,
  };
}
it("registers independent HTML cards without GU placement or output commands, preserves revisions and denies native manual cards", async () => {
  const pub = await publishHtml();
  const before = structuredClone(project);
  const body = htmlRequest(pub, {
    schedulingMode: "manual",
    afterBlockId: null,
    parentBlockId: null,
    trackId: null,
  });
  const added = await add(body);
  const card = must(
    sequence().blocks.find((block) => block.id === added.entryId),
  );
  expect(added.proposal).toMatchObject({
    kind: "placed",
    schedulingMode: "manual",
  });
  expect(card).toMatchObject({
    schedulingMode: "manual",
    trackId: "manual-html",
    parentBlockId: null,
  });
  expect(sequence().blocks.filter((block) => block.id !== card.id)).toEqual(
    before.sequences[0]?.blocks,
  );
  expect((await counts()).commands).toBe(0);
  expect((await counts()).preparations).toBe(0);
  const candidate = await prepare(card.id);
  expect(candidate.statusCode, candidate.body).toBe(201);
  expect(candidate.json().preparation.candidate.layers).toHaveLength(1);
  expect(candidate.json().preparation.candidate.targetBlockId).toBe(card.id);
  const invalid = await request("POST", `${base()}/urgent-preview`, {
    ...pubRequest(),
    placement: body.placement,
  });
  expect(invalid.statusCode).toBe(400);
});
it("adds real HTML with200 frozen steps/201GU, idempotent reviewed input and exact output photo dependencies without altering the cue", async () => {
  const pub = await publishHtml(200),
    original = structuredClone(project),
    originalCue = await cue();
  const body = {
    ...htmlRequest(pub),
    inputs: { htmlInputs: { headline: "긴급 문구" }, htmlStep: "step-199" },
  };
  const reviewed = await preview(body);
  expect(reviewed.usage).toMatchObject({
    kind: "html",
    ref: { id: pub.id, revision: pub.revision },
    htmlStep: "step-199",
  });
  expect(reviewed.steps).toHaveLength(200);
  expect(reviewed.proposal).toMatchObject({ kind: "placed", widthGu: 201 });
  const key = randomUUID(),
    payload = { ...body, reviewToken: reviewed.reviewToken };
  const response = await request(
    "POST",
    `${base()}/urgent-add`,
    payload,
    "editor",
    key,
  );
  expect(response.statusCode, response.body).toBe(200);
  const replay = await request(
    "POST",
    `${base()}/urgent-add`,
    payload,
    "editor",
    key,
  );
  expect(replay.json()).toEqual(response.json());
  project = response.json().project;
  const entry = must(
    sequence().blocks.find((b) => b.id === response.json().entryId),
  );
  expect(entry.usage).toMatchObject({
    kind: "html",
    htmlInputs: { headline: "긴급 문구" },
    htmlStep: "step-199",
  });
  expect(entry.transitions).toEqual({
    in: { kind: "builtin" },
    out: { kind: "fade", durationMs: 300 },
  });
  expect(entry.usage).not.toHaveProperty("instance");
  expect(entry.sourceItemId).toBeNull();
  expect(entry.widthGu).toBe(201);
  expect(sequence().blocks.slice(0, -1)).toEqual(original.sequences[0]?.blocks);
  expect((await cue()).items).toEqual(originalCue.items);
  expect(project.source).toEqual(original.source);
  expect((await counts()).commands).toBe(0);
  expect((await counts()).preparations).toBe(0);
  const prepared = await prepare(entry.id);
  expect(prepared.statusCode, prepared.body).toBe(201);
  expect(prepared.json().preparation.candidate.layers[0].input).toMatchObject({
    kind: "html",
    step: "step-199",
    data: { headline: "긴급 문구" },
  });
  expect(prepared.json().preparation.assets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: extraPhoto.id,
        revision: extraPhoto.revision,
        sha256: extraPhoto.sha256,
      }),
    ]),
  );
});
it("stores HTML collisions as waiting, edits typed input/start step, then places the same immutable material and preserves cue import provenance", async () => {
  const pub = await publishHtml(),
    before = structuredClone(project);
  const body = htmlRequest(pub, blockedPlacement());
  const added = await add(body);
  expect(added.proposal.kind).toBe("waiting");
  expect(sequence().blocks).toEqual(before.sequences[0]?.blocks);
  const waiting = must(sequence().waiting?.find((w) => w.id === added.entryId));
  expect(waiting.steps).toHaveLength(3);
  expect(isCuesheetHtml(waiting.usage)).toBe(true);
  expect(
    (
      await edit({
        kind: "waiting.html",
        sequenceId: sequence().id,
        waitingId: waiting.id,
        htmlInputs: { headline: "대기 편집" },
        htmlStep: "step-1",
      })
    ).statusCode,
  ).toBe(200);
  const placedRequest: PlayoutUrgentPreviewRequest = {
    expectedRevision: project.revision,
    sequenceId: sequence().id,
    source: { kind: "waiting", waitingId: waiting.id },
    placement: rootPlacement(),
  };
  const reviewed = await preview(placedRequest);
  const placed = await request("POST", `${base()}/waiting-place`, {
    expectedRevision: project.revision,
    sequenceId: sequence().id,
    waitingId: waiting.id,
    placement: rootPlacement(),
    reviewToken: reviewed.reviewToken,
  });
  expect(placed.statusCode, placed.body).toBe(200);
  project = placed.json().project;
  const entry = must(sequence().blocks.find((b) => b.id === waiting.id));
  expect(entry.usage).toMatchObject({
    kind: "html",
    htmlInputs: { headline: "대기 편집" },
    htmlStep: "step-1",
  });
  expect(entry.transitions).toEqual({
    in: { kind: "builtin" },
    out: { kind: "fade", durationMs: 300 },
  });
  expect(entry.widthGu).toBe(4);
  expect(sequence().waiting).toEqual([]);
  const source = htmlCuesheetUsageSchema.parse({
    schemaVersion: 1,
    kind: "html",
    workspaceId: fixture.workspaceId,
    cuesheetId: "cue",
    id: "new-html",
    revision: 1,
    title: "기자 추가",
    parentId: "hold",
    ref: { id: pub.id, revision: pub.revision },
    htmlInputs: { headline: "기자 입력" },
    htmlStep: "step-2",
  });
  const saved = await saveCue((r) => r.items.push(source));
  const item = must(saved.items.find((i) => i.id === source.id));
  const sourceRequest: PlayoutUrgentPreviewRequest = {
    expectedRevision: project.revision,
    sequenceId: sequence().id,
    source: {
      kind: "cue",
      sourceItemId: item.id,
      expectedCuesheetRevision: saved.cuesheet.revision,
      expectedItemRevision: item.revision,
    },
    placement: rootPlacement(),
  };
  const imported = await add(sourceRequest);
  const sourceEntry = must(
    sequence().waiting?.find((w) => w.id === imported.entryId),
  );
  expect(sourceEntry.sourceOrigin).toMatchObject({
    kind: "cue",
    sourceItemId: source.id,
  });
  expect(sourceEntry.sourceSeed).toBeDefined();
  expect(sourceEntry.usage).toMatchObject({
    kind: "html",
    htmlInputs: source.htmlInputs,
    htmlStep: "step-2",
  });
  expect(project.source).toEqual(before.source);
});
it("rejects crossed HTML/native input formats, invalid HTML field/step and private override photos before any add", async () => {
  const pub = await publishHtml(),
    body = htmlRequest(pub),
    before = await counts();
  for (const inputs of [
    { values: { headline: "native" } },
    { htmlStep: "missing" },
    { htmlInputs: { unknown: "text" } },
  ]) {
    const result = await request("POST", `${base()}/urgent-preview`, {
      ...body,
      inputs,
    });
    expect([400, 422]).toContain(result.statusCode);
  }
  const crossed = await request("POST", `${base()}/urgent-preview`, {
    ...pubRequest(),
    inputs: { htmlStep: "step-0" },
  });
  expect(crossed.statusCode).toBe(400);
  const privatePhoto = await uploadPhoto("private", "other-editor");
  const invalid = await request("POST", `${base()}/urgent-preview`, {
    ...body,
    inputs: {
      htmlInputs: {
        photo: {
          kind: "image-asset",
          asset: privatePhoto.descriptor,
          sha256: privatePhoto.sha256,
          byteLength: privatePhoto.byteLength,
          width: privatePhoto.width,
          height: privatePhoto.height,
        },
      },
    },
  });
  expect(invalid.statusCode, invalid.body).toBe(422);
  expect(await counts()).toEqual(before);
});

it("checks audited project identity and revision for urgent and waiting receipts", async () => {
  const p = pubRequest(blockedPlacement());
  const reviewed = await preview(p);
  const addBody = { ...p, reviewToken: reviewed.reviewToken };
  const addKey = randomUUID();
  const added = await request(
    "POST",
    `${base()}/urgent-add`,
    addBody,
    "editor",
    addKey,
  );
  expect(added.statusCode, added.body).toBe(200);
  project = added.json().project;
  const pending = added.json();
  expect(pending.proposal.kind).toBe("waiting");
  const previewBody: PlayoutUrgentPreviewRequest = {
    expectedRevision: project.revision,
    sequenceId: sequence().id,
    source: { kind: "waiting", waitingId: pending.entryId },
    placement: rootPlacement(),
  };
  const placedPreview = await preview(previewBody);
  const placeBody = {
    expectedRevision: project.revision,
    sequenceId: sequence().id,
    waitingId: pending.entryId,
    placement: previewBody.placement,
    reviewToken: placedPreview.reviewToken,
  };
  const placeKey = randomUUID();
  const placed = await request(
    "POST",
    `${base()}/waiting-place`,
    placeBody,
    "editor",
    placeKey,
  );
  expect(placed.statusCode, placed.body).toBe(200);
  for (const [action, key, endpoint, payload, original] of [
    ["playout.urgent.add", addKey, "urgent-add", addBody, pending],
    [
      "playout.waiting.place",
      placeKey,
      "waiting-place",
      placeBody,
      placed.json(),
    ],
  ] as const) {
    for (const patch of [
      { id: "wrong" },
      { workspaceId: "wrong" },
      { revision: original.project.revision + 100 },
    ]) {
      await pool.query(
        "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
        [
          fixture.workspaceId,
          key,
          JSON.stringify({
            ...original,
            project: { ...original.project, ...patch },
          }),
        ],
      );
      for (const response of [
        await request("GET", `/operations/${action}/${key}`),
        await request("POST", `${base()}/${endpoint}`, payload, "editor", key),
      ]) {
        expect(response.statusCode, response.body).toBe(503);
        expect(response.json()).toEqual({
          error: { code: "temporarily_unavailable" },
        });
      }
    }
    await pool.query(
      "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
      [fixture.workspaceId, key, JSON.stringify(original)],
    );
    expect(
      (
        await request("POST", `${base()}/${endpoint}`, payload, "editor", key)
      ).json(),
    ).toEqual(original);
  }
});
