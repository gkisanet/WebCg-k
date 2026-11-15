import { useRef } from "react";
export function ResizeHandle({
  label,
  axis,
  value,
  min,
  max,
  reverse = false,
  change,
}: {
  label: string;
  axis: "x" | "y";
  value: number;
  min: number;
  max: number;
  reverse?: boolean;
  change: (n: number) => void;
}) {
  const drag = useRef<{ start: number; value: number } | null>(null);
  const update = (n: number) =>
    change(Math.round(Math.min(max, Math.max(min, n))));
  return (
    <hr
      className={`playout-resize playout-resize-${axis}`}
      aria-label={label}
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={(e) => {
        drag.current = { start: axis === "x" ? e.clientX : e.clientY, value };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (drag.current)
          update(
            drag.current.value +
              ((axis === "x" ? e.clientX : e.clientY) - drag.current.start) *
                (reverse ? -1 : 1),
          );
      }}
      onPointerUp={(e) => {
        drag.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(e) => {
        const key =
          axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
        if (key.includes(e.key)) {
          e.preventDefault();
          update(value + (e.key === key[0] ? -10 : 10) * (reverse ? -1 : 1));
        }
      }}
    />
  );
}
