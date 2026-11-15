import { z } from "zod";
import {
  type CuesheetItem,
  cuesheetItemSchema,
  type GraphicUsage,
  graphicUsageSchema,
  isCuesheetHtml,
  isCuesheetSection,
} from "./authoring";
import { graphicInstanceSchema, MAX_GRAPHIC_PROPERTIES } from "./graphics";
import { htmlValueSchema } from "./html-cuesheet";
import { playoutUsageSchema } from "./playout-usage";
import { MAX_SCENE_FIELDS } from "./scene";
import { MAX_EDITOR_PROPERTIES } from "./static-editor-overrides";
import { canonicalJson, graphicReferenceSchema, id, revision } from "./values";

const token = revision.min(1);
const sourceId = id.refine((value) => !value.includes("\0"));
const fixedKinds = ["title", "design", "parent", "section", "order"] as const;
const keyedKinds = [
  "data",
  "overrides",
  "editorOverrides",
  "htmlInputs",
] as const;
const MAX_FACETS =
  6 + MAX_SCENE_FIELDS + MAX_GRAPHIC_PROPERTIES + MAX_EDITOR_PROPERTIES;
const originSchema = z.strictObject({
  workspaceId: sourceId,
  cuesheetId: sourceId,
  sourceItemId: sourceId,
});
const capturedVersionSchema = z.strictObject({
  cuesheetRevision: token,
  itemRevision: token,
});
export const playoutSourceVersionSchema = z.strictObject({
  cuesheetRevision: token,
  itemRevision: token.nullable(),
});
export type PlayoutSourceOrigin = z.infer<typeof originSchema>;
export type PlayoutSourceVersion = z.infer<typeof playoutSourceVersionSchema>;
export const playoutSourceFacetSchema = z.union([
  z.strictObject({ kind: z.enum([...fixedKinds, "htmlStep", "motionStep"]) }),
  z.strictObject({ kind: z.enum(keyedKinds), key: id }),
]);
export type PlayoutSourceFacet = z.infer<typeof playoutSourceFacetSchema>;
export const playoutSourceDesignSchema = z.union([
  z.strictObject({
    definitionRef: graphicInstanceSchema.shape.definitionRef,
    variantId: id.nullable(),
  }),
  z.strictObject({ kind: z.literal("html"), ref: graphicReferenceSchema }),
]);
export const playoutSourceOrderSchema = z
  .strictObject({
    previousSourceItemId: sourceId.nullable(),
    nextSourceItemId: sourceId.nullable(),
  })
  .refine(
    (value) =>
      value.previousSourceItemId === null ||
      value.previousSourceItemId !== value.nextSourceItemId,
    "순서의 앞뒤 항목이 같습니다.",
  );
export type PlayoutSourceOrder = z.infer<typeof playoutSourceOrderSchema>;
export type PlayoutSourceCell =
  | { state: "absent" }
  | { state: "value"; value: unknown };

const rawCell = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("absent") }),
  z.strictObject({
    state: z.literal("value"),
    value: z
      .unknown()
      .refine(
        (value) => value !== undefined,
        "값 미지정은 absent로 표시하세요.",
      ),
  }),
]);
const facetValue = z
  .strictObject({ facet: playoutSourceFacetSchema, cell: rawCell })
  .transform((entry, context) => {
    if (entry.cell.state === "absent") {
      if (
        fixedKinds.includes(entry.facet.kind as (typeof fixedKinds)[number])
      ) {
        context.addIssue({
          code: "custom",
          path: ["cell"],
          message: "고정 항목 속성은 값이 필요합니다.",
        });
        return z.NEVER;
      }
      return entry;
    }
    const supplied = entry.cell.value;
    let parsed: z.ZodSafeParseResult<unknown>;
    switch (entry.facet.kind) {
      case "title":
        parsed = graphicUsageSchema.shape.title.safeParse(supplied);
        break;
      case "design":
        parsed = playoutSourceDesignSchema.safeParse(supplied);
        break;
      case "htmlStep":
      case "motionStep":
        parsed = id.safeParse(supplied);
        break;
      case "htmlInputs":
        parsed = htmlValueSchema.safeParse(supplied);
        break;
      case "parent":
      case "section":
        parsed = sourceId.nullable().safeParse(supplied);
        break;
      case "order":
        parsed = playoutSourceOrderSchema.safeParse(supplied);
        break;
      case "data":
        parsed = graphicUsageSchema.shape.data.safeParse({
          revision: 1,
          values: { value: supplied },
        });
        break;
      case "overrides":
        parsed = graphicInstanceSchema.shape.overrides.safeParse({
          value: supplied,
        });
        break;
      case "editorOverrides":
        parsed = graphicInstanceSchema.shape.editorOverrides
          .unwrap()
          .safeParse({ value: supplied });
        break;
    }
    if (!parsed.success) {
      context.addIssue({
        code: "custom",
        path: ["cell", "value"],
        message: "원천 속성의 값 종류·범위를 확인하세요.",
      });
      return z.NEVER;
    }
    let value = parsed.data;
    if (entry.facet.kind === "data")
      value = (parsed.data as GraphicUsage["data"]).values.value;
    else if (
      entry.facet.kind === "overrides" ||
      entry.facet.kind === "editorOverrides"
    )
      value = (parsed.data as Record<string, unknown>).value;
    return { facet: entry.facet, cell: { state: "value" as const, value } };
  });
export type PlayoutSourceFacetValue = z.infer<typeof facetValue>;
export const playoutSourceFacetValueSchema = facetValue;
function referencesOwnSourceItem(
  entry: { facet: PlayoutSourceFacet; cell: PlayoutSourceCell },
  sourceItemId: string,
): boolean {
  if (entry.cell.state !== "value") return false;
  if (entry.facet.kind === "parent" || entry.facet.kind === "section")
    return entry.cell.value === sourceItemId;
  if (entry.facet.kind !== "order") return false;
  const order = entry.cell.value as PlayoutSourceOrder;
  return (
    order.previousSourceItemId === sourceItemId ||
    order.nextSourceItemId === sourceItemId
  );
}
export function playoutSourceFacetKey(value: unknown): string {
  return canonicalJson(playoutSourceFacetSchema.parse(value));
}
const facetList = z
  .array(facetValue)
  .max(MAX_FACETS)
  .superRefine((entries, context) => {
    const seen = new Set<string>();
    for (const [index, entry] of entries.entries()) {
      const key = playoutSourceFacetKey(entry.facet);
      if (seen.has(key))
        context.addIssue({
          code: "custom",
          path: [index],
          message: "원천 속성 중복",
        });
      seen.add(key);
    }
    for (const [kind, limit] of [
      ["htmlInputs", 200],
      ["data", MAX_SCENE_FIELDS],
      ["overrides", MAX_GRAPHIC_PROPERTIES],
      ["editorOverrides", MAX_EDITOR_PROPERTIES],
    ] as const)
      if (entries.filter((entry) => entry.facet.kind === kind).length > limit)
        context.addIssue({ code: "custom", message: "원천 속성 한도 초과" });
    for (const kind of fixedKinds)
      if (!seen.has(playoutSourceFacetKey({ kind })))
        context.addIssue({
          code: "custom",
          message: `원천 고정 속성 누락: ${kind}`,
        });
  });
export const playoutSourceFacetsSchema = facetList;

const captureSchema = z
  .strictObject({
    facet: playoutSourceFacetSchema,
    cell: rawCell,
    sourceVersion: capturedVersionSchema,
  })
  .transform((value, context) => {
    const parsed = facetValue.safeParse({
      facet: value.facet,
      cell: value.cell,
    });
    if (!parsed.success) {
      context.addIssue({
        code: "custom",
        message: "반영 기준의 값 종류·범위를 확인하세요.",
      });
      return z.NEVER;
    }
    return { ...parsed.data, sourceVersion: value.sourceVersion };
  });
// Initial values stay in the immutable source snapshot. Only explicit accepted
// facets are stored here; no generated block, sequence or instance ID enters it.
export const playoutSourceCheckpointSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    origin: originSchema,
    seed: capturedVersionSchema,
    acknowledgements: z.array(captureSchema).max(2 * MAX_FACETS),
  })
  .superRefine((checkpoint, context) => {
    const seen = new Set<string>();
    const history = new Map<number, number>([
      [checkpoint.seed.cuesheetRevision, checkpoint.seed.itemRevision],
    ]);
    for (const [index, entry] of checkpoint.acknowledgements.entries()) {
      if (referencesOwnSourceItem(entry, checkpoint.origin.sourceItemId))
        context.addIssue({
          code: "custom",
          path: ["acknowledgements", index, "cell"],
          message: "원천 항목이 자기 자신을 부모·섹션·이웃으로 참조합니다.",
        });
      const key = playoutSourceFacetKey(entry.facet);
      if (seen.has(key))
        context.addIssue({
          code: "custom",
          path: ["acknowledgements", index],
          message: "반영 기준 속성 중복",
        });
      seen.add(key);
      const recorded = history.get(entry.sourceVersion.cuesheetRevision);
      if (
        recorded !== undefined &&
        recorded !== entry.sourceVersion.itemRevision
      )
        context.addIssue({
          code: "custom",
          path: ["acknowledgements", index, "sourceVersion"],
          message: "같은 큐시트 버전의 항목 버전이 다릅니다.",
        });
      history.set(
        entry.sourceVersion.cuesheetRevision,
        entry.sourceVersion.itemRevision,
      );
      if (
        entry.sourceVersion.cuesheetRevision <
          checkpoint.seed.cuesheetRevision ||
        entry.sourceVersion.itemRevision < checkpoint.seed.itemRevision ||
        (entry.sourceVersion.cuesheetRevision ===
          checkpoint.seed.cuesheetRevision &&
          entry.sourceVersion.itemRevision !== checkpoint.seed.itemRevision)
      )
        context.addIssue({
          code: "custom",
          path: ["acknowledgements", index, "sourceVersion"],
          message: "최초 원천보다 오래된 반영 기준입니다.",
        });
    }
    const ordered = [...history].sort(([left], [right]) => left - right);
    for (let index = 1; index < ordered.length; index++) {
      const previous = ordered[index - 1];
      const next = ordered[index];
      if (previous && next && next[1] < previous[1])
        context.addIssue({
          code: "custom",
          path: ["acknowledgements"],
          message: "원천 항목 버전 이력이 뒤로 돌아갑니다.",
        });
    }
  });
export type PlayoutSourceCheckpoint = z.infer<
  typeof playoutSourceCheckpointSchema
>;

export function createPlayoutSourceCheckpoint(
  origin: PlayoutSourceOrigin,
  seed: z.infer<typeof capturedVersionSchema>,
): PlayoutSourceCheckpoint {
  return playoutSourceCheckpointSchema.parse({
    schemaVersion: 1,
    origin,
    seed,
    acknowledgements: [],
  });
}
export function validatePlayoutSourceCheckpoint(
  value: unknown,
  expected: {
    origin: PlayoutSourceOrigin;
    seed: z.infer<typeof capturedVersionSchema>;
  },
): PlayoutSourceCheckpoint {
  const checkpoint = playoutSourceCheckpointSchema.parse(value);
  if (
    canonicalJson(checkpoint.origin) !==
      canonicalJson(originSchema.parse(expected.origin)) ||
    canonicalJson(checkpoint.seed) !==
      canonicalJson(capturedVersionSchema.parse(expected.seed))
  )
    throw new Error("playout_source_checkpoint_identity_mismatch");
  return checkpoint;
}

export type PlayoutSourceStructure = {
  parentSourceItemId: string | null;
  sourceSectionId: string | null;
  order: PlayoutSourceOrder;
};
/** Parent/section/order are original-source identities supplied by the caller.
 * Local usage.parentId contains generated block IDs and must be mapped first. */
export function extractPlayoutSourceFacets(
  value: unknown,
  structure: PlayoutSourceStructure,
): PlayoutSourceFacetValue[] {
  const item = playoutUsageSchema.parse(value);
  const entries: PlayoutSourceFacetValue[] = [
    { facet: { kind: "title" }, cell: { state: "value", value: item.title } },
    {
      facet: { kind: "design" },
      cell: {
        state: "value",
        value: isCuesheetHtml(item)
          ? { kind: "html", ref: item.ref }
          : {
              definitionRef: item.instance.definitionRef,
              variantId: item.instance.variantId,
            },
      },
    },
    {
      facet: { kind: "parent" },
      cell: { state: "value", value: structure.parentSourceItemId },
    },
    {
      facet: { kind: "section" },
      cell: { state: "value", value: structure.sourceSectionId },
    },
    {
      facet: { kind: "order" },
      cell: { state: "value", value: structure.order },
    },
  ];
  if (isCuesheetHtml(item)) {
    entries.push({
      facet: { kind: "htmlStep" },
      cell: { state: "value", value: item.htmlStep },
    });
    for (const [key, value] of Object.entries(item.htmlInputs))
      entries.push({
        facet: { kind: "htmlInputs", key },
        cell: { state: "value", value },
      });
    return facetList.parse(entries);
  }
  if (item.motionStep !== undefined)
    entries.push({
      facet: { kind: "motionStep" },
      cell: { state: "value", value: item.motionStep },
    });
  for (const [kind, values] of [
    ["data", item.data.values],
    ["overrides", item.instance.overrides],
    ["editorOverrides", item.instance.editorOverrides ?? {}],
  ] as const)
    for (const [key, entry] of Object.entries(values))
      entries.push({
        facet: { kind, key },
        cell: { state: "value", value: entry },
      });
  return facetList.parse(entries);
}

export const playoutSourceItemStateSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("graphic"),
      origin: originSchema,
      version: capturedVersionSchema,
      facets: facetList,
    }),
    z.strictObject({
      kind: z.literal("section"),
      origin: originSchema,
      version: capturedVersionSchema,
      title: graphicUsageSchema.shape.title,
    }),
    z.strictObject({
      kind: z.literal("deleted"),
      origin: originSchema,
      version: z.strictObject({
        cuesheetRevision: token,
        itemRevision: z.null(),
      }),
    }),
  ])
  .superRefine((state, context) => {
    if (state.kind !== "graphic") return;
    for (const [index, entry] of state.facets.entries())
      if (referencesOwnSourceItem(entry, state.origin.sourceItemId))
        context.addIssue({
          code: "custom",
          path: ["facets", index, "cell"],
          message: "원천 항목이 자기 자신을 부모·섹션·이웃으로 참조합니다.",
        });
  });
export type PlayoutSourceItemState = z.infer<
  typeof playoutSourceItemStateSchema
>;
export type PlayoutSourceGraphicState = Extract<
  PlayoutSourceItemState,
  { kind: "graphic" }
>;
export function capturePlayoutSourceItem(
  value: CuesheetItem,
  cuesheetRevision: number,
  structure: PlayoutSourceStructure,
): PlayoutSourceItemState {
  const item = cuesheetItemSchema.parse(value);
  if (
    !isCuesheetSection(item) &&
    item.parentId !== structure.parentSourceItemId
  )
    throw new Error("playout_source_parent_context_mismatch");
  const common = {
    origin: {
      workspaceId: item.workspaceId,
      cuesheetId: item.cuesheetId,
      sourceItemId: item.id,
    },
    version: { cuesheetRevision, itemRevision: item.revision },
  };
  return playoutSourceItemStateSchema.parse(
    isCuesheetSection(item)
      ? { ...common, kind: "section", title: item.title }
      : {
          ...common,
          kind: "graphic",
          facets: extractPlayoutSourceFacets(item, structure),
        },
  );
}
export function deletedPlayoutSourceItem(
  origin: PlayoutSourceOrigin,
  cuesheetRevision: number,
): PlayoutSourceItemState {
  return playoutSourceItemStateSchema.parse({
    kind: "deleted",
    origin,
    version: { cuesheetRevision, itemRevision: null },
  });
}

export type PlayoutSourceComparison =
  | "unchanged"
  | "source-only"
  | "project-only"
  | "converged"
  | "conflict";
export type PlayoutSourceReviewRow = {
  facet: PlayoutSourceFacet;
  baseline: PlayoutSourceCell;
  baselineVersion: z.infer<typeof capturedVersionSchema>;
  source: PlayoutSourceCell;
  project: PlayoutSourceCell;
  comparison: PlayoutSourceComparison;
  requiresDesignReplacement: boolean;
};
export type PlayoutSourceReview = {
  checkpoint: PlayoutSourceCheckpoint;
  initialSource: PlayoutSourceGraphicState;
  currentSource: PlayoutSourceItemState;
  projectFacets: PlayoutSourceFacetValue[];
  projectRevision: number;
  state: "ready" | "source-deleted" | "source-kind-changed";
  design: "same-context" | "replacement-required";
  rows: PlayoutSourceReviewRow[];
};
const absent = (): PlayoutSourceCell => ({ state: "absent" });
const cells = (entries: PlayoutSourceFacetValue[]) =>
  new Map(entries.map((entry) => [playoutSourceFacetKey(entry.facet), entry]));
const cellAt = (
  entries: Map<string, PlayoutSourceFacetValue>,
  facet: PlayoutSourceFacet,
): PlayoutSourceCell =>
  entries.get(playoutSourceFacetKey(facet))?.cell ?? absent();
const sameCell = (left: PlayoutSourceCell, right: PlayoutSourceCell) =>
  canonicalJson(left) === canonicalJson(right);
const sameVersion = (left: PlayoutSourceVersion, right: PlayoutSourceVersion) =>
  canonicalJson(left) === canonicalJson(right);

/** This plans source review only. It performs no publication remapping, asset
 * authorization, GU placement, project revision increment or renderer command. */
export function buildPlayoutSourceReview(input: {
  checkpoint: unknown;
  initialSource: unknown;
  currentSource: unknown;
  projectFacets: unknown;
  projectRevision: number;
  expectedSourceVersion: PlayoutSourceVersion;
}): PlayoutSourceReview {
  const initial = playoutSourceItemStateSchema.parse(input.initialSource);
  if (initial.kind !== "graphic")
    throw new Error("playout_source_initial_graphic_required");
  const checkpoint = validatePlayoutSourceCheckpoint(input.checkpoint, {
    origin: initial.origin,
    seed: initial.version,
  });
  const current = playoutSourceItemStateSchema.parse(input.currentSource);
  const expectedVersion = playoutSourceVersionSchema.parse(
    input.expectedSourceVersion,
  );
  const projectFacets = facetList.parse(input.projectFacets);
  const projectRevision = token.parse(input.projectRevision);
  if (canonicalJson(current.origin) !== canonicalJson(initial.origin))
    throw new Error("playout_source_origin_mismatch");
  if (!sameVersion(current.version, expectedVersion))
    throw new Error("playout_source_review_stale");
  const captures = [
    checkpoint.seed,
    ...checkpoint.acknowledgements.map((entry) => entry.sourceVersion),
  ];
  if (
    captures.some(
      (version) => current.version.cuesheetRevision < version.cuesheetRevision,
    )
  )
    throw new Error("playout_source_cuesheet_revision_regressed");
  if (
    current.kind !== "deleted" &&
    captures.some(
      (version) =>
        current.version.itemRevision < version.itemRevision ||
        (current.version.cuesheetRevision === version.cuesheetRevision &&
          current.version.itemRevision !== version.itemRevision),
    )
  )
    throw new Error("playout_source_item_revision_regressed");
  if (current.kind !== "graphic") {
    if (
      current.version.cuesheetRevision <=
        Math.max(...captures.map((version) => version.cuesheetRevision)) ||
      (current.kind === "section" &&
        current.version.itemRevision <=
          Math.max(...captures.map((version) => version.itemRevision)))
    )
      throw new Error("playout_source_review_stale");
    return {
      checkpoint,
      initialSource: initial,
      currentSource: current,
      projectFacets,
      projectRevision,
      state:
        current.kind === "deleted" ? "source-deleted" : "source-kind-changed",
      design: "same-context",
      rows: [],
    };
  }
  const base = cells(initial.facets),
    source = cells(current.facets),
    local = cells(projectFacets);
  const accepted = new Map(
    checkpoint.acknowledgements.map((entry) => [
      playoutSourceFacetKey(entry.facet),
      entry,
    ]),
  );
  const all = new Map<string, PlayoutSourceFacet>();
  for (const entries of [
    initial.facets,
    current.facets,
    projectFacets,
    checkpoint.acknowledgements,
  ])
    for (const entry of entries)
      all.set(playoutSourceFacetKey(entry.facet), entry.facet);
  const designFacet: PlayoutSourceFacet = { kind: "design" };
  const baseDesign =
    accepted.get(playoutSourceFacetKey(designFacet))?.cell ??
    cellAt(base, designFacet);
  const replacement =
    !sameCell(baseDesign, cellAt(source, designFacet)) ||
    !sameCell(baseDesign, cellAt(local, designFacet));
  const rows = [...all.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, facet]): PlayoutSourceReviewRow => {
      const capture = accepted.get(key);
      const baseline = capture?.cell ?? cellAt(base, facet);
      const baselineVersion = capture?.sourceVersion ?? checkpoint.seed;
      const incoming = cellAt(source, facet),
        project = cellAt(local, facet);
      // Item content cannot change while reusing its permanent revision. Positional
      // section/order may legitimately change with cue revision alone.
      if (
        current.version.cuesheetRevision === baselineVersion.cuesheetRevision &&
        !sameCell(incoming, baseline)
      )
        throw new Error("playout_source_cuesheet_content_token_mismatch");
      if (
        facet.kind !== "section" &&
        facet.kind !== "order" &&
        current.version.itemRevision === baselineVersion.itemRevision &&
        !sameCell(incoming, baseline)
      )
        throw new Error("playout_source_item_content_token_mismatch");
      const sourceChanged = !sameCell(incoming, baseline),
        projectChanged = !sameCell(project, baseline);
      return {
        facet,
        baseline,
        baselineVersion,
        source: incoming,
        project,
        comparison: !sourceChanged
          ? projectChanged
            ? "project-only"
            : "unchanged"
          : !projectChanged
            ? "source-only"
            : sameCell(incoming, project)
              ? "converged"
              : "conflict",
        requiresDesignReplacement:
          replacement &&
          (facet.kind === "design" ||
            facet.kind === "htmlStep" ||
            facet.kind === "motionStep" ||
            keyedKinds.includes(facet.kind as (typeof keyedKinds)[number])),
      };
    });
  return {
    checkpoint,
    initialSource: initial,
    currentSource: current,
    projectFacets,
    projectRevision,
    state: "ready",
    design: replacement ? "replacement-required" : "same-context",
    rows,
  };
}

const decisionSchema = z.strictObject({
  facet: playoutSourceFacetSchema,
  choice: z.enum(["source", "project", "skip"]),
});
export type PlayoutSourceDecision = z.infer<typeof decisionSchema>;
/** Explicit field decisions advance only their source baselines. Keeping the
 * project is an acknowledgement; skipping is not. Structural/design replacement
 * needs its own validated operation and cannot sneak through a data-field patch. */
export function applyPlayoutSourceReview(
  review: PlayoutSourceReview,
  request: {
    currentSourceVersion: PlayoutSourceVersion;
    currentProjectRevision: number;
    decisions: PlayoutSourceDecision[];
    /** Only a publication-validated project bridge may opt into replacement. */
    replaceDesign?: boolean;
    /** Geometry/relations must be validated together by the project bridge. */
    replaceStructure?: boolean;
  },
): {
  checkpoint: PlayoutSourceCheckpoint;
  projectFacets: PlayoutSourceFacetValue[];
  acceptedFacets: PlayoutSourceFacet[];
  changedFacets: PlayoutSourceFacet[];
} {
  const currentVersion = playoutSourceVersionSchema.parse(
    request.currentSourceVersion,
  );
  if (
    token.parse(request.currentProjectRevision) !== review.projectRevision ||
    !sameVersion(currentVersion, review.currentSource.version)
  )
    throw new Error("playout_source_review_stale");
  // Recompute classifications from captured inputs instead of trusting edited
  // UI rows or their comparison labels as an executable patch.
  const checked = buildPlayoutSourceReview({
    ...review,
    expectedSourceVersion: currentVersion,
  });
  if (checked.state !== "ready" || checked.currentSource.kind !== "graphic")
    throw new Error("playout_source_structural_decision_required");
  const decisions = z
    .array(decisionSchema)
    .max(4 * MAX_FACETS)
    .parse(request.decisions);
  const seen = new Set<string>();
  const byFacet = new Map(
    checked.rows.map((row) => [playoutSourceFacetKey(row.facet), row]),
  );
  if (request.replaceDesign) {
    const design = decisions.find((entry) => entry.facet.kind === "design");
    if (
      checked.design !== "replacement-required" ||
      !design ||
      design.choice === "skip" ||
      checked.rows.some(
        (row) =>
          row.requiresDesignReplacement &&
          !decisions.some(
            (entry) =>
              entry.choice !== "skip" &&
              playoutSourceFacetKey(entry.facet) ===
                playoutSourceFacetKey(row.facet),
          ),
      )
    )
      throw new Error("playout_source_design_decisions_required");
  }
  const local = cells(checked.projectFacets);
  const accepted = new Map(
    checked.checkpoint.acknowledgements.map((entry) => [
      playoutSourceFacetKey(entry.facet),
      entry,
    ]),
  );
  const acceptedFacets: PlayoutSourceFacet[] = [],
    changedFacets: PlayoutSourceFacet[] = [];
  for (const decision of decisions) {
    const key = playoutSourceFacetKey(decision.facet);
    const row = byFacet.get(key);
    if (!row || seen.has(key))
      throw new Error("playout_source_decision_invalid");
    seen.add(key);
    if (decision.choice === "skip") continue;
    if (row.requiresDesignReplacement && !request.replaceDesign)
      throw new Error("playout_source_design_replacement_required");
    if (
      decision.choice === "source" &&
      (row.facet.kind === "parent" ||
        row.facet.kind === "section" ||
        row.facet.kind === "order") &&
      !request.replaceStructure &&
      !sameCell(row.project, row.source)
    )
      throw new Error("playout_source_structural_decision_required");
    if (decision.choice === "source" && !sameCell(row.project, row.source)) {
      if (row.source.state === "absent") local.delete(key);
      else local.set(key, { facet: row.facet, cell: row.source });
      changedFacets.push(row.facet);
    }
    accepted.set(
      key,
      captureSchema.parse({
        facet: row.facet,
        cell: row.source,
        sourceVersion: checked.currentSource.version,
      }),
    );
    acceptedFacets.push(row.facet);
  }
  return {
    checkpoint: playoutSourceCheckpointSchema.parse({
      ...checked.checkpoint,
      acknowledgements: [...accepted.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([, value]) => value),
    }),
    projectFacets: facetList.parse([...local.values()]),
    acceptedFacets,
    changedFacets,
  };
}
