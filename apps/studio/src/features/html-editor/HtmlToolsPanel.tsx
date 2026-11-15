import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { tr, useLocale } from "../../i18n";

export function HtmlToolsPanel({
  height,
  change,
  children,
}: {
  height: number;
  change: (height: number) => void;
  children: ReactNode;
}) {
  useLocale();
  const dock = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; height: number } | null>(null);
  const [maximum, setMaximum] = useState(600);
  const minimum = 180;
  const clamp = (value: number) =>
    Math.round(Math.max(minimum, Math.min(maximum, value)));
  const actual = clamp(height);
  useLayoutEffect(() => {
    const parent = dock.current?.parentElement;
    if (!parent) return;
    const measure = () => {
      const heading =
        parent.querySelector(".hg-panel-heading")?.getBoundingClientRect()
          .height ?? 55;
      const transport =
        parent.querySelector(".hg-transport")?.getBoundingClientRect().height ??
        44;
      const error =
        parent.querySelector(".hg-runtime-error")?.getBoundingClientRect()
          .height ?? 0;
      setMaximum(
        Math.max(
          minimum,
          Math.floor(parent.clientHeight - heading - transport - error - 194),
        ),
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    for (const element of parent.querySelectorAll(
      ":scope > .hg-panel-heading, :scope > .hg-transport",
    ))
      observer.observe(element);
    const changes = new MutationObserver(measure);
    changes.observe(parent, { childList: true });
    measure();
    return () => {
      observer.disconnect();
      changes.disconnect();
    };
  }, []);
  return (
    <>
      <hr
        className="hg-tools-resizer"
        aria-label={tr("캔버스 아래 패널 높이")}
        title={tr("위아래로 드래그 · ↑↓ 높이 조절 · 더블클릭 초기화")}
        aria-orientation="horizontal"
        aria-valuemin={minimum}
        aria-valuemax={maximum}
        aria-valuenow={actual}
        aria-valuetext={`${actual}픽셀`}
        tabIndex={0}
        onDoubleClick={() => change(clamp(340))}
        onKeyDown={(event) => {
          if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key))
            return;
          event.preventDefault();
          change(
            event.key === "Home"
              ? minimum
              : event.key === "End"
                ? maximum
                : clamp(actual + (event.key === "ArrowUp" ? 24 : -24)),
          );
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.focus();
          drag.current = { y: event.clientY, height: actual };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (
            drag.current &&
            event.currentTarget.hasPointerCapture(event.pointerId)
          )
            change(clamp(drag.current.height + drag.current.y - event.clientY));
        }}
        onPointerUp={(event) => {
          drag.current = null;
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      />
      <div ref={dock} className="hg-tools-dock" style={{ height: actual }}>
        {children}
      </div>
    </>
  );
}
