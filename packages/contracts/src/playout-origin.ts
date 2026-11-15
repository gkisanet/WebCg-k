import { z } from "zod";
import {
  playoutSourceCheckpointSchema,
  playoutSourceFacetValueSchema,
  playoutSourceItemStateSchema,
} from "./playout-source-review";
import { type PlayoutUsage, playoutUsageReference } from "./playout-usage";
import { canonicalJson, graphicReferenceSchema, id } from "./values";

const sourceId = id.refine((value) => !value.includes("\0"));

/** Source identity is separate from a local usage's rendering context. */
export const playoutSourceOriginSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("cue"),
    workspaceId: sourceId,
    cuesheetId: sourceId,
    sourceItemId: sourceId,
  }),
  z.strictObject({
    kind: z.literal("publication"),
    workspaceId: sourceId,
    definitionRef: graphicReferenceSchema.extend({ id: sourceId }),
  }),
]);
export type PlayoutOrigin = z.infer<typeof playoutSourceOriginSchema>;

/** Additional cue baseline, captured once on explicit import. No generated IDs. */
export const playoutSourceSeedSchema = z
  .strictObject({
    kind: z.literal("graphic"),
    origin: playoutSourceCheckpointSchema.shape.origin,
    version: playoutSourceCheckpointSchema.shape.seed,
    facets: z.array(playoutSourceFacetValueSchema).max(20_000),
  })
  .superRefine((seed, context) => {
    if (!playoutSourceItemStateSchema.safeParse(seed).success)
      context.addIssue({
        code: "custom",
        message: "추가 원천 기준이 올바르지 않습니다.",
      });
    for (const kind of [
      "title",
      "design",
      "parent",
      "section",
      "order",
    ] as const)
      if (seed.facets.filter((entry) => entry.facet.kind === kind).length !== 1)
        context.addIssue({
          code: "custom",
          path: ["facets"],
          message: "원천 기준의 필수 속성이 없습니다.",
        });
    if (seed.facets.some((entry) => entry.cell.state !== "value"))
      context.addIssue({
        code: "custom",
        path: ["facets"],
        message: "추가 원천 기준은 캡처한 실제 값만 포함합니다.",
      });
    const keys = seed.facets.map((entry) => canonicalJson(entry.facet));
    if (new Set(keys).size !== keys.length)
      context.addIssue({
        code: "custom",
        path: ["facets"],
        message: "원천 기준 속성이 중복됩니다.",
      });
  });
export type PlayoutSourceSeed = z.infer<typeof playoutSourceSeedSchema>;

export type PlayoutOriginEntry = {
  sourceItemId: string | null;
  sourceItemRevision: number | null;
  sourceSectionId: string | null;
  sourceOrigin?: PlayoutOrigin;
  sourceSeed?: PlayoutSourceSeed;
  sourceCheckpoint?: z.infer<typeof playoutSourceCheckpointSchema>;
  sourceDeletedRevision?: number;
  usage: PlayoutUsage;
};

/** Reading legacy identity never adds fields or rewrites a frozen snapshot. */
export function readPlayoutSourceOrigin(
  entry: PlayoutOriginEntry,
): PlayoutOrigin {
  if (entry.sourceOrigin)
    return playoutSourceOriginSchema.parse(entry.sourceOrigin);
  if (entry.sourceItemId === null || entry.sourceItemRevision === null)
    throw new Error("timeline_source_origin");
  return {
    kind: "cue",
    workspaceId: entry.usage.workspaceId,
    cuesheetId: entry.usage.cuesheetId,
    sourceItemId: entry.sourceItemId,
  };
}

export function playoutLayoutSection(entry: {
  sourceSectionId: string | null;
  layoutSectionId?: string | null;
}) {
  return entry.layoutSectionId === undefined
    ? entry.sourceSectionId
    : entry.layoutSectionId;
}

/** Also used on frozen output, where controller-only seed/checkpoint are absent. */
export function validatePlayoutEntrySource(entry: PlayoutOriginEntry) {
  const origin = readPlayoutSourceOrigin(entry);
  if (origin.workspaceId !== entry.usage.workspaceId)
    throw new Error("timeline_source_origin");
  if (origin.kind === "publication") {
    if (
      entry.sourceItemId !== null ||
      entry.sourceItemRevision !== null ||
      entry.sourceSectionId !== null ||
      entry.sourceSeed !== undefined ||
      entry.sourceCheckpoint !== undefined ||
      entry.sourceDeletedRevision !== undefined ||
      canonicalJson(origin.definitionRef) !==
        canonicalJson(playoutUsageReference(entry.usage))
    )
      throw new Error("timeline_source_origin");
    return;
  }
  if (
    entry.sourceItemId !== origin.sourceItemId ||
    entry.sourceItemRevision === null ||
    origin.cuesheetId !== entry.usage.cuesheetId
  )
    throw new Error("timeline_source_origin");
  const expected = {
    workspaceId: origin.workspaceId,
    cuesheetId: origin.cuesheetId,
    sourceItemId: origin.sourceItemId,
  };
  if (
    entry.sourceCheckpoint &&
    (canonicalJson(entry.sourceCheckpoint.origin) !== canonicalJson(expected) ||
      entry.sourceCheckpoint.seed.itemRevision > entry.sourceItemRevision)
  )
    throw new Error("timeline_source_checkpoint");
  if (entry.sourceSeed) {
    const seed = playoutSourceSeedSchema.parse(entry.sourceSeed);
    const section = seed.facets.find(
      (entry) => entry.facet.kind === "section",
    )?.cell;
    if (
      canonicalJson(seed.origin) !== canonicalJson(expected) ||
      seed.version.itemRevision !== entry.sourceItemRevision ||
      section?.state !== "value" ||
      section.value !== entry.sourceSectionId ||
      !entry.sourceCheckpoint ||
      canonicalJson(entry.sourceCheckpoint.seed) !== canonicalJson(seed.version)
    )
      throw new Error("timeline_source_seed");
  }
}
