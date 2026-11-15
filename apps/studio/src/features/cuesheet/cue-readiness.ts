import { useMemo } from "react";
import {
  finished,
  taskNeedsReview,
} from "../communication/communication-model";
import { useGraphicText } from "../graphic-editor/graphic-text-browser";
import {
  inputValue,
  usageBase,
  usageDocument,
  validateUsage,
} from "../graphic-editor/graphic-usage";
import { htmlUsage } from "../html-editor/html-publication";
import { type Cue, usePrograms } from "../program/program-data";

/** One current preparation result for the cue workspace, list and dashboard. */
export function useCueReadiness(cues: readonly Cue[]) {
  const { data } = usePrograms();
  const records = useMemo(
    () =>
      cues.map((cue) => ({
        cue,
        entries: cue.entries.map((entry) => {
          try {
            if (entry.ref.kind === "html") {
              const { doc, values } = htmlUsage(data, entry);
              const empty = doc.fields.some(
                (field) =>
                  (field.type === "text" || field.type === "multiline") &&
                  !String(values[field.key]).trim(),
              );
              return { entry, doc: null, issue: empty ? "문구 미입력" : "" };
            }
            const base = usageBase(data, entry);
            validateUsage(base, entry);
            const empty = base.fields?.some(
              (field) =>
                field.type === "text" &&
                !String(inputValue(base, entry, field)).trim(),
            );
            return {
              entry,
              doc: usageDocument(data, entry),
              issue: empty ? "문구 미입력" : "",
            };
          } catch {
            return { entry, doc: null, issue: "디자인 연결 확인" };
          }
        }),
      })),
    [cues, data],
  );
  const combined = useMemo(
    () => ({
      width: 1920,
      height: 1080,
      groups: [],
      elements: records.flatMap(({ cue, entries }) =>
        entries.flatMap(
          (record) =>
            record.doc?.elements.map((node) => ({
              ...node,
              id: `${cue.id}:${record.entry.id}:${node.id}`,
            })) ?? [],
        ),
      ),
    }),
    [records],
  );
  const text = useGraphicText(combined);
  return useMemo(
    () =>
      new Map(
        records.map(({ cue, entries }) => {
          const related =
            data.communication?.tasks.filter((task) => task.cueId === cue.id) ??
            [];
          const unresolved = related.filter((task) => !finished(task));
          const stale = related.filter((task) => taskNeedsReview(cue, task));
          const issues = entries.map(({ entry, doc, issue }) => {
            const request = unresolved.find(
              (task) =>
                task.entryId === entry.id ||
                (!task.entryId && task.sectionId === entry.sectionId),
            );
            const needsReview = stale.some((task) =>
              task.applied?.some((previous) => previous.id === entry.id),
            );
            const hasText = doc?.elements.some(
              (node) => node.type === "text" && !node.hidden,
            );
            const overflow = doc?.elements.some(
              (node) =>
                text.layouts.get(`${cue.id}:${entry.id}:${node.id}`)?.overflow,
            );
            return {
              id: entry.id,
              title: entry.headline || "문구 미입력",
              reason:
                issue ||
                (request
                  ? request.status === "확인 요청"
                    ? "결과 확인 필요"
                    : "디자인 대기"
                  : needsReview
                    ? "재확인 필요"
                    : hasText && !text.ready
                      ? text.fontError
                        ? "서체 확인 필요"
                        : "문구 확인 중"
                      : overflow
                        ? "문구 넘침"
                        : ""),
            };
          });
          const pending = issues.filter((issue) => issue.reason);
          const emptyRequests = unresolved.filter(
            (task) =>
              !entries.some(
                ({ entry }) =>
                  task.entryId === entry.id ||
                  (!task.entryId && task.sectionId === entry.sectionId),
              ),
          );
          const total = entries.length;
          const ready = total - pending.length;
          const complete =
            total > 0 && !pending.length && !unresolved.length && !stale.length;
          const status = complete
            ? "준비 완료"
            : stale.length
              ? "재확인 필요"
              : unresolved.some((task) => task.status === "확인 요청")
                ? "결과 확인 필요"
                : unresolved.length
                  ? "디자인 대기"
                  : !total
                    ? "그래픽 없음"
                    : pending[0]?.reason || "확인 필요";
          return [
            cue.id,
            {
              total,
              ready,
              complete,
              status,
              issues,
              pending,
              unresolved,
              emptyRequests,
            },
          ] as const;
        }),
      ),
    [records, data.communication, text],
  );
}
