import {
  canonicalJson,
  type HtmlCuesheetUsage,
  type HtmlGraphicPublication,
  isCuesheetHtml,
  isHtmlPlayoutInput,
  type PlayoutBlock,
  type PlayoutOutputSnapshotLayer,
  resolveHtmlCuesheetUsage,
} from "@webcg/contracts";
import type { HtmlProjectDraft } from "./HtmlProjectFields";

/** One working copy: confirmed output is the base; a personal edit overlays it. */
export function htmlWorkingUsage(
  block: PlayoutBlock,
  layer?: PlayoutOutputSnapshotLayer,
  draft?: HtmlProjectDraft,
): HtmlCuesheetUsage {
  if (!isCuesheetHtml(block.usage)) throw Error("html_required");
  if (draft) return draft.item;
  if (!layer || !isHtmlPlayoutInput(layer.input)) return block.usage;
  const input = layer.input;
  return {
    ...block.usage,
    htmlStep: input.step,
    htmlInputs: Object.fromEntries(
      input.document.fields
        .filter((field) => Object.hasOwn(input.data, field.key))
        .map((field) => [field.id, input.data[field.key]]),
    ),
  } as HtmlCuesheetUsage;
}

export function htmlWorkingKey(
  publication: HtmlGraphicPublication,
  usage: HtmlCuesheetUsage,
) {
  const resolved = resolveHtmlCuesheetUsage(publication, usage);
  return canonicalJson([resolved.values, usage.htmlStep]);
}
