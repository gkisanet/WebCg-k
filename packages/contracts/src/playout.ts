import { z } from "zod";
import {
  type CuesheetItem,
  cuesheetItemSchema,
  type GraphicUsage,
  graphicUsageSchema,
  isCuesheetHtml,
  isCuesheetSection,
} from "./authoring";
import { htmlValueSchema } from "./html-cuesheet";
import {
  playoutLayoutSection,
  playoutSourceOriginSchema,
  playoutSourceSeedSchema,
  validatePlayoutEntrySource,
} from "./playout-origin";
import {
  createPlayoutSourceCheckpoint,
  playoutSourceCheckpointSchema,
} from "./playout-source-review";
import { copyPlayoutUsage, playoutUsageSchema } from "./playout-usage";
import { canonicalJson } from "./values";

const id = z
  .string()
  .min(1)
  .max(160)
  .refine((s) => !s.includes("\0"));
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
/** GU is an integer layout coordinate, independent of seconds, fps and display zoom. */
export const playoutGuSchema = z.number().int().min(0).max(100_000);
const title = z.string().trim().min(1).max(160);
export const playoutLayoutSchema = z.strictObject({
  unit: z.literal("gu").default("gu"),
  gapGu: playoutGuSchema.min(1).max(100).default(1),
  paddingGu: playoutGuSchema.min(1).max(100).default(1),
  blockGu: z.literal(2).default(2),
});
export const playoutStepSchema = z.strictObject({ id, label: title });
export type PlayoutStep = z.infer<typeof playoutStepSchema>;
/** Default starts: 0, 2, 3, … GU. Explicit dividers override them; the last cell fills the block. */
export function playoutStepCells(
  steps: PlayoutStep[],
  boundariesGu?: number[],
  widthGu = minimumPlayoutWidth(steps, boundariesGu),
) {
  const starts = [0, ...(boundariesGu ?? steps.slice(1).map((_, i) => i + 2))];
  return steps.map((step, index) => ({
    ...step,
    offsetGu: starts[index] ?? 0,
    widthGu: (starts[index + 1] ?? widthGu) - (starts[index] ?? 0),
  }));
}
export function minimumPlayoutWidth(
  steps: PlayoutStep[],
  boundariesGu?: number[],
) {
  return Math.max(
    2,
    boundariesGu ? (boundariesGu.at(-1) ?? 0) + 1 : steps.length + 1,
  );
}
export const playoutStepBoundariesSchema = z
  .array(playoutGuSchema.min(1))
  .max(199);
/** Offsets belong to the block; moving it carries every divider with it. */
export function validatePlayoutStepBoundaries(block: {
  steps: PlayoutStep[];
  stepBoundariesGu?: number[];
  widthGu: number;
}) {
  const boundaries = block.stepBoundariesGu;
  if (boundaries === undefined) return;
  if (
    boundaries.length !== Math.max(0, block.steps.length - 1) ||
    boundaries.some(
      (at, i) =>
        !Number.isInteger(at) ||
        at <= (boundaries[i - 1] ?? 0) ||
        at >= block.widthGu,
    )
  )
    throw new Error("timeline_invalid");
}
export type PlayoutLayout = z.infer<typeof playoutLayoutSchema>;
export const playoutTransitionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("cut") }),
  z.strictObject({ kind: z.literal("builtin") }),
  z.strictObject({
    kind: z.literal("fade"),
    durationMs: z.number().int().min(50).max(5000),
  }),
]);
export const playoutTransitionsSchema = z.strictObject({
  in: playoutTransitionSchema,
  out: playoutTransitionSchema,
});
export type PlayoutTransitions = z.infer<typeof playoutTransitionsSchema>;
/** Materialize defaults only for new blocks; parsing never rewrites old projects. */
export function defaultPlayoutTransitions(motion?: {
  in: boolean;
  out: boolean;
}): PlayoutTransitions {
  return {
    in: motion?.in ? { kind: "builtin" } : { kind: "fade", durationMs: 300 },
    out: motion?.out ? { kind: "builtin" } : { kind: "fade", durationMs: 300 },
  };
}
export const playoutMarkerSchema = z.strictObject({
  id,
  gu: playoutGuSchema,
  label: title,
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  note: z.string().max(2000).default(""),
});
export type PlayoutMarker = z.infer<typeof playoutMarkerSchema>;
export const playoutRangeSchema = z
  .strictObject({
    inGu: playoutGuSchema.nullable(),
    outGu: playoutGuSchema.nullable(),
  })
  .refine(
    (value) =>
      value.inGu === null || value.outGu === null || value.inGu < value.outGu,
    "구간 OUT은 IN보다 뒤에 있어야 합니다.",
  );
const sourceFields = {
  sourceItemId: id.nullable(),
  sourceItemRevision: revision.nullable(),
  sourceOrigin: playoutSourceOriginSchema.optional(),
  sourceSeed: playoutSourceSeedSchema.optional(),
  sourceCheckpoint: playoutSourceCheckpointSchema.optional(),
  sourceSectionId: id.nullable(),
  sourceDeletedRevision: revision.optional(),
};
export const playoutUrgentPlacementSchema = z.strictObject({
  schedulingMode: z.literal("manual").optional(),
  afterBlockId: id.nullable(),
  parentBlockId: id.nullable(),
  trackId: id.nullable(),
  startGu: playoutGuSchema.optional(),
});
export type PlayoutUrgentPlacement = z.infer<
  typeof playoutUrgentPlacementSchema
>;
export const playoutWaitingReasonSchema = z.enum([
  "no-space",
  "parent-missing",
  "parent-ambiguous",
  "track-missing",
  "anchor-missing",
  "parent-range",
]);
const validateSource = (
  entry: Parameters<typeof validatePlayoutEntrySource>[0] & {
    steps: PlayoutStep[];
  },
  context: z.RefinementCtx,
) => {
  try {
    validatePlayoutEntrySource(entry);
    if (
      isCuesheetHtml(entry.usage) &&
      !entry.steps.map((step) => step.id).includes(entry.usage.htmlStep)
    )
      throw new Error("html_step_missing");
  } catch {
    context.addIssue({
      code: "custom",
      message: "송출 원천 출처·고정 기준이 일치하지 않습니다.",
    });
  }
};
export const playoutWaitingEntrySchema = z
  .strictObject({
    id,
    revision,
    ...sourceFields,
    steps: z.array(playoutStepSchema).max(200).default([]),
    usage: playoutUsageSchema,
    requested: playoutUrgentPlacementSchema,
    reason: playoutWaitingReasonSchema,
    sourceStructure: z
      .strictObject({
        parentSourceItemId: id.nullable(),
        sourceSectionId: id.nullable(),
        order: z.strictObject({
          previousSourceItemId: id.nullable(),
          nextSourceItemId: id.nullable(),
        }),
      })
      .optional(),
  })
  .superRefine((entry, context) => {
    validateSource(entry, context);
    if (
      entry.sourceStructure &&
      (entry.sourceItemId === null ||
        entry.sourceStructure.parentSourceItemId === entry.sourceItemId ||
        entry.sourceStructure.sourceSectionId === entry.sourceItemId ||
        entry.sourceStructure.order.previousSourceItemId ===
          entry.sourceItemId ||
        entry.sourceStructure.order.nextSourceItemId === entry.sourceItemId)
    )
      context.addIssue({
        code: "custom",
        message: "대기 배치 계획의 원천 관계가 올바르지 않습니다.",
      });
    if (
      entry.usage.id !== entry.id ||
      entry.usage.parentId !== null ||
      new Set(entry.steps.map((s) => s.id)).size !== entry.steps.length
    )
      context.addIssue({
        code: "custom",
        message: "대기 항목의 식별자·관계를 확인하세요.",
      });
  });
export type PlayoutWaitingEntry = z.infer<typeof playoutWaitingEntrySchema>;
export const playoutBlockSchema = z
  .strictObject({
    id,
    revision,
    schedulingMode: z.literal("manual").optional(),
    ...sourceFields,
    // Older projects remain unmodified. Only explicitly accepted source facets
    // are recorded; generated timeline identities are independent of this seed.
    layoutSectionId: id.nullable().optional(),
    parentBlockId: id.nullable(),
    trackId: id,
    startGu: playoutGuSchema,
    widthGu: playoutGuSchema.min(2),
    transitions: playoutTransitionsSchema.optional(),
    steps: z.array(playoutStepSchema).max(200).default([]),
    usage: playoutUsageSchema,
    stepBoundariesGu: playoutStepBoundariesSchema.optional(),
  })
  .superRefine((block, context) => {
    validateSource(block, context);
    try {
      validatePlayoutStepBoundaries(block);
    } catch {
      context.addIssue({
        code: "custom",
        message: "단계 분할선 사이와 블록 양 끝에 최소 1 GU가 필요합니다.",
      });
    }
  });
export type PlayoutBlock = z.infer<typeof playoutBlockSchema>;
export const playoutPlacementSchema = z.strictObject({
  blockId: id,
  startGu: playoutGuSchema,
  widthGu: playoutGuSchema.min(2),
  trackId: id,
});
export type PlayoutPlacement = z.infer<typeof playoutPlacementSchema>;
/** Delays are explicit milliseconds after the preceding confirmed event, never GU. */
export const playoutTimePlanSchema = z
  .array(
    z.strictObject({
      id,
      blockId: id,
      action: z.enum(["take", "next", "out"]),
      delayMs: z.number().int().min(0).max(3_600_000),
    }),
  )
  .max(200)
  .refine(
    (events) => new Set(events.map((event) => event.id)).size === events.length,
  );
export type PlayoutTimePlan = z.infer<typeof playoutTimePlanSchema>;
export const playoutSequenceSchema = z
  .strictObject({
    id,
    title,
    revision,
    layout: playoutLayoutSchema,
    copiedFrom: z.strictObject({ id, revision }).nullable(),
    tracks: z
      .array(
        z.strictObject({
          id,
          title,
          locked: z.boolean().optional(),
          hidden: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(16),
    blocks: z.array(playoutBlockSchema).max(500),
    waiting: z.array(playoutWaitingEntrySchema).max(500).optional(),
    markers: z.array(playoutMarkerSchema).max(200).optional(),
    range: playoutRangeSchema.optional(),
    timePlan: playoutTimePlanSchema.optional(),
  })
  .superRefine((sequence, context) => {
    if (
      new Set(sequence.markers?.map((marker) => marker.id)).size !==
      (sequence.markers?.length ?? 0)
    )
      context.addIssue({ code: "custom", message: "마커 ID가 중복됩니다." });
    if (sequence.blocks.length + (sequence.waiting?.length ?? 0) > 500)
      context.addIssue({
        code: "custom",
        message: "배치·대기 항목은 합쳐 500개까지 저장할 수 있습니다.",
      });
  });
export type PlayoutSequence = z.infer<typeof playoutSequenceSchema>;
/** Manual HTML cards share frozen usage/output contracts, but never GU scheduling. */
export function timelinePlayoutSequence(
  sequence: PlayoutSequence,
): PlayoutSequence {
  return {
    ...sequence,
    blocks: sequence.blocks.filter(
      (block) => block.schedulingMode !== "manual",
    ),
  };
}
export const playoutProjectSchema = z.strictObject({
  schemaVersion: z.literal(2),
  id,
  workspaceId: id,
  programId: id.nullable(),
  title,
  revision,
  outlet: z.enum(["1TV", "2TV"]),
  airDate: z.string().nullable(),
  // Older stored projects have no assignment. Parsing never infers their creator.
  assigneeActorId: id.nullable().optional(),
  status: z.literal("preparing"),
  createdAt: z.string(),
  updatedAt: z.string(),
  source: z.strictObject({
    cuesheetId: id,
    title,
    revision,
    capturedAt: z.string(),
    items: z.array(cuesheetItemSchema).max(500),
  }),
  sequences: z.array(playoutSequenceSchema).min(1).max(16),
});
export type PlayoutProject = z.infer<typeof playoutProjectSchema>;
export type PlayoutSummary = Pick<
  PlayoutProject,
  "id" | "title" | "revision" | "outlet" | "airDate" | "status" | "updatedAt"
> & {
  assigneeActorId: string | null;
  source: Pick<PlayoutProject["source"], "cuesheetId" | "title" | "revision">;
  sequenceCount: number;
  programId?: string | null;
};
export const playoutSummarySchema = playoutProjectSchema
  .pick({
    id: true,
    title: true,
    revision: true,
    outlet: true,
    airDate: true,
    status: true,
    updatedAt: true,
  })
  .extend({
    assigneeActorId: id.nullable(),
    programId: id.nullable().optional(),
    source: z.strictObject({ cuesheetId: id, title, revision }),
    sequenceCount: z.number().int().min(1).max(16),
  });
export const createPlayoutSchema = z.strictObject({
  id,
  title,
  outlet: z.enum(["1TV", "2TV"]),
  cuesheet: z.strictObject({ id, expectedRevision: revision }),
  layout: playoutLayoutSchema,
});
const target = { sequenceId: id, blockId: id };
/** Reuse bounded authoring values without assuming its own-key-preserving map is a record. */
export const playoutFieldInputSchema = z
  .unknown()
  .transform((value, context): GraphicUsage["data"]["values"][string] => {
    const parsed = graphicUsageSchema.shape.data.safeParse({
      revision: 1,
      values: { value },
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues)
        context.addIssue({ ...issue, path: issue.path.slice(2) });
      return z.NEVER;
    }
    const result = parsed.data.values.value;
    if (result === undefined) throw new Error("timeline_input_invalid");
    return result;
  });
const htmlCuesheetInputs = () =>
  z
    .record(id, htmlValueSchema)
    .refine((values) => Object.keys(values).length <= 200);
export const playoutEditSchema = z.strictObject({
  expectedRevision: revision,
  edit: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("track.add"), sequenceId: id }),
    z.strictObject({
      kind: z.literal("track.lock"),
      sequenceId: id,
      trackId: id,
      locked: z.boolean(),
    }),
    z.strictObject({
      kind: z.literal("track.visibility"),
      sequenceId: id,
      trackId: id,
      hidden: z.boolean(),
    }),
    z.strictObject({
      kind: z.literal("block.step-boundaries"),
      ...target,
      stepBoundariesGu: playoutStepBoundariesSchema,
    }),
    z.strictObject({
      kind: z.literal("blocks.duplicate"),
      sequenceId: id,
      blockIds: z.array(id).min(1).max(500),
    }),
    z.strictObject({
      kind: z.literal("blocks.delete"),
      sequenceId: id,
      blockIds: z.array(id).min(1).max(500),
    }),
    z.strictObject({
      kind: z.literal("blocks.revert"),
      sequenceId: id,
      operationKey: z.string().uuid(),
    }),
    z.strictObject({
      kind: z.literal("blocks.place"),
      sequenceId: id,
      placements: z.array(playoutPlacementSchema).min(1).max(500),
      cutAdjacent: z.boolean().optional(),
    }),
    z.strictObject({
      kind: z.literal("sequence.time-plan"),
      sequenceId: id,
      events: playoutTimePlanSchema,
    }),
    z.strictObject({
      kind: z.literal("block.transitions"),
      ...target,
      transitions: playoutTransitionsSchema,
    }),
    z.strictObject({
      kind: z.literal("marker.upsert"),
      sequenceId: id,
      marker: playoutMarkerSchema,
    }),
    z.strictObject({
      kind: z.literal("marker.delete"),
      sequenceId: id,
      markerId: id,
    }),
    z.strictObject({
      kind: z.literal("sequence.range"),
      sequenceId: id,
      range: playoutRangeSchema,
    }),
    z.strictObject({
      kind: z.literal("block.html"),
      ...target,
      htmlInputs: htmlCuesheetInputs(),
      htmlStep: id,
    }),
    z.strictObject({
      kind: z.literal("block.motion-step"),
      ...target,
      motionStep: id.nullable(),
    }),
    z.strictObject({
      kind: z.literal("waiting.motion-step"),
      sequenceId: id,
      waitingId: id,
      motionStep: id.nullable(),
    }),
    z.strictObject({
      kind: z.literal("waiting.html"),
      sequenceId: id,
      waitingId: id,
      htmlInputs: htmlCuesheetInputs(),
      htmlStep: id,
    }),
    z.strictObject({
      kind: z.literal("block.swap"),
      ...target,
      otherBlockId: id,
    }),
    z.strictObject({
      kind: z.literal("sequence.duplicate"),
      sequenceId: id,
      title,
    }),
    z.strictObject({
      kind: z.literal("sequence.rename"),
      sequenceId: id,
      title,
    }),
    z.strictObject({
      kind: z.literal("block.place"),
      ...target,
      startGu: playoutGuSchema,
      widthGu: playoutGuSchema.min(2),
      trackId: id,
    }),
    z.strictObject({
      kind: z.literal("block.text"),
      ...target,
      fieldId: id,
      value: z.string().max(20_000),
    }),
    z.strictObject({
      kind: z.literal("waiting.text"),
      sequenceId: id,
      waitingId: id,
      fieldId: id,
      value: z.string().max(20_000),
    }),
    z.strictObject({
      kind: z.literal("block.input"),
      ...target,
      fieldId: id,
      value: playoutFieldInputSchema.optional(),
    }),
    z.strictObject({
      kind: z.literal("waiting.input"),
      sequenceId: id,
      waitingId: id,
      fieldId: id,
      value: playoutFieldInputSchema.optional(),
    }),
  ]),
});
export type PlayoutEdit = z.infer<typeof playoutEditSchema>;

/** Parent/child identity is independent of tracks and visual overlap. */
export function validatePlayoutSequence(sequence: PlayoutSequence) {
  const tracks = new Set(sequence.tracks.map((t) => t.id));
  const blocks = new Map(sequence.blocks.map((b) => [b.id, b]));
  for (const event of sequence.timePlan ?? []) {
    const block = blocks.get(event.blockId);
    if (
      !block ||
      block.schedulingMode === "manual" ||
      (event.action === "next" && !isCuesheetHtml(block.usage))
    )
      throw new Error("timeline_invalid");
  }
  if (
    tracks.size !== sequence.tracks.length ||
    blocks.size !== sequence.blocks.length ||
    sequence.blocks.length + (sequence.waiting?.length ?? 0) > 500 ||
    new Set(
      [...sequence.blocks, ...(sequence.waiting ?? [])].map(
        (entry) => entry.id,
      ),
    ).size !==
      sequence.blocks.length + (sequence.waiting?.length ?? 0)
  )
    throw new Error("timeline_identity");
  for (const block of sequence.blocks) {
    validatePlayoutEntrySource(block);
    validatePlayoutStepBoundaries(block);
    if (block.schedulingMode === "manual") {
      if (
        !isCuesheetHtml(block.usage) ||
        block.trackId !== "manual-html" ||
        block.parentBlockId !== null ||
        block.usage.parentId !== null ||
        block.usage.id !== block.id ||
        sequence.blocks.some((child) => child.parentBlockId === block.id)
      )
        throw new Error("timeline_invalid");
      continue;
    }
    if (
      !tracks.has(block.trackId) ||
      block.startGu + block.widthGu > 100_000 ||
      !Number.isInteger(block.startGu) ||
      !Number.isInteger(block.widthGu) ||
      block.startGu < 0 ||
      block.widthGu <
        minimumPlayoutWidth(block.steps, block.stepBoundariesGu) ||
      new Set(block.steps.map((s) => s.id)).size !== block.steps.length ||
      block.usage.id !== block.id ||
      block.usage.parentId !== block.parentBlockId
    )
      throw new Error("timeline_invalid");
    const seen = new Set([block.id]);
    let current = block;
    while (current.parentBlockId) {
      const parent = blocks.get(current.parentBlockId);
      if (
        !parent ||
        seen.has(parent.id) ||
        playoutLayoutSection(parent) !== playoutLayoutSection(current)
      )
        throw new Error("timeline_parent");
      if (
        parent.startGu > current.startGu ||
        parent.startGu + parent.widthGu < current.startGu + current.widthGu
      )
        throw new Error("timeline_parent_range");
      seen.add(parent.id);
      current = parent;
    }
  }
  for (const entry of sequence.waiting ?? [])
    playoutWaitingEntrySchema.parse(entry);
  for (const track of tracks) {
    const ordered = sequence.blocks
      .filter((b) => b.schedulingMode !== "manual" && b.trackId === track)
      .sort((a, b) => a.startGu - b.startGu);
    for (let i = 1; i < ordered.length; i++) {
      const prev = ordered[i - 1],
        next = ordered[i];
      if (prev && next && prev.startGu + prev.widthGu > next.startGu)
        throw new Error("timeline_overlap");
    }
  }
}

export function createPlayoutSequence(
  items: CuesheetItem[],
  layout: PlayoutLayout,
  nextId: () => string,
  stepsForItem: (item: CuesheetItem) => PlayoutStep[] = () => [],
  sequenceTitle = "기본 순서",
  sourceRevision?: number,
): PlayoutSequence {
  if (sourceRevision !== undefined) revision.parse(sourceRevision);
  const sequence: PlayoutSequence = {
    id: nextId(),
    title: title.parse(sequenceTitle),
    revision: 1,
    copiedFrom: null,
    layout,
    tracks: [],
    blocks: [],
  };
  let section: string | null = null;
  const seen = new Set<string>();
  const bySource = new Map<string, PlayoutBlock>();
  for (const item of items) {
    if (seen.has(item.id)) throw new Error("timeline_identity");
    seen.add(item.id);
    if (isCuesheetSection(item)) {
      section = item.id;
      continue;
    }
    const parent = item.parentId ? bySource.get(item.parentId) : undefined;
    if (item.parentId && (!parent || parent.sourceSectionId !== section))
      throw new Error("timeline_parent");
    const steps = z.array(playoutStepSchema).max(200).parse(stepsForItem(item));
    const blockId = nextId();
    const usage = playoutUsageSchema.parse(item);
    usage.id = blockId;
    usage.parentId = parent?.id ?? null;
    if (!isCuesheetHtml(usage)) usage.instance.id = nextId();
    sequence.blocks.push({
      id: blockId,
      revision: 1,
      sourceItemId: item.id,
      sourceItemRevision: item.revision,
      sourceOrigin: {
        kind: "cue",
        workspaceId: item.workspaceId,
        cuesheetId: item.cuesheetId,
        sourceItemId: item.id,
      },
      ...(sourceRevision === undefined
        ? {}
        : {
            sourceCheckpoint: createPlayoutSourceCheckpoint(
              {
                workspaceId: item.workspaceId,
                cuesheetId: item.cuesheetId,
                sourceItemId: item.id,
              },
              {
                cuesheetRevision: sourceRevision,
                itemRevision: item.revision,
              },
            ),
          }),
      sourceSectionId: section,
      parentBlockId: parent?.id ?? null,
      trackId: "",
      startGu: 0,
      widthGu: minimumPlayoutWidth(steps),
      transitions: defaultPlayoutTransitions(),
      steps,
      usage,
    });
    bySource.set(item.id, sequence.blocks.at(-1) as PlayoutBlock);
  }
  const place = (
    parent: string | null,
    start: number,
    depth: number,
  ): number => {
    if (depth >= 16) throw new Error("timeline_parent");
    if (!sequence.tracks[depth])
      sequence.tracks.push({ id: nextId(), title: `트랙 ${depth + 1}` });
    let cursor = start;
    for (const block of sequence.blocks.filter(
      (b) => b.parentBlockId === parent,
    )) {
      block.trackId = sequence.tracks[depth]?.id as string;
      block.startGu = cursor;
      if (sequence.blocks.some((b) => b.parentBlockId === block.id)) {
        const end = place(block.id, cursor + layout.paddingGu, depth + 1);
        block.widthGu = Math.max(
          minimumPlayoutWidth(block.steps),
          end + layout.paddingGu - cursor,
        );
      }
      cursor += block.widthGu + layout.gapGu;
    }
    return cursor === start ? start : cursor - layout.gapGu;
  };
  place(null, 1, 0);
  validatePlayoutSequence(sequence);
  return playoutSequenceSchema.parse(sequence);
}

export function copyPlayoutSequence(
  source: PlayoutSequence,
  name: string,
  nextId: () => string,
): PlayoutSequence {
  const copy = playoutSequenceSchema.parse(source);
  const ids = new Map(
    [...copy.blocks, ...(copy.waiting ?? [])].map((b) => [b.id, nextId()]),
  );
  const tracks = new Map(copy.tracks.map((t) => [t.id, nextId()]));
  copy.id = nextId();
  copy.title = name;
  copy.revision = 1;
  copy.copiedFrom = { id: source.id, revision: source.revision };
  if (copy.timePlan)
    copy.timePlan = copy.timePlan.map((event) => ({
      ...event,
      id: nextId(),
      blockId: ids.get(event.blockId) as string,
    }));
  if (copy.markers)
    copy.markers = copy.markers.map((marker) => ({ ...marker, id: nextId() }));
  copy.tracks = copy.tracks.map((t) => ({
    ...t,
    id: tracks.get(t.id) as string,
  }));
  copy.blocks = copy.blocks.map((b) => ({
    ...b,
    id: ids.get(b.id) as string,
    revision: 1,
    trackId:
      b.schedulingMode === "manual"
        ? "manual-html"
        : (tracks.get(b.trackId) as string),
    parentBlockId: b.parentBlockId
      ? (ids.get(b.parentBlockId) as string)
      : null,
    usage: copyPlayoutUsage(
      b.usage,
      ids.get(b.id) as string,
      b.parentBlockId ? (ids.get(b.parentBlockId) as string) : null,
      nextId,
    ),
  }));
  if (copy.waiting)
    copy.waiting = copy.waiting.map((entry) => ({
      ...entry,
      id: ids.get(entry.id) as string,
      revision: 1,
      usage: copyPlayoutUsage(
        entry.usage,
        ids.get(entry.id) as string,
        null,
        nextId,
      ),
      requested: {
        ...entry.requested,
        afterBlockId: entry.requested.afterBlockId
          ? (ids.get(entry.requested.afterBlockId) ??
            entry.requested.afterBlockId)
          : null,
        parentBlockId: entry.requested.parentBlockId
          ? (ids.get(entry.requested.parentBlockId) ??
            entry.requested.parentBlockId)
          : null,
        trackId: entry.requested.trackId
          ? (tracks.get(entry.requested.trackId) ?? entry.requested.trackId)
          : null,
      },
    }));
  validatePlayoutSequence(copy);
  return playoutSequenceSchema.parse(copy);
}

/** A normal move changes only this block. Invalid parent ranges/overlap are rejected. */
export function placePlayoutBlock(
  sequence: PlayoutSequence,
  edit: Extract<PlayoutEdit["edit"], { kind: "block.place" }>,
) {
  const next = playoutSequenceSchema.parse(sequence);
  const block = next.blocks.find((b) => b.id === edit.blockId);
  if (!block) throw new Error("timeline_invalid");
  Object.assign(block, {
    startGu: edit.startGu,
    widthGu: edit.widthGu,
    trackId: edit.trackId,
    revision: block.revision + 1,
  });
  assertPlayoutTracksEditable(sequence, next);
  validatePlayoutSequence(next);
  return next;
}

/** Validate the final geometry once, so intermediate positions cannot cause partial writes. */
export function placePlayoutBlocks(
  sequence: PlayoutSequence,
  placements: PlayoutPlacement[],
  cutAdjacent = false,
) {
  const next = playoutSequenceSchema.parse(sequence);
  if (
    !placements.length ||
    new Set(placements.map((item) => item.blockId)).size !== placements.length
  )
    throw new Error("timeline_invalid");
  for (const value of placements) {
    const edit = playoutPlacementSchema.parse(value);
    const block = next.blocks.find((item) => item.id === edit.blockId);
    if (!block) throw new Error("timeline_invalid");
    const { blockId: _blockId, ...geometry } = edit;
    Object.assign(block, geometry, { revision: block.revision + 1 });
  }
  if (cutAdjacent) {
    const changed = new Set<string>();
    for (const left of next.blocks) {
      const right = next.blocks.find(
        (block) =>
          block.id !== left.id &&
          block.trackId === left.trackId &&
          block.startGu === left.startGu + left.widthGu,
      );
      if (!right) continue;
      const oldLeft = sequence.blocks.find((block) => block.id === left.id);
      const oldRight = sequence.blocks.find((block) => block.id === right.id);
      if (
        oldLeft &&
        oldRight &&
        oldLeft.trackId === oldRight.trackId &&
        oldLeft.startGu + oldLeft.widthGu === oldRight.startGu
      )
        continue;
      for (const [block, side] of [
        [left, "out"],
        [right, "in"],
      ] as const) {
        if ((block.transitions?.[side].kind ?? "cut") === "cut") continue;
        block.transitions = {
          in: block.transitions?.in ?? { kind: "cut" },
          out: block.transitions?.out ?? { kind: "cut" },
          [side]: { kind: "cut" },
        };
        changed.add(block.id);
      }
    }
    for (const block of next.blocks)
      if (
        changed.has(block.id) &&
        !placements.some((p) => p.blockId === block.id)
      )
        block.revision++;
  }
  assertPlayoutTracksEditable(sequence, next);
  validatePlayoutSequence(next);
  return next;
}

/** Explicit exchange includes each selected branch, unlike ordinary independent dragging. */
export function swapPlayoutBlocks(
  sequence: PlayoutSequence,
  firstId: string,
  secondId: string,
) {
  const next = playoutSequenceSchema.parse(sequence);
  const first = next.blocks.find((b) => b.id === firstId),
    second = next.blocks.find((b) => b.id === secondId);
  if (
    !first ||
    !second ||
    first.id === second.id ||
    first.trackId !== second.trackId ||
    first.parentBlockId !== second.parentBlockId ||
    playoutLayoutSection(first) !== playoutLayoutSection(second)
  )
    throw new Error("timeline_invalid");
  const [left, right] =
    first.startGu < second.startGu ? [first, second] : [second, first];
  const siblings = next.blocks
    .filter((b) => b.trackId === left.trackId)
    .sort((a, b) => a.startGu - b.startGu);
  if (
    siblings[siblings.findIndex((b) => b.id === left.id) + 1]?.id !== right.id
  )
    throw new Error("timeline_invalid");
  const gap = right.startGu - left.startGu - left.widthGu;
  const deltas = new Map([
    [left.id, right.widthGu + gap],
    [right.id, left.startGu - right.startGu],
  ]);
  for (const block of next.blocks) {
    let node: PlayoutBlock | undefined = block;
    while (node && !deltas.has(node.id))
      node = next.blocks.find((b) => b.id === node?.parentBlockId);
    if (node) {
      block.startGu += deltas.get(node.id) ?? 0;
      block.revision++;
    }
  }
  assertPlayoutTracksEditable(sequence, next);
  validatePlayoutSequence(next);
  return next;
}

export function previewPlayoutBlocks(
  sequence: PlayoutSequence,
  blockId: string | null,
): PlayoutBlock[] {
  const list: PlayoutBlock[] = [],
    seen = new Set<string>();
  let block = sequence.blocks.find((b) => b.id === blockId);
  while (block) {
    if (seen.has(block.id)) return [];
    seen.add(block.id);
    list.push(block);
    block = sequence.blocks.find((b) => b.id === block?.parentBlockId);
  }
  return visiblePlayoutBlocks(sequence, list).sort(
    (a, b) =>
      sequence.tracks.findIndex((t) => t.id === a.trackId) -
      sequence.tracks.findIndex((t) => t.id === b.trackId),
  );
}

/** A locked track protects all its block content, including inserts and indirect branch edits. */
export function assertPlayoutTracksEditable(
  before: PlayoutSequence,
  after: PlayoutSequence,
) {
  for (const track of before.tracks.filter((track) => track.locked)) {
    if (
      canonicalJson(
        before.blocks.filter((block) => block.trackId === track.id),
      ) !==
      canonicalJson(after.blocks.filter((block) => block.trackId === track.id))
    )
      throw new Error("timeline_track_locked");
  }
}

/** Visibility is per track. A hidden parent does not hide graphics on another track;
 * only the frozen output relationship is rebased to the nearest visible ancestor. */
export function visiblePlayoutBlocks(
  sequence: PlayoutSequence,
  blocks: PlayoutBlock[],
) {
  const hidden = new Set(
    sequence.tracks.filter((track) => track.hidden).map((track) => track.id),
  );
  const visible = blocks.filter(
    (block) => block.schedulingMode === "manual" || !hidden.has(block.trackId),
  );
  const ids = new Set(visible.map((block) => block.id));
  const byId = new Map(sequence.blocks.map((block) => [block.id, block]));
  return visible.map((block) => {
    let parentBlockId = block.parentBlockId;
    const seen = new Set<string>();
    while (parentBlockId && !ids.has(parentBlockId)) {
      if (seen.has(parentBlockId)) throw new Error("timeline_parent");
      seen.add(parentBlockId);
      parentBlockId = byId.get(parentBlockId)?.parentBlockId ?? null;
    }
    return parentBlockId === block.parentBlockId
      ? block
      : {
          ...block,
          parentBlockId,
          usage: { ...block.usage, parentId: parentBlockId },
        };
  });
}

/** One shared GU resolver for personal PVW and server-authorized position output. */
export function playoutBlocksAtPosition(sequence: PlayoutSequence, gu: number) {
  playoutGuSchema.parse(gu);
  return visiblePlayoutBlocks(
    sequence,
    sequence.blocks.filter(
      (block) =>
        block.schedulingMode !== "manual" &&
        block.startGu <= gu &&
        gu < block.startGu + block.widthGu,
    ),
  )
    .sort(
      (a, b) =>
        sequence.tracks.findIndex((track) => track.id === a.trackId) -
        sequence.tracks.findIndex((track) => track.id === b.trackId),
    )
    .map((block) => {
      if (!isCuesheetHtml(block.usage)) return block;
      const step = playoutStepCells(
        block.steps,
        block.stepBoundariesGu,
        block.widthGu,
      )
        .reverse()
        .find((cell) => cell.offsetGu <= gu - block.startGu);
      return step
        ? { ...block, usage: { ...block.usage, htmlStep: step.id } }
        : block;
    });
}
