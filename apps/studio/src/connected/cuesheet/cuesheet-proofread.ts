import {
  type CueAiText,
  isCuesheetGraphic,
  isCuesheetHtml,
  type ProofreadChange,
  type SaveCuesheetItems,
  validateProofreadResult,
} from "@webcg/contracts";
import type { CuesheetRecord } from "../../services/api";
import { textSave } from "./cuesheet-text";

/** Freeze the reviewed input and use field CAS for native text. HTML retains
 * its item CAS. One request applies all chosen changes, preserving other input. */
export function proofreadSave(
  base: CuesheetRecord,
  texts: CueAiText[],
  chosen: ProofreadChange[],
): SaveCuesheetItems {
  validateProofreadResult(
    { requestId: "review", modelId: "review", texts },
    { requestId: "review", changes: chosen },
  );
  if (!chosen.length) throw Error("적용할 교정안을 선택하세요.");
  const inputs = new Map(texts.map((text) => [text.id, text])),
    changes = new Map<string, Map<string, string>>();
  for (const change of chosen) {
    const text = inputs.get(change.id);
    if (
      !text ||
      text.id !== JSON.stringify([text.itemId, text.kind, text.fieldId])
    )
      throw Error("교정안의 입력 참조를 확인할 수 없습니다.");
    const item = base.items.find((item) => item.id === text.itemId);
    if (
      !item ||
      (text.kind === "native"
        ? !isCuesheetGraphic(item)
        : !isCuesheetHtml(item))
    )
      throw Error("교정할 항목을 다시 확인하세요.");
    const stored = isCuesheetGraphic(item)
      ? item.data.values[text.fieldId]
      : isCuesheetHtml(item)
        ? item.htmlInputs[text.fieldId]
        : undefined;
    if (stored !== undefined && stored !== text.text)
      throw Error("교정 원문과 검토한 저장본이 다릅니다.");
    const fields = changes.get(item.id) ?? new Map<string, string>();
    if (fields.has(text.fieldId)) throw Error("중복된 교정 입력입니다.");
    fields.set(text.fieldId, change.after);
    changes.set(item.id, fields);
  }
  const result: SaveCuesheetItems = {
    expectedStructureRevision: base.cuesheet.structureRevision ?? 1,
    changes: [],
  };
  for (const item of base.items) {
    const fields = changes.get(item.id);
    if (!fields) continue;
    if (isCuesheetGraphic(item)) {
      const edit = textSave({ base, item, values: Object.fromEntries(fields) });
      if (edit) result.changes.push(...edit.changes);
    } else if (isCuesheetHtml(item)) {
      result.changes.push({
        expectedRevision: item.revision,
        item: {
          ...item,
          htmlInputs: Object.fromEntries([
            ...Object.entries(item.htmlInputs),
            ...fields,
          ]),
        },
      });
    }
  }
  if (!result.changes.length) throw Error("바뀐 교정 문구가 없습니다.");
  return result;
}
