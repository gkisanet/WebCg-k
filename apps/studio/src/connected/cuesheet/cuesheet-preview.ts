import {
  type CuesheetItem,
  canonicalJson,
  type HtmlGraphicPublication,
  isCuesheetGraphic,
  isCuesheetHtml,
  isCuesheetSection,
} from "@webcg/contracts";
import type { MixedPreviewLayer } from "../../components/MixedUsagePreview";
import type { HtmlCueDraft } from "../html-editor/HtmlCuesheet";
import { editedUsage, type TextDraft } from "./cuesheet-text";

/** Only string input may wait for typing to settle. Selection, pins, photos and
 * adjustments must invalidate the preceding preview immediately. */
export function cuePreviewScope(
  layers: MixedPreviewLayer[],
  htmlPublications?: Map<string, HtmlGraphicPublication>,
): string {
  return canonicalJson(
    layers.map(({ id, usage }) => ({
      id,
      usage: isCuesheetHtml(usage)
        ? {
            ...usage,
            htmlInputs: Object.fromEntries(
              Object.entries(usage.htmlInputs).filter(([key]) => {
                const field = htmlPublications
                  ?.get(`${usage.ref.id}@${usage.ref.revision}`)
                  ?.document.fields.find((field) => field.id === key);
                return field?.type !== "text" && field?.type !== "multiline";
              }),
            ),
          }
        : {
            ...usage,
            data: {
              ...usage.data,
              values: Object.fromEntries(
                Object.entries(usage.data.values).filter(
                  ([_key, value]) => typeof value !== "string",
                ),
              ),
            },
          },
    })),
  );
}

export function cuePreviewLayers(
  items: CuesheetItem[],
  selected: string,
  composite: boolean,
  drafts: Record<string, TextDraft>,
  htmlDrafts: Record<string, HtmlCueDraft> = {},
) {
  const layers: MixedPreviewLayer[] = [];
  const seen = new Set<string>();
  let item = items.find((item) => item.id === selected);
  while (item && !isCuesheetSection(item)) {
    if (seen.has(item.id))
      return { layers: [], error: "부모 관계를 확인하세요." };
    seen.add(item.id);
    const usage = isCuesheetHtml(item)
      ? (htmlDrafts[item.id]?.item ?? item)
      : isCuesheetGraphic(item) && drafts[item.id]
        ? editedUsage(drafts[item.id] as TextDraft)
        : item;
    layers.unshift({ id: item.id, usage });
    if (!composite || !item.parentId) break;
    item = items.find((parent) => parent.id === item?.parentId);
    if (!item) return { layers: [], error: "부모 그래픽을 찾을 수 없습니다." };
  }
  return { layers, error: "" };
}
