import {
  type AiUsage,
  type CueDraftRequest,
  type CueDraftResult,
  type CuesheetItem,
  type GraphicPublication,
  type HtmlGraphicPublication,
  parseCuesheetItem,
  validateCueDraftRequest,
  validateCueDraftResult,
} from "@webcg/contracts";
import type { CuesheetRecord } from "../../services/api";
import { newSection, newUsage } from "../../services/usage";

export type CueAiTemplateRef = {
  kind: "native" | "html";
  id: string;
  revision: number;
};
export type CueAiDraftResponse = {
  input: CueDraftRequest;
  result: CueDraftResult;
  templates: CueAiTemplateRef[];
  usage: AiUsage;
};
export type CueAiPublications = {
  native: Map<string, GraphicPublication>;
  html: Map<string, HtmlGraphicPublication>;
};
export function materializeAiCue(
  response: CueAiDraftResponse,
  workspaceId: string,
  publications: CueAiPublications,
  options: { programId: string | null; airDate: string | null },
  nextId: () => string = () => crypto.randomUUID(),
) {
  validateCueDraftRequest(response.input);
  const result = validateCueDraftResult(response.input, response.result);
  if (
    !Array.isArray(response.templates) ||
    response.templates.length !== response.input.templates.length
  )
    throw Error("초안의 고정 게시본을 확인할 수 없습니다.");
  const record: CuesheetRecord = {
      cuesheet: {
        schemaVersion: 1,
        workspaceId,
        id: nextId(),
        revision: 1,
        title: result.title,
        programId: options.programId,
        airDate: options.airDate,
      },
      items: [],
    },
    quotes: Record<string, string> = Object.create(null),
    notes: Record<string, string> = Object.create(null);
  const ids = new Map(
    result.sections
      .flatMap((section) => [
        section.id,
        ...section.items.map((item) => item.id),
      ])
      .map((id) => [id, nextId()]),
  );
  for (const section of result.sections) {
    const id = ids.get(section.id);
    if (!id) throw Error("초안 섹션을 확인하세요.");
    record.items.push(
      newSection(record.cuesheet.id, workspaceId, id, section.title),
    );
    notes[id] = section.notes;
    for (const proposed of section.items) {
      const at = response.input.templates.findIndex(
          (template) => template.id === proposed.templateId,
        ),
        ref = response.templates[at],
        template = response.input.templates[at],
        id = ids.get(proposed.id);
      if (
        !ref ||
        !template ||
        !id ||
        (ref.kind === "native"
          ? template.kind !== "graphic"
          : template.kind !== "html")
      )
        throw Error("초안 그래픽 참조를 확인하세요.");
      const key = `${ref.id}@${ref.revision}`;
      let item: CuesheetItem;
      if (ref.kind === "native") {
        const pub = publications.native.get(key);
        if (
          !pub ||
          pub.workspaceId !== workspaceId ||
          pub.definition.id !== ref.id ||
          pub.definition.revision !== ref.revision
        )
          throw Error("초안의 원본 게시본을 확인하세요.");
        item = newUsage(
          record.cuesheet.id,
          workspaceId,
          pub,
          id,
          template.title,
        );
        for (const input of proposed.inputs) {
          if (
            !pub.definition.base.fields.some(
              (field) => field.id === input.fieldId && field.type === "string",
            )
          )
            throw Error("초안의 문구 입력이 게시본과 다릅니다.");
          item.data.values = Object.fromEntries([
            ...Object.entries(item.data.values),
            [input.fieldId, input.text],
          ]);
        }
      } else {
        const pub = publications.html.get(key);
        if (
          !pub ||
          pub.workspaceId !== workspaceId ||
          pub.id !== ref.id ||
          pub.revision !== ref.revision
        )
          throw Error("초안의 HTML 게시본을 확인하세요.");
        item = {
          schemaVersion: 1,
          kind: "html",
          workspaceId,
          cuesheetId: record.cuesheet.id,
          id,
          revision: 1,
          title: template.title,
          parentId: null,
          ref: { id: pub.id, revision: pub.revision },
          htmlInputs: {},
          htmlStep: pub.document.steps[0]?.id ?? "",
        };
        for (const input of proposed.inputs) {
          if (
            !pub.document.fields.some(
              (field) =>
                field.id === input.fieldId &&
                ["text", "multiline"].includes(field.type),
            )
          )
            throw Error("초안의 HTML 문구 입력이 게시본과 다릅니다.");
          item.htmlInputs[input.fieldId] = input.text;
        }
      }
      item.parentId = proposed.parentId
        ? (ids.get(proposed.parentId) ?? null)
        : null;
      parseCuesheetItem(item);
      record.items.push(item);
      quotes[id] = proposed.sourceQuote;
    }
  }
  record.cuesheet.designSourceRefs = Object.fromEntries(
    record.items
      .filter((item) => !("kind" in item && item.kind === "section"))
      .map((item) => [item.id, null]),
  );
  if (new Set(record.items.map((item) => item.id)).size !== record.items.length)
    throw Error("초안의 새 식별자가 중복되었습니다.");
  return { record, quotes, notes };
}
