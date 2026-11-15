import type { Cue } from "../program/program-data.tsx";

type Entry = Cue["entries"][number];
type Structure = Pick<Cue, "sections" | "entries">;
/** Graphic root counts as level 1; story sections are not graphic layers. */
export const MAX_CUE_LEVELS = 3;

/** Adapted from v2 cuesheets/tree: a graphic always carries its entire branch. */
export function cueBranch(entries: Entry[], id: string) {
  const start = entries.findIndex((e) => e.id === id);
  if (start < 0) return [];
  const ids = new Set([id]);
  let end = start + 1;
  while (end < entries.length) {
    const next = entries[end];
    if (!next?.parentId || !ids.has(next.parentId)) break;
    ids.add(next.id);
    end++;
  }
  return entries.slice(start, end);
}

export function cueSiblings(cue: Structure, id: string) {
  const entry = cue.entries.find((e) => e.id === id);
  return entry
    ? cue.entries.filter(
        (e) =>
          e.sectionId === entry.sectionId &&
          (e.parentId ?? null) === (entry.parentId ?? null),
      )
    : [];
}

export function validateCueTree(cue: Structure) {
  const sections = cue.sections ?? [];
  const ids = [...sections, ...cue.entries].map((e) => e.id);
  if (
    ids.some((id) => !id || id.length > 160) ||
    new Set(ids).size !== ids.length ||
    cue.entries.length > 500 ||
    sections.length > 80
  )
    throw new Error("큐시트 항목의 ID와 개수를 확인하세요.");
  const sectionIds = new Set(sections.map((s) => s.id));
  let section: string | undefined;
  const visited = new Set<string | undefined>();
  let stack: string[] = [];
  for (const entry of cue.entries) {
    if (entry.sectionId && !sectionIds.has(entry.sectionId))
      throw new Error("그래픽의 소속 섹션을 찾을 수 없습니다.");
    if (entry.sectionId !== section || !visited.size) {
      if (visited.has(entry.sectionId))
        throw new Error("섹션별 순서를 확인하세요.");
      section = entry.sectionId;
      visited.add(section);
      stack = [];
    }
    if (!entry.parentId) stack = [];
    else {
      const at = stack.indexOf(entry.parentId);
      if (at < 0)
        throw new Error("상위 그래픽 뒤에 하위 항목을 이어서 배치하세요.");
      stack = stack.slice(0, at + 1);
    }
    if (stack.length >= MAX_CUE_LEVELS)
      throw new Error(`그래픽 묶음은 최대 ${MAX_CUE_LEVELS}층까지 구성합니다.`);
    stack.push(entry.id);
  }
}

export function orderedCueEntries(cue: Structure) {
  const ids = new Set((cue.sections ?? []).map((s) => s.id));
  return [
    ...cue.entries.filter((e) => !e.sectionId || !ids.has(e.sectionId)),
    ...(cue.sections ?? []).flatMap((s) =>
      cue.entries.filter((e) => e.sectionId === s.id),
    ),
  ];
}

export function placeCueBranch(
  cue: Structure,
  id: string,
  targetId: string,
  placement: "before" | "after" | "inside",
): Entry[] | null {
  const branch = cueBranch(cue.entries, id);
  const target = cue.entries.find((e) => e.id === targetId);
  const section = cue.sections?.find((s) => s.id === targetId);
  if (
    !branch.length ||
    branch.some((e) => e.id === targetId) ||
    (!target && !(section && placement === "inside"))
  )
    return null;
  const sectionId = section?.id ?? target?.sectionId;
  const parentId = placement === "inside" ? target?.id : target?.parentId;
  const ids = new Set(branch.map((e) => e.id));
  const rest = cue.entries.filter((e) => !ids.has(e.id));
  const at = target ? rest.indexOf(target) : rest.length;
  const position =
    target && placement !== "before"
      ? at + cueBranch(rest, target.id).length
      : at;
  const moved = branch.map((e, index) => ({
    ...e,
    sectionId,
    ...(index === 0 ? { parentId: parentId ?? null } : {}),
  }));
  rest.splice(position, 0, ...moved);
  const result = orderedCueEntries({ ...cue, entries: rest });
  try {
    validateCueTree({ ...cue, entries: result });
  } catch {
    return null;
  }
  return JSON.stringify(result) === JSON.stringify(cue.entries) ? null : result;
}

export function indentCueBranch(cue: Structure, id: string, out = false) {
  const entry = cue.entries.find((e) => e.id === id);
  if (!entry) return null;
  if (out)
    return entry.parentId
      ? placeCueBranch(cue, id, entry.parentId, "after")
      : null;
  const siblings = cueSiblings(cue, id);
  const previous = siblings[siblings.indexOf(entry) - 1];
  return previous ? placeCueBranch(cue, id, previous.id, "inside") : null;
}
