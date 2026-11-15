import { tr, useLocale } from "../../i18n";
import type { CuesheetRecord } from "../../services/api";
import { useWorkspaceApi } from "../context";
import { useCuesheetPreparation } from "./useCuesheetPreparation";

export function CuesheetPreparation({
  record,
  onSelect,
}: {
  record: CuesheetRecord;
  onSelect: (id: string) => void;
}) {
  useLocale();
  const api = useWorkspaceApi();
  const preparation = useCuesheetPreparation(
    api,
    [record.cuesheet.id],
    record,
  ).get(record.cuesheet.id);
  return (
    <details className="cue-readiness" aria-label={tr("그래픽 준비 상태")}>
      <summary>
        {tr("그래픽 준비 ")}
        {preparation?.ready ?? 0}/
        {preparation?.total ??
          record.items.filter((i) => !("kind" in i && i.kind === "section"))
            .length}{" "}
        · {preparation?.status ?? tr("확인 중")}
        {!!preparation?.result?.unresolved.length &&
          tr(" · 디자인 작업 {{value0}}건", {
            value0: preparation.result.unresolved.length,
          })}
      </summary>
      <div>
        {preparation?.result?.pending.map((issue) => (
          <button
            type="button"
            key={issue.id}
            onClick={() => onSelect(issue.id)}
          >
            <span>{issue.title}</span>
            <b>{issue.reason}</b>
          </button>
        ))}
        {preparation?.result?.emptyRequests.map((task) => (
          <button
            type="button"
            key={task.id}
            onClick={() => onSelect(task.entryId ?? task.sectionId ?? "")}
          >
            <span>{task.title}</span>
            <b>{tr("그래픽 연결 필요")}</b>
          </button>
        ))}
        {preparation?.complete && (
          <p>{tr("문구·디자인·남은 요청 확인 완료")}</p>
        )}
        <p>{tr("입력·디자인·서체·사진 준비를 검사합니다.")}</p>
      </div>
    </details>
  );
}
