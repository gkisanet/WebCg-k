import { ChevronRight, type LucideIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { tr, useLocale } from "../i18n";
import { Button } from "./ui/button";

export function useHomeWorkFilter(scope: string) {
  const [filters, setFilters] = useState<Record<string, string>>({});
  const key = `webcg:home-work-filter:${scope}`;
  let saved = "all";
  try {
    saved = sessionStorage.getItem(key) ?? "all";
  } catch {}
  return [
    filters[scope] ?? saved,
    (value: string) => {
      setFilters((current) => ({ ...current, [scope]: value }));
      try {
        sessionStorage.setItem(key, value);
      } catch {}
    },
  ] as const;
}

export function HomeWorkFilters({
  kinds,
  value,
  onChange,
}: {
  kinds: string[];
  value: string;
  onChange: (value: string) => void;
}) {
  useLocale();
  const options = ["all", ...new Set(kinds)];
  return (
    <fieldset className="home-work-filters" aria-label={tr("작업 유형 필터")}>
      {options.map((kind) => (
        <Button
          key={kind}
          variant="ghost"
          size="sm"
          className="home-work-filter"
          aria-pressed={value === kind}
          onClick={() => onChange(kind)}
        >
          {kind === "all" ? tr("전체") : tr(kind)}
          <span className="home-work-count">
            <span className="sr-only">{tr("작업")}</span>
            {kind === "all"
              ? kinds.length
              : kinds.filter((k) => k === kind).length}
            <span className="sr-only">{tr("개")}</span>
          </span>
        </Button>
      ))}
    </fieldset>
  );
}

/** Shared row contents keep reference and connected dashboards aligned. */
export function HomeWorkContent({
  icon: Icon,
  kind,
  title,
  program,
  requester,
  when,
  status,
  note,
}: {
  icon: LucideIcon;
  kind: string;
  title: string;
  program?: string;
  requester?: string;
  when?: string;
  status: ReactNode;
  note?: string;
}) {
  useLocale();
  const context = [program, requester && `요청 ${requester}`]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <span className="home-work-icon">
        <Icon size={16} aria-hidden="true" />
      </span>
      <span className="home-work-kind">{tr(kind)}</span>
      <strong
        className="home-work-title"
        title={note ? `${title}\n${note}` : title}
      >
        {title}
        {note && <span className="sr-only"> · {note}</span>}
      </strong>
      <span className="home-work-meta" title={context}>
        {context || "—"}
      </span>
      <span className="home-work-when" title={when || tr("일정 미정")}>
        {when || tr("일정 미정")}
      </span>
      {status}
      <ChevronRight size={16} className="home-work-arrow" aria-hidden="true" />
    </>
  );
}
