import {
  type CuesheetItem,
  canonicalJson,
  copyGraphicItems,
  isCuesheetGraphic,
  isCuesheetSection,
  parseCuesheetItem,
} from "@webcg/contracts";
import type { CuesheetRecord, NewItemDesignSource } from "../../services/api";
import { containingSection } from "./cuesheet-library";
import { validStructure } from "./cuesheet-structure";

export function validateCueRecord(
  record: CuesheetRecord,
  workspace: string,
  cue: string,
) {
  if (
    !record ||
    record.cuesheet?.workspaceId !== workspace ||
    record.cuesheet.id !== cue ||
    !Number.isSafeInteger(record.cuesheet.revision) ||
    record.cuesheet.revision < 1 ||
    typeof record.cuesheet.title !== "string" ||
    !record.cuesheet.title.trim() ||
    record.cuesheet.title.length > 160 ||
    !Array.isArray(record.items) ||
    record.items.length > 500
  )
    throw Error("보관한 큐시트 자료의 소속과 버전을 확인하세요.");
  for (const item of record.items) {
    parseCuesheetItem(item);
    if (item.workspaceId !== workspace || item.cuesheetId !== cue)
      throw Error("큐시트 항목의 소속이 다릅니다.");
  }
  if (
    new Set(record.items.map((item) => item.id)).size !== record.items.length ||
    !validStructure(record.items)
  )
    throw Error("큐시트 항목의 순서와 부모 관계를 확인하세요.");
}

export function cueBranchItems(
  items: CuesheetItem[],
  id: string,
): CuesheetItem[] {
  const index = items.findIndex((item) => item.id === id);
  const first = items[index];
  if (!first) return [];
  const result = [first],
    ids = new Set([id]);
  for (const item of items.slice(index + 1)) {
    if (
      isCuesheetSection(item) ||
      (!isCuesheetSection(first) && (!item.parentId || !ids.has(item.parentId)))
    )
      break;
    result.push(item);
    ids.add(item.id);
  }
  return result;
}
export function cueItemSource(
  record: CuesheetRecord,
  id: string,
): NewItemDesignSource {
  if (record.cuesheet.designExcludedItemIds?.includes(id)) return "unknown";
  if (Object.hasOwn(record.cuesheet.designSourceRefs ?? {}, id))
    return record.cuesheet.designSourceRefs?.[id] ?? null;
  return record.cuesheet.programId && record.cuesheet.designRef
    ? {
        programId: record.cuesheet.programId,
        design: record.cuesheet.designRef,
      }
    : null;
}
export function wholeCueSave(current: CuesheetRecord, target: CuesheetRecord) {
  if (
    current.cuesheet.id !== target.cuesheet.id ||
    current.cuesheet.workspaceId !== target.cuesheet.workspaceId ||
    target.items.length > 500 ||
    !validStructure(target.items)
  )
    throw Error("큐시트 구성과 작업공간을 확인하세요.");
  const existing = new Set(current.items.map((item) => item.id));
  return {
    expectedRevision: current.cuesheet.revision,
    title: target.cuesheet.title,
    airDate: target.cuesheet.airDate,
    airTime: target.cuesheet.airTime ?? null,
    programId: target.cuesheet.programId,
    items: target.items,
    itemDesignSources: Object.fromEntries(
      target.items
        .filter((item) => !isCuesheetSection(item) && !existing.has(item.id))
        .map((item) => [item.id, cueItemSource(target, item.id)]),
    ),
  };
}
export function duplicateCueBranch(
  record: CuesheetRecord,
  id: string,
  title: string,
  sectionId: string | null,
  nextId: () => string = () => crypto.randomUUID(),
): { record: CuesheetRecord; selected: string } {
  const branch = cueBranchItems(record.items, id),
    first = branch[0];
  if (
    !first ||
    !title.trim() ||
    title.length > 160 ||
    record.items.length + branch.length > 500
  )
    throw Error(
      "복제할 이름·항목 수를 확인하세요. 큐시트는 최대 500개 항목입니다.",
    );
  const section = isCuesheetSection(first);
  const detached = branch.map((item, index) =>
    index ? item : { ...item, parentId: null },
  );
  const copies = copyGraphicItems(detached, nextId).map((item, index) => {
    const next = {
      ...item,
      revision: 1,
      title: index ? item.title : title.trim(),
    };
    return isCuesheetGraphic(next)
      ? {
          ...next,
          instance: { ...next.instance, id: next.id, revision: 1 },
          data: { ...next.data, revision: 1 },
        }
      : next;
  });
  if (
    !section &&
    sectionId &&
    !record.items.some(
      (item) => item.id === sectionId && isCuesheetSection(item),
    )
  )
    throw Error("복사할 섹션을 선택하세요.");
  let at: number;
  if (section || sectionId === containingSection(record, id)) {
    at = record.items.findIndex((item) => item.id === branch.at(-1)?.id) + 1;
    if (!section && copies[0]) copies[0].parentId = first.parentId;
  } else {
    if (sectionId) {
      const destination = cueBranchItems(record.items, sectionId);
      at =
        record.items.findIndex((item) => item.id === destination.at(-1)?.id) +
        1;
    } else {
      const firstSection = record.items.findIndex(isCuesheetSection);
      at = firstSection < 0 ? record.items.length : firstSection;
    }
  }
  const items = [
    ...record.items.slice(0, at),
    ...copies,
    ...record.items.slice(at),
  ];
  if (
    !validStructure(items) ||
    new Set(items.map((item) => item.id)).size !== items.length
  )
    throw Error("복제할 항목의 관계를 확인하세요.");
  const sources = new Map(
    Object.entries(record.cuesheet.designSourceRefs ?? {}),
  );
  const excluded = new Set(record.cuesheet.designExcludedItemIds ?? []);
  copies.forEach((copy, index) => {
    const original = branch[index];
    if (!original || isCuesheetSection(copy)) return;
    const source = cueItemSource(record, original.id);
    if (source === "unknown") excluded.add(copy.id);
    else sources.set(copy.id, source);
  });
  return {
    record: {
      cuesheet: {
        ...record.cuesheet,
        designSourceRefs: Object.fromEntries(sources),
        designExcludedItemIds: [...excluded],
      },
      items,
    },
    selected: copies[0]?.id ?? "",
  };
}

export type CueHistoryFrame = {
  before: CuesheetRecord;
  after: CuesheetRecord;
  selected: string;
};
export type CueHistory = {
  past: CueHistoryFrame[];
  future: CueHistoryFrame[];
  expected: number;
};
export const emptyCueHistory = (): CueHistory => ({
  past: [],
  future: [],
  expected: 0,
});
export function restoreCueHistory(
  history: CueHistory | undefined,
  current: CuesheetRecord,
  pending: boolean,
): CueHistory {
  if (!history) return emptyCueHistory();
  if (
    !Number.isSafeInteger(history.expected) ||
    history.expected < 0 ||
    !Array.isArray(history.past) ||
    !Array.isArray(history.future) ||
    history.past.length > 30 ||
    history.future.length > 30
  )
    throw Error("보관한 큐시트 이력을 확인할 수 없습니다.");
  for (const frame of [...history.past, ...history.future]) {
    if (!frame || typeof frame.selected !== "string")
      throw Error("보관한 큐시트 이력을 확인할 수 없습니다.");
    for (const record of [frame.before, frame.after])
      validateCueRecord(
        record,
        current.cuesheet.workspaceId,
        current.cuesheet.id,
      );
  }
  return pending || history.expected === current.cuesheet.revision
    ? history
    : emptyCueHistory();
}
export function commitCueHistory(
  history: CueHistory,
  before: CuesheetRecord,
  after: CuesheetRecord,
  selected: string,
): CueHistory {
  // A partial save may have merged another user's changes. Do not make those changes undoable.
  if (after.cuesheet.revision !== before.cuesheet.revision + 1)
    return { ...emptyCueHistory(), expected: after.cuesheet.revision };
  if (canonicalJson(before.items) === canonicalJson(after.items))
    return { ...history, expected: after.cuesheet.revision };
  return {
    past: [
      ...(history.expected === before.cuesheet.revision ? history.past : []),
      {
        before: structuredClone(before),
        after: structuredClone(after),
        selected,
      },
    ].slice(-30),
    future: [],
    expected: after.cuesheet.revision,
  };
}
export function cueHistoryTarget(
  history: CueHistory,
  current: CuesheetRecord,
  direction: "undo" | "redo",
) {
  const frame = (direction === "undo" ? history.past : history.future).at(-1);
  if (!frame || history.expected !== current.cuesheet.revision)
    throw Error("저장 이력이 최신본과 다릅니다. 최신 큐시트를 확인하세요.");
  return {
    record: direction === "undo" ? frame.before : frame.after,
    selected: frame.selected,
  };
}
export function travelCueHistory(
  history: CueHistory,
  direction: "undo" | "redo",
  result: CuesheetRecord,
): CueHistory {
  const source = direction === "undo" ? history.past : history.future,
    frame = source.at(-1);
  if (!frame) return emptyCueHistory();
  return {
    past: direction === "undo" ? source.slice(0, -1) : [...history.past, frame],
    future:
      direction === "redo" ? source.slice(0, -1) : [...history.future, frame],
    expected: result.cuesheet.revision,
  };
}
