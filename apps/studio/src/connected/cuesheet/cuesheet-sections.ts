import { isCuesheetSection } from "@webcg/contracts";
import type { CuesheetRecord } from "../../services/api";
import { newSection } from "../../services/usage";
import type { TextDraft } from "./cuesheet-text";

export type SectionDraft = {
  base: CuesheetRecord;
  id: string;
  title: string;
  mode: "add" | "rename";
};
export function canApplySection(
  edit: SectionDraft,
  remote: CuesheetRecord,
): boolean {
  if (
    edit.base.cuesheet.id !== remote.cuesheet.id ||
    edit.base.cuesheet.workspaceId !== remote.cuesheet.workspaceId
  )
    return false;
  const item = remote.items.find((i) => i.id === edit.id);
  return edit.mode === "add" ? !item : !!item && isCuesheetSection(item);
}
/** Only the explicit section intent is replayed; every other byte comes from the reviewed record. */
export function sectionSave(edit: SectionDraft) {
  const title = edit.title.trim();
  if (!title || title.length > 160 || !canApplySection(edit, edit.base))
    return null;
  const { cuesheet, items } = edit.base;
  return {
    expectedRevision: cuesheet.revision,
    title: cuesheet.title,
    airDate: cuesheet.airDate,
    programId: cuesheet.programId,
    items:
      edit.mode === "add"
        ? [
            ...items,
            newSection(cuesheet.id, cuesheet.workspaceId, edit.id, title),
          ]
        : items.map((i) => (i.id === edit.id ? { ...i, title } : i)),
  };
}
/** Our section append/rename or root insertion never moves an existing graphic. Advance only our known structure token,
 * keeping all old field/context tokens so concurrent edits still conflict correctly. */
export function preserveGraphicDrafts(
  drafts: Record<string, TextDraft>,
  before: CuesheetRecord,
  after: CuesheetRecord,
): Record<string, TextDraft> {
  return Object.fromEntries(
    Object.entries(drafts).map(([id, draft]) => [
      id,
      (draft.base.cuesheet.structureRevision ?? 1) ===
      (before.cuesheet.structureRevision ?? 1)
        ? {
            ...draft,
            base: {
              ...draft.base,
              cuesheet: {
                ...draft.base.cuesheet,
                structureRevision: after.cuesheet.structureRevision ?? 1,
              },
            },
          }
        : draft,
    ]),
  );
}
