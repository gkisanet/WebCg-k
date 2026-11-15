import type { ProofreadText } from "./ai-proofread";
import {
  type CuesheetItem,
  type GraphicPublication,
  isCuesheetGraphic,
  isCuesheetHtml,
  isCuesheetSection,
} from "./authoring";
import {
  type HtmlGraphicPublication,
  resolveHtmlCuesheetUsage,
} from "./html-cuesheet";

export type CueAiText = ProofreadText & {
  itemId: string;
  fieldId: string;
  kind: "native" | "html";
};
export function cueAiScope(items: CuesheetItem[], selected?: string) {
  if (!selected) return items;
  const at = items.findIndex((item) => item.id === selected),
    first = items[at];
  if (!first) throw Error("교정할 항목을 선택하세요.");
  const branch = [first],
    ids = new Set([first.id]);
  for (const item of items.slice(at + 1)) {
    if (
      isCuesheetSection(item) ||
      (!isCuesheetSection(first) && (!item.parentId || !ids.has(item.parentId)))
    )
      break;
    branch.push(item);
    ids.add(item.id);
  }
  return branch;
}
export function cueAiTexts(
  items: CuesheetItem[],
  native: Map<string, GraphicPublication>,
  html: Map<string, HtmlGraphicPublication>,
): CueAiText[] {
  const result: CueAiText[] = [];
  const add = (
    item: CuesheetItem,
    fieldId: string,
    label: string,
    value: unknown,
    kind: CueAiText["kind"],
  ) => {
    if (typeof value !== "string" || !value.trim()) return;
    result.push({
      id: JSON.stringify([item.id, kind, fieldId]),
      itemId: item.id,
      fieldId,
      kind,
      label: `${item.title} · ${label}`.slice(0, 300),
      text: value,
      maxLength: 10000,
    });
  };
  for (const item of items) {
    if (isCuesheetGraphic(item)) {
      const ref = item.instance.definitionRef,
        publication = native.get(`${ref.id}@${ref.revision}`);
      if (
        !publication ||
        publication.workspaceId !== item.workspaceId ||
        publication.definition.id !== ref.id ||
        publication.definition.revision !== ref.revision
      )
        throw Error("교정할 고정 게시본을 확인하세요.");
      for (const field of publication.definition.base.fields)
        if (field.type === "string")
          add(
            item,
            field.id,
            field.label,
            item.data.values[field.id] ?? field.default,
            "native",
          );
    } else if (isCuesheetHtml(item)) {
      const publication = html.get(`${item.ref.id}@${item.ref.revision}`);
      if (!publication) throw Error("HTML 고정 게시본을 확인하세요.");
      const resolved = resolveHtmlCuesheetUsage(publication, item);
      for (const field of publication.document.fields)
        if (["text", "multiline"].includes(field.type))
          add(item, field.id, field.label, resolved.values[field.key], "html");
    }
  }
  return result;
}
