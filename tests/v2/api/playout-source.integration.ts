import { randomUUID } from "node:crypto";
import {
  buildPlayoutOutputCandidate,
  canonicalJson,
  createPlayoutLease,
  createPlayoutOutputSnapshot,
  cutPlayoutOutputSnapshot,
  type GraphicPublication,
  type GraphicUsage,
  type HtmlGraphicPublication,
  htmlCuesheetUsageSchema,
  type PlayoutBlock,
  type PlayoutExecutionSession,
  type PlayoutOutputAsset,
  type PlayoutOutputPreparation,
  type PlayoutProject,
  type PlayoutSourceApplyRequest,
  type PlayoutSourceDecision,
  type PlayoutSourceFacet,
  type PlayoutSourceReviewResponse,
  playoutOutputPreparationPayload,
  playoutOutputSnapshotKey,
  playoutSourceReviewResponseSchema,
  playoutUrgentPreviewResponseSchema,
  prepareGraphicPublication,
  takePlayoutOutputSnapshot,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { sha256 } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { createHtmlDocument } from "../../../apps/studio/src/features/html-editor/html-graphic-document";
import type { CuesheetRecord } from "../../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../../apps/studio/src/services/usage";
import { pausedCommunicationDelivery } from "../fixtures/communication-delivery-gate";
import { checkContextProjectWire } from "../fixtures/context-project-wire-contract";
import {
  checkCueWorkflowWire,
  writeCueWorkflowWireCoverage,
} from "../fixtures/cue-workflow-wire-contract";
import {
  checkProjectWorkflowWire,
  writeProjectWorkflowWireCoverage,
} from "../fixtures/project-workflow-wire-contract";
import { staticEditorOverrideFixture } from "../fixtures/static-editor-overrides";
import {
  nativePlayoutInput,
  nativePlayoutUsage,
} from "../helpers/native-playout";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
  seedWorkspace,
} from "./fixture-db";

// The shared helper refuses every target except the isolated disposable test DB.
const pool = createPool(fixtureDatabaseUrl());
const app = createApi({
  htmlValidator: fixtureHtmlValidator,
  pool,
  authenticate: fixtureAuthentication,
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let project: PlayoutProject;
let publication: GraphicPublication;
const field = (key: string): PlayoutSourceFacet => ({ kind: "data", key });
const request = async (
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: object,
  actor = "editor",
  key = randomUUID(),
  base = fixture.base,
) => {
  const response = await app.inject({
    method,
    url: base + path,
    headers: {
      authorization: `Bearer fixture-${actor}`,
      "idempotency-key": key,
    },
    ...(body === undefined ? {} : { payload: body }),
  });
  checkCueWorkflowWire(method, base + path, response);
  checkContextProjectWire(method, base + path, response);
  checkProjectWorkflowWire(method, base + path, response);
  return response;
};
function firstSequence(value = project) {
  const sequence = value.sequences[0];
  if (!sequence) throw Error("fixture sequence missing");
  return sequence;
}
function block(
  sourceId = "child",
  value = project,
  sequenceId = firstSequence(value).id,
) {
  const found = value.sequences
    .find((sequence) => sequence.id === sequenceId)
    ?.blocks.find((entry) => entry.sourceItemId === sourceId);
  if (!found) throw Error("fixture block missing");
  return found;
}
function graphic(record: CuesheetRecord, id = "child") {
  const item = record.items.find((entry) => entry.id === id);
  if (!item || !("instance" in item))
    throw Error("fixture source graphic missing");
  return item;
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
async function loadProject() {
  const response = await request("GET", `/playout-projects/${project.id}`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<{ project: PlayoutProject }>().project;
}
async function review(sequenceId = firstSequence().id, actor = "editor") {
  const response = await request(
    "GET",
    `/playout-projects/${project.id}/source-review?sequenceId=${encodeURIComponent(sequenceId)}`,
    undefined,
    actor,
  );
  expect(response.statusCode, response.body).toBe(200);
  return playoutSourceReviewResponseSchema.parse(response.json());
}
function body(
  reviewed: PlayoutSourceReviewResponse,
  decisions: PlayoutSourceDecision[],
  sourceId = "child",
): PlayoutSourceApplyRequest {
  const target = reviewed.review.blocks.find(
    (entry) => entry.sourceItemId === sourceId,
  );
  if (!target) throw Error("fixture review target missing");
  return {
    sequenceId: reviewed.review.sequenceId,
    blocks: [{ blockId: target.blockId, decisions }],
    expectedProjectRevision: reviewed.review.projectRevision,
    expectedCuesheetRevision: reviewed.review.cuesheetRevision,
    reviewToken: reviewed.token,
  };
}
const apply = (
  payload: PlayoutSourceApplyRequest,
  key = randomUUID(),
  actor = "editor",
) =>
  request(
    "POST",
    `/playout-projects/${project.id}/source-apply`,
    payload,
    actor,
    key,
  );
const actionCounts = async () =>
  (
    await pool.query<{ receipts: number; audits: number; commands: number }>(
      `SELECT
       (SELECT count(*)::int FROM v2_authoring.operations WHERE workspace_id=$1 AND action='playout.source.apply') AS receipts,
       (SELECT count(*)::int FROM v2_authoring.audit WHERE workspace_id=$1 AND action='playout.source.apply') AS audits,
       (SELECT count(*)::int FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1) AS commands`,
      [fixture.workspaceId],
    )
  ).rows[0];
const geometry = (target: PlayoutBlock) => ({
  id: target.id,
  trackId: target.trackId,
  startGu: target.startGu,
  widthGu: target.widthGu,
  parentBlockId: target.parentBlockId,
  sourceSectionId: target.sourceSectionId,
  sourceItemRevision: target.sourceItemRevision,
  steps: target.steps,
  usageId: target.usage.id,
  instanceId: nativePlayoutUsage(target.usage).instance.id,
  usageParentId: target.usage.parentId,
});
async function editProject(edit: object) {
  const response = await request(
    "POST",
    `/playout-projects/${project.id}/commands`,
    {
      expectedRevision: project.revision,
      edit,
    },
  );
  expect(response.statusCode, response.body).toBe(200);
  project = response.json<{ project: PlayoutProject }>().project;
}
async function replaceProject(next: PlayoutProject) {
  await pool.query(
    "UPDATE v2_authoring.playout_preparations SET revision=$3,document=$4::jsonb WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, next.id, next.revision, JSON.stringify(next)],
  );
  project = next;
}
async function seedPublication(value: GraphicPublication) {
  await pool.query(
    "INSERT INTO v2_authoring.publications(workspace_id,graphic_id,revision,source_draft_id,source_draft_revision,actor_id,document) VALUES($1,$2,$3,$4,$5,'editor',$6::jsonb)",
    [
      fixture.workspaceId,
      value.definition.id,
      value.definition.revision,
      value.sourceDraft.id,
      value.sourceDraft.revision,
      JSON.stringify(value),
    ],
  );
}
async function sessionDocument() {
  const stored = await pool.query<{ document: PlayoutExecutionSession }>(
    "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND project_id=$2",
    [fixture.workspaceId, project.id],
  );
  const session = stored.rows[0]?.document;
  if (!session) throw Error("fixture session missing");
  return session;
}
async function storeSession(session: PlayoutExecutionSession, insert = false) {
  if (insert)
    await pool.query(
      "INSERT INTO v2_authoring.playout_sessions(workspace_id,project_id,id,profile,document) VALUES($1,$2,$3,$4,$5::jsonb)",
      [
        fixture.workspaceId,
        project.id,
        session.identity.sessionId,
        session.identity.profile,
        JSON.stringify(session),
      ],
    );
  else
    await pool.query(
      "UPDATE v2_authoring.playout_sessions SET document=$3::jsonb WHERE workspace_id=$1 AND project_id=$2",
      [fixture.workspaceId, project.id, JSON.stringify(session)],
    );
}
async function seedObservedSession() {
  const sequence = firstSequence();
  const candidate = buildPlayoutOutputCandidate(
    project,
    {
      expectedRevision: project.revision,
      sequenceId: sequence.id,
      blockId: block().id,
      profile: "hd",
    },
    {
      publications: [publication],
      dataAssets: {
        schemaVersion: 1,
        workspaceId: fixture.workspaceId,
        assets: [],
        assetFamilies: [],
      },
    },
  );
  const assets: PlayoutOutputAsset[] = [];
  for (const { input } of candidate.layers) {
    for (const descriptor of nativePlayoutInput(input).document.fonts)
      if (!assets.some((entry) => entry.id === descriptor.id))
        assets.push({
          id: descriptor.id,
          revision: descriptor.revision,
          kind: "font",
          descriptor,
          sha256: "1".repeat(64),
          byteLength: 100,
        });
    for (const descriptor of nativePlayoutInput(input).document.assets)
      if (!assets.some((entry) => entry.id === descriptor.id))
        assets.push({
          id: descriptor.id,
          revision: descriptor.revision,
          kind: "image",
          descriptor,
          sha256:
            nativePlayoutInput(input)
              .document.assetFamilies.flatMap((family) => family.variants)
              .find(
                (variant) =>
                  variant.asset.id === descriptor.id &&
                  variant.asset.revision === descriptor.revision,
              )?.sha256 ?? "2".repeat(64),
          byteLength: 100,
        });
  }
  const prepared: PlayoutOutputPreparation = {
    id: randomUUID(),
    status: "candidate",
    createdAt: new Date().toISOString(),
    candidate,
    assets,
    digest: sha256(
      Buffer.from(playoutOutputPreparationPayload({ candidate, assets })),
    ),
  };
  const snapshot = takePlayoutOutputSnapshot(
    createPlayoutOutputSnapshot({
      workspaceId: fixture.workspaceId,
      projectId: project.id,
      profile: "hd",
    }),
    prepared,
  );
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
    sequence: 1,
    progress: 1,
    lease: {
      ...createPlayoutLease(),
      claimed: true,
      epoch: 1,
      holder: { actorId: "editor", controllerId: "main" },
      expiresAtMs: now + 20_000,
    },
    armedSequence: {
      id: sequence.id,
      revision: sequence.revision,
      projectRevision: project.revision,
    },
    desired: { hash, snapshot: structuredClone(snapshot) },
    observed: {
      hash,
      snapshot,
      sequence: 1,
      bootId: "boot-fixture",
      confirmedAtMs: now,
    },
    pendingCommandId: null,
    reconciliationRequired: false,
    renderer: {
      bootId: "boot-fixture",
      generation: 1,
      lastSeenAtMs: now,
      restored: true,
    },
    createdAtMs: now,
  };
  await storeSession(session, true);
  return session;
}

async function addWaitingCueItem(id = "urgent-waiting") {
  const saved = await saveCue((record) => {
    const item = newUsage(
      "cue",
      fixture.workspaceId,
      publication,
      id,
      "기다리는 긴급 항목",
    );
    item.parentId = "hold";
    item.data.values["title-field"] = "추가 당시 원천 문구";
    record.items.push(item);
  });
  const item = graphic(saved, id);
  const payload = {
    expectedRevision: project.revision,
    sequenceId: firstSequence().id,
    source: {
      kind: "cue",
      sourceItemId: id,
      expectedCuesheetRevision: saved.cuesheet.revision,
      expectedItemRevision: item.revision,
    },
    placement: {
      afterBlockId: block().id,
      parentBlockId: block().parentBlockId,
      trackId: block().trackId,
    },
  };
  const previewed = await request(
    "POST",
    `/playout-projects/${project.id}/urgent-preview`,
    payload,
  );
  expect(previewed.statusCode, previewed.body).toBe(200);
  const proposal = playoutUrgentPreviewResponseSchema.parse(previewed.json());
  expect(proposal.proposal).toMatchObject({
    kind: "waiting",
    reason: "no-space",
  });
  const added = await request(
    "POST",
    `/playout-projects/${project.id}/urgent-add`,
    { ...payload, reviewToken: proposal.reviewToken },
  );
  expect(added.statusCode, added.body).toBe(200);
  project = added.json<{ project: PlayoutProject }>().project;
  const entry = firstSequence().waiting?.find(
    (waiting) => waiting.sourceItemId === id,
  );
  if (!entry) throw Error("fixture waiting entry missing");
  return entry;
}

beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  const draft = await request("POST", "/drafts", { draft: fixture.draft });
  expect(draft.statusCode, draft.body).toBe(201);
  const released = await request(
    "POST",
    `/drafts/${fixture.draft.id}/publish`,
    { expectedRevision: 1 },
  );
  expect(released.statusCode, released.body).toBe(201);
  publication = released.json<{ publication: GraphicPublication }>()
    .publication;
  expect(
    (
      await request("POST", "/cuesheets", {
        id: "cue",
        title: "보도 큐시트",
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  const parent = newUsage(
    "cue",
    fixture.workspaceId,
    publication,
    "hold",
    "유지 그래픽",
  );
  parent.data.values["title-field"] = "기본 문구";
  const child: GraphicUsage = {
    ...structuredClone(parent),
    id: "child",
    parentId: "hold",
    title: "첫 항목",
  };
  const second: GraphicUsage = {
    ...structuredClone(child),
    id: "second",
    title: "두 번째 항목",
  };
  await saveCue((record) => {
    record.items = [
      newSection("cue", fixture.workspaceId, "section", "첫 꼭지"),
      parent,
      child,
      second,
    ];
  });
  const created = await request("POST", "/playout-projects", {
    id: "project",
    title: "리허설",
    outlet: "1TV",
    cuesheet: { id: "cue", expectedRevision: 2 },
    layout: {},
  });
  expect(created.statusCode, created.body).toBe(201);
  project = created.json<{ project: PlayoutProject }>().project;
});
afterAll(async () => {
  writeCueWorkflowWireCoverage("source");
  writeProjectWorkflowWireCoverage("source");
  await app.close();
  await pool.end();
});

describe("source review and selective project apply API", () => {
  it("reviews and applies reporter changes to a waiting cue item without replacing its seed or touching current output", async () => {
    const session = await seedObservedSession();
    const inserted = await addWaitingCueItem();
    const frozen = structuredClone(inserted);
    const originalSource = structuredClone(project.source);
    const originalBlocks = structuredClone(firstSequence().blocks);
    await saveCue((record) => {
      graphic(record, "urgent-waiting").data.values["title-field"] =
        "기자 최신 긴급 문구";
    });
    const reviewed = await review();
    const target = reviewed.review.blocks.find(
      (entry) => entry.sourceItemId === "urgent-waiting",
    );
    expect(target?.waiting).toBe(true);
    expect(
      target?.rows.find(
        (row) => row.facet.kind === "data" && row.facet.key === "title-field",
      )?.comparison,
    ).toBe("source-only");
    expect(reviewed.review.pendingCount).toBeGreaterThan(0);
    expect(
      reviewed.review.additions.some(
        (entry) => entry.sourceItemId === "urgent-waiting",
      ),
    ).toBe(false);
    const applied = await apply(
      body(
        reviewed,
        [{ facet: field("title-field"), choice: "source" }],
        "urgent-waiting",
      ),
    );
    expect(applied.statusCode, applied.body).toBe(200);
    const next = applied.json<{ project: PlayoutProject }>().project;
    const waiting = firstSequence(next).waiting?.find(
      (entry) => entry.id === frozen.id,
    );
    expect(nativePlayoutUsage(waiting?.usage).data.values["title-field"]).toBe(
      "기자 최신 긴급 문구",
    );
    expect(waiting?.sourceSeed).toEqual(frozen.sourceSeed);
    expect(waiting?.sourceItemRevision).toBe(frozen.sourceItemRevision);
    expect(nativePlayoutUsage(waiting?.usage).instance).toEqual(
      nativePlayoutUsage(frozen.usage).instance,
    );
    expect(waiting?.sourceCheckpoint?.acknowledgements).toHaveLength(1);
    expect(waiting).not.toHaveProperty("startGu");
    expect(waiting).not.toHaveProperty("widthGu");
    expect(firstSequence(next).blocks).toEqual(originalBlocks);
    expect(next.source).toEqual(originalSource);
    expect(await sessionDocument()).toEqual(session);
    expect(await actionCounts()).toMatchObject({
      receipts: 1,
      audits: 1,
      commands: 0,
    });
    const remaining = await review();
    expect(
      remaining.review.blocks
        .find((entry) => entry.blockId === frozen.id)
        ?.rows.find(
          (row) => row.facet.kind === "data" && row.facet.key === "title-field",
        )?.comparison,
    ).toBe("unchanged");
  });
  it("revalidates waiting usage publication exposure and retains the waiting item when its source is deleted", async () => {
    const session = await seedObservedSession();
    const inserted = await addWaitingCueItem();
    const saved = await saveCue((record) => {
      graphic(record, "urgent-waiting").title = "기자 변경 제목";
    });
    const item = graphic(saved, "urgent-waiting");
    item.instance.overrides = { "never-public": 80 };
    await pool.query(
      "UPDATE v2_authoring.cuesheet_items SET document=$3::jsonb WHERE workspace_id=$1 AND cuesheet_id='cue' AND id=$2",
      [fixture.workspaceId, item.id, JSON.stringify(item)],
    );
    const reviewed = await review();
    const before = await loadProject();
    const counts = await actionCounts();
    const invalid = await apply(
      body(
        reviewed,
        [
          {
            facet: { kind: "overrides", key: "never-public" },
            choice: "source",
          },
        ],
        "urgent-waiting",
      ),
    );
    expect(invalid.statusCode, invalid.body).toBe(422);
    expect(invalid.json().error.code).toBe("usage_invalid");
    expect(await loadProject()).toEqual(before);
    expect(await actionCounts()).toEqual(counts);
    item.instance.overrides = {};
    await pool.query(
      "UPDATE v2_authoring.cuesheet_items SET document=$3::jsonb WHERE workspace_id=$1 AND cuesheet_id='cue' AND id=$2",
      [fixture.workspaceId, item.id, JSON.stringify(item)],
    );
    await saveCue((record) => {
      record.items = record.items.filter(
        (entry) => entry.id !== "urgent-waiting",
      );
    });
    const deleted = await review();
    const target = deleted.review.blocks.find(
      (entry) => entry.blockId === inserted.id,
    );
    expect(target).toMatchObject({ state: "source-deleted", waiting: true });
    const refusal = await apply(
      body(
        deleted,
        [{ facet: { kind: "title" }, choice: "source" }],
        "urgent-waiting",
      ),
    );
    expect(refusal.statusCode, refusal.body).toBe(422);
    expect(refusal.json().error.code).toBe(
      "playout_source_structural_required",
    );
    expect(await loadProject()).toEqual(before);
    expect(await actionCounts()).toEqual(counts);
    expect(await sessionDocument()).toEqual(session);
  });
  it("reads a coherent baseline without writing checkpoints, operations, audit or commands", async () => {
    const beforeProject = await loadProject();
    const beforeCue = await cue();
    const beforeCounts = await actionCounts();
    const first = await review();
    const second = await review();
    expect(first.review.pendingCount).toBe(0);
    expect(first.token).toBe(second.token);
    expect(first.output).toMatchObject({
      blockIds: [],
      confirmed: false,
      lastConfirmedAtMs: null,
    });
    expect(first.output.serverNowMs).toBeGreaterThan(0);
    expect(await loadProject()).toEqual(beforeProject);
    expect(await cue()).toEqual(beforeCue);
    expect(await actionCounts()).toEqual(beforeCounts);
  });
  it("applies one source field while preserving title, other changes, geometry, provenance and neighboring blocks", async () => {
    await saveCue((record) => {
      const target = graphic(record);
      target.title = "기자 제목 수정";
      target.data.values["title-field"] = "기자 문구 수정";
      target.instance.overrides = { "title-color": "#222222" };
    });
    const reviewed = await review();
    expect(reviewed.review.pendingCount).toBeGreaterThanOrEqual(3);
    const response = await apply(
      body(reviewed, [{ facet: field("title-field"), choice: "source" }]),
    );
    expect(response.statusCode, response.body).toBe(200);
    const next = response.json<{ project: PlayoutProject; changed: boolean }>()
      .project;
    expect(response.json().changed).toBe(true);
    expect(
      nativePlayoutUsage(block("child", next).usage).data.values["title-field"],
    ).toBe("기자 문구 수정");
    expect(block("child", next).usage.title).toBe(block().usage.title);
    expect(nativePlayoutUsage(block("child", next).usage).instance).toEqual(
      nativePlayoutUsage(block().usage).instance,
    );
    expect(geometry(block("child", next))).toEqual(geometry(block()));
    expect(
      firstSequence(next).blocks.filter((target) => target.id !== block().id),
    ).toEqual(
      firstSequence().blocks.filter((target) => target.id !== block().id),
    );
    expect(next.source).toEqual(project.source);
    expect(next.revision).toBe(project.revision + 1);
    expect(
      block("child", next).sourceCheckpoint?.acknowledgements,
    ).toHaveLength(1);
    const history = await request(
      "GET",
      `/playout-projects/${project.id}/history`,
    );
    expect(history.statusCode, history.body).toBe(200);
    const recorded = history.json<{
      items: { action: string; actorId: string }[];
    }>().items;
    expect(recorded[0]).toMatchObject({
      action: "playout.source.apply",
      actorId: "editor",
    });
    expect(
      recorded.filter((entry) => entry.action === "playout.source.apply"),
    ).toHaveLength(1);
    const remaining = await review();
    expect(
      remaining.review.blocks
        .find((target) => target.sourceItemId === "child")
        ?.rows.find((row) => row.facet.kind === "title")?.comparison,
    ).toBe("source-only");
  });
  it("compares local conflicts and keeps or skips values without treating every current cue change as accepted", async () => {
    await editProject({
      kind: "block.text",
      sequenceId: firstSequence().id,
      blockId: block().id,
      fieldId: "title-field",
      value: "운영자 문구",
    });
    const projectOnly = await review();
    expect(
      projectOnly.review.blocks
        .find((target) => target.sourceItemId === "child")
        ?.rows.find(
          (row) => row.facet.kind === "data" && row.facet.key === "title-field",
        )?.comparison,
    ).toBe("project-only");
    await saveCue((record) => {
      graphic(record).data.values["title-field"] = "기자 문구";
      graphic(record).title = "기자 제목";
    });
    const conflict = await review();
    expect(
      conflict.review.blocks
        .find((target) => target.sourceItemId === "child")
        ?.rows.find(
          (row) => row.facet.kind === "data" && row.facet.key === "title-field",
        )?.comparison,
    ).toBe("conflict");
    const response = await apply(
      body(conflict, [
        { facet: field("title-field"), choice: "project" },
        { facet: { kind: "title" }, choice: "skip" },
      ]),
    );
    expect(response.statusCode, response.body).toBe(200);
    const next = response.json<{ project: PlayoutProject }>().project;
    expect(block("child", next).usage).toEqual(block().usage);
    expect(block("child", next).revision).toBe(block().revision + 1);
    const remaining = await review();
    expect(
      remaining.review.blocks
        .find((target) => target.sourceItemId === "child")
        ?.rows.find((row) => row.facet.kind === "title")?.comparison,
    ).toBe("source-only");
    expect(
      remaining.review.blocks
        .find((target) => target.sourceItemId === "child")
        ?.rows.find(
          (row) => row.facet.kind === "data" && row.facet.key === "title-field",
        )?.comparison,
    ).toBe("project-only");
  });
  it("rejects stale cue and project reviews with an atomic rollback", async () => {
    const reviewed = await review();
    await saveCue((record) => {
      graphic(record).data.values["title-field"] = "새 원천";
    });
    const beforeCounts = await actionCounts();
    expect(
      (
        await apply(
          body(reviewed, [{ facet: field("title-field"), choice: "source" }]),
        )
      ).statusCode,
    ).toBe(409);
    expect(await loadProject()).toEqual(project);
    const sourceReview = await review();
    await editProject({
      kind: "block.text",
      sequenceId: firstSequence().id,
      blockId: block().id,
      fieldId: "title-field",
      value: "새 프로젝트 문구",
    });
    const result = await apply(
      body(sourceReview, [{ facet: field("title-field"), choice: "source" }]),
    );
    expect(result.statusCode).toBe(409);
    expect(await loadProject()).toEqual(project);
    expect(await actionCounts()).toEqual(beforeCounts);
  });
  it("rejects a tampered review token even when numeric source/project revisions still match", async () => {
    const reviewed = await review();
    const token =
      reviewed.token === "0".repeat(64) ? "1".repeat(64) : "0".repeat(64);
    const response = await apply({
      ...body(reviewed, [{ facet: { kind: "title" }, choice: "source" }]),
      reviewToken: token,
    });
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().error.code).toBe("playout_source_review_stale");
    expect(await loadProject()).toEqual(project);
    expect(await actionCounts()).toMatchObject({
      receipts: 0,
      audits: 0,
      commands: 0,
    });
  });
  it("recovers concurrent identical writes and response loss without applying again, and rejects a changed payload under the same key", async () => {
    await saveCue((record) => {
      graphic(record).data.values["title-field"] = "한 번만 반영";
    });
    const reviewed = await review();
    const payload = body(reviewed, [
      { facet: field("title-field"), choice: "source" },
    ]);
    const key = randomUUID();
    const results = await Promise.all([
      apply(payload, key),
      apply(payload, key),
    ]);
    expect(results.map((result) => result.statusCode)).toEqual([200, 200]);
    expect(results[0]?.json()).toEqual(results[1]?.json());
    const recovered = await request(
      "GET",
      `/operations/playout.source.apply/${key}`,
    );
    expect(recovered.statusCode, recovered.body).toBe(200);
    expect(recovered.json()).toMatchObject({
      status: "committed",
      action: "playout.source.apply",
      key,
      result: results[0]?.json(),
    });
    expect((await apply(payload, key)).json()).toEqual(results[0]?.json());
    expect((await apply({ ...payload, blocks: [] }, key)).statusCode).toBe(409);
    expect(await actionCounts()).toMatchObject({
      receipts: 1,
      audits: 1,
      commands: 0,
    });
    expect((await loadProject()).revision).toBe(project.revision + 1);
  });
  it("applies a copied target independently without changing the original sequence or global snapshot", async () => {
    await editProject({
      kind: "sequence.duplicate",
      sequenceId: firstSequence().id,
      title: "긴급 순서",
    });
    const copied = project.sequences[1];
    if (!copied) throw Error("fixture copied sequence missing");
    await saveCue((record) => {
      graphic(record).data.values["title-field"] = "복사 시퀀스 문구";
    });
    const reviewed = await review(copied.id);
    const response = await apply(
      body(reviewed, [{ facet: field("title-field"), choice: "source" }]),
    );
    expect(response.statusCode, response.body).toBe(200);
    const next = response.json<{ project: PlayoutProject }>().project;
    expect(next.sequences[0]).toEqual(project.sequences[0]);
    expect(
      nativePlayoutUsage(block("child", next, copied.id).usage).data.values[
        "title-field"
      ],
    ).toBe("복사 시퀀스 문구");
    expect(next.source).toEqual(project.source);
    expect(geometry(block("child", next, copied.id))).toEqual(
      geometry(block("child", project, copied.id)),
    );
  });
  it("keeps legacy read fallback and skip-only requests as no-ops without adding a checkpoint", async () => {
    const legacy = structuredClone(project);
    for (const sequence of legacy.sequences)
      for (const target of sequence.blocks) delete target.sourceCheckpoint;
    await replaceProject(legacy);
    await saveCue((record) => {
      graphic(record).data.values["title-field"] = "미반영 원천";
    });
    const reviewed = await review();
    expect(await loadProject()).toEqual(legacy);
    const response = await apply(
      body(reviewed, [{ facet: field("title-field"), choice: "skip" }]),
    );
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ changed: false, accepted: [] });
    expect(response.json().project).toEqual(legacy);
    expect(await loadProject()).toEqual(legacy);
  });
  it("requires current write authority and preserves workspace scope on direct access and operation recovery", async () => {
    const reviewed = await review(undefined, "viewer");
    const payload = body(reviewed, [
      { facet: { kind: "title" }, choice: "source" },
    ]);
    expect((await apply(payload, randomUUID(), "viewer")).statusCode).toBe(403);
    expect(
      (await apply(payload, randomUUID(), "other-editor")).statusCode,
    ).toBe(403);
    const foreign = await seedWorkspace(pool);
    expect(
      (
        await request(
          "GET",
          `/playout-projects/${project.id}/source-review?sequenceId=${encodeURIComponent(firstSequence().id)}`,
          undefined,
          "editor",
          randomUUID(),
          foreign.base,
        )
      ).statusCode,
    ).toBe(404);
    const key = randomUUID();
    expect((await apply(payload, key)).statusCode).toBe(200);
    expect(
      (
        await request(
          "GET",
          `/operations/playout.source.apply/${key}`,
          undefined,
          "viewer",
        )
      ).statusCode,
    ).toBe(403);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect((await apply(payload, key)).statusCode).toBe(403);
    expect(
      (await request("GET", `/operations/playout.source.apply/${key}`))
        .statusCode,
    ).toBe(403);
  });
  it("rejects output semantic drift after review but ignores heartbeat-only metadata", async () => {
    await saveCue((record) => {
      graphic(record).data.values["title-field"] = "준비할 새 문구";
    });
    await seedObservedSession();
    const reviewed = await review();
    const session = await sessionDocument();
    session.revision++;
    if (session.renderer) session.renderer.lastSeenAtMs++;
    if (session.observed.confirmedAtMs !== null)
      session.observed.confirmedAtMs++;
    await storeSession(session);
    expect((await review()).token).toBe(reviewed.token);
    session.identity.runId = "different-run";
    await storeSession(session);
    const before = await actionCounts();
    const response = await apply(
      body(reviewed, [{ facet: field("title-field"), choice: "source" }]),
    );
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().error.code).toBe("playout_source_review_stale");
    expect(await loadProject()).toEqual(project);
    expect(await actionCounts()).toEqual(before);
  });
  it("guards no-session to new-session races instead of applying an old no-output review", async () => {
    await saveCue((record) => {
      graphic(record).data.values["title-field"] = "새 문구";
    });
    const reviewed = await review();
    await seedObservedSession();
    expect(
      (
        await apply(
          body(reviewed, [{ facet: field("title-field"), choice: "source" }]),
        )
      ).statusCode,
    ).toBe(409);
    expect(await loadProject()).toEqual(project);
  });
  it("rejects an open review after a different output frame has actually been acknowledged", async () => {
    await saveCue((record) => {
      graphic(record).data.values["title-field"] = "아직 반영하지 않은 문구";
    });
    const session = await seedObservedSession();
    const reviewed = await review();
    const cleared = cutPlayoutOutputSnapshot(session.observed.snapshot);
    const hash = sha256(Buffer.from(playoutOutputSnapshotKey(cleared)));
    session.sequence++;
    session.progress++;
    session.desired = { hash, snapshot: structuredClone(cleared) };
    session.observed = {
      ...session.observed,
      hash,
      snapshot: cleared,
      sequence: session.progress,
    };
    await storeSession(session);
    const now = await review();
    expect(now.output.blockIds).toEqual([]);
    expect(now.token).not.toBe(reviewed.token);
    const before = await actionCounts();
    const response = await apply(
      body(reviewed, [{ facet: field("title-field"), choice: "source" }]),
    );
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().error.code).toBe("playout_source_review_stale");
    expect(await loadProject()).toEqual(project);
    expect(await sessionDocument()).toEqual(session);
    expect(await actionCounts()).toEqual(before);
  });
  it("updates only the project for future TAKE and leaves the actual current output, command state and control lease intact", async () => {
    const before = await seedObservedSession();
    await saveCue((record) => {
      graphic(record).data.values["title-field"] = "다음 송출 문구";
    });
    const reviewed = await review();
    expect(reviewed.output.blockIds).toContain(block().id);
    const response = await apply(
      body(reviewed, [{ facet: field("title-field"), choice: "source" }]),
    );
    expect(response.statusCode, response.body).toBe(200);
    expect(
      nativePlayoutUsage(block("child", response.json().project).usage).data
        .values["title-field"],
    ).toBe("다음 송출 문구");
    expect(await sessionDocument()).toEqual(before);
    expect((await actionCounts())?.commands).toBe(0);
    expect(
      canonicalJson((await sessionDocument()).observed.snapshot),
    ).not.toContain("다음 송출 문구");
  });
  it("rejects invalid requests and rolls back unknown field decisions before saving project or operation results", async () => {
    const reviewed = await review();
    const payload = body(reviewed, [
      { facet: field("missing"), choice: "source" },
    ]);
    const result = await apply(payload);
    expect(result.statusCode, result.body).toBe(400);
    expect(
      (
        await apply({
          ...payload,
          input: { untrusted: "value" },
        } as PlayoutSourceApplyRequest)
      ).statusCode,
    ).toBe(400);
    expect(await loadProject()).toEqual(project);
    expect(await actionCounts()).toMatchObject({
      receipts: 0,
      audits: 0,
      commands: 0,
    });
  });
  it("fails closed when the current persisted item disagrees with its permanent identity ledger", async () => {
    await pool.query(
      "UPDATE v2_authoring.cuesheet_item_identities SET last_revision=last_revision+1 WHERE workspace_id=$1 AND cuesheet_id='cue' AND item_id='child'",
      [fixture.workspaceId],
    );
    const response = await request(
      "GET",
      `/playout-projects/${project.id}/source-review?sequenceId=${encodeURIComponent(firstSequence().id)}`,
    );
    expect(response.statusCode, response.body).toBe(503);
    expect(response.json().error.code).toBe("playout_source_integrity");
    expect(await loadProject()).toEqual(project);
    expect(await actionCounts()).toMatchObject({
      receipts: 0,
      audits: 0,
      commands: 0,
    });
  });
  it("revalidates public property exposure and rolls back invalid legacy source properties atomically", async () => {
    const record = await saveCue((current) => {
      graphic(current).title = "원천 변경";
    });
    const item = graphic(record);
    item.revision++;
    item.instance.overrides = { "never-public": 80 };
    await pool.query(
      "UPDATE v2_authoring.cuesheet_items SET document=$3::jsonb WHERE workspace_id=$1 AND cuesheet_id='cue' AND id=$2",
      [fixture.workspaceId, item.id, JSON.stringify(item)],
    );
    const reviewed = await review();
    const before = await actionCounts();
    const response = await apply(
      body(reviewed, [
        { facet: { kind: "overrides", key: "never-public" }, choice: "source" },
      ]),
    );
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json().error.code).toBe("usage_invalid");
    expect(await loadProject()).toEqual(project);
    expect(await actionCounts()).toEqual(before);
  });
  it("applies only explicit order positions atomically and retains all inputs/source while rejecting stale and invalid plans", async () => {
    await saveCue((record) => {
      const child = graphic(record),
        second = graphic(record, "second");
      record.items = [
        record.items[0] as CuesheetRecord["items"][number],
        graphic(record, "hold"),
        second,
        child,
      ];
    });
    const r = await review(),
      before = structuredClone(project),
      a = block(),
      b = block("second");
    const payload: PlayoutSourceApplyRequest = {
      ...body(r, []),
      blocks: [
        {
          blockId: a.id,
          replaceStructure: true,
          decisions: [{ facet: { kind: "order" }, choice: "source" }],
          placement: { startGu: b.startGu, trackId: a.trackId },
        },
        {
          blockId: b.id,
          replaceStructure: true,
          decisions: [{ facet: { kind: "order" }, choice: "source" }],
          placement: { startGu: a.startGu, trackId: b.trackId },
        },
      ],
    };
    const invalid = await apply({
      ...payload,
      blocks: payload.blocks.slice(0, 1),
    });
    expect(invalid.statusCode, invalid.body).toBe(422);
    expect(invalid.json().error.code).toBe("playout_source_structure_no_space");
    expect(await loadProject()).toEqual(before);
    expect((await apply(payload, randomUUID(), "viewer")).statusCode).toBe(403);
    const key = randomUUID(),
      accepted = await apply(payload, key);
    expect(accepted.statusCode, accepted.body).toBe(200);
    const changed = accepted.json<{ project: PlayoutProject }>().project;
    expect(block("child", changed).startGu).toBe(b.startGu);
    expect(block("second", changed).startGu).toBe(a.startGu);
    expect(block("hold", changed)).toEqual(block("hold", before));
    expect(changed.source).toEqual(before.source);
    expect(block("child", changed).usage).toEqual(a.usage);
    const replay = await apply(payload, key);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json().project).toEqual(changed);
    expect((await apply(payload)).statusCode).toBe(409);
    expect((await review()).review.pendingCount).toBe(0);
  });
  it("acknowledges a source deletion with project keep then explicitly removes it without changing other geometry", async () => {
    await saveCue((record) => {
      record.items = record.items.filter((i) => i.id !== "child");
    });
    const r = await review(),
      id = block().id,
      before = structuredClone(project);
    const keep: PlayoutSourceApplyRequest = {
      ...body(r, []),
      blocks: [{ blockId: id, decisions: [], deletion: "keep" }],
    };
    const accepted = await apply(keep);
    expect(accepted.statusCode, accepted.body).toBe(200);
    const kept = accepted.json<{ project: PlayoutProject }>().project;
    expect(block("child", kept).usage).toEqual(block("child", before).usage);
    expect(block("child", kept).sourceDeletedRevision).toBe(
      r.review.cuesheetRevision,
    );
    expect(kept.source).toEqual(before.source);
    const latest = await review();
    expect(
      latest.review.blocks.find((b) => b.blockId === id)?.deletionAcknowledged,
    ).toBe(true);
    const remaining = latest.review.pendingCount;
    expect(remaining).toBeLessThan(r.review.pendingCount);
    const removed = await apply({
      ...body(latest, []),
      blocks: [{ blockId: id, decisions: [], deletion: "remove" }],
    });
    expect(removed.statusCode, removed.body).toBe(200);
    expect(removed.json().project.sequences[0].blocks).toEqual(
      kept.sequences[0]?.blocks.filter((b) => b.id !== id),
    );
  });
  it("requires a distinct structural operation for order changes and source deletion", async () => {
    await saveCue((record) => {
      const child = graphic(record);
      const second = graphic(record, "second");
      record.items = [
        record.items[0] as CuesheetRecord["items"][number],
        graphic(record, "hold"),
        second,
        child,
      ];
    });
    const changedOrder = await review();
    const before = await actionCounts();
    const order = await apply(
      body(changedOrder, [{ facet: { kind: "order" }, choice: "source" }]),
    );
    expect(order.statusCode, order.body).toBe(422);
    expect(order.json().error.code).toBe("playout_source_structural_required");
    await saveCue((record) => {
      record.items = record.items.filter((item) => item.id !== "child");
    });
    const deleted = await review();
    expect(
      deleted.review.blocks.find((item) => item.sourceItemId === "child")
        ?.state,
    ).toBe("source-deleted");
    const deletion = await apply(
      body(deleted, [{ facet: { kind: "title" }, choice: "source" }]),
    );
    expect(deletion.statusCode, deletion.body).toBe(422);
    expect(deletion.json().error.code).toBe(
      "playout_source_structural_required",
    );
    expect(await loadProject()).toEqual(project);
    expect(await actionCounts()).toEqual(before);
  });
  it("requires design replacement review before applying fields from a different publication context", async () => {
    await seedPublication(
      prepareGraphicPublication(
        fixture.draft,
        fixture.draft.revision,
        publication.definition.revision + 1,
      ),
    );
    await saveCue((record) => {
      graphic(record).instance.definitionRef.revision++;
    });
    const reviewed = await review();
    expect(
      reviewed.review.blocks.find((item) => item.sourceItemId === "child")
        ?.design,
    ).toBe("replacement-required");
    const response = await apply(
      body(reviewed, [{ facet: field("title-field"), choice: "source" }]),
    );
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json().error.code).toBe(
      "playout_source_design_replacement_required",
    );
    expect(await loadProject()).toEqual(project);
    expect(await actionCounts()).toMatchObject({
      receipts: 0,
      audits: 0,
      commands: 0,
    });
  });
  it("fails closed on an invalid stored publication read without changing an append-only publication", async () => {
    await saveCue((record) => {
      graphic(record).data.values["title-field"] = "검사 대상 문구";
    });
    const reviewed = await review();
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
                      sql.includes(
                        "SELECT document FROM v2_authoring.publications",
                      ) &&
                      result.rows[0]
                    )
                      result.rows[0].document = { schemaVersion: 99 };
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
    const corruptReader = createApi({
      htmlValidator: fixtureHtmlValidator,
      pool: proxy,
      authenticate: fixtureAuthentication,
    });
    try {
      const response = await corruptReader.inject({
        method: "POST",
        url: `${fixture.base}/playout-projects/${project.id}/source-apply`,
        headers: {
          authorization: "Bearer fixture-editor",
          "idempotency-key": randomUUID(),
        },
        payload: body(reviewed, [
          { facet: field("title-field"), choice: "source" },
        ]),
      });
      expect(response.statusCode, response.body).toBe(503);
      expect(response.json().error.code).toBe("playout_source_integrity");
      expect(await loadProject()).toEqual(project);
      expect(await actionCounts()).toMatchObject({
        receipts: 0,
        audits: 0,
        commands: 0,
      });
    } finally {
      await corruptReader.close();
    }
  });
  it("validates coupled merged editor properties instead of accepting individually legal selected values", async () => {
    const staticInput = staticEditorOverrideFixture();
    staticInput.draft.workspaceId = fixture.workspaceId;
    staticInput.draft.id = "coupling-draft";
    staticInput.draft.graphicId = "coupling-graphic";
    const created = await request("POST", "/drafts", {
      draft: staticInput.draft,
    });
    expect(created.statusCode, created.body).toBe(201);
    // Publication verification with real files has its own integration suite.
    // Here the append-only synthetic fixture is validated before seeding it.
    const coupledPublication = prepareGraphicPublication(
      staticInput.draft,
      1,
      1,
    );
    await seedPublication(coupledPublication);
    const target = newUsage(
      "cue",
      fixture.workspaceId,
      coupledPublication,
      "coupled",
      "부분 서식",
    );
    target.instance.editorOverrides = {
      "name.bold": false,
      "name.fontWeight": 400,
    };
    const initial = await saveCue((record) => {
      record.items.push(target);
    });
    const initialized = await request("POST", "/playout-projects", {
      id: "coupled-project",
      title: "서식 검토",
      outlet: "1TV",
      cuesheet: { id: "cue", expectedRevision: initial.cuesheet.revision },
      layout: {},
    });
    expect(initialized.statusCode, initialized.body).toBe(201);
    project = initialized.json<{ project: PlayoutProject }>().project;
    await saveCue((record) => {
      graphic(record, "coupled").instance.editorOverrides = {
        "name.bold": true,
        "name.fontWeight": 700,
      };
    });
    const reviewed = await review();
    const before = await actionCounts();
    const response = await apply(
      body(
        reviewed,
        [
          {
            facet: { kind: "editorOverrides", key: "name.bold" },
            choice: "source",
          },
        ],
        "coupled",
      ),
    );
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json().error.code).toBe("usage_invalid");
    expect(await loadProject()).toEqual(project);
    expect(await actionCounts()).toEqual(before);
    const complete = await apply(
      body(
        reviewed,
        [
          {
            facet: { kind: "editorOverrides", key: "name.bold" },
            choice: "source",
          },
          {
            facet: { kind: "editorOverrides", key: "name.fontWeight" },
            choice: "source",
          },
        ],
        "coupled",
      ),
    );
    expect(complete.statusCode, complete.body).toBe(200);
    expect(
      nativePlayoutUsage(block("coupled", complete.json().project).usage)
        .instance.editorOverrides,
    ).toEqual({ "name.bold": true, "name.fontWeight": 700 });
  });
});

function designBody(
  reviewed: PlayoutSourceReviewResponse,
  sourceId = "child",
  keepKey = "",
) {
  const target = reviewed.review.blocks.find(
    (entry) => entry.sourceItemId === sourceId,
  );
  if (!target) throw Error("review target missing");
  return {
    ...body(reviewed, [], sourceId),
    blocks: [
      {
        blockId: target.blockId,
        replaceDesign: true,
        decisions: target.rows
          .filter((row) => row.requiresDesignReplacement)
          .map((row) => ({
            facet: row.facet,
            choice:
              "key" in row.facet && row.facet.key === keepKey
                ? ("project" as const)
                : ("source" as const),
          })),
      },
    ],
  };
}
async function publishSourceHtml(count: number) {
  const document = createHtmlDocument();
  document.html = '<h1 data-field="headline"></h1>';
  document.fields = [
    { id: "headline", key: "headline", label: "제목", type: "text" },
  ];
  document.values = { headline: "게시 기본 문구" };
  document.steps = Array.from({ length: count }, (_, i) => ({
    id: `step-${i}`,
    label: `단계 ${i + 1}`,
  }));
  const id = randomUUID();
  const created = await request("POST", "/catalog/html", {
    id,
    scope: "private",
    value: {
      kind: "html",
      title: "교체 HTML",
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
async function htmlSourceProject(withFollowing = false) {
  const pub = await publishSourceHtml(2);
  await saveCue((record) => {
    record.items = record.items.filter(
      (item) => item.id !== "child" && item.id !== "second",
    );
    record.items.push(
      htmlCuesheetUsageSchema.parse({
        schemaVersion: 1,
        kind: "html",
        workspaceId: fixture.workspaceId,
        cuesheetId: "cue",
        id: "html-child",
        revision: 1,
        title: "HTML 항목",
        parentId: null,
        ref: { id: pub.id, revision: pub.revision },
        htmlInputs: { headline: "원천 문구" },
        htmlStep: "step-0",
      }),
    );
  });
  if (withFollowing)
    await saveCue((record) => {
      record.items.push(
        newUsage(
          "cue",
          fixture.workspaceId,
          publication,
          "following",
          "다음 그래픽",
        ),
      );
    });
  const current = await cue();
  const created = await request("POST", "/playout-projects", {
    id: "html-project",
    title: "HTML 교체",
    outlet: "1TV",
    cuesheet: { id: "cue", expectedRevision: current.cuesheet.revision },
    layout: {},
  });
  expect(created.statusCode, created.body).toBe(201);
  project = created.json<{ project: PlayoutProject }>().project;
  return pub;
}
it("explicitly replaces a static publication while retaining a chosen project field and stable geometry, with one receipt on replay", async () => {
  await seedPublication(
    prepareGraphicPublication(
      fixture.draft,
      fixture.draft.revision,
      publication.definition.revision + 1,
    ),
  );
  await saveCue((record) => {
    graphic(record).instance.definitionRef.revision++;
    graphic(record).data.values["title-field"] = "큐시트 문구";
  });
  const before = structuredClone(project),
    reviewed = await review(),
    key = randomUUID(),
    payload = designBody(reviewed, "child", "title-field");
  const incomplete = structuredClone(payload);
  const incompleteBlock = incomplete.blocks[0];
  if (!incompleteBlock) throw Error("decision block missing");
  incompleteBlock.decisions = incompleteBlock.decisions.filter(
    (d) => d.facet.kind === "design",
  );
  expect((await apply(incomplete)).statusCode).toBe(422);
  expect(await loadProject()).toEqual(before);
  const result = await apply(payload, key);
  expect(result.statusCode, result.body).toBe(200);
  project = await loadProject();
  expect(
    nativePlayoutUsage(block().usage).instance.definitionRef.revision,
  ).toBe(publication.definition.revision + 1);
  expect(nativePlayoutUsage(block().usage).data.values).toEqual(
    nativePlayoutUsage(block("child", before).usage).data.values,
  );
  expect(geometry(block())).toEqual(geometry(block("child", before)));
  expect(project.source).toEqual(before.source);
  expect((await review()).review.pendingCount).toBe(0);
  expect((await apply(payload, key)).statusCode).toBe(200);
  expect(await actionCounts()).toMatchObject({
    receipts: 1,
    audits: 1,
    commands: 0,
  });
});
it("replaces an HTML source publication with exact steps and GU growth, preserving chosen text and frozen source", async () => {
  await htmlSourceProject();
  const before = structuredClone(project),
    pub = await publishSourceHtml(3);
  await saveCue((record) => {
    const item = record.items.find((i) => i.id === "html-child");
    if (!item || !("htmlInputs" in item)) throw Error("HTML item missing");
    item.ref = { id: pub.id, revision: pub.revision };
    item.htmlInputs.headline = "큐시트 새 문구";
    item.htmlStep = "step-2";
  });
  const reviewed = await review(),
    response = await apply(designBody(reviewed, "html-child", "headline"));
  expect(response.statusCode, response.body).toBe(200);
  project = await loadProject();
  const after = block("html-child"),
    old = block("html-child", before);
  expect(after).toMatchObject({
    id: old.id,
    startGu: old.startGu,
    trackId: old.trackId,
    parentBlockId: null,
    widthGu: 4,
    steps: pub.document.steps,
    usage: {
      kind: "html",
      ref: { id: pub.id, revision: pub.revision },
      htmlInputs: { headline: "원천 문구" },
      htmlStep: "step-2",
    },
  });
  expect(project.source).toEqual(before.source);
  expect(firstSequence().blocks.filter((b) => b.id !== after.id)).toEqual(
    firstSequence(before).blocks.filter((b) => b.id !== old.id),
  );
  expect((await review()).review.pendingCount).toBe(0);
  expect(await actionCounts()).toMatchObject({
    receipts: 1,
    audits: 1,
    commands: 0,
  });
});
it("rejects incompatible HTML project steps without saving or output commands", async () => {
  await htmlSourceProject();
  const pub = await publishSourceHtml(1);
  await saveCue((record) => {
    const item = record.items.find((i) => i.id === "html-child");
    if (!item || !("htmlInputs" in item)) throw Error("HTML item missing");
    item.ref = { id: pub.id, revision: pub.revision };
  });
  // A value retained from the old publication must be valid in the new one.
  const next = structuredClone(project),
    html = block("html-child", next);
  if (!("htmlStep" in html.usage)) throw Error("HTML block missing");
  html.usage.htmlStep = "step-1";
  next.revision++;
  await replaceProject(next);
  const latest = await review(),
    invalid = designBody(latest, "html-child");
  const invalidBlock = invalid.blocks[0];
  if (!invalidBlock) throw Error("decision block missing");
  const chosen = invalidBlock.decisions.find(
    (d) => d.facet.kind === "htmlStep",
  );
  if (!chosen) throw Error("step missing");
  chosen.choice = "project";
  expect((await apply(invalid)).statusCode).toBe(422);
  expect(await loadProject()).toEqual(next);
  expect(await actionCounts()).toMatchObject({
    receipts: 0,
    audits: 0,
    commands: 0,
  });
});

it("rejects publication step growth into the following block atomically", async () => {
  await htmlSourceProject(true);
  const before = structuredClone(project),
    pub = await publishSourceHtml(5);
  await saveCue((record) => {
    const item = record.items.find((i) => i.id === "html-child");
    if (!item || !("htmlInputs" in item)) throw Error("HTML item missing");
    item.ref = { id: pub.id, revision: pub.revision };
  });
  const response = await apply(designBody(await review(), "html-child"));
  expect(response.statusCode, response.body).toBe(422);
  expect(response.json().error.code).toBe("playout_source_design_no_space");
  expect(await loadProject()).toEqual(before);
  expect(await actionCounts()).toMatchObject({
    receipts: 0,
    audits: 0,
    commands: 0,
  });
});

it("requires separate structural review when a static source becomes HTML, including keep-project choices", async () => {
  const pub = await publishSourceHtml(2);
  await saveCue((record) => {
    const old = graphic(record);
    record.items = record.items.map((item) =>
      item.id !== old.id
        ? item
        : htmlCuesheetUsageSchema.parse({
            schemaVersion: 1,
            kind: "html",
            workspaceId: fixture.workspaceId,
            cuesheetId: "cue",
            id: old.id,
            revision: old.revision,
            title: old.title,
            parentId: old.parentId,
            ref: { id: pub.id, revision: pub.revision },
            htmlInputs: { headline: "HTML 문구" },
            htmlStep: "step-0",
          }),
    );
  });
  const before = structuredClone(project),
    payload = designBody(await review());
  for (const choice of ["source", "project"] as const) {
    const target = payload.blocks[0];
    if (!target) throw Error("decision block missing");
    for (const decision of target.decisions) decision.choice = choice;
    const response = await apply(payload);
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json().error.code).toBe(
      "playout_source_structural_required",
    );
  }
  expect(await loadProject()).toEqual(before);
  expect(await actionCounts()).toMatchObject({
    receipts: 0,
    audits: 0,
    commands: 0,
  });
});

describe("durable playout source news", () => {
  it("delivers successful source saves once per project/recipient and separates reading from application", async () => {
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='other-editor'",
      [fixture.workspaceId],
    );
    const second = await request("POST", "/playout-projects", {
      id: "backup-project",
      title: "백업 프로젝트",
      outlet: "1TV",
      cuesheet: { id: "cue", expectedRevision: 2 },
      layout: {},
    });
    expect(second.statusCode, second.body).toBe(201);
    const before = structuredClone(project);
    const source = await cue();
    graphic(source).data.values["title-field"] = "저장된 기자 수정";
    const body = {
      expectedRevision: source.cuesheet.revision,
      title: source.cuesheet.title,
      airDate: source.cuesheet.airDate,
      items: source.items,
    };
    const key = randomUUID();
    expect(
      (await request("PUT", "/cuesheets/cue", body, "editor", key)).statusCode,
    ).toBe(200);
    expect(
      (await request("PUT", "/cuesheets/cue", body, "editor", key)).statusCode,
    ).toBe(200);
    const news = await request("GET", "/playout-source-notifications");
    expect(news.statusCode, news.body).toBe(200);
    expect(news.json().items).toHaveLength(2);
    expect(
      news
        .json()
        .items.map((n: { projectId: string }) => n.projectId)
        .sort(),
    ).toEqual(["backup-project", "project"]);
    expect(
      (await request("GET", "/communication/unread")).json().sourceUnread,
    ).toBe(2);
    const notification = news
      .json()
      .items.find((n: { projectId: string }) => n.projectId === "project");
    const comparison = await review();
    expect(comparison.review.pendingCount).toBeGreaterThan(0);
    expect(
      (
        await request(
          "PUT",
          `/playout-source-notifications/${notification.id}/read`,
          {},
        )
      ).statusCode,
    ).toBe(200);
    expect(
      (await request("GET", "/communication/unread")).json().sourceUnread,
    ).toBe(1);
    expect((await review()).review).toEqual(comparison.review);
    expect(
      (await request("GET", `/playout-projects/${project.id}`)).json().project,
    ).toEqual(before);
    expect(
      (
        await request(
          "GET",
          `/playout-source-notifications?notificationId=${notification.id}`,
        )
      ).json().items[0].read,
    ).toBe(true);
    expect(
      (
        await request(
          "GET",
          "/playout-source-notifications",
          undefined,
          "other-editor",
        )
      )
        .json()
        .items.every((n: { read: boolean }) => !n.read),
    ).toBe(true);
    const oldCount = await pool.query(
      "SELECT count(*)::int AS n FROM v2_authoring.playout_source_notifications WHERE workspace_id=$1",
      [fixture.workspaceId],
    );
    const stale = await request("PUT", "/cuesheets/cue", body);
    expect(stale.statusCode).toBe(409);
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM v2_authoring.playout_source_notifications WHERE workspace_id=$1",
          [fixture.workspaceId],
        )
      ).rows,
    ).toEqual(oldCount.rows);
    expect((await actionCounts())?.commands).toBe(0);
  });
  it("hides other recipients and rechecks workspace and current edit grants for list/read/count", async () => {
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='other-editor'",
      [fixture.workspaceId],
    );
    await saveCue((record) => {
      graphic(record).data.values["title-field"] = "변경";
    });
    const own = (await request("GET", "/playout-source-notifications")).json()
      .items[0];
    expect(
      (
        await request(
          "GET",
          "/playout-source-notifications",
          undefined,
          "viewer",
        )
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await request(
          "PUT",
          `/playout-source-notifications/${own.id}/read`,
          {},
          "other-editor",
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await request(
          "GET",
          `/playout-source-notifications?notificationId=${own.id}`,
          undefined,
          "other-editor",
        )
      ).json().items,
    ).toEqual([]);
    const another = await seedWorkspace(pool);
    expect(
      (
        await request(
          "GET",
          `/playout-source-notifications?notificationId=${own.id}`,
          undefined,
          "editor",
          randomUUID(),
          another.base,
        )
      ).statusCode,
    ).toBe(403);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect(
      (await request("GET", "/communication/unread")).json().sourceUnread,
    ).toBe(0);
    expect(
      (await request("GET", "/playout-source-notifications")).statusCode,
    ).toBe(403);
    expect(
      (await request("PUT", `/playout-source-notifications/${own.id}/read`, {}))
        .statusCode,
    ).toBe(403);
  });
  it("pages stable deliveries and bulk reading never consumes a later save or applies its values", async () => {
    for (let n = 0; n < 51; n++)
      await saveCue((record) => {
        graphic(record).data.values["title-field"] = `저장 ${n}`;
      });
    const first = (
      await request("GET", "/playout-source-notifications?q=리허설&unread=true")
    ).json();
    expect(first.items).toHaveLength(50);
    expect(first.nextCursor).not.toBeNull();
    const previous = (
      await request(
        "GET",
        `/playout-source-notifications?before=${first.nextCursor}`,
      )
    ).json();
    expect(previous.items).toHaveLength(1);
    expect(previous.nextCursor).toBeNull();
    expect(
      first.items.some((n: { id: string }) => n.id === previous.items[0].id),
    ).toBe(false);
    await saveCue((record) => {
      graphic(record).data.values["title-field"] = "읽음 처리 중 새 수정";
    });
    const body = {
      through: first.readThrough,
      q: "리허설",
      projectId: "project",
    };
    expect(
      (await request("PUT", "/playout-source-notifications/read", body))
        .statusCode,
    ).toBe(200);
    expect(
      (await request("PUT", "/playout-source-notifications/read", body))
        .statusCode,
    ).toBe(200);
    const remaining = (
      await request("GET", "/playout-source-notifications?unread=true")
    ).json();
    expect(remaining.items).toHaveLength(1);
    expect(remaining.items[0].cuesheetRevision).toBe(54);
    expect(
      (
        await request("GET", "/playout-source-notifications?q=찾을수없음")
      ).json().items,
    ).toEqual([]);
    expect(
      (await request("GET", `/playout-projects/${project.id}`)).json().project,
    ).toEqual(project);
    expect((await actionCounts())?.commands).toBe(0);
  });
});

it("combines source and asset news while keeping current grants and independent read cutoffs", async () => {
  const target = {
    kind: "graphic",
    id: publication.definition.id,
    source: "publication",
    revision: publication.definition.revision,
  };
  const announcement = await request(
    "POST",
    "/communication/commands",
    {
      command: "create",
      target,
      kind: "announcement",
      title: "게시 그래픽 안내",
      body: "이 게시 버전의 사진을 확인하세요.",
      effectiveDate: null,
    },
    "other-editor",
  );
  expect(announcement.statusCode, announcement.body).toBe(403);
  const question = await request(
    "POST",
    "/communication/commands",
    {
      command: "create",
      target,
      kind: "question",
      title: "게시 그래픽 확인",
      body: "사진 변경이 필요한가요?",
      effectiveDate: null,
    },
    "viewer",
  );
  expect(question.statusCode, question.body).toBe(200);
  await saveCue((record) => {
    record.cuesheet.title = "통합 소식 조회";
  });
  const before = await loadProject();
  const first = await request("GET", "/communication/news");
  expect(first.statusCode, first.body).toBe(200);
  const data = first.json();
  expect(new Set(data.items.map((n: { type: string }) => n.type))).toEqual(
    new Set(["thread", "playout"]),
  );
  expect(
    data.items.every((n: { id: string }) =>
      /^(source|thread):[1-9]\d*$/.test(n.id),
    ),
  ).toBe(true);
  const detail = await request(
    "GET",
    `/communication/threads/${question.json().threadId}`,
  );
  const href = new URL(detail.json().context.href, "https://webcg.invalid");
  expect(href.pathname).toBe("/graphics/");
  expect(href.searchParams.get("source")).toBe("publication");
  expect(href.searchParams.get("resource")).toBe(target.id);
  expect(href.searchParams.get("revision")).toBe(String(target.revision));
  await saveCue((record) => {
    record.cuesheet.title = "조회 뒤 도착한 변경";
  });
  expect(
    (
      await request("PUT", "/communication/news/read", {
        through: data.through,
      })
    ).statusCode,
  ).toBe(200);
  const unread = (
    await request("GET", "/communication/news?unread=true")
  ).json();
  expect(unread.items).toHaveLength(1);
  expect(unread.items[0].type).toBe("playout");
  expect(await loadProject()).toEqual(before);
  expect(
    (await request("GET", "/communication/news", undefined, "viewer"))
      .json()
      .items.every((n: { type: string }) => n.type === "thread"),
  ).toBe(true);
  await pool.query(
    `UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='editor'`,
    [fixture.workspaceId],
  );
  const after = (await request("GET", "/communication/news")).json();
  expect(after.items).toHaveLength(1);
  expect(after.items[0].type).toBe("thread");
  expect(
    (
      await request(
        "GET",
        `/communication/news?item=${encodeURIComponent(unread.items[0].id)}`,
      )
    ).json().items,
  ).toEqual([]);
});

it("rejects corrupted historical source results against audit identity and revision on read and replay", async () => {
  const payload = body(await review(), []);
  const key = randomUUID();
  const made = await apply(payload, key);
  expect(made.statusCode, made.body).toBe(200);
  const original = made.json();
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
      await request("GET", `/operations/playout.source.apply/${key}`),
      await apply(payload, key),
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
  expect((await apply(payload, key)).json()).toEqual(original);
});

it("reports malformed stored source notification projections as 503 instead of input errors", async () => {
  await saveCue((record) => {
    graphic(record).data.values["title-field"] = "알림 검사";
  });
  expect(
    (await request("GET", "/playout-source-notifications")).json().items.length,
  ).toBeGreaterThan(0);
  await pool.query(
    "UPDATE v2_authoring.playout_preparations SET document=jsonb_set(document,'{title}','null'::jsonb) WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, project.id],
  );
  const response = await request("GET", "/playout-source-notifications");
  expect(response.statusCode, response.body).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
});

it("orders source delivery and standalone readThrough by commit", async () => {
  const snapshot = await pausedCommunicationDelivery(
    pool,
    fixture.workspaceId,
    () =>
      saveCue((record) => {
        record.cuesheet.title = "before cutoff";
      }),
    () => request("GET", "/playout-source-notifications"),
  );
  expect(snapshot.read.statusCode, snapshot.read.body).toBe(200);
  const through = snapshot.read.json().readThrough;
  expect(through).not.toBeNull();
  await saveCue((record) => {
    record.cuesheet.title = "after cutoff";
  });
  expect(
    (await request("PUT", "/playout-source-notifications/read", { through }))
      .statusCode,
  ).toBe(200);
  const remaining = (
    await request("GET", "/playout-source-notifications?unread=true")
  ).json().items;
  expect(remaining.length).toBeGreaterThan(0);
  expect(
    remaining.every(
      (item: { id: string }) => BigInt(item.id) > BigInt(through),
    ),
  ).toBe(true);
});
