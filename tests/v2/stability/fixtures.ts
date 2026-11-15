import { createHash } from "node:crypto";
import {
  buildPlayoutOutputCandidate,
  createPlayoutOutputSnapshot,
  createPlayoutSequence,
  type GraphicUsage,
  type PlayoutMonitorDetail,
  type PlayoutProject,
  playoutLayoutSchema,
  playoutOutputPreparationPayload,
  playoutOutputSnapshotKey,
  prepareGraphicPublication,
  takePlayoutOutputSnapshot,
} from "@webcg/contracts";
import { buildPgmWatchFrame } from "../../../apps/studio/src/features/playout/pgm-watch-model";
import {
  authoringFixture,
  authoringRect,
  emptyAuthoringDraft,
} from "../fixtures/authoring";
export const workspace = "stability-workspace",
  actor = "stability-actor";
function projectFor(usage: GraphicUsage): PlayoutProject {
  let serial = 0;
  return {
    schemaVersion: 2,
    workspaceId: workspace,
    id: "stability-project",
    title: "안정성 송출 프로젝트",
    revision: 1,
    programId: null,
    outlet: "1TV",
    airDate: null,
    status: "preparing",
    createdAt: "2026-10-08T00:00:00.000Z",
    updatedAt: "2026-10-08T00:00:00.000Z",
    source: {
      cuesheetId: usage.cuesheetId,
      title: "검증 큐시트",
      revision: 1,
      capturedAt: "2026-10-08T00:00:00.000Z",
      items: [usage],
    },
    sequences: [
      createPlayoutSequence(
        [usage],
        playoutLayoutSchema.parse({}),
        () => `stability-${++serial}`,
        undefined,
        "검증 시퀀스",
      ),
    ],
  };
}
export function editorFixture() {
  const { publication, usage } = authoringFixture();
  publication.workspaceId = usage.workspaceId = workspace;
  usage.title = "검증 문구";
  usage.data.values["title-field"] = "저장된 검증 문구";
  const field = publication.definition.base.fields.find(
    (f) => f.id === "title-field",
  );
  if (!field) throw Error("Missing text field");
  field.label = "제목";
  return { project: projectFor(usage), publication };
}
export function monitorFixture() {
  const draft = emptyAuthoringDraft(workspace, "고정 사각형");
  draft.scene.elements.push(authoringRect());
  const publication = prepareGraphicPublication(draft, 1, 1);
  const usage: GraphicUsage = {
    schemaVersion: 1,
    workspaceId: workspace,
    cuesheetId: "cue",
    id: "item",
    revision: 1,
    title: "고정 사각형",
    parentId: null,
    instance: {
      id: "instance",
      revision: 1,
      definitionRef: { id: publication.definition.id, revision: 1 },
      variantId: null,
      overrides: {},
    },
    data: { revision: 1, values: {} },
  };
  const project = projectFor(usage),
    sequence = project.sequences[0],
    block = sequence?.blocks[0];
  if (!sequence || !block) throw Error("Missing fixture block");
  const candidate = buildPlayoutOutputCandidate(
    project,
    {
      expectedRevision: 1,
      sequenceId: sequence.id,
      blockId: block.id,
      profile: "hd",
    },
    {
      publications: [publication],
      dataAssets: {
        schemaVersion: 1,
        workspaceId: workspace,
        assets: [],
        assetFamilies: [],
      },
    },
  );
  const snapshot = takePlayoutOutputSnapshot(
    createPlayoutOutputSnapshot({
      workspaceId: workspace,
      projectId: project.id,
      profile: "hd",
    }),
    {
      id: "preparation",
      createdAt: project.createdAt,
      status: "candidate",
      candidate,
      assets: [],
      digest: createHash("sha256")
        .update(playoutOutputPreparationPayload({ candidate, assets: [] }))
        .digest("hex"),
    },
  );
  const detail: PlayoutMonitorDetail = {
    workspaceId: workspace,
    serverNowMs: 50000,
    observation: {
      identity: {
        workspaceId: workspace,
        projectId: project.id,
        sessionId: "session",
        runId: "run",
        outputId: "output",
        profile: "hd",
        kind: "rehearsal",
        bindingRevision: 1,
      },
      sessionRevision: 1,
      project: {
        id: project.id,
        title: project.title,
        outlet: "1TV",
        programId: null,
        airDate: null,
        sourceCuesheetId: "cue",
      },
      progress: 1,
      issuedSequence: 1,
      confirmation: {
        state: "confirmed",
        reason: null,
        lastConfirmedAtMs: 50000,
      },
      observed: {
        hash: createHash("sha256")
          .update(playoutOutputSnapshotKey(snapshot))
          .digest("hex"),
        sequence: 1,
        bootId: "boot",
        layerCount: 1,
      },
      pending: null,
    },
    snapshot,
  };
  return buildPgmWatchFrame(
    [{ detail, serverNowMs: 50000, receivedAtMs: 1, roundTripMs: 0 }],
    { workspaceId: workspace, outlet: "1TV", nowMs: 1 },
  );
}
