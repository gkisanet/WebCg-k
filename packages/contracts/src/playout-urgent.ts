import { z } from "zod";
import { graphicUsageSchema, isCuesheetHtml } from "./authoring";
import { htmlCuesheetUsageSchema } from "./html-cuesheet";
import {
  assertPlayoutTracksEditable,
  defaultPlayoutTransitions,
  minimumPlayoutWidth,
  type PlayoutBlock,
  type PlayoutProject,
  type PlayoutSequence,
  type PlayoutStep,
  type PlayoutUrgentPlacement,
  playoutBlockSchema,
  playoutGuSchema,
  playoutProjectSchema,
  playoutSequenceSchema,
  playoutStepSchema,
  playoutUrgentPlacementSchema,
  playoutWaitingEntrySchema,
  playoutWaitingReasonSchema,
  validatePlayoutSequence,
} from "./playout";
import {
  playoutLayoutSection,
  playoutSourceOriginSchema,
  playoutSourceSeedSchema,
  readPlayoutSourceOrigin,
  validatePlayoutEntrySource,
} from "./playout-origin";
import { playoutSourceCheckpointSchema } from "./playout-source-review";
import {
  copyPlayoutUsage,
  playoutUsageReference,
  playoutUsageSchema,
} from "./playout-usage";
import { canonicalJson, graphicReferenceSchema, id, revision } from "./values";

const sourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("cue"),
    sourceItemId: id,
    expectedCuesheetRevision: revision.min(1),
    expectedItemRevision: revision.min(1),
  }),
  z.strictObject({
    kind: z.literal("publication"),
    definitionRef: graphicReferenceSchema,
  }),
  z.strictObject({
    kind: z.literal("html-publication"),
    definitionRef: graphicReferenceSchema,
  }),
]);
const waitingSourceSchema = z.strictObject({
  kind: z.literal("waiting"),
  waitingId: id,
});
const requestFields = {
  expectedRevision: revision.min(1),
  sequenceId: id,
  placement: playoutUrgentPlacementSchema,
  inputs: z
    .union([
      z.strictObject({
        title: graphicUsageSchema.shape.title.optional(),
        motionStep: id.nullable().optional(),
        values: graphicUsageSchema.shape.data.shape.values.optional(),
        overrides: graphicUsageSchema.shape.instance.shape.overrides.optional(),
        editorOverrides:
          graphicUsageSchema.shape.instance.shape.editorOverrides,
      }),
      z.strictObject({
        title: htmlCuesheetUsageSchema.shape.title.optional(),
        htmlInputs: htmlCuesheetUsageSchema.shape.htmlInputs.optional(),
        htmlStep: htmlCuesheetUsageSchema.shape.htmlStep.optional(),
      }),
    ])
    .optional(),
};
export const playoutUrgentPreviewRequestSchema = z.strictObject({
  ...requestFields,
  source: z.union([sourceSchema, waitingSourceSchema]),
});
export type PlayoutUrgentPreviewRequest = z.infer<
  typeof playoutUrgentPreviewRequestSchema
>;
export const playoutUrgentAddRequestSchema = z.strictObject({
  ...requestFields,
  source: sourceSchema,
  reviewToken: z.string().regex(/^[0-9a-f]{64}$/),
});
export type PlayoutUrgentAddRequest = z.infer<
  typeof playoutUrgentAddRequestSchema
>;
export const playoutWaitingPlaceRequestSchema = z.strictObject({
  expectedRevision: revision.min(1),
  sequenceId: id,
  waitingId: id,
  placement: playoutUrgentPlacementSchema,
  reviewToken: z.string().regex(/^[0-9a-f]{64}$/),
});
export type PlayoutWaitingPlaceRequest = z.infer<
  typeof playoutWaitingPlaceRequestSchema
>;
export const playoutUrgentProposalSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("placed"),
    schedulingMode: z.literal("manual").optional(),
    trackId: id,
    parentBlockId: id.nullable(),
    layoutSectionId: id.nullable(),
    startGu: playoutGuSchema,
    widthGu: playoutGuSchema.min(2),
  }),
  z.strictObject({
    kind: z.literal("waiting"),
    reason: playoutWaitingReasonSchema,
    requested: playoutUrgentPlacementSchema,
  }),
]);
export type PlayoutUrgentProposal = z.infer<typeof playoutUrgentProposalSchema>;
export const playoutUrgentPreviewResponseSchema = z
  .strictObject({
    expectedRevision: revision.min(1),
    sequenceId: id,
    title: graphicUsageSchema.shape.title,
    sourceOrigin: playoutSourceOriginSchema,
    usage: playoutUsageSchema,
    steps: z.array(playoutStepSchema).max(200),
    proposal: playoutUrgentProposalSchema,
    reviewToken: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .superRefine((response, context) => {
    if (
      response.title !== response.usage.title ||
      response.sourceOrigin.workspaceId !== response.usage.workspaceId ||
      (response.sourceOrigin.kind === "cue"
        ? response.sourceOrigin.cuesheetId !== response.usage.cuesheetId
        : canonicalJson(response.sourceOrigin.definitionRef) !==
          canonicalJson(playoutUsageReference(response.usage)))
    )
      context.addIssue({
        code: "custom",
        message: "긴급 추가 검토의 출처·입력 문맥이 일치하지 않습니다.",
      });
    if (
      response.proposal.kind === "placed" &&
      (response.proposal.widthGu < minimumPlayoutWidth(response.steps) ||
        response.proposal.startGu + response.proposal.widthGu > 100_000)
    )
      context.addIssue({
        code: "custom",
        path: ["proposal"],
        message: "검토한 GU 배치 범위가 올바르지 않습니다.",
      });
  });
export type PlayoutUrgentPreviewResponse = z.infer<
  typeof playoutUrgentPreviewResponseSchema
>;
export const playoutUrgentMaterialSchema = z
  .strictObject({
    usage: playoutUsageSchema,
    sourceOrigin: playoutSourceOriginSchema,
    sourceItemId: id.nullable(),
    sourceItemRevision: revision.min(1).nullable(),
    sourceSectionId: id.nullable(),
    sourceSeed: playoutSourceSeedSchema.optional(),
    sourceCheckpoint: playoutSourceCheckpointSchema.optional(),
    sourceDeletedRevision: revision.min(1).optional(),
    sourceStructure: playoutWaitingEntrySchema.shape.sourceStructure,
    steps: z.array(playoutStepSchema).max(200),
  })
  .superRefine((material, context) => {
    try {
      validatePlayoutEntrySource(material);
    } catch {
      context.addIssue({
        code: "custom",
        message: "긴급 추가 자료의 출처가 올바르지 않습니다.",
      });
    }
    if (material.sourceOrigin.kind === "cue" && !material.sourceSeed)
      context.addIssue({
        code: "custom",
        message: "새 큐시트 항목은 고정된 추가 기준이 필요합니다.",
      });
  });
export type PlayoutUrgentMaterial = z.infer<typeof playoutUrgentMaterialSchema>;

/** Pure placement proposal. No ripple, track creation, parent resize or output action. */
export function proposePlayoutUrgentPlacement(
  sequenceValue: PlayoutSequence,
  request: {
    placement: PlayoutUrgentPlacement;
    steps: PlayoutStep[];
    sourceParentItemId?: string | null;
    sourceSectionId?: string | null;
  },
): PlayoutUrgentProposal {
  const sequence = playoutSequenceSchema.parse(sequenceValue);
  validatePlayoutSequence(sequence);
  const placement = playoutUrgentPlacementSchema.parse(request.placement);
  const steps = z.array(playoutStepSchema).max(200).parse(request.steps);
  if (placement.schedulingMode === "manual") {
    if (
      placement.afterBlockId !== null ||
      placement.parentBlockId !== null ||
      placement.trackId !== null ||
      placement.startGu !== undefined
    )
      throw new Error("timeline_invalid");
    return {
      kind: "placed",
      schedulingMode: "manual",
      trackId: "manual-html",
      parentBlockId: null,
      layoutSectionId: null,
      startGu: 0,
      widthGu: minimumPlayoutWidth(steps),
    };
  }
  if (new Set(steps.map((step) => step.id)).size !== steps.length)
    throw new Error("timeline_invalid");
  const waiting = (
    reason: z.infer<typeof playoutWaitingReasonSchema>,
  ): PlayoutUrgentProposal => ({
    kind: "waiting",
    reason,
    requested: placement,
  });
  const byId = new Map(sequence.blocks.map((block) => [block.id, block]));
  const anchor = placement.afterBlockId
    ? byId.get(placement.afterBlockId)
    : undefined;
  if (placement.afterBlockId && !anchor) return waiting("anchor-missing");
  let parentId = placement.parentBlockId;
  if (request.sourceParentItemId !== undefined) {
    if (request.sourceParentItemId === null) {
      if (parentId !== null) return waiting("parent-range");
    } else {
      const candidates = sequence.blocks.filter((block) => {
        const origin = readPlayoutSourceOrigin(block);
        return (
          origin.kind === "cue" &&
          origin.sourceItemId === request.sourceParentItemId &&
          playoutLayoutSection(block) === request.sourceSectionId
        );
      });
      if (parentId !== null) {
        if (!candidates.some((block) => block.id === parentId))
          return waiting("parent-missing");
      } else {
        if (candidates.length === 0) return waiting("parent-missing");
        if (candidates.length > 1) return waiting("parent-ambiguous");
        parentId = candidates[0]?.id ?? null;
      }
    }
  }
  const parent = parentId ? byId.get(parentId) : undefined;
  if (parentId && !parent) return waiting("parent-missing");
  if (anchor && anchor.id !== parentId && anchor.parentBlockId !== parentId)
    return waiting("parent-range");
  const parentTrackIndex = parent
    ? sequence.tracks.findIndex((track) => track.id === parent.trackId)
    : -1;
  const trackId =
    placement.trackId ??
    (anchor && anchor.id !== parentId
      ? anchor.trackId
      : sequence.tracks[parentTrackIndex + 1]?.id);
  if (!trackId || !sequence.tracks.some((track) => track.id === trackId))
    return waiting("track-missing");
  if (sequence.tracks.find((track) => track.id === trackId)?.locked)
    throw new Error("timeline_track_locked");
  if (parent && parent.trackId === trackId) return waiting("parent-range");
  const widthGu = minimumPlayoutWidth(steps);
  const lower = parent ? parent.startGu + sequence.layout.paddingGu : 0;
  const upper = parent
    ? parent.startGu + parent.widthGu - sequence.layout.paddingGu
    : 100_000;
  const onTrack = sequence.blocks.filter((block) => block.trackId === trackId);
  const siblings = onTrack.filter((block) => block.parentBlockId === parentId);
  const lastEnd = siblings.reduce(
    (end, block) =>
      Math.max(end, block.startGu + block.widthGu + sequence.layout.gapGu),
    lower,
  );
  const startGu =
    placement.startGu ??
    (anchor && anchor.id !== parentId
      ? anchor.startGu + anchor.widthGu + sequence.layout.gapGu
      : anchor
        ? lower
        : lastEnd);
  if (
    startGu < lower ||
    startGu + widthGu > upper ||
    startGu + widthGu > 100_000
  )
    return waiting(parent ? "parent-range" : "no-space");
  if (
    onTrack.some(
      (block) =>
        startGu < block.startGu + block.widthGu + sequence.layout.gapGu &&
        startGu + widthGu + sequence.layout.gapGu > block.startGu,
    )
  )
    return waiting("no-space");
  return {
    kind: "placed",
    trackId,
    parentBlockId: parentId,
    layoutSectionId: parent
      ? playoutLayoutSection(parent)
      : anchor
        ? playoutLayoutSection(anchor)
        : (request.sourceSectionId ?? null),
    startGu,
    widthGu,
  };
}

function materialPlacement(material: PlayoutUrgentMaterial) {
  if (material.sourceOrigin.kind !== "cue") return {};
  if (material.sourceStructure)
    return {
      sourceParentItemId: material.sourceStructure.parentSourceItemId,
      sourceSectionId: material.sourceStructure.sourceSectionId,
    };
  const parent = material.sourceSeed?.facets.find(
    (entry) => entry.facet.kind === "parent",
  )?.cell;
  if (
    parent?.state !== "value" ||
    (parent.value !== null && typeof parent.value !== "string")
  )
    throw new Error("timeline_source_seed");
  return {
    sourceParentItemId: parent.value,
    sourceSectionId: material.sourceSectionId,
  };
}
function bump(value: number) {
  if (value === Number.MAX_SAFE_INTEGER) throw new Error("revision_exhausted");
  return value + 1;
}
function projectTarget(
  projectValue: unknown,
  expectedRevision: number,
  sequenceId: string,
) {
  const project = playoutProjectSchema.parse(projectValue);
  if (project.revision !== expectedRevision)
    throw new Error("revision_conflict");
  const sequence = project.sequences.find((entry) => entry.id === sequenceId);
  if (!sequence) throw new Error("timeline_invalid");
  validatePlayoutSequence(sequence);
  for (const entry of [...sequence.blocks, ...(sequence.waiting ?? [])]) {
    const origin = readPlayoutSourceOrigin(entry);
    if (
      origin.workspaceId !== project.workspaceId ||
      (origin.kind === "cue" && origin.cuesheetId !== project.source.cuesheetId)
    )
      throw new Error("workspace_mismatch");
  }
  return { project, sequence };
}
function blockFromMaterial(
  material: PlayoutUrgentMaterial,
  blockId: string,
  blockRevision: number,
  proposal: Extract<PlayoutUrgentProposal, { kind: "placed" }>,
): PlayoutBlock {
  const { sourceStructure: _structure, ...stored } = material;
  return playoutBlockSchema.parse({
    ...stored,
    ...(proposal.schedulingMode
      ? { schedulingMode: proposal.schedulingMode }
      : {}),
    id: blockId,
    revision: blockRevision,
    layoutSectionId: proposal.layoutSectionId,
    parentBlockId: proposal.parentBlockId,
    trackId: proposal.trackId,
    startGu: proposal.startGu,
    widthGu: proposal.widthGu,
    transitions: defaultPlayoutTransitions(),
    usage: { ...material.usage, id: blockId, parentId: proposal.parentBlockId },
  });
}

/** Service validates exact publications/assets and binds a fresh preview token first. */
export function insertPlayoutUrgentEntry(
  projectValue: unknown,
  request: {
    expectedRevision: number;
    sequenceId: string;
    material: PlayoutUrgentMaterial;
    placement: PlayoutUrgentPlacement;
  },
  nextId: () => string,
): {
  project: PlayoutProject;
  entryId: string;
  proposal: PlayoutUrgentProposal;
} {
  const { project, sequence } = projectTarget(
    projectValue,
    request.expectedRevision,
    request.sequenceId,
  );
  const beforeSequence = playoutSequenceSchema.parse(sequence);
  const material = playoutUrgentMaterialSchema.parse(request.material);
  if (
    request.placement.schedulingMode === "manual" &&
    !isCuesheetHtml(material.usage)
  )
    throw new Error("timeline_invalid");
  if (
    material.usage.workspaceId !== project.workspaceId ||
    (material.sourceOrigin.kind === "cue" &&
      material.sourceOrigin.cuesheetId !== project.source.cuesheetId)
  )
    throw new Error("workspace_mismatch");
  if (
    material.sourceOrigin.kind === "cue" &&
    [...sequence.blocks, ...(sequence.waiting ?? [])].some(
      (entry) =>
        canonicalJson(readPlayoutSourceOrigin(entry)) ===
        canonicalJson(material.sourceOrigin),
    )
  )
    throw new Error("playout_urgent_source_duplicate");
  const proposal = proposePlayoutUrgentPlacement(sequence, {
    placement: request.placement,
    steps: material.steps,
    ...materialPlacement(material),
  });
  const entryId = id.parse(nextId());
  material.usage = copyPlayoutUsage(material.usage, entryId, null, nextId);
  if (proposal.kind === "placed")
    sequence.blocks.push(blockFromMaterial(material, entryId, 1, proposal));
  else
    sequence.waiting = [
      ...(sequence.waiting ?? []),
      playoutWaitingEntrySchema.parse({
        ...material,
        id: entryId,
        revision: 1,
        requested: proposal.requested,
        reason: proposal.reason,
      }),
    ];
  assertPlayoutTracksEditable(beforeSequence, sequence);
  validatePlayoutSequence(sequence);
  sequence.revision = bump(sequence.revision);
  project.revision = bump(project.revision);
  return { project: playoutProjectSchema.parse(project), entryId, proposal };
}

/** Placement uses the stored frozen material; no silent refresh from its source. */
export function placePlayoutWaitingEntry(
  projectValue: unknown,
  request: {
    expectedRevision: number;
    sequenceId: string;
    waitingId: string;
    placement: PlayoutUrgentPlacement;
  },
): {
  project: PlayoutProject;
  entryId: string;
  proposal: Extract<PlayoutUrgentProposal, { kind: "placed" }>;
} {
  const { project, sequence } = projectTarget(
    projectValue,
    request.expectedRevision,
    request.sequenceId,
  );
  const beforeSequence = playoutSequenceSchema.parse(sequence);
  const entry = sequence.waiting?.find(
    (value) => value.id === request.waitingId,
  );
  if (!entry) throw new Error("timeline_invalid");
  const {
    id: _entryId,
    revision: _entryRevision,
    reason: _reason,
    requested: _requested,
    ...material
  } = entry;
  const parsed = playoutUrgentMaterialSchema.parse(material);
  const proposal = proposePlayoutUrgentPlacement(sequence, {
    placement: request.placement,
    steps: parsed.steps,
    ...materialPlacement(parsed),
  });
  if (proposal.kind !== "placed") throw new Error("playout_urgent_no_space");
  sequence.blocks.push(
    blockFromMaterial(parsed, entry.id, bump(entry.revision), proposal),
  );
  sequence.waiting = sequence.waiting?.filter((value) => value.id !== entry.id);
  assertPlayoutTracksEditable(beforeSequence, sequence);
  validatePlayoutSequence(sequence);
  sequence.revision = bump(sequence.revision);
  project.revision = bump(project.revision);
  return {
    project: playoutProjectSchema.parse(project),
    entryId: entry.id,
    proposal,
  };
}
