import { isCuesheetHtml, isCuesheetSection } from "@webcg/contracts";
import type { Cue } from "../../features/program/program-data";
import type { CuesheetRecord } from "../../services/api";

/** Display projection only. Server documents are never rebuilt from this tree view. */
export function cuesheetOutline(
  record: CuesheetRecord,
): Pick<Cue, "id" | "sections" | "entries"> {
  const sections: NonNullable<Cue["sections"]> = [],
    entries: Cue["entries"] = [];
  let sectionId: string | undefined;
  for (const item of record.items) {
    if (isCuesheetSection(item)) {
      sectionId = item.id;
      sections.push({
        id: item.id,
        title: item.title,
        author: "",
        task: "",
        notes: "",
      });
    } else if (isCuesheetHtml(item))
      entries.push({
        id: item.id,
        headline: item.title,
        sectionId,
        parentId: item.parentId,
        slotId: "",
        image: "",
        ref: {
          kind: "html",
          graphicId: item.ref.id,
          revision: item.ref.revision,
        },
        htmlInputs: item.htmlInputs,
        htmlStep: item.htmlStep,
      });
    else
      entries.push({
        id: item.id,
        headline: item.title,
        sectionId,
        parentId: item.parentId,
        slotId: "",
        image: "",
        ref: {
          graphicId: item.instance.definitionRef.id,
          revision: item.instance.definitionRef.revision,
        },
      });
  }
  return { id: record.cuesheet.id, sections, entries };
}
