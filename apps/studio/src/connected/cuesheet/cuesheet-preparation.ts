import {
  type CuesheetItem,
  type CuesheetPreparation,
  canonicalJson,
  isCuesheetSection,
} from "@webcg/contracts";

export type PreparationResult = ReturnType<typeof summarizePreparation>;
/** The same current result is displayed on the work page, list and home. */
export function summarizePreparation(
  source: CuesheetPreparation,
  reasons: ReadonlyMap<string, string>,
  items: readonly CuesheetItem[] = source.items,
) {
  const unresolved = source.tasks.filter(
    (t) => !["applied", "cancelled"].includes(t.status),
  );
  const changed = new Set(
    items
      .filter(
        (i) =>
          canonicalJson(i) !==
          canonicalJson(source.items.find((s) => s.id === i.id)),
      )
      .map((i) => i.id),
  );
  const stale = source.tasks.filter(
    (t) => t.needsReview || t.appliedItemIds.some((id) => changed.has(id)),
  );
  let section: string | null = null;
  const entries = items.flatMap((item) => {
    if (isCuesheetSection(item)) {
      section = item.id;
      return [];
    }
    return [{ item, section }];
  });
  const matches = (
    t: CuesheetPreparation["tasks"][number],
    entry: (typeof entries)[number],
  ) =>
    t.entryId ? t.entryId === entry.item.id : t.sectionId === entry.section;
  const issues = entries.map((entry) => {
    const request = unresolved.find((t) => matches(t, entry));
    return {
      id: entry.item.id,
      title: entry.item.title,
      reason:
        reasons.get(entry.item.id) ||
        (request
          ? request.status === "review"
            ? "결과 확인 필요"
            : "디자인 대기"
          : stale.some((t) => t.appliedItemIds.includes(entry.item.id))
            ? "재확인 필요"
            : changed.has(entry.item.id)
              ? "미저장 입력"
              : ""),
    };
  });
  const pending = issues.filter((i) => i.reason);
  const emptyRequests = unresolved.filter(
    (t) => !entries.some((e) => matches(t, e)),
  );
  const total = entries.length,
    ready = total - pending.length;
  const complete =
    total > 0 && !pending.length && !unresolved.length && !stale.length;
  const status = complete
    ? "준비 완료"
    : stale.length
      ? "재확인 필요"
      : unresolved.some((t) => t.status === "review")
        ? "결과 확인 필요"
        : unresolved.length
          ? "디자인 대기"
          : !total
            ? "그래픽 없음"
            : pending[0]?.reason || "확인 필요";
  return {
    total,
    ready,
    complete,
    status,
    pending,
    issues,
    unresolved,
    emptyRequests,
    stale,
  };
}
