import { useMemo } from "react";
import { tr, useLocale } from "../../i18n";
import type { Cue } from "../program/program-data";
import { useCueReadiness } from "./cue-readiness";

export function CueReadiness({
  cue,
  onSelect,
}: {
  cue: Cue;
  onSelect: (id: string) => void;
}) {
  useLocale();
  const cues = useMemo(() => [cue], [cue]);
  const preparation = useCueReadiness(cues).get(cue.id);
  if (!preparation) return null;
  const { ready, total, status, pending, emptyRequests, unresolved, complete } =
    preparation;
  return (
    <details className="cue-readiness">
      <summary>
        {tr("그래픽 준비 ")}
        {ready}/{total} · {status}
        {unresolved.length > 0 &&
          tr(" · 디자인 작업 {{value0}}건", { value0: unresolved.length })}
      </summary>
      <div>
        {pending.map((i) => (
          <button type="button" key={i.id} onClick={() => onSelect(i.id)}>
            <span>{i.title}</span>
            <b>{i.reason}</b>
          </button>
        ))}
        {emptyRequests.map((t) => (
          <button
            type="button"
            key={t.id}
            onClick={() => onSelect(t.entryId ?? t.sectionId ?? "")}
          >
            <span>{t.title}</span>
            <b>{tr("그래픽 연결 필요")}</b>
          </button>
        ))}
        {complete && (
          <p>
            {tr(
              "문구·디자인 연결과 남은 요청을 확인했습니다. 송출 프로젝트 적용은 별도입니다.",
            )}
          </p>
        )}
      </div>
    </details>
  );
}
