import {
  cueSchedule,
  validBroadcastDate,
} from "../../components/broadcast-date";
import type { Person } from "../../model";
import {
  type CueDraftRequest,
  type CueDraftResult,
  type CueDraftTemplate,
  validateCueDraftResult,
} from "../ai/ai-cuesheet";
import { setUsageInput, usageBase } from "../graphic-editor/graphic-usage";
import { htmlEntryHeadline, htmlUsage } from "../html-editor/html-publication";
import { type Cue, newId, type ProgramData } from "../program/program-data";
import {
  type LibraryGraphic,
  libraryGraphics,
  validateCueEntry,
} from "./cue-library";
import { validateCueTree } from "./cue-tree";

export type DraftTemplate = CueDraftTemplate & { library: LibraryGraphic };
export type CueDraft = {
  cue: Cue;
  quotes: Record<string, string>;
  source: string;
};
export function draftBase(
  data: ProgramData,
  programId: string,
  owner: string,
  id = "ai-draft",
): Cue {
  const program = data.programs.find(
    (p) => p.id === programId && !p.archivedAt,
  );
  if (!program) throw new Error("사용할 프로그램을 선택하세요.");
  return {
    id,
    title: "큐시트 초안",
    program: program.title,
    programId,
    owner,
    status: "작성 중",
    date: "방금",
    detail: "AI 초안",
    variant: 0,
    theme: program.defaultTheme ? { ...program.defaultTheme } : null,
    sections: [],
    entries: [],
    workflow: {
      airDate: "미정",
      content: "작성 중",
      design: "대기",
      requests: [],
    },
  };
}
export function draftTemplates(data: ProgramData, cue: Cue): DraftTemplate[] {
  return libraryGraphics(data, cue).flatMap((library) => {
    const entry = {
      id: "catalog",
      ref: library.ref,
      slotId: library.slotId,
      headline: "",
      image: "",
    };
    try {
      const fields =
        library.ref.kind === "html"
          ? htmlUsage(data, entry)
              .doc.fields.filter((f) => ["text", "multiline"].includes(f.type))
              .map((f) => ({ id: f.id, label: f.label, maxLength: 10000 }))
          : (usageBase(data, entry).fields ?? [])
              .filter((f) => f.type === "text")
              .map((f) => ({
                id: f.id,
                label: f.label,
                maxLength: f.id === "headline" ? 500 : 4000,
              }));
      return fields.length && fields.length <= 20
        ? [
            {
              id: library.id,
              title: `${library.title} · ${library.purpose}`.slice(0, 160),
              kind:
                library.ref.kind === "html"
                  ? ("html" as const)
                  : ("graphic" as const),
              fields,
              library,
            },
          ]
        : [];
    } catch {
      return [];
    }
  });
}
export function materializeCueDraft(
  data: ProgramData,
  base: Cue,
  input: CueDraftRequest,
  result: CueDraftResult,
  catalog: DraftTemplate[],
  uid = newId,
): CueDraft {
  validateCueDraftResult(input, result);
  const cue = structuredClone(base);
  cue.title = result.title;
  const quotes: Record<string, string> = {};
  const ids = new Map(
    result.sections
      .flatMap((s) => [s.id, ...s.items.map((e) => e.id)])
      .map((id) => [id, uid()]),
  );
  cue.sections = result.sections.map((s) => ({
    id: ids.get(s.id) as string,
    title: s.title,
    author: base.owner,
    task: "",
    notes: s.notes,
  }));
  cue.entries = result.sections.flatMap((s) =>
    s.items.map((item) => {
      const template = catalog.find((t) => t.id === item.templateId);
      if (!template)
        throw new Error("초안 생성에 사용한 그래픽을 찾을 수 없습니다.");
      let entry: Cue["entries"][number] = {
        id: ids.get(item.id) as string,
        sectionId: ids.get(s.id),
        parentId: item.parentId ? ids.get(item.parentId) : null,
        ref: { ...template.library.ref },
        slotId: template.library.slotId,
        headline: "",
        image: "",
      };
      if (entry.ref.kind === "html") {
        const { doc } = htmlUsage(data, entry);
        entry.htmlInputs = {};
        for (const field of doc.fields.filter((f) =>
          ["text", "multiline"].includes(f.type),
        ))
          entry.htmlInputs[field.id] =
            item.inputs.find((f) => f.fieldId === field.id)?.text ?? "";
        entry.headline = htmlEntryHeadline(data, entry);
      } else {
        const doc = usageBase(data, entry);
        for (const field of doc.fields ?? [])
          if (field.type === "text")
            entry = setUsageInput(
              entry,
              field,
              item.inputs.find((f) => f.fieldId === field.id)?.text ?? "",
            );
      }
      validateCueEntry(data, entry);
      quotes[entry.id] = item.sourceQuote;
      return entry;
    }),
  );
  validateCueTree(cue);
  return { cue, quotes, source: input.source };
}
export function createCueFromDraft(
  data: ProgramData,
  draft: Cue,
  person: Person,
  airDate: string,
  uid = newId,
) {
  if (
    !person.roles.some((r) => ["production", "editorial", "admin"].includes(r))
  )
    throw new Error("큐시트 작성 권한이 없습니다.");
  if (!data.programs.some((p) => p.id === draft.programId && !p.archivedAt))
    throw new Error("프로그램을 다시 확인하세요.");
  if (
    !draft.title.trim() ||
    draft.title.length > 160 ||
    !draft.entries.length ||
    (airDate !== "" && !validBroadcastDate(airDate))
  )
    throw new Error("큐시트 제목·방송 일자·그래픽을 확인하세요.");
  validateCueTree(draft);
  if (
    (draft.sections ?? []).some(
      (s) =>
        !s.title.trim() ||
        s.title.length > 160 ||
        s.notes.length > 4000 ||
        s.task.length > 2000,
    )
  )
    throw new Error("섹션 이름과 메모를 확인하세요.");
  if (
    draft.theme &&
    !data.themes.some(
      (t) =>
        t.id === draft.theme?.themeId &&
        t.programId === draft.programId &&
        t.publications.some((p) => p.revision === draft.theme?.revision),
    )
  )
    throw new Error("초안에 연결된 디자인 테마 게시본을 확인하세요.");
  draft.entries.forEach((e) => {
    validateCueEntry(data, e);
  });
  const ids = new Map(
    [
      draft.id,
      ...(draft.sections ?? []).map((s) => s.id),
      ...draft.entries.map((e) => e.id),
    ].map((id) => [id, uid()]),
  );
  const used = new Set(
    data.cues.flatMap((c) => [
      c.id,
      ...(c.sections ?? []).map((s) => s.id),
      ...c.entries.map((e) => e.id),
    ]),
  );
  if (
    new Set(ids.values()).size !== ids.size ||
    [...ids.values()].some((id) => !id || used.has(id))
  )
    throw new Error("새 큐시트 항목 ID를 만들지 못했습니다.");
  const cue = structuredClone(draft);
  cue.id = ids.get(draft.id) as string;
  cue.owner = person.name;
  cue.status = "작성 중";
  cue.date = "방금";
  cue.workflow = {
    airDate: cueSchedule(airDate, ""),
    content: "작성 중",
    design: "대기",
    requests: [],
  };
  cue.sections = (cue.sections ?? []).map((s) => ({
    ...s,
    id: ids.get(s.id) as string,
    author: person.name,
  }));
  cue.entries = cue.entries.map((e) => ({
    ...e,
    id: ids.get(e.id) as string,
    sectionId: ids.get(e.sectionId ?? ""),
    parentId: e.parentId ? ids.get(e.parentId) : null,
  }));
  validateCueTree(cue);
  return cue;
}
