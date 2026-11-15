import type { HtmlControl } from "../../../../../packages/contracts/src/html-controls";
import { timerGroupFields } from "../../../../../packages/contracts/src/html-timer-group";
import type { HtmlDocument } from "./html-graphic-document";

type Document = Pick<HtmlDocument, "controls" | "fields">;
export function htmlControlFields(control: HtmlControl): string[] {
  if (control.kind === "timer-group") return timerGroupFields(control);
  if (control.kind === "timer")
    return [
      control.runningFieldId,
      control.elapsedFieldId,
      control.startedAtFieldId,
    ];
  return control.kind === "action"
    ? control.effects.map((effect) => effect.fieldId)
    : [control.fieldId];
}
export function htmlControlledFields(doc: Document) {
  return new Set((doc.controls ?? []).flatMap(htmlControlFields));
}
/** Deterministic UI schema: one field per card, multi-field actions in a final row.
 * Data order is retained; no name guessing, custom CSS or nested layout language. */
export function htmlControlLayout(doc: Document) {
  const groups = new Map<
    string,
    { id: string; label: string; fieldId?: string; controls: HtmlControl[] }
  >();
  for (const control of doc.controls ?? []) {
    const ids = htmlControlFields(control);
    const fieldId =
      control.kind === "timer-group"
        ? control.operation === "select"
          ? control.selectionFieldId
          : control.operation === "toggle"
            ? control.runningFieldId
            : control.operation === "adjust"
              ? control.adjustment?.fieldId
              : undefined
        : ids.length === 1
          ? ids[0]
          : undefined;
    const key = fieldId ? `field:${fieldId}` : "batch";
    let group = groups.get(key);
    if (!group) {
      group = {
        id: key,
        label:
          doc.fields.find((field) => field.id === fieldId)?.label ??
          "일괄 조작",
        fieldId,
        controls: [],
      };
      groups.set(key, group);
    }
    group.controls.push(control);
  }
  return [...groups.values()]
    .filter((group) => group.id !== "batch")
    .concat(groups.get("batch") ?? []);
}
