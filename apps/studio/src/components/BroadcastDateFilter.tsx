import { CalendarDays } from "lucide-react";
import { tr, useLocale } from "../i18n";
import { type DateFilter, emptyDateFilter } from "./broadcast-date";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

export function BroadcastDateFilter({
  value,
  onChange,
}: {
  value: DateFilter;
  onChange: (patch: DateFilter) => void;
}) {
  useLocale();
  const invalid =
    !!value.dateFrom && !!value.dateTo && value.dateFrom > value.dateTo;
  return (
    <fieldset className="broadcast-date-filter">
      <legend className="sr-only">{tr("방송 일자")}</legend>
      <div className="broadcast-date-controls">
        <span className="date-filter-title" aria-hidden="true">
          <CalendarDays size={15} />
          {tr("방송 일자")}
        </span>
        <label htmlFor="broadcast-date-from">
          <span className="sr-only">{tr("시작일")}</span>
          <Input
            id="broadcast-date-from"
            aria-label={tr("방송 시작일")}
            type="date"
            min="0001-01-01"
            max="9999-12-31"
            value={value.dateFrom}
            disabled={value.undated}
            aria-invalid={invalid}
            aria-describedby={invalid ? "date-range-error" : undefined}
            onChange={(event) =>
              onChange({ ...value, dateFrom: event.target.value })
            }
          />
        </label>
        <span className="date-range-separator" aria-hidden="true">
          —
        </span>
        <label htmlFor="broadcast-date-to">
          <span className="sr-only">{tr("종료일")}</span>
          <Input
            id="broadcast-date-to"
            aria-label={tr("방송 종료일")}
            type="date"
            min={value.dateFrom || "0001-01-01"}
            max="9999-12-31"
            value={value.dateTo}
            disabled={value.undated}
            aria-invalid={invalid}
            aria-describedby={invalid ? "date-range-error" : undefined}
            onChange={(event) =>
              onChange({ ...value, dateTo: event.target.value })
            }
          />
        </label>
        <Button
          variant={value.undated ? "default" : "outline"}
          aria-pressed={value.undated}
          onClick={() =>
            onChange({ ...emptyDateFilter, undated: !value.undated })
          }
        >
          {tr("일자 미정")}
        </Button>
        {(value.dateFrom || value.dateTo || value.undated) && (
          <Button variant="ghost" onClick={() => onChange(emptyDateFilter)}>
            {tr("날짜 초기화")}
          </Button>
        )}
      </div>
      {invalid && (
        <p id="date-range-error" role="alert">
          {tr("종료일은 시작일과 같거나 이후로 선택해 주세요.")}
        </p>
      )}
    </fieldset>
  );
}
