import {
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  ImageOff,
  Maximize2,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { tr, useLocale } from "../i18n";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";
import "./usage-guide.css";

export type UsageGuideStep = {
  title: string;
  body: string;
  details?: string[];
  image: string;
  alt: string;
};
export type UsageGuide = {
  id: string;
  title: string;
  summary: string;
  steps: UsageGuideStep[];
};

/** Header button that opens a page's step-by-step guide. Pages supply only the guide data. */
export function UsageGuideButton({
  guide,
  active = true,
}: {
  guide: UsageGuide;
  active?: boolean;
}) {
  useLocale();
  const [open, setOpen] = useState(false),
    [index, setIndex] = useState(0),
    [failed, setFailed] = useState<string[]>([]);
  const forward = useRef<HTMLButtonElement>(null);
  const figure = useRef<HTMLElement>(null);
  const step = guide.steps[index] ?? guide.steps[0];
  const last = index === guide.steps.length - 1;
  useEffect(() => {
    if (!active) setOpen(false);
  }, [active]);
  // Warm the remaining step images so moving between steps does not flash an empty frame.
  useEffect(() => {
    if (!open) return;
    for (const s of guide.steps) new Image().src = s.image;
  }, [open, guide]);
  if (!step) return null;
  const move = (next: number) => {
    const target = Math.min(Math.max(next, 0), guide.steps.length - 1);
    setIndex(target);
    if (figure.current) figure.current.scrollTop = 0;
    // The previous button disables itself on the first step; keep focus inside the dialog.
    if (target === 0 && document.activeElement !== forward.current)
      forward.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowRight") move(index + 1);
    else if (event.key === "ArrowLeft") move(index - 1);
    else return;
    event.preventDefault();
  };
  return (
    <Dialog
      open={open && active}
      onOpenChange={(next) => {
        if (next) setIndex(0);
        setOpen(next);
      }}
    >
      {/* The trigger owns focus return when the dialog closes. */}
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={tr("사용방법")}
          className="usage-guide-trigger"
          title={tr("{{value0}} 보기", { value0: guide.title })}
        >
          <CircleHelp size={16} aria-hidden="true" />
          <span className="sr-only">{tr("사용방법")}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="usage-guide-dialog" onKeyDown={onKeyDown}>
        <DialogHeader>
          <DialogTitle>{tr(guide.title)}</DialogTitle>
          <DialogDescription>{tr(guide.summary)}</DialogDescription>
        </DialogHeader>
        <div className="usage-guide-body">
          <ol className="usage-guide-steps" aria-label={tr("사용 순서")}>
            {guide.steps.map((s, i) => (
              <li key={s.title}>
                <button
                  type="button"
                  aria-current={i === index ? "step" : undefined}
                  onClick={() => move(i)}
                >
                  <span className="usage-guide-number" aria-hidden="true">
                    {i + 1}
                  </span>
                  <span>{tr(s.title)}</span>
                </button>
              </li>
            ))}
          </ol>
          <figure className="usage-guide-figure" ref={figure}>
            <div className="usage-guide-frame">
              {failed.includes(step.image) ? (
                <p className="usage-guide-missing" role="status">
                  <ImageOff size={20} aria-hidden="true" />
                  {tr("예시 이미지를 불러오지 못했습니다.")}
                </p>
              ) : (
                <a
                  className="usage-guide-zoom"
                  href={step.image}
                  target="_blank"
                  rel="noreferrer"
                >
                  <img
                    key={step.image}
                    src={step.image}
                    alt={tr(step.alt)}
                    decoding="async"
                    onError={() => setFailed((f) => [...f, step.image])}
                  />
                  <span className="usage-guide-zoom-hint">
                    <Maximize2 size={13} aria-hidden="true" />
                    {tr("크게 보기")}
                    <span className="sr-only">{tr("(새 탭)")}</span>
                  </span>
                </a>
              )}
              <span className="usage-guide-badge">{tr("예시 화면")}</span>
            </div>
            <figcaption aria-live="polite">
              <span className="usage-guide-step-label">
                {tr("{{value0}}단계 · 전체 {{value1}}단계", {
                  value0: index + 1,
                  value1: guide.steps.length,
                })}
              </span>
              <h3>{tr(step.title)}</h3>
              <p>{tr(step.body)}</p>
              {step.details?.length ? (
                <ul className="usage-guide-details">
                  {step.details.map((detail) => (
                    <li key={detail}>{tr(detail)}</li>
                  ))}
                </ul>
              ) : null}
            </figcaption>
          </figure>
        </div>
        <DialogFooter className="usage-guide-footer">
          <span className="usage-guide-hint">
            {tr("← → 방향키로도 넘길 수 있습니다.")}
          </span>
          <div>
            <Button
              variant="outline"
              disabled={index === 0}
              onClick={() => move(index - 1)}
            >
              <ChevronLeft size={16} aria-hidden="true" />
              {tr("이전")}
            </Button>
            <Button
              ref={forward}
              onClick={() => (last ? setOpen(false) : move(index + 1))}
            >
              {last ? tr("완료") : tr("다음")}
              {!last && <ChevronRight size={16} aria-hidden="true" />}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
