import {
  type ProofreadChange,
  type ProofreadText,
  validateProofreadResult,
} from "../ai/ai-proofread";
import {
  inputValue,
  setUsageInput,
  usageBase,
  validateUsage,
} from "../graphic-editor/graphic-usage";
import { htmlEntryHeadline, htmlUsage } from "../html-editor/html-publication";
import type { Cue, ProgramData } from "../program/program-data";

export type CueProofreadText = ProofreadText & {
  entryId: string;
  fieldId: string;
  reference: string;
  kind: "html" | "graphic";
};
export function cueProofreadTexts(
  data: ProgramData,
  cue: Cue,
  entryIds?: string[],
): CueProofreadText[] {
  return cue.entries
    .filter((e) => !entryIds || entryIds.includes(e.id))
    .flatMap((entry, index) => {
      const section =
        cue.sections?.find((s) => s.id === entry.sectionId)?.title ??
        "미지정 섹션";
      const make = (
        id: string,
        label: string,
        value: unknown,
        maxLength: number,
      ): CueProofreadText[] =>
        typeof value === "string" && value.trim()
          ? [
              {
                id: JSON.stringify([
                  entry.id,
                  entry.ref.kind === "html" ? "html" : "graphic",
                  id,
                ]),
                entryId: entry.id,
                fieldId: id,
                reference: JSON.stringify(entry.ref),
                kind: entry.ref.kind === "html" ? "html" : "graphic",
                label: `${section} · ${index + 1}번 · ${label}`.slice(0, 300),
                text: value,
                maxLength,
              },
            ]
          : [];
      // Missing publications are not guessed from a cached headline.
      try {
        if (entry.ref.kind === "html") {
          const { doc, values } = htmlUsage(data, entry);
          return doc.fields
            .filter((f) => ["text", "multiline"].includes(f.type))
            .flatMap((f) => make(f.id, f.label, values[f.key], 10000));
        }
        const doc = usageBase(data, entry);
        return (doc.fields ?? [])
          .filter((f) => f.type === "text")
          .flatMap((f) =>
            make(
              f.id,
              f.label,
              inputValue(doc, entry, f),
              f.id === "headline" ? 500 : 4000,
            ),
          );
      } catch {
        return [];
      }
    });
}

/** Validate every selected field first, then replace entries atomically. */
export function applyCueProofread(
  data: ProgramData,
  cue: Cue,
  baseline: CueProofreadText[],
  changes: ProofreadChange[],
  actor: string,
) {
  if (
    !changes.length ||
    changes.length > 80 ||
    new Set(changes.map((c) => c.id)).size !== changes.length
  )
    throw new Error("적용할 교정안을 선택하세요.");
  const current = cueProofreadTexts(data, cue);
  validateProofreadResult(
    { requestId: "apply", modelId: "review", texts: baseline },
    { requestId: "apply", changes },
  );
  const entries = structuredClone(cue.entries);
  for (const change of changes) {
    const before = baseline.find((t) => t.id === change.id);
    const now = current.find((t) => t.id === change.id);
    if (
      !before ||
      !now ||
      now.reference !== before.reference ||
      now.text !== change.before ||
      before.text !== change.before ||
      now.fieldId !== before.fieldId ||
      now.kind !== before.kind ||
      typeof change.after !== "string" ||
      !change.after.trim() ||
      change.after.length > now.maxLength ||
      change.after === now.text
    )
      throw new Error(
        "교정 후 원문이나 게시본이 바뀌었습니다. 다시 검사하세요.",
      );
    const index = entries.findIndex((e) => e.id === now.entryId);
    const entry = entries[index];
    if (!entry) throw new Error("교정할 그래픽이 삭제되었습니다.");
    if (now.kind === "html") {
      entry.htmlInputs = { ...entry.htmlInputs, [now.fieldId]: change.after };
      entry.headline = htmlEntryHeadline(data, entry);
    } else {
      const doc = usageBase(data, entry);
      const field = doc.fields?.find(
        (f) => f.id === now.fieldId && f.type === "text",
      );
      if (!field) throw new Error("입력 필드가 바뀌었습니다.");
      entries[index] = setUsageInput(entry, field, change.after);
      validateUsage(doc, entries[index]);
    }
    entries[index] = {
      ...entry,
      ...entries[index],
      modifiedAt: new Date().toISOString(),
      modifiedBy: actor,
    };
  }
  cue.entries = entries;
}
