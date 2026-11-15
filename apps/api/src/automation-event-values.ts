import {
  type CuesheetItem,
  canonicalJson,
  isCuesheetHtml,
} from "@webcg/contracts";

/** Only the recipe-controlled HTML fields. Parent/order and layout stay manual. */
export function eventItemValue(item: CuesheetItem) {
  if (!isCuesheetHtml(item)) return null;
  return canonicalJson({
    title: item.title,
    ref: item.ref,
    htmlStep: item.htmlStep,
    htmlInputs: item.htmlInputs,
  });
}
