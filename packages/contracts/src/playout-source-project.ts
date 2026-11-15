import { z } from "zod";
import {
  type CuesheetItem,
  cuesheetItemSchema,
  type GraphicUsage,
  isCuesheetHtml,
  isCuesheetSection,
} from "./authoring";
import { htmlCuesheetUsageSchema } from "./html-cuesheet";
import {
  assertPlayoutTracksEditable,
  minimumPlayoutWidth,
  type PlayoutBlock,
  type PlayoutProject,
  type PlayoutSequence,
  type PlayoutStep,
  type PlayoutWaitingEntry,
  playoutGuSchema,
  playoutProjectSchema,
  playoutSequenceSchema,
  validatePlayoutSequence,
} from "./playout";
import {
  playoutLayoutSection,
  playoutSourceSeedSchema,
  readPlayoutSourceOrigin,
} from "./playout-origin";
import {
  applyPlayoutSourceReview,
  buildPlayoutSourceReview,
  capturePlayoutSourceItem,
  createPlayoutSourceCheckpoint,
  deletedPlayoutSourceItem,
  extractPlayoutSourceFacets,
  type PlayoutSourceDecision,
  type PlayoutSourceFacet,
  type PlayoutSourceFacetValue,
  type PlayoutSourceReview,
  type PlayoutSourceStructure,
  type PlayoutSourceVersion,
  playoutSourceFacetKey,
  playoutSourceFacetSchema,
  playoutSourceFacetValueSchema,
  playoutSourceVersionSchema,
} from "./playout-source-review";

import type { PlayoutUsage } from "./playout-usage";
import { canonicalJson, id, revision } from "./values";

const sourceId = id.refine((value) => !value.includes("\0"));
export const playoutProjectSourceCueSchema = z.strictObject({
  workspaceId: sourceId,
  cuesheetId: sourceId,
  revision: revision.min(1),
  items: z.array(cuesheetItemSchema).max(500),
});
export type PlayoutProjectSourceCue = z.infer<
  typeof playoutProjectSourceCueSchema
>;
export type PlayoutProjectSourceBlockReview = {
  blockId: string;
  sourceItemId: string;
  title: string;
  sourceVersion: PlayoutSourceVersion;
  state: PlayoutSourceReview["state"];
  design: PlayoutSourceReview["design"];
  rows: PlayoutSourceReview["rows"];
  waiting?: boolean;
  deletionAcknowledged?: boolean;
};
export type PlayoutProjectSourceAddition = {
  sourceItemId: string;
  title: string;
  sourceVersion: PlayoutSourceVersion;
  sourceSectionId: string | null;
  parentSourceItemId: string | null;
  sourceNew: boolean;
  state: "new-source" | "not-in-sequence" | "source-kind-changed";
};
export type PlayoutProjectSourceReview = {
  projectId: string;
  workspaceId: string;
  projectRevision: number;
  cuesheetId: string;
  cuesheetRevision: number;
  sequenceId: string;
  blocks: PlayoutProjectSourceBlockReview[];
  additions: PlayoutProjectSourceAddition[];
  pendingCount: number;
  sections?: Array<{ sourceItemId: string; title: string }>;
};
const sourceCellSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("absent") }),
  z.strictObject({ state: z.literal("value"), value: z.unknown() }),
]);
const sourceRowSchema = z
  .strictObject({
    facet: playoutSourceFacetSchema,
    baseline: sourceCellSchema,
    baselineVersion: playoutSourceVersionSchema.extend({
      itemRevision: revision.min(1),
    }),
    source: sourceCellSchema,
    project: sourceCellSchema,
    comparison: z.enum([
      "unchanged",
      "source-only",
      "project-only",
      "converged",
      "conflict",
    ]),
    requiresDesignReplacement: z.boolean(),
  })
  .superRefine((row, context) => {
    for (const key of ["baseline", "source", "project"] as const)
      if (
        !playoutSourceFacetValueSchema.safeParse({
          facet: row.facet,
          cell: row[key],
        }).success
      )
        context.addIssue({
          code: "custom",
          path: [key],
          message: "원천 비교 값의 종류·범위가 속성과 맞지 않습니다.",
        });
  });
export const playoutProjectSourceReviewSchema = z
  .strictObject({
    projectId: sourceId,
    workspaceId: sourceId,
    projectRevision: revision.min(1),
    cuesheetId: sourceId,
    cuesheetRevision: revision.min(1),
    sequenceId: sourceId,
    blocks: z
      .array(
        z.strictObject({
          blockId: sourceId,
          sourceItemId: sourceId,
          title: z.string().min(1).max(160),
          sourceVersion: playoutSourceVersionSchema,
          state: z.enum(["ready", "source-deleted", "source-kind-changed"]),
          design: z.enum(["same-context", "replacement-required"]),
          rows: z.array(sourceRowSchema).max(20_000),
          waiting: z.boolean().optional(),
          deletionAcknowledged: z.boolean().optional(),
        }),
      )
      .max(500),
    additions: z
      .array(
        z.strictObject({
          sourceItemId: sourceId,
          title: z.string().min(1).max(160),
          sourceVersion: playoutSourceVersionSchema.extend({
            itemRevision: revision.min(1),
          }),
          sourceSectionId: sourceId.nullable(),
          parentSourceItemId: sourceId.nullable(),
          sourceNew: z.boolean(),
          state: z.enum([
            "new-source",
            "not-in-sequence",
            "source-kind-changed",
          ]),
        }),
      )
      .max(500),
    sections: z
      .array(
        z.strictObject({
          sourceItemId: sourceId,
          title: z.string().min(1).max(160),
        }),
      )
      .max(1000)
      .optional(),
    pendingCount: z.number().int().min(0).max(10_000_500),
  })
  .superRefine((review, context) => {
    const blockIds = new Set<string>();
    const sourceIds = new Set<string>();
    let pending = review.additions.length;
    for (const [index, block] of review.blocks.entries()) {
      if (
        (block.deletionAcknowledged !== undefined &&
          block.state !== "source-deleted") ||
        blockIds.has(block.blockId) ||
        sourceIds.has(block.sourceItemId) ||
        block.sourceVersion.cuesheetRevision !== review.cuesheetRevision ||
        (block.sourceVersion.itemRevision === null) !==
          (block.state === "source-deleted") ||
        (block.state !== "ready" && block.rows.length !== 0)
      )
        context.addIssue({
          code: "custom",
          path: ["blocks", index],
          message: "송출 원천 비교 항목·버전이 일치하지 않습니다.",
        });
      blockIds.add(block.blockId);
      sourceIds.add(block.sourceItemId);
      const facets = new Set<string>();
      for (const [rowIndex, row] of block.rows.entries()) {
        const key = canonicalJson(row.facet);
        if (facets.has(key))
          context.addIssue({
            code: "custom",
            path: ["blocks", index, "rows", rowIndex],
            message: "송출 원천 비교 속성 중복",
          });
        facets.add(key);
      }
      pending +=
        block.state !== "ready"
          ? block.deletionAcknowledged
            ? 0
            : 1
          : block.rows.filter(
              (row) =>
                row.comparison === "source-only" ||
                row.comparison === "conflict" ||
                row.comparison === "converged",
            ).length;
    }
    for (const [index, addition] of review.additions.entries()) {
      if (
        sourceIds.has(addition.sourceItemId) ||
        addition.sourceVersion.cuesheetRevision !== review.cuesheetRevision ||
        addition.sourceNew !== (addition.state === "new-source") ||
        addition.parentSourceItemId === addition.sourceItemId ||
        addition.sourceSectionId === addition.sourceItemId
      )
        context.addIssue({
          code: "custom",
          path: ["additions", index],
          message: "송출 원천 추가 후보·버전이 일치하지 않습니다.",
        });
      sourceIds.add(addition.sourceItemId);
    }
    if (pending !== review.pendingCount)
      context.addIssue({
        code: "custom",
        path: ["pendingCount"],
        message: "미반영 변경 수가 비교 항목과 일치하지 않습니다.",
      });
  });
export const playoutProjectSourceApplySchema = z.strictObject({
  sequenceId: sourceId,
  blocks: z
    .array(
      z.strictObject({
        blockId: sourceId,
        replaceDesign: z.boolean().optional(),
        replaceStructure: z.boolean().optional(),
        placement: z
          .strictObject({ trackId: sourceId, startGu: playoutGuSchema })
          .optional(),
        deletion: z.enum(["keep", "remove"]).optional(),
        decisions: z
          .array(
            z.strictObject({
              facet: playoutSourceFacetSchema,
              choice: z.enum(["source", "project", "skip"]),
            }),
          )
          .max(20_000),
      }),
    )
    .max(500),
});
export type PlayoutProjectSourceApplyRequest = z.infer<
  typeof playoutProjectSourceApplySchema
>;
export type PlayoutProjectSourceAcceptance = {
  blockId: string;
  sourceItemId: string;
  facets: PlayoutSourceFacet[];
  changedFacets: PlayoutSourceFacet[];
  deletion?: "keep" | "remove";
};
type CueIndex = {
  items: Map<string, CuesheetItem>;
  structures: Map<string, PlayoutSourceStructure>;
};
function indexCue(cue: PlayoutProjectSourceCue): CueIndex {
  const items = new Map<string, CuesheetItem>();
  const structures = new Map<string, PlayoutSourceStructure>();
  const siblings = new Map<string, string[]>();
  let section: string | null = null;
  for (const item of cue.items) {
    if (
      items.has(item.id) ||
      item.workspaceId !== cue.workspaceId ||
      item.cuesheetId !== cue.cuesheetId
    )
      throw new Error("playout_source_cue_identity_mismatch");
    items.set(item.id, item);
    if (isCuesheetSection(item)) {
      section = item.id;
      continue;
    }
    structures.set(item.id, {
      parentSourceItemId: item.parentId,
      sourceSectionId: section,
      order: { previousSourceItemId: null, nextSourceItemId: null },
    });
    const key = canonicalJson([section, item.parentId]);
    const group = siblings.get(key) ?? [];
    group.push(item.id);
    siblings.set(key, group);
  }
  for (const [itemId, structure] of structures) {
    if (structure.parentSourceItemId !== null) {
      const parent = structures.get(structure.parentSourceItemId);
      if (!parent || parent.sourceSectionId !== structure.sourceSectionId)
        throw new Error("playout_source_cue_parent_invalid");
    }
    const seen = new Set([itemId]);
    let parent = structure.parentSourceItemId;
    while (parent !== null) {
      if (seen.has(parent))
        throw new Error("playout_source_cue_parent_invalid");
      seen.add(parent);
      parent = structures.get(parent)?.parentSourceItemId ?? null;
    }
  }
  for (const group of siblings.values())
    for (const [index, itemId] of group.entries()) {
      const structure = structures.get(itemId);
      if (!structure) throw new Error("playout_source_cue_identity_mismatch");
      structure.order = {
        previousSourceItemId: group[index - 1] ?? null,
        nextSourceItemId: group[index + 1] ?? null,
      };
    }
  return { items, structures };
}

/** Server captures the exact full-cue structure before any project-only input edits. */
export function capturePlayoutProjectSourceSeed(
  cueValue: unknown,
  sourceItemId: string,
) {
  const cue = playoutProjectSourceCueSchema.parse(cueValue);
  const index = indexCue(cue);
  const item = index.items.get(sourceItemId);
  const structure = index.structures.get(sourceItemId);
  if (!item || isCuesheetSection(item) || !structure)
    throw new Error("playout_source_initial_graphic_missing");
  const seed = capturePlayoutSourceItem(item, cue.revision, structure);
  if (seed.kind !== "graphic")
    throw new Error("playout_source_initial_graphic_missing");
  return playoutSourceSeedSchema.parse(seed);
}

function indexProjectSequence(sequence: PlayoutSequence) {
  const blocks = new Map(sequence.blocks.map((block) => [block.id, block]));
  const trackOrder = new Map(
    sequence.tracks.map((track, index) => [track.id, index]),
  );
  const blockOrder = new Map(
    sequence.blocks.map((block, index) => [block.id, index]),
  );
  const structures = new Map<string, PlayoutSourceStructure>();
  const seenSources = new Set<string>();
  const siblings = new Map<string, PlayoutBlock[]>();
  for (const block of sequence.blocks) {
    const origin = readPlayoutSourceOrigin(block);
    if (origin.kind === "publication") continue;
    if (seenSources.has(origin.sourceItemId))
      throw new Error("playout_source_sequence_origin_ambiguous");
    seenSources.add(origin.sourceItemId);
    const parent = block.parentBlockId ? blocks.get(block.parentBlockId) : null;
    if (block.parentBlockId && !parent)
      throw new Error("playout_source_project_parent_invalid");
    structures.set(block.id, {
      parentSourceItemId:
        parent && readPlayoutSourceOrigin(parent).kind === "cue"
          ? parent.sourceItemId
          : null,
      sourceSectionId: playoutLayoutSection(block),
      order: { previousSourceItemId: null, nextSourceItemId: null },
    });
    const key = canonicalJson([
      playoutLayoutSection(block),
      block.parentBlockId,
    ]);
    const group = siblings.get(key) ?? [];
    group.push(block);
    siblings.set(key, group);
  }
  for (const group of siblings.values()) {
    group.sort(
      (left, right) =>
        left.startGu - right.startGu ||
        (trackOrder.get(left.trackId) ?? 0) -
          (trackOrder.get(right.trackId) ?? 0) ||
        (blockOrder.get(left.id) ?? 0) - (blockOrder.get(right.id) ?? 0),
    );
    for (const [index, block] of group.entries()) {
      const structure = structures.get(block.id);
      if (!structure) throw new Error("playout_source_project_parent_invalid");
      structure.order = {
        previousSourceItemId: group[index - 1]?.sourceItemId ?? null,
        nextSourceItemId: group[index + 1]?.sourceItemId ?? null,
      };
    }
  }
  for (const entry of sequence.waiting ?? []) {
    const origin = readPlayoutSourceOrigin(entry);
    if (origin.kind === "publication") continue;
    if (seenSources.has(origin.sourceItemId))
      throw new Error("playout_source_sequence_origin_ambiguous");
    seenSources.add(origin.sourceItemId);
    if (!entry.sourceSeed)
      throw new Error("playout_source_initial_graphic_missing");
    const seed = playoutSourceSeedSchema.parse(entry.sourceSeed);
    const value = (kind: "parent" | "section" | "order") => {
      const cell = seed.facets.find((facet) => facet.facet.kind === kind)?.cell;
      if (cell?.state !== "value")
        throw new Error("playout_source_project_parent_invalid");
      return cell.value;
    };
    // Pending geometry is not a source edit. Only the captured source structure
    // is compared; requested generated anchors are reserved for explicit placement.
    const structure = z
      .strictObject({
        parentSourceItemId: sourceId.nullable(),
        sourceSectionId: sourceId.nullable(),
        order: z.strictObject({
          previousSourceItemId: sourceId.nullable(),
          nextSourceItemId: sourceId.nullable(),
        }),
      })
      .parse({
        parentSourceItemId: value("parent"),
        sourceSectionId: value("section"),
        order: value("order"),
      });
    structures.set(entry.id, entry.sourceStructure ?? structure);
  }
  return structures;
}

function prepare(
  projectValue: unknown,
  cueValue: unknown,
  sequenceIdValue: string,
) {
  const project = playoutProjectSchema.parse(projectValue);
  const cue = playoutProjectSourceCueSchema.parse(cueValue);
  const sequenceId = sourceId.parse(sequenceIdValue);
  if (
    project.workspaceId !== cue.workspaceId ||
    project.source.cuesheetId !== cue.cuesheetId ||
    cue.revision < project.source.revision
  )
    throw new Error("playout_source_project_identity_mismatch");
  const sequenceIds = new Set<string>();
  for (const sequence of project.sequences) {
    if (sequenceIds.has(sequence.id))
      throw new Error("playout_source_project_sequence_identity");
    sequenceIds.add(sequence.id);
    validatePlayoutSequence(sequence);
    for (const block of [...sequence.blocks, ...(sequence.waiting ?? [])])
      if (
        block.usage.workspaceId !== project.workspaceId ||
        (readPlayoutSourceOrigin(block).kind === "cue" &&
          block.usage.cuesheetId !== project.source.cuesheetId)
      )
        throw new Error("playout_source_project_identity_mismatch");
  }
  const sequence = project.sequences.find((entry) => entry.id === sequenceId);
  if (!sequence) throw new Error("playout_source_sequence_missing");
  const initialCue: PlayoutProjectSourceCue = {
    workspaceId: project.workspaceId,
    cuesheetId: project.source.cuesheetId,
    revision: project.source.revision,
    items: project.source.items,
  };
  const initial = indexCue(initialCue);
  const current = indexCue(cue);
  if (
    cue.revision === initialCue.revision &&
    canonicalJson(cue.items) !== canonicalJson(initialCue.items)
  )
    throw new Error("playout_source_cuesheet_content_token_mismatch");
  for (const [itemId, initialItem] of initial.items) {
    const currentItem = current.items.get(itemId);
    if (!currentItem) continue;
    if (currentItem.revision < initialItem.revision)
      throw new Error("playout_source_item_revision_regressed");
    if (
      currentItem.revision === initialItem.revision &&
      canonicalJson(currentItem) !== canonicalJson(initialItem)
    )
      throw new Error("playout_source_item_content_token_mismatch");
  }
  const projectStructures = indexProjectSequence(sequence);
  const reviews = new Map<string, PlayoutSourceReview>();
  for (const block of [...sequence.blocks, ...(sequence.waiting ?? [])]) {
    const origin = readPlayoutSourceOrigin(block);
    if (origin.kind === "publication") continue;
    const sourceItemId = origin.sourceItemId;
    const item = initial.items.get(sourceItemId);
    const initialStructure = initial.structures.get(sourceItemId);
    const localStructure = projectStructures.get(block.id);
    if (
      !block.sourceSeed &&
      (!item || isCuesheetSection(item) || !initialStructure)
    )
      throw new Error("playout_source_initial_graphic_missing");
    if (!localStructure)
      throw new Error("playout_source_project_parent_invalid");
    if (
      block.sourceItemRevision === null ||
      (item && block.sourceItemRevision < item.revision)
    )
      throw new Error("playout_source_initial_item_revision_mismatch");
    const initialSource =
      block.sourceSeed ??
      capturePlayoutProjectSourceSeed(initialCue, sourceItemId);
    if (initialSource.kind !== "graphic")
      throw new Error("playout_source_initial_graphic_missing");
    const checkpoint =
      block.sourceCheckpoint ??
      createPlayoutSourceCheckpoint(
        initialSource.origin,
        initialSource.version,
      );
    if (
      initialSource.version.cuesheetRevision > cue.revision ||
      initialSource.version.cuesheetRevision < initialCue.revision
    )
      throw new Error("playout_source_checkpoint_identity_mismatch");
    if (
      initialSource.version.cuesheetRevision === initialCue.revision &&
      canonicalJson(initialSource) !==
        canonicalJson(capturePlayoutProjectSourceSeed(initialCue, sourceItemId))
    )
      throw new Error("playout_source_checkpoint_identity_mismatch");
    const currentItem = current.items.get(sourceItemId);
    if (currentItem && currentItem.revision < block.sourceItemRevision)
      throw new Error("playout_source_item_revision_regressed");
    const currentSource = currentItem
      ? capturePlayoutSourceItem(
          currentItem,
          cue.revision,
          current.structures.get(currentItem.id) ?? localStructure,
        )
      : deletedPlayoutSourceItem(initialSource.origin, cue.revision);
    reviews.set(
      block.id,
      buildPlayoutSourceReview({
        checkpoint,
        initialSource,
        currentSource,
        projectFacets: extractPlayoutSourceFacets(block.usage, localStructure),
        projectRevision: project.revision,
        expectedSourceVersion: currentSource.version,
      }),
    );
  }
  return { project, cue, sequence, initial, current, reviews };
}

/** Read-only fallback does not seed legacy blocks or overwrite the initial cue.
 * No returned source field is a publication/asset authorization or output ACK. */
export function buildPlayoutProjectSourceReview(
  project: unknown,
  currentCue: unknown,
  sequenceId: string,
): PlayoutProjectSourceReview {
  const prepared = prepare(project, currentCue, sequenceId);
  const waiting = new Set(
    prepared.sequence.waiting?.map((entry) => entry.id) ?? [],
  );
  const blocks = [
    ...prepared.sequence.blocks,
    ...(prepared.sequence.waiting ?? []),
  ]
    .filter((block) => readPlayoutSourceOrigin(block).kind === "cue")
    .map((block) => {
      const review = prepared.reviews.get(block.id);
      if (!review) throw new Error("playout_source_block_missing");
      if (
        block.sourceDeletedRevision !== undefined &&
        block.sourceDeletedRevision > prepared.cue.revision
      )
        throw new Error("playout_source_checkpoint_identity_mismatch");
      return {
        blockId: block.id,
        sourceItemId:
          readPlayoutSourceOrigin(block).kind === "cue"
            ? (block.sourceItemId as string)
            : "",
        title: block.usage.title,
        sourceVersion: review.currentSource.version,
        state: review.state,
        design: review.design,
        rows: review.rows,
        ...(waiting.has(block.id) ? { waiting: true } : {}),
        ...(review.state === "source-deleted" &&
        block.sourceDeletedRevision !== undefined
          ? { deletionAcknowledged: true }
          : {}),
      };
    });
  const present = new Set(
    [...prepared.sequence.blocks, ...(prepared.sequence.waiting ?? [])]
      .filter((block) => readPlayoutSourceOrigin(block).kind === "cue")
      .map((block) => block.sourceItemId),
  );
  const additions: PlayoutProjectSourceAddition[] = [];
  for (const item of prepared.cue.items) {
    if (isCuesheetSection(item) || present.has(item.id)) continue;
    const initialItem = prepared.initial.items.get(item.id);
    const structure = prepared.current.structures.get(item.id);
    if (!structure) throw new Error("playout_source_cue_parent_invalid");
    additions.push({
      sourceItemId: item.id,
      title: item.title,
      sourceVersion: {
        cuesheetRevision: prepared.cue.revision,
        itemRevision: item.revision,
      },
      sourceSectionId: structure.sourceSectionId,
      parentSourceItemId: structure.parentSourceItemId,
      sourceNew: initialItem === undefined,
      state: !initialItem
        ? "new-source"
        : isCuesheetSection(initialItem)
          ? "source-kind-changed"
          : "not-in-sequence",
    });
  }
  const pendingCount =
    additions.length +
    blocks.reduce(
      (count, block) =>
        count +
        (block.state !== "ready"
          ? block.deletionAcknowledged
            ? 0
            : 1
          : block.rows.filter(
              (row) =>
                row.comparison === "source-only" ||
                row.comparison === "conflict" ||
                row.comparison === "converged",
            ).length),
      0,
    );
  return playoutProjectSourceReviewSchema.parse({
    projectId: prepared.project.id,
    workspaceId: prepared.project.workspaceId,
    projectRevision: prepared.project.revision,
    cuesheetId: prepared.cue.cuesheetId,
    cuesheetRevision: prepared.cue.revision,
    sequenceId: prepared.sequence.id,
    blocks,
    additions,
    pendingCount,
    sections: [
      ...new Map(
        [...prepared.initial.items.values(), ...prepared.current.items.values()]
          .filter(isCuesheetSection)
          .map((item) => [
            item.id,
            { sourceItemId: item.id, title: item.title },
          ]),
      ).values(),
    ],
  });
}

function recordOf(
  facets: PlayoutSourceFacetValue[],
  kind: "data" | "overrides" | "editorOverrides" | "htmlInputs",
): Record<string, unknown> {
  return Object.fromEntries(
    facets.flatMap((entry) =>
      entry.facet.kind === kind &&
      "key" in entry.facet &&
      entry.cell.state === "value"
        ? [[entry.facet.key, entry.cell.value]]
        : [],
    ),
  );
}
function bump(value: number) {
  if (value === Number.MAX_SAFE_INTEGER) throw new Error("revision_exhausted");
  return value + 1;
}
function applyUsageFacets(
  usage: PlayoutUsage,
  facets: PlayoutSourceFacetValue[],
): PlayoutUsage {
  const design = facets.find((entry) => entry.facet.kind === "design")?.cell;
  if (design?.state !== "value")
    throw new Error("playout_source_design_missing");
  const title = facets.find((entry) => entry.facet.kind === "title");
  if (title?.cell.state !== "value")
    throw new Error("playout_source_title_missing");
  if (isCuesheetHtml(usage)) {
    const htmlInputs = recordOf(facets, "htmlInputs");
    const step = facets.find((entry) => entry.facet.kind === "htmlStep")?.cell;
    if (step?.state !== "value")
      throw new Error("playout_source_html_step_missing");
    const nextDesign = design.value as { kind: "html"; ref: typeof usage.ref };
    if (nextDesign.kind !== "html")
      throw new Error("playout_source_design_kind_invalid");
    const changed =
      canonicalJson(nextDesign.ref) !== canonicalJson(usage.ref) ||
      title.cell.value !== usage.title ||
      step.value !== usage.htmlStep ||
      canonicalJson(htmlInputs) !== canonicalJson(usage.htmlInputs);
    return htmlCuesheetUsageSchema.parse({
      ...usage,
      title: title.cell.value,
      htmlInputs,
      ref: nextDesign.ref,
      htmlStep: step.value,
      revision: changed ? bump(usage.revision) : usage.revision,
    });
  }
  const values = recordOf(facets, "data");
  const step = facets.find((entry) => entry.facet.kind === "motionStep")?.cell;
  const motionStep =
    step?.state === "value" ? (step.value as string) : undefined;
  const { motionStep: _previousStep, ...nativeUsage } = usage;
  const overrides = recordOf(facets, "overrides");
  const editorOverrides = recordOf(facets, "editorOverrides");
  const dataChanged =
    canonicalJson(values) !== canonicalJson(usage.data.values);
  const nextDesign = design.value as {
    definitionRef: GraphicUsage["instance"]["definitionRef"];
    variantId: string | null;
  };
  if (!nextDesign.definitionRef)
    throw new Error("playout_source_design_kind_invalid");
  const instanceChanged =
    canonicalJson(nextDesign.definitionRef) !==
      canonicalJson(usage.instance.definitionRef) ||
    nextDesign.variantId !== usage.instance.variantId ||
    canonicalJson(overrides) !== canonicalJson(usage.instance.overrides) ||
    canonicalJson(editorOverrides) !==
      canonicalJson(usage.instance.editorOverrides ?? {});
  const changed =
    title.cell.value !== usage.title ||
    dataChanged ||
    instanceChanged ||
    motionStep !== usage.motionStep;
  return {
    ...nativeUsage,
    ...(motionStep !== undefined ? { motionStep } : {}),
    title: title.cell.value as string,
    revision: changed ? bump(usage.revision) : usage.revision,
    data: {
      revision: dataChanged ? bump(usage.data.revision) : usage.data.revision,
      values: values as GraphicUsage["data"]["values"],
    },
    instance: {
      ...usage.instance,
      definitionRef: nextDesign.definitionRef,
      variantId: nextDesign.variantId,
      revision: instanceChanged
        ? bump(usage.instance.revision)
        : usage.instance.revision,
      overrides: overrides as GraphicUsage["instance"]["overrides"],
      ...(usage.instance.editorOverrides !== undefined ||
      Object.keys(editorOverrides).length > 0
        ? {
            editorOverrides:
              editorOverrides as GraphicUsage["instance"]["editorOverrides"],
          }
        : {}),
    },
  };
}

/** The caller must bind the exact source/project snapshots to a review token and
 * CAS, then validate final usages against publications and asset access. This
 * pure bridge neither writes a database nor changes any active output instance. */
export function applyPlayoutProjectSourceReview(
  project: unknown,
  currentCue: unknown,
  requestValue: PlayoutProjectSourceApplyRequest,
  replacementSteps: ReadonlyMap<string, PlayoutStep[]> = new Map(),
): {
  project: PlayoutProject;
  accepted: PlayoutProjectSourceAcceptance[];
  changed: boolean;
} {
  const request = playoutProjectSourceApplySchema.parse(requestValue);
  const prepared = prepare(project, currentCue, request.sequenceId);
  const beforeSequence = playoutSequenceSchema.parse(prepared.sequence);
  const seen = new Set<string>();
  const accepted: PlayoutProjectSourceAcceptance[] = [];
  let changed = false;
  const removed = new Set<string>();
  const projectStructuresBefore = indexProjectSequence(prepared.sequence);
  const structures: Array<{
    target: PlayoutProjectSourceApplyRequest["blocks"][number];
    block: PlayoutBlock | PlayoutWaitingEntry;
    review: PlayoutSourceReview;
    facets: PlayoutSourceFacetValue[];
  }> = [];
  const originalUsages = new Map(
    [...prepared.sequence.blocks, ...(prepared.sequence.waiting ?? [])].map(
      (b) => [b.id, canonicalJson(b.usage)],
    ),
  );
  const originalUsageRevisions = new Map(
    [...prepared.sequence.blocks, ...(prepared.sequence.waiting ?? [])].map(
      (b) => [b.id, b.usage.revision],
    ),
  );
  const revised = new Set<string>();
  for (const target of request.blocks) {
    const block = [
      ...prepared.sequence.blocks,
      ...(prepared.sequence.waiting ?? []),
    ].find((entry) => entry.id === target.blockId);
    const review = prepared.reviews.get(target.blockId);
    if (!block || !review || seen.has(target.blockId))
      throw new Error("playout_source_block_decision_invalid");
    seen.add(target.blockId);
    if (target.deletion) {
      if (
        review.state !== "source-deleted" ||
        target.decisions.length ||
        target.replaceDesign ||
        target.replaceStructure ||
        target.placement
      )
        throw new Error("playout_source_block_decision_invalid");
      accepted.push({
        blockId: block.id,
        sourceItemId: block.sourceItemId as string,
        facets: [],
        changedFacets: [],
        deletion: target.deletion,
      });
      if (target.deletion === "remove") {
        removed.add(block.id);
        changed = true;
      } else if (block.sourceDeletedRevision === undefined) {
        block.sourceDeletedRevision = prepared.cue.revision;
        block.revision = bump(block.revision);
        revised.add(block.id);
        changed = true;
      }
      continue;
    }
    if (
      target.replaceStructure &&
      !target.decisions.some(
        (d) =>
          ["parent", "section", "order"].includes(d.facet.kind) &&
          d.choice !== "skip",
      )
    )
      throw new Error("playout_source_block_decision_invalid");
    if (
      target.placement &&
      (!target.replaceStructure ||
        !target.decisions.some(
          (d) =>
            ["parent", "section", "order"].includes(d.facet.kind) &&
            d.choice === "source",
        ))
    )
      throw new Error("playout_source_block_decision_invalid");
    // Empty selection is a genuine no-op, including structural rows. Ready rows
    // still validate skip decisions so unknown or duplicate facets are rejected.
    if (target.decisions.length === 0) continue;
    if (
      review.state !== "ready" &&
      target.decisions.every((decision) => decision.choice === "skip")
    )
      continue;
    if (target.replaceDesign && review.currentSource.kind === "graphic") {
      const design = review.currentSource.facets.find(
        (entry) => entry.facet.kind === "design",
      )?.cell;
      if (
        design?.state === "value" &&
        "kind" in (design.value as object) !== isCuesheetHtml(block.usage)
      )
        throw new Error("playout_source_design_kind_invalid");
    }
    const result = applyPlayoutSourceReview(review, {
      currentSourceVersion: review.currentSource.version,
      currentProjectRevision: prepared.project.revision,
      decisions: target.decisions as PlayoutSourceDecision[],
      replaceDesign: target.replaceDesign,
      replaceStructure: target.replaceStructure,
    });
    if (result.acceptedFacets.length === 0) continue;
    if (target.replaceStructure)
      structures.push({ target, block, review, facets: result.projectFacets });
    accepted.push({
      blockId: block.id,
      sourceItemId: block.sourceItemId as string,
      facets: result.acceptedFacets,
      changedFacets: result.changedFacets,
    });
    const previousGeometry = canonicalJson({
      steps: block.steps,
      widthGu: "widthGu" in block ? block.widthGu : null,
    });
    const nextUsage = applyUsageFacets(block.usage, result.projectFacets);
    if (target.replaceDesign) {
      const design = target.decisions.find(
        (entry) => entry.facet.kind === "design",
      );
      if (design?.choice === "source") {
        const steps = isCuesheetHtml(nextUsage)
          ? replacementSteps.get(block.id)
          : [];
        if (!steps) throw new Error("playout_source_design_material_required");
        // A changed step identity/order invalidates the old divider mapping.
        if (
          "widthGu" in block &&
          block.steps.map((s) => s.id).join("\0") !==
            steps.map((s) => s.id).join("\0")
        )
          delete block.stepBoundariesGu;
        block.steps = steps.map((step) => ({ ...step }));
        if ("widthGu" in block)
          block.widthGu = Math.max(
            block.widthGu,
            minimumPlayoutWidth(steps, block.stepBoundariesGu),
          );
      }
    }
    if (
      isCuesheetHtml(nextUsage) &&
      !block.steps.some((step) => step.id === nextUsage.htmlStep)
    )
      throw new Error("playout_source_design_usage_invalid");
    if (
      previousGeometry !==
        canonicalJson({
          steps: block.steps,
          widthGu: "widthGu" in block ? block.widthGu : null,
        }) ||
      canonicalJson(block.sourceCheckpoint) !==
        canonicalJson(result.checkpoint) ||
      canonicalJson(block.usage) !== canonicalJson(nextUsage)
    ) {
      block.sourceCheckpoint = result.checkpoint;
      block.usage = nextUsage;
      block.revision = bump(block.revision);
      revised.add(block.id);
      changed = true;
    }
  }
  // Relationships and explicit geometry are applied as one validated batch.
  // Other blocks are never moved, expanded, detached or removed implicitly.
  const sourceBlocks = new Map(
    prepared.sequence.blocks
      .filter(
        (b) => !removed.has(b.id) && readPlayoutSourceOrigin(b).kind === "cue",
      )
      .map((b) => [b.sourceItemId, b]),
  );
  const chosenSources = new Map<string, PlayoutSourceFacet[]>();
  for (const { target, block, facets } of structures) {
    const chosen = target.decisions
      .filter(
        (d) =>
          d.choice === "source" &&
          ["parent", "section", "order"].includes(d.facet.kind),
      )
      .map((d) => d.facet);
    if (!chosen.length) continue;
    chosenSources.set(block.id, chosen);
    const value = (kind: "parent" | "section" | "order") => {
      const cell = facets.find((f) => f.facet.kind === kind)?.cell;
      if (cell?.state !== "value")
        throw new Error("playout_source_structure_invalid");
      return cell.value;
    };
    const sourceParent = value("parent") as string | null;
    const parent =
      sourceParent === null ? null : sourceBlocks.get(sourceParent);
    if (sourceParent !== null && !parent)
      throw new Error("playout_source_structure_parent_missing");
    const section = value("section") as string | null;
    const order = value("order") as PlayoutSourceStructure["order"];
    const before = canonicalJson(block);
    if ("startGu" in block) {
      if (chosen.some((f) => f.kind === "parent")) {
        block.parentBlockId = parent?.id ?? null;
        block.usage.parentId = block.parentBlockId;
      }
      if (chosen.some((f) => f.kind === "section"))
        block.layoutSectionId = section;
      if (target.placement) {
        block.startGu = target.placement.startGu;
        block.trackId = target.placement.trackId;
      }
    } else {
      const previous = projectStructuresBefore.get(block.id);
      if (!previous) throw new Error("playout_source_structure_invalid");
      const planned = { ...previous, order: { ...previous.order } };
      if (chosen.some((f) => f.kind === "parent")) {
        planned.parentSourceItemId = sourceParent;
        block.requested.parentBlockId = parent?.id ?? null;
      }
      if (chosen.some((f) => f.kind === "section"))
        planned.sourceSectionId = section;
      if (chosen.some((f) => f.kind === "order")) {
        planned.order = order;
        const anchor =
          order.previousSourceItemId === null
            ? null
            : sourceBlocks.get(order.previousSourceItemId);
        if (order.previousSourceItemId !== null && !anchor)
          throw new Error("playout_source_structure_anchor_missing");
        block.requested.afterBlockId = anchor?.id ?? null;
      }
      if (target.placement) {
        if (
          !prepared.sequence.tracks.some(
            (t) => t.id === target.placement?.trackId,
          )
        )
          throw new Error("playout_source_structure_invalid");
        block.requested.startGu = target.placement.startGu;
        block.requested.trackId = target.placement.trackId;
      }
      block.sourceStructure = planned;
    }
    if (canonicalJson(block) !== before) {
      if (
        canonicalJson(block.usage) !== originalUsages.get(block.id) &&
        block.usage.revision === originalUsageRevisions.get(block.id)
      )
        block.usage.revision = bump(block.usage.revision);
      if (!revised.has(block.id)) {
        block.revision = bump(block.revision);
        revised.add(block.id);
      }
      changed = true;
    }
  }
  prepared.sequence.blocks = prepared.sequence.blocks.filter(
    (b) => !removed.has(b.id),
  );
  if (prepared.sequence.waiting)
    prepared.sequence.waiting = prepared.sequence.waiting.filter(
      (b) => !removed.has(b.id),
    );
  if (
    prepared.sequence.blocks.some(
      (b) => b.parentBlockId && removed.has(b.parentBlockId),
    )
  )
    throw new Error("playout_source_structure_children_required");
  if (changed) {
    assertPlayoutTracksEditable(beforeSequence, prepared.sequence);
    try {
      validatePlayoutSequence(prepared.sequence);
    } catch {
      if (structures.length || removed.size)
        throw new Error("playout_source_structure_no_space");
      throw new Error("playout_source_design_no_space");
    }
    const actual = indexProjectSequence(prepared.sequence);
    for (const { block, review } of structures) {
      const final = actual.get(block.id);
      if (!final) throw new Error("playout_source_structure_invalid");
      for (const facet of chosenSources.get(block.id) ?? []) {
        const source = review.rows.find(
          (r) =>
            playoutSourceFacetKey(r.facet) === playoutSourceFacetKey(facet),
        )?.source;
        const value =
          facet.kind === "parent"
            ? final.parentSourceItemId
            : facet.kind === "section"
              ? final.sourceSectionId
              : final.order;
        if (
          source?.state !== "value" ||
          canonicalJson(source.value) !== canonicalJson(value)
        )
          throw new Error(
            facet.kind === "order"
              ? "playout_source_structure_order_mismatch"
              : "playout_source_structure_invalid",
          );
      }
    }
    prepared.sequence.revision = bump(prepared.sequence.revision);
    prepared.project.revision = bump(prepared.project.revision);
  }
  return {
    project: playoutProjectSchema.parse(prepared.project),
    accepted,
    changed,
  };
}
