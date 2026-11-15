import {
  bundleSlotKeys,
  type CuesheetItem,
  type GraphicBundle,
  type ProgramDesignRelease,
  parseGraphicBundle,
  programDesignReleaseSchema,
} from "@webcg/contracts";
import type { CuesheetRecord, GraphicApi } from "../../services/api";

export async function bundleReleasePages(
  api: GraphicApi,
  id: string,
  signal: AbortSignal,
) {
  const items: GraphicBundle[] = [];
  let after: number | null = null;
  do {
    const page: { items: unknown[]; nextCursor: number | null } =
      await api.request(
        `/bundles/${encodeURIComponent(id)}/releases?limit=100${after ? `&after=${after}` : ""}`,
        { signal },
      );
    if (!Array.isArray(page.items) || page.items.length > 100)
      throw Error("invalid_response");
    let prior: number = after ?? Number.POSITIVE_INFINITY;
    for (const raw of page.items) {
      const bundle = parseGraphicBundle(raw);
      if (
        bundle.workspaceId !== api.workspace ||
        bundle.id !== id ||
        bundle.revision >= prior
      )
        throw Error("invalid_response");
      prior = bundle.revision;
      items.push(bundle);
    }
    if (
      page.nextCursor !== null &&
      (!page.items.length || page.nextCursor !== prior)
    )
      throw Error("invalid_cursor");
    after = page.nextCursor;
  } while (after !== null);
  return items;
}

export async function readBundleDesign(
  api: GraphicApi,
  programId: string,
  ref: { id: string; revision: number },
  signal?: AbortSignal,
): Promise<ProgramDesignRelease> {
  const result = programDesignReleaseSchema.parse(
    (
      await api.request<{ design: unknown }>(
        `/programs/${encodeURIComponent(programId)}/designs/${encodeURIComponent(ref.id)}/releases/${ref.revision}`,
        { signal },
      )
    ).design,
  );
  if (
    result.programId !== programId ||
    result.id !== ref.id ||
    result.revision !== ref.revision
  )
    throw Error("디자인 고정 게시본을 확인하세요.");
  return result;
}

/** A matching publication cannot replace an item's earlier or unknown meaning. */
export function sectionBundleRoles(
  record: CuesheetRecord,
  items: CuesheetItem[],
  design: ProgramDesignRelease | null,
) {
  if (!design) return {};
  const { cuesheet } = record;
  const unbound = items
    .filter((item) => {
      if (Object.hasOwn(cuesheet.designSourceRefs ?? {}, item.id)) {
        const source = cuesheet.designSourceRefs?.[item.id];
        return (
          !source ||
          source.programId !== design?.programId ||
          source.design.id !== design.id ||
          source.design.revision !== design.revision
        );
      }
      return cuesheet.designExcludedItemIds?.includes(item.id) ?? false;
    })
    .map((item) => item.id);
  return bundleSlotKeys(items, cuesheet.programId, design, unbound);
}
