import { ChevronDown, ChevronUp, Clapperboard, RotateCcw } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { useWorkPreference } from "../../connected/shell/use-work-preference";
import { tr, useLocale } from "../../i18n";

type Layout = { fraction: number; collapsed: boolean };
const defaults: Layout = { fraction: 0.3, collapsed: false };

function readLayout(key: string): Layout {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      value &&
      Number.isFinite(value.fraction) &&
      typeof value.collapsed === "boolean"
    )
      return {
        fraction: Math.max(0.1, Math.min(0.85, value.fraction)),
        collapsed: value.collapsed,
      };
  } catch {
    // A blocked store or an older preference must not prevent editing.
  }
  return defaults;
}

/** Personal panel geometry only; never changes the graphic or its undo history. */
export function GraphicCanvasWorkspace({
  storageKey,
  children,
  animation,
  minimumTimelineHeight = 144,
}: {
  storageKey: string;
  children: ReactNode;
  animation: ReactNode;
  minimumTimelineHeight?: number;
}) {
  useLocale();
  const key = `webcg:graphic-workspace:${storageKey}`;
  const preferences = useWorkPreference("graphic", {
    legacy: () => {
      try {
        return localStorage.getItem(key) ? readLayout(key) : undefined;
      } catch {
        return undefined;
      }
    },
  });
  const layout = preferences.value;
  const setLayout = (next: Layout | ((old: Layout) => Layout)) =>
    preferences.set((old) => ({
      ...old,
      ...(typeof next === "function" ? next(old) : next),
    }));
  const container = useRef<HTMLDivElement>(null);
  const canvasPane = useRef<HTMLDivElement>(null);
  const separator = useRef<HTMLHRElement>(null);
  const [height, setHeight] = useState(600);
  const [canvasToolsHeight, setCanvasToolsHeight] = useState(0);
  const drag = useRef<{
    pointerId: number;
    y: number;
    canvas: number;
    before: Layout;
  } | null>(null);
  const id = useId();
  // Toolbars wrap at narrow widths and with large text. Reserve actual drawing
  // space below them; a short workspace can scroll instead of crushing either panel.
  const minimumCanvas = Math.max(240, canvasToolsHeight + 160);
  const minimumTimeline = minimumTimelineHeight;
  const available = Math.max(
    minimumCanvas + (layout.collapsed ? 48 : minimumTimeline),
    height - 10,
  );
  const maximumCanvas = available - minimumTimeline;
  const timeline = layout.collapsed
    ? 48
    : Math.max(
        minimumTimeline,
        Math.min(available - minimumCanvas, available * layout.fraction),
      );
  const canvas = available - timeline;

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const canvasTools = canvasPane.current?.querySelectorAll(
      ".ga-stage-toolbar, .ga-stage-footer",
    );
    const observer = new ResizeObserver((entries) => {
      const entry = entries.find((entry) => entry.target === element);
      if (entry && entry.contentRect.height > 0)
        setHeight(entry.contentRect.height);
      setCanvasToolsHeight(
        Array.from(canvasTools ?? []).reduce(
          (total, tool) => total + tool.getBoundingClientRect().height,
          0,
        ),
      );
    });
    observer.observe(element);
    for (const tool of canvasTools ?? []) observer.observe(tool);
    return () => observer.disconnect();
  }, []);

  const resize = (next: number) => {
    const clamped = Math.max(minimumCanvas, Math.min(maximumCanvas, next));
    setLayout({
      fraction: (available - clamped) / available,
      collapsed: false,
    });
  };
  const finish = (cancel = false) => {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    if (cancel) setLayout(active.before);
    if (separator.current?.hasPointerCapture(active.pointerId))
      separator.current.releasePointerCapture(active.pointerId);
  };

  return (
    <div
      ref={container}
      className="ga-canvas-column ga-canvas-workspace"
      style={{
        gridTemplateRows: `minmax(${minimumCanvas}px, 1fr) 10px ${timeline}px`,
      }}
    >
      <div ref={canvasPane} id={`${id}-canvas`} className="ga-canvas-pane">
        {children}
      </div>
      <hr
        ref={separator}
        className="ga-canvas-separator"
        tabIndex={0}
        aria-label={tr("캔버스와 애니메이션 높이 조절")}
        aria-orientation="horizontal"
        aria-controls={`${id}-canvas ${id}-animation`}
        aria-valuemin={Math.round(minimumCanvas)}
        aria-valuemax={Math.round(
          layout.collapsed ? available - 48 : maximumCanvas,
        )}
        aria-valuenow={Math.round(canvas)}
        aria-valuetext={`캔버스 ${Math.round(canvas)}px, 애니메이션 ${Math.round(timeline)}px`}
        title={tr(
          "드래그 또는 위·아래 방향키로 높이 조절 · 더블클릭으로 기본 배치",
        )}
        onDoubleClick={() => setLayout(defaults)}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = {
            pointerId: event.pointerId,
            y: event.clientY,
            canvas,
            before: layout,
          };
        }}
        onPointerMove={(event) => {
          const active = drag.current;
          if (active && active.pointerId === event.pointerId)
            resize(active.canvas + event.clientY - active.y);
        }}
        onPointerUp={() => finish()}
        onPointerCancel={() => finish(true)}
        onLostPointerCapture={() => finish(true)}
        onKeyDown={(event) => {
          // Never let panel navigation nudge or delete selected graphic elements.
          if (
            ![
              "ArrowUp",
              "ArrowDown",
              "ArrowLeft",
              "ArrowRight",
              "Home",
              "End",
              "Delete",
              "Backspace",
              "Escape",
            ].includes(event.key)
          )
            return;
          event.stopPropagation();
          event.preventDefault();
          if (event.key === "Escape") {
            finish(true);
          } else if (
            ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)
          ) {
            resize(
              event.key === "Home"
                ? minimumCanvas
                : event.key === "End"
                  ? maximumCanvas
                  : canvas +
                    (event.key === "ArrowUp" ? -1 : 1) *
                      (event.shiftKey ? 48 : 16),
            );
          }
        }}
      />
      <section
        id={`${id}-animation`}
        className="ga-animation-pane"
        aria-label={tr("애니메이션 타임라인")}
        data-collapsed={layout.collapsed}
      >
        <header className="ga-animation-heading">
          <h2>
            <Clapperboard size={15} />
            {tr("애니메이션")}
          </h2>
          <div>
            <Button
              variant="quiet"
              size="icon-sm"
              aria-label={tr("캔버스와 애니메이션 배치 초기화")}
              title={tr("기본 배치")}
              onClick={() => setLayout(defaults)}
            >
              <RotateCcw size={14} />
            </Button>
            <Button
              variant="quiet"
              size="icon-sm"
              aria-label={
                layout.collapsed
                  ? tr("애니메이션 펼치기")
                  : tr("애니메이션 접기")
              }
              aria-expanded={!layout.collapsed}
              aria-controls={`${id}-animation-content`}
              onClick={() =>
                setLayout((current) => ({
                  ...current,
                  collapsed: !current.collapsed,
                }))
              }
            >
              {layout.collapsed ? (
                <ChevronUp size={16} />
              ) : (
                <ChevronDown size={16} />
              )}
            </Button>
          </div>
        </header>
        <div
          id={`${id}-animation-content`}
          className="ga-animation-body"
          hidden={layout.collapsed}
        >
          {animation}
        </div>
      </section>
    </div>
  );
}
