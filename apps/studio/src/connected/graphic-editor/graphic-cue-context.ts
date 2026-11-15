import {
  cuesheetItemSchema,
  type GraphicDraft,
  isCuesheetGraphic,
} from "@webcg/contracts";
import { tr } from "../../i18n";
import type { CuesheetRecord } from "../../services/api";
import type { WorkDestination } from "../../shell/WorkHeader";

export type CuePreviewPublication = {
  workspaceId: string;
  definition: { id: string; revision: number };
  sourceDraft: { id: string; revision: number };
};

/** IDs refer to two separate resources: route draft ID and published graphic ID. */
export function graphicCueContext({
  draft,
  cueId,
  cue,
  revision,
  fromCueWork,
  publications,
}: {
  draft: Pick<GraphicDraft, "workspaceId" | "id" | "graphicId">;
  cueId?: string | null;
  cue?: CuesheetRecord | null;
  revision?: string | null;
  fromCueWork?: string | null;
  publications: readonly CuePreviewPublication[];
}): {
  initialPreview: string;
  parents: WorkDestination[];
  cue: CuesheetRecord | null;
} {
  let initialPreview = "draft";
  if (revision && revision !== "draft") {
    const match = /^r([1-9][0-9]*)$/.exec(revision);
    const requested = match ? Number(match[1]) : NaN;
    if (!Number.isSafeInteger(requested))
      throw new Error("invalid_publication_revision");
    const publication = publications.find(
      (item) => item.definition.revision === requested,
    );
    if (
      !publication ||
      publication.workspaceId !== draft.workspaceId ||
      publication.definition.id !== draft.graphicId ||
      publication.sourceDraft.id !== draft.id
    )
      throw new Error("invalid_publication_context");
    initialPreview = String(requested);
  }
  if (
    cue &&
    (!cueId ||
      cue.cuesheet.id !== cueId ||
      cue.cuesheet.workspaceId !== draft.workspaceId)
  )
    throw new Error("invalid_cuesheet_context");
  const items = cue?.items.map((item) => cuesheetItemSchema.parse(item)) ?? [];
  if (
    items.some(
      (item) =>
        item.workspaceId !== draft.workspaceId ||
        item.cuesheetId !== cue?.cuesheet.id,
    )
  )
    throw new Error("invalid_cuesheet_item_context");
  const related = items.filter(
    (item) =>
      isCuesheetGraphic(item) &&
      item.instance.definitionRef.id === draft.graphicId,
  );
  const validCue = cue && related.length ? cue : null;
  const selected = fromCueWork
    ? related.find((item) => item.id === fromCueWork)
    : undefined;
  return {
    initialPreview,
    cue: validCue,
    parents: [
      ...(validCue
        ? [
            {
              get label() {
                return tr("큐시트");
              },
              get ariaLabel() {
                return tr("큐시트로 돌아가기");
              },
              to: selected
                ? `/cuesheets/${encodeURIComponent(validCue.cuesheet.id)}/`
                : "/cuesheets/",
              search: selected
                ? { workspace: draft.workspaceId, selection: selected.id }
                : { workspace: draft.workspaceId, item: validCue.cuesheet.id },
            },
          ]
        : []),
      {
        get label() {
          return tr("그래픽 원본");
        },
        get ariaLabel() {
          return tr("그래픽 원본으로 돌아가기");
        },
        to: "/graphics/",
        search: { workspace: draft.workspaceId, item: draft.id },
      },
    ],
  };
}

/** An explicit URL selection owns the initial/detail entry. Without one, retain
 * the existing valid selection, then use the original first-item fallback. */
export function cuesheetRequestedSelection(
  record: CuesheetRecord,
  selected: string,
  requested?: string | null,
) {
  if (requested !== undefined && requested !== null)
    return record.items.some((item) => item.id === requested)
      ? requested
      : (record.items[0]?.id ?? "");
  return record.items.some((item) => item.id === selected)
    ? selected
    : (record.items[0]?.id ?? "");
}
