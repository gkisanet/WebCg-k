import { ChevronLeft, ChevronRight, Image, Type } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import "./cue-compact.css";

/** Keep the full field set editable without extending the inspector below the screen. */
export function CueFieldPage<
  T extends { id: string; label: string; type: string },
>({
  fields,
  children,
  label = tr("방송 입력"),
  extraControls = false,
}: {
  fields: T[];
  children: (field: T) => ReactNode;
  label?: string;
  extraControls?: boolean;
}) {
  useLocale();
  const [page, setPage] = useState(0);
  const [count, setCount] = useState(extraControls ? 1 : 2);
  const identity = fields.map((field) => field.id).join("\u0000");
  useEffect(() => {
    void identity;
    setPage(0);
  }, [identity]);
  useEffect(() => {
    const resize = () =>
      setCount(
        Math.max(
          1,
          (window.innerHeight >= 1000 ? 4 : window.innerHeight >= 850 ? 3 : 2) -
            (extraControls ? 1 : 0),
        ),
      );
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [extraControls]);
  const pages = Math.max(1, Math.ceil(fields.length / count));
  const current = Math.min(page, pages - 1);
  return (
    <div className="cue-field-page">
      <div className="cue-field-page-heading">
        <strong>{label}</strong>
        {pages > 1 && (
          <nav aria-label={tr("방송 입력 페이지")}>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={tr("이전 입력")}
              title={tr("이전 입력")}
              disabled={!current}
              onClick={() => setPage(current - 1)}
            >
              <ChevronLeft size={14} />
            </Button>
            <span aria-live="polite">
              {current + 1}/{pages}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={tr("다음 입력")}
              title={tr("다음 입력")}
              disabled={current + 1 === pages}
              onClick={() => setPage(current + 1)}
            >
              <ChevronRight size={14} />
            </Button>
          </nav>
        )}
      </div>
      <div className="cue-field-grid">
        {fields.slice(current * count, (current + 1) * count).map((field) => (
          <div className="cue-field-cell" key={field.id} data-kind={field.type}>
            <span className="cue-field-kind" aria-hidden="true">
              {field.type === "image" ? (
                <Image size={13} />
              ) : (
                <Type size={13} />
              )}
            </span>
            {children(field)}
          </div>
        ))}
      </div>
    </div>
  );
}
