import {
  canonicalJson,
  cuesheetStructure,
  isCuesheetHtml,
} from "@webcg/contracts";
import type { CuesheetRecord } from "../../services/api";
import type { HtmlCueDraft } from "./HtmlCuesheet";

export function htmlChangedInputs(draft: HtmlCueDraft) {
  const base = draft.base.items.find((i) => i.id === draft.item.id);
  if (!base || !isCuesheetHtml(base)) return [];
  return [
    ...new Set([
      ...Object.keys(base.htmlInputs),
      ...Object.keys(draft.item.htmlInputs),
    ]),
  ].filter(
    (key) =>
      canonicalJson(base.htmlInputs[key]) !==
        canonicalJson(draft.item.htmlInputs[key]) ||
      Object.hasOwn(base.htmlInputs, key) !==
        Object.hasOwn(draft.item.htmlInputs, key),
  );
}
export function htmlReviewTarget(draft: HtmlCueDraft, remote: CuesheetRecord) {
  const old = draft.base.items.find((i) => i.id === draft.item.id);
  const item = remote.items.find((i) => i.id === draft.item.id);
  return old &&
    isCuesheetHtml(old) &&
    item &&
    isCuesheetHtml(item) &&
    remote.cuesheet.id === draft.base.cuesheet.id &&
    remote.cuesheet.workspaceId === draft.base.cuesheet.workspaceId &&
    canonicalJson(old.ref) === canonicalJson(item.ref) &&
    old.parentId === item.parentId &&
    cuesheetStructure(draft.base.items) === cuesheetStructure(remote.items)
    ? item
    : null;
}
/** Only explicitly selected local edits replace the current item; unrelated remote input survives. */
export function reviewHtmlInput(
  draft: HtmlCueDraft,
  remote: CuesheetRecord,
  keys: string[],
  step: boolean,
): HtmlCueDraft | null {
  const item = htmlReviewTarget(draft, remote);
  if (!item) return null;
  const allowed = new Set(htmlChangedInputs(draft));
  if (keys.some((key) => !allowed.has(key))) return null;
  const values = new Map(Object.entries(item.htmlInputs));
  for (const key of keys) {
    const value = draft.item.htmlInputs[key];
    if (Object.hasOwn(draft.item.htmlInputs, key) && value !== undefined)
      values.set(key, value);
    else values.delete(key);
  }
  return {
    base: remote,
    item: {
      ...item,
      htmlInputs: Object.fromEntries(values),
      htmlStep: step ? draft.item.htmlStep : item.htmlStep,
    },
  };
}
