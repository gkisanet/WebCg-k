import { cuesheetItemSchema, isCuesheetHtml } from "@webcg/contracts";
import { tr } from "../../i18n";
import type { CuesheetRecord } from "../../services/api";
import type { WorkDestination } from "../../shell/WorkHeader";

/** Only a server-readable cue and its matching fixed publication grant a return link. */
export function htmlCueReturn({
  workspaceId,
  htmlId,
  revision,
  cueId,
  selectedId,
  record,
}: {
  workspaceId: string;
  htmlId: string;
  revision: number | null;
  cueId: string;
  selectedId: string | null;
  record: CuesheetRecord;
}): WorkDestination | undefined {
  if (
    record.cuesheet.workspaceId !== workspaceId ||
    record.cuesheet.id !== cueId
  )
    throw new Error("invalid_cuesheet_context");
  const items = record.items.map((item) => cuesheetItemSchema.parse(item));
  if (
    items.some(
      (item) => item.workspaceId !== workspaceId || item.cuesheetId !== cueId,
    )
  )
    throw new Error("invalid_cuesheet_context");
  const related = items.filter(
    (item) =>
      isCuesheetHtml(item) &&
      item.ref.id === htmlId &&
      (revision === null || item.ref.revision === revision),
  );
  if (!related.length) return;
  const selected = related.find((item) => item.id === selectedId);
  return {
    label: record.cuesheet.title,
    get ariaLabel() {
      return tr("큐시트로 돌아가기");
    },
    to: selected ? `/cuesheets/${encodeURIComponent(cueId)}/` : "/cuesheets/",
    search: selected
      ? { workspace: workspaceId, selection: selected.id }
      : { workspace: workspaceId, item: cueId },
  };
}
