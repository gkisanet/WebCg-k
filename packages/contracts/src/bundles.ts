import { z } from "zod";
import {
  type CuesheetItem,
  cuesheetItemSchema,
  type GraphicPublication,
  isCuesheetGraphic,
  isCuesheetHtml,
  isCuesheetSection,
  parseGraphicPublication,
  validateGraphicUsage,
} from "./authoring";
import { copyGraphicItems } from "./graphic-source";
import {
  type HtmlGraphicPublication,
  htmlCuesheetUsageSchema,
  htmlPublicationSchema,
  resolveHtmlCuesheetUsage,
} from "./html-cuesheet";
import {
  remapHtmlProgramDesignUsage,
  remapProgramDesignData,
} from "./program-design-fields";
import {
  type ProgramDesignRelease,
  programDesignReferenceSchema,
  programDesignReleaseSchema,
} from "./program-designs";

const id = z.string().min(1).max(160);
/** A published bundle is an immutable recipe, never a shared cuesheet edit buffer. */
export const graphicBundleItemsSchema = z
  .array(cuesheetItemSchema)
  .min(1)
  .max(100)
  .superRefine((items, ctx) => {
    const ids = new Set<string>();
    let section = 0;
    const graphics = new Set<string>();
    for (const item of items) {
      if (ids.has(item.id))
        ctx.addIssue({ code: "custom", message: "묶음 항목 ID 중복" });
      ids.add(item.id);
      if (isCuesheetSection(item)) {
        section++;
        if (section > 1 || ids.size !== 1)
          ctx.addIssue({
            code: "custom",
            message: "묶음은 하나의 섹션이어야 합니다.",
          });
      } else {
        if (item.parentId !== null && !graphics.has(item.parentId))
          ctx.addIssue({
            code: "custom",
            message: "부모 그래픽은 같은 묶음에서 앞에 있어야 합니다.",
          });
        graphics.add(item.id);
      }
    }
    if (!graphics.size)
      ctx.addIssue({ code: "custom", message: "방송 그래픽이 필요합니다." });
  });
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const graphicBundleSlotKeysSchema = z
  .unknown()
  .transform((value, context): Record<string, string> => {
    if (
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      Object.prototype.toString.call(value) !== "[object Object]" ||
      Object.keys(value).length > 100
    ) {
      context.addIssue({
        code: "custom",
        message: "묶음 대응 키가 올바르지 않습니다.",
      });
      return z.NEVER;
    }
    const entries: [string, string][] = [];
    for (const [key, raw] of Object.entries(value)) {
      const parsed = z.tuple([id, id]).safeParse([key, raw]);
      if (parsed.success) entries.push(parsed.data);
      else
        for (const issue of parsed.error.issues)
          context.addIssue({ ...issue, path: [key, ...issue.path.slice(1)] });
    }
    return Object.fromEntries(entries);
  });
const bundleContents = z.strictObject({
  schemaVersion: z.literal(1),
  id,
  workspaceId: id,
  title: z.string().trim().min(1).max(160),
  programId: id.nullable(),
  designRef: programDesignReferenceSchema.nullable(),
  slotKeys: graphicBundleSlotKeysSchema,
  items: graphicBundleItemsSchema,
});
function validateBundleContents(
  bundle: z.infer<typeof bundleContents>,
  ctx: z.RefinementCtx,
) {
  if (
    bundle.items.some(
      (item) =>
        item.workspaceId !== bundle.workspaceId ||
        item.cuesheetId !== bundle.items[0]?.cuesheetId,
    )
  )
    ctx.addIssue({
      code: "custom",
      message: "묶음 항목의 작업공간 또는 출처 큐시트가 다릅니다.",
    });
  const graphics = new Set(
    bundle.items
      .filter((item) => !isCuesheetSection(item))
      .map((item) => item.id),
  );
  if (
    Object.keys(bundle.slotKeys).some((key) => !graphics.has(key)) ||
    (Object.keys(bundle.slotKeys).length > 0 &&
      (!bundle.designRef || !bundle.programId)) ||
    (bundle.designRef && !bundle.programId)
  )
    ctx.addIssue({
      code: "custom",
      message: "묶음 디자인 연결이 올바르지 않습니다.",
    });
}
export const graphicBundleSchema = bundleContents
  .extend({
    revision,
    createdAt: z.string().datetime(),
  })
  .superRefine(validateBundleContents);
export type GraphicBundle = z.infer<typeof graphicBundleSchema>;
export function parseGraphicBundle(value: unknown): GraphicBundle {
  return graphicBundleSchema.parse(value);
}

/** Mutable bundle buffer; sourceRevision always names the immutable release it opened. */
export const graphicBundleDraftSchema = bundleContents
  .extend({
    revision,
    sourceRevision: revision,
    updatedAt: z.string().datetime(),
  })
  .superRefine(validateBundleContents);
export type GraphicBundleDraft = z.infer<typeof graphicBundleDraftSchema>;
export function parseGraphicBundleDraft(value: unknown): GraphicBundleDraft {
  return graphicBundleDraftSchema.parse(value);
}

/** Publication namespace and fixed revision prove identity, never label or order. */
export function bundleMappingMatches(
  item: CuesheetItem,
  mapping: ProgramDesignRelease["mappings"][number],
) {
  return isCuesheetHtml(item)
    ? mapping.kind === "html" &&
        mapping.graphicId === item.ref.id &&
        mapping.revision === item.ref.revision
    : isCuesheetGraphic(item) &&
        mapping.kind !== "html" &&
        mapping.graphicId === item.instance.definitionRef.id &&
        mapping.revision === item.instance.definitionRef.revision &&
        (mapping.variantId ?? null) === item.instance.variantId;
}
export function bundleSlotKeys(
  items: CuesheetItem[],
  programId: string | null,
  design: ProgramDesignRelease | null,
  unboundItemIds: readonly string[] = [],
): Record<string, string> {
  if (!design || design.programId !== programId) return {};
  const unbound = new Set(unboundItemIds);
  return Object.fromEntries(
    items.flatMap((item) => {
      if (isCuesheetSection(item) || unbound.has(item.id)) return [];
      const matches = design.mappings.filter((m) =>
        bundleMappingMatches(item, m),
      );
      return matches.length === 1 && matches[0]
        ? [[item.id, matches[0].key]]
        : [];
    }),
  );
}
/** Prepared insertions keep role provenance on fresh IDs; direct items remain free. */
export function bundleInsertionSources(
  bundle: GraphicBundle,
  items: CuesheetItem[],
  target: ProgramDesignRelease | null,
) {
  const reference = target
    ? {
        programId: target.programId,
        design: { id: target.id, revision: target.revision },
      }
    : bundle.programId && bundle.designRef
      ? { programId: bundle.programId, design: bundle.designRef }
      : null;
  if (items.length !== bundle.items.length)
    throw new Error("bundle_item_mismatch");
  return Object.fromEntries(
    items.flatMap((item, index) => {
      const original = bundle.items[index];
      if (isCuesheetSection(item)) return [];
      return [
        [
          item.id,
          original && Object.hasOwn(bundle.slotKeys, original.id)
            ? reference
            : null,
        ],
      ];
    }),
  );
}

/** Resolve immutable source meaning before changing references or issuing fresh IDs. */
export async function prepareGraphicBundleInsertion(
  value: GraphicBundle,
  workspaceId: string,
  cuesheetId: string,
  nextId: () => string,
  options: {
    design: ProgramDesignRelease | null;
    readDesign: (
      programId: string,
      reference: { id: string; revision: number },
    ) => Promise<ProgramDesignRelease>;
    readPublication: (reference: {
      id: string;
      revision: number;
    }) => Promise<GraphicPublication>;
    readHtmlPublication?: (reference: {
      id: string;
      revision: number;
    }) => Promise<unknown>;
  },
): Promise<CuesheetItem[]> {
  const bundle = parseGraphicBundle(value);
  const target = options.design;
  if (bundle.workspaceId !== workspaceId)
    throw new Error("bundle_workspace_mismatch");
  if (target && target.programId !== bundle.programId)
    throw new Error("bundle_program_mismatch");
  const publications = new Map<string, Promise<GraphicPublication>>();
  function publication(reference: { id: string; revision: number }) {
    const key = JSON.stringify([reference.id, reference.revision]);
    let pending = publications.get(key);
    if (!pending) {
      pending = options.readPublication(reference).then((value) => {
        const result = parseGraphicPublication(value);
        if (
          result.workspaceId !== workspaceId ||
          result.definition.id !== reference.id ||
          result.definition.revision !== reference.revision
        )
          throw new Error("bundle_publication_mismatch");
        return result;
      });
      publications.set(key, pending);
    }
    return pending;
  }
  const htmlPublications = new Map<string, Promise<HtmlGraphicPublication>>();
  function htmlPublication(reference: { id: string; revision: number }) {
    const key = JSON.stringify([reference.id, reference.revision]);
    let pending = htmlPublications.get(key);
    if (!pending) {
      if (!options.readHtmlPublication)
        throw new Error("bundle_html_publication_missing");
      pending = options.readHtmlPublication(reference).then((raw) => {
        const publication = htmlPublicationSchema.parse(raw);
        if (
          publication.workspaceId !== workspaceId ||
          publication.id !== reference.id ||
          publication.revision !== reference.revision
        )
          throw new Error("bundle_publication_mismatch");
        return publication;
      });
      htmlPublications.set(key, pending);
    }
    return pending;
  }
  const source =
    Object.keys(bundle.slotKeys).length && bundle.programId && bundle.designRef
      ? programDesignReleaseSchema.parse(
          target?.id === bundle.designRef.id &&
            target.revision === bundle.designRef.revision
            ? target
            : await options.readDesign(bundle.programId, bundle.designRef),
        )
      : null;
  if (
    source &&
    (source.id !== bundle.designRef?.id ||
      source.revision !== bundle.designRef.revision ||
      source.programId !== bundle.programId)
  )
    throw new Error("bundle_design_mismatch");
  const converted = await Promise.all(
    bundle.items.map(async (item): Promise<CuesheetItem> => {
      if (isCuesheetSection(item)) return item;
      const slot = Object.hasOwn(bundle.slotKeys, item.id)
        ? bundle.slotKeys[item.id]
        : undefined;
      const origin = slot ? source?.mappings.find((m) => m.key === slot) : null;
      if (slot && (!origin || !bundleMappingMatches(item, origin)))
        throw new Error("bundle_mapping_missing");
      const mapping =
        target && slot ? target.mappings.find((m) => m.key === slot) : null;
      if (
        target &&
        slot &&
        (!mapping || (mapping.kind === "html") !== isCuesheetHtml(item))
      )
        throw new Error("bundle_mapping_missing");
      if (isCuesheetHtml(item)) {
        const original = await htmlPublication(item.ref);
        resolveHtmlCuesheetUsage(original, item);
        if (!mapping) return item;
        return remapHtmlProgramDesignUsage(
          item,
          original,
          await htmlPublication({
            id: mapping.graphicId,
            revision: mapping.revision,
          }),
          origin ?? null,
          mapping,
        );
      }
      const original = await publication(item.instance.definitionRef);
      validateGraphicUsage(original, item);
      if (!mapping) return item;
      const next = await publication({
        id: mapping.graphicId,
        revision: mapping.revision,
      });
      const changed = !bundleMappingMatches(item, mapping);
      const result = {
        ...item,
        instance: {
          ...item.instance,
          definitionRef: { id: mapping.graphicId, revision: mapping.revision },
          variantId: mapping.variantId ?? null,
          overrides: changed ? {} : item.instance.overrides,
        },
        data: remapProgramDesignData(
          item,
          original,
          next,
          origin ?? null,
          mapping,
        ),
      };
      validateGraphicUsage(next, result);
      return result;
    }),
  );
  // Every lookup, typed conversion and publication validation precedes fresh IDs.
  const items = instantiateGraphicBundle(
    { ...bundle, items: converted },
    workspaceId,
    cuesheetId,
    nextId,
  );
  return items;
}

/** Fresh usage identities and copied values keep every insertion independent. */
export function instantiateGraphicBundle(
  value: GraphicBundle,
  workspaceId: string,
  cuesheetId: string,
  nextId: () => string,
  design: ProgramDesignRelease | null = null,
): CuesheetItem[] {
  const bundle = parseGraphicBundle(value);
  if (bundle.workspaceId !== workspaceId)
    throw new Error("bundle_workspace_mismatch");
  if (design && design.programId !== bundle.programId)
    throw new Error("bundle_program_mismatch");
  return copyGraphicItems(bundle.items, nextId).map((item, index) => {
    const source = bundle.items[index] as CuesheetItem;
    const slot = Object.hasOwn(bundle.slotKeys, source.id)
      ? bundle.slotKeys[source.id]
      : undefined;
    if (design && slot && isCuesheetGraphic(item)) {
      const mapping = design.mappings.find((mapping) => mapping.key === slot);
      if (!mapping || mapping.kind === "html")
        throw new Error("bundle_mapping_missing");
      const changed =
        mapping.graphicId !== item.instance.definitionRef.id ||
        mapping.revision !== item.instance.definitionRef.revision ||
        (mapping.variantId ?? null) !== item.instance.variantId;
      item.instance.definitionRef = {
        id: mapping.graphicId,
        revision: mapping.revision,
      };
      item.instance.variantId = mapping.variantId ?? null;
      if (changed) item.instance.overrides = {};
    }
    if (design && slot && isCuesheetHtml(item)) {
      const mapping = design.mappings.find((m) => m.key === slot);
      if (mapping?.kind !== "html") throw new Error("bundle_mapping_missing");
      if (
        !bundleMappingMatches(item, mapping) &&
        Object.keys(item.htmlInputs).length
      )
        throw new Error("bundle_input_mapping_required");
      item.ref = { id: mapping.graphicId, revision: mapping.revision };
      item.htmlStep = mapping.htmlStep ?? item.htmlStep;
    }
    const fresh = item.id;
    const parentId = item.parentId;
    const common = {
      ...item,
      id: fresh,
      cuesheetId,
      revision: 1,
      parentId,
    };
    return isCuesheetHtml(item)
      ? htmlCuesheetUsageSchema.parse(common)
      : isCuesheetSection(item)
        ? { ...common, kind: "section" as const, parentId: null }
        : {
            ...common,
            instance: { ...item.instance, id: fresh, revision: 1 },
            data: { ...item.data, revision: 1 },
          };
  });
}
