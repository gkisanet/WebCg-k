import { createHash } from "node:crypto";
import {
  buildPlayoutOutputCandidate,
  createPlayoutSequence,
  type GraphicUsage,
  type PlayoutProject,
  parsePlayoutOutputPreparation,
  playoutLayoutSchema,
  playoutOutputPreparationPayload,
  prepareGraphicPublication,
} from "@webcg/contracts";
import { newUsage } from "../../../apps/studio/src/services/usage";
import { nativeMotionStepFixture } from "./native-motion-step";

/** Pure immutable candidates; never enable product motion publishing. */
export function nativeMotionSessionFixture() {
  const workspaceId = "motion-session-space";
  const { draft, publication } = nativeMotionStepFixture(workspaceId);
  const staticDraft = structuredClone(draft);
  staticDraft.graphicId = "static-design";
  if (!staticDraft.editorSource) throw Error("fixture source missing");
  delete staticDraft.editorSource.document.motion;
  const staticPublication = prepareGraphicPublication(staticDraft, 1, 1);
  const parent = newUsage(
    "cue",
    workspaceId,
    staticPublication,
    "parent",
    "배경",
  );
  const animated = newUsage(
    "cue",
    workspaceId,
    publication,
    "animated",
    "모션",
  );
  animated.parentId = parent.id;
  const other = newUsage(
    "cue",
    workspaceId,
    staticPublication,
    "other",
    "독립",
  );
  const items = [parent, animated, other];
  let id = 0;
  const sequence = createPlayoutSequence(
    items,
    playoutLayoutSchema.parse({}),
    () => `session-${++id}`,
    undefined,
    "모션 세션",
  );
  const project: PlayoutProject = {
    schemaVersion: 2,
    id: "project",
    workspaceId,
    programId: null,
    title: "모션 세션",
    revision: 1,
    outlet: "1TV",
    airDate: null,
    status: "preparing",
    createdAt: "2026-10-09T00:00:00.000Z",
    updatedAt: "2026-10-09T00:00:00.000Z",
    source: {
      cuesheetId: "cue",
      title: "큐시트",
      revision: 1,
      capturedAt: "2026-10-09T00:00:00.000Z",
      items,
    },
    sequences: [sequence],
  };
  const block = (sourceId = "animated") => {
    const found = sequence.blocks.find(
      (block) => block.sourceItemId === sourceId,
    );
    if (!found || "kind" in found.usage)
      throw Error("fixture native block missing");
    return found as typeof found & { usage: GraphicUsage };
  };
  let preparation = 0;
  const prepare = (sourceId = "animated", profile: "hd" | "uhd" = "hd") => {
    const candidate = buildPlayoutOutputCandidate(
      project,
      {
        expectedRevision: project.revision,
        sequenceId: sequence.id,
        blockId: block(sourceId).id,
        profile,
      },
      {
        publications: [publication, staticPublication],
        dataAssets: {
          schemaVersion: 1,
          workspaceId,
          assets: [],
          assetFamilies: [],
        },
      },
    );
    const payload = { candidate, assets: [] };
    return parsePlayoutOutputPreparation({
      ...payload,
      id: `preparation-${++preparation}`,
      status: "candidate",
      createdAt: "2026-10-09T00:00:00.000Z",
      digest: createHash("sha256")
        .update(playoutOutputPreparationPayload(payload))
        .digest("hex"),
    });
  };
  return { project, sequence, block, prepare, publication, staticPublication };
}
