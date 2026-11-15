import {
  type CuesheetItem,
  type GraphicPublication,
  isCuesheetSection,
} from "@webcg/contracts";
import type { CuesheetRecord, NewItemDesignSource } from "../../services/api";
import { newSection, newUsage } from "../../services/usage";
import { validStructure } from "./cuesheet-structure";

export type BundleDestination =
  | { kind: "existing"; id: string }
  | { kind: "new"; id: string; title: string };

/** Insert only the prepared recipe into an explicit destination, preserving every
 * existing section, input and branch. The section and graphics share one CAS save. */
export function bundleInsertionSave(
  base: CuesheetRecord,
  graphics: CuesheetItem[],
  sources: Record<string, NewItemDesignSource>,
  destination: BundleDestination,
) {
  const existing = new Set(base.items.map((i) => i.id));
  const ids = new Set(graphics.map((i) => i.id));
  if (
    !graphics.length ||
    ids.size !== graphics.length ||
    graphics.some(
      (i) =>
        isCuesheetSection(i) ||
        existing.has(i.id) ||
        i.workspaceId !== base.cuesheet.workspaceId ||
        i.cuesheetId !== base.cuesheet.id ||
        (i.parentId !== null && !ids.has(i.parentId)) ||
        !Object.hasOwn(sources, i.id),
    ) ||
    Object.keys(sources).some((id) => !ids.has(id))
  )
    return null;
  let items: CuesheetItem[];
  if (destination.kind === "new") {
    const title = destination.title.trim();
    if (
      !destination.id ||
      existing.has(destination.id) ||
      ids.has(destination.id) ||
      !title ||
      title.length > 160
    )
      return null;
    items = [
      ...base.items,
      newSection(
        base.cuesheet.id,
        base.cuesheet.workspaceId,
        destination.id,
        title,
      ),
      ...graphics,
    ];
  } else {
    const start = base.items.findIndex(
      (i) => i.id === destination.id && isCuesheetSection(i),
    );
    if (start < 0) return null;
    const next = base.items.findIndex(
      (i, index) => index > start && isCuesheetSection(i),
    );
    const at = next < 0 ? base.items.length : next;
    items = [...base.items.slice(0, at), ...graphics, ...base.items.slice(at)];
  }
  if (!validStructure(items)) return null;
  return {
    expectedRevision: base.cuesheet.revision,
    title: base.cuesheet.title,
    airDate: base.cuesheet.airDate,
    programId: base.cuesheet.programId,
    items,
    itemDesignSources: sources,
  };
}

export type GraphicInsertion = {
  base: CuesheetRecord;
  sectionId: string;
  id: string;
  title: string;
  ref: { id: string; revision: number };
};
export function containingSection(record: CuesheetRecord, selected: string) {
  let section: string | null = null;
  for (const item of record.items) {
    if (isCuesheetSection(item)) section = item.id;
    if (item.id === selected) return section;
  }
  return null;
}
export function canInsert(edit: GraphicInsertion, remote: CuesheetRecord) {
  return (
    remote.cuesheet.id === edit.base.cuesheet.id &&
    remote.cuesheet.workspaceId === edit.base.cuesheet.workspaceId &&
    remote.items.some((i) => i.id === edit.sectionId && isCuesheetSection(i)) &&
    !remote.items.some((i) => i.id === edit.id)
  );
}
/** Insert a root at the end of the explicitly selected section. No existing item moves
 * between sections or parents, and no unsaved local field values enter this request. */
export function insertionSave(
  edit: GraphicInsertion,
  publication: GraphicPublication,
) {
  if (
    !canInsert(edit, edit.base) ||
    !edit.title.trim() ||
    edit.title.trim().length > 160 ||
    publication.workspaceId !== edit.base.cuesheet.workspaceId ||
    publication.definition.id !== edit.ref.id ||
    publication.definition.revision !== edit.ref.revision
  )
    return null;
  const { cuesheet, items } = edit.base;
  const start = items.findIndex((i) => i.id === edit.sectionId);
  const next = items.findIndex(
    (i, index) => index > start && isCuesheetSection(i),
  );
  const at = next < 0 ? items.length : next;
  const usage = newUsage(
    cuesheet.id,
    cuesheet.workspaceId,
    publication,
    edit.id,
    edit.title.trim(),
  );
  return {
    expectedRevision: cuesheet.revision,
    title: cuesheet.title,
    airDate: cuesheet.airDate,
    programId: cuesheet.programId,
    items: [...items.slice(0, at), usage, ...items.slice(at)],
    // A standalone library insertion is not an inferred program-theme assignment.
    itemDesignSources: { [edit.id]: null },
  };
}
