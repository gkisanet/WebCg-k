import { useRef } from "react";
import { tr, useLocale } from "../../i18n";
import type { GraphicElement } from "./graphic-document";
import {
  type GraphicGradient,
  localPaintPoint,
  moveGradientPoint,
  type PaintPoint,
} from "./graphic-paint";
import type { GraphicPaintController } from "./useGraphicPaint";

export function GraphicGradientHandles({
  node,
  scale,
  paint,
  pointAt,
}: {
  node: GraphicElement;
  scale: number;
  paint: GraphicPaintController;
  pointAt: (event: { clientX: number; clientY: number }) => PaintPoint;
}) {
  useLocale();
  const before = useRef<GraphicGradient | null>(null);
  const draft = paint.draft;
  const fill = draft?.fill;
  if (!draft || !fill) return null;
  return (
    <div
      className="ga-gradient-handles"
      style={{
        left: node.x * scale,
        top: node.y * scale,
        width: node.width * scale,
        height: node.height * scale,
        transform: `rotate(${node.rotation}deg)`,
      }}
    >
      <svg
        aria-hidden="true"
        width="100%"
        height="100%"
        viewBox={`0 0 ${node.width} ${node.height}`}
        preserveAspectRatio="none"
      >
        <line
          className="ga-gradient-line-under"
          x1={fill.start.x * node.width}
          y1={fill.start.y * node.height}
          x2={fill.end.x * node.width}
          y2={fill.end.y * node.height}
          vectorEffect="non-scaling-stroke"
        />
        <line
          x1={fill.start.x * node.width}
          y1={fill.start.y * node.height}
          x2={fill.end.x * node.width}
          y2={fill.end.y * node.height}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {(["start", "end"] as const).map((key) => (
        <button
          type="button"
          key={key}
          data-gradient-handle
          className={`ga-gradient-point ga-gradient-${key}`}
          style={{
            left: `${fill[key].x * 100}%`,
            top: `${fill[key].y * 100}%`,
          }}
          aria-label={
            key === "start" ? tr("그라데이션 시작점") : tr("그라데이션 끝점")
          }
          title={tr("{{value0}} · 방향키 1%, Shift 10%", {
            value0: key === "start" ? tr("시작/중심") : tr("끝/범위"),
          })}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            e.currentTarget.focus();
            e.currentTarget.setPointerCapture(e.pointerId);
            before.current = fill;
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              paint.update({
                ...draft,
                fill: moveGradientPoint(
                  fill,
                  key,
                  localPaintPoint(node, pointAt(e)),
                ),
              });
          }}
          onPointerUp={(e) => {
            before.current = null;
            e.currentTarget.releasePointerCapture(e.pointerId);
          }}
          onPointerCancel={() => {
            if (before.current)
              paint.update({ ...draft, fill: before.current });
            before.current = null;
          }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              e.preventDefault();
              paint.cancel();
            } else if (e.key.startsWith("Arrow")) {
              e.preventDefault();
              const step = e.shiftKey ? 0.1 : 0.01;
              paint.update({
                ...draft,
                fill: moveGradientPoint(fill, key, {
                  x:
                    fill[key].x +
                    (e.key === "ArrowLeft"
                      ? -step
                      : e.key === "ArrowRight"
                        ? step
                        : 0),
                  y:
                    fill[key].y +
                    (e.key === "ArrowUp"
                      ? -step
                      : e.key === "ArrowDown"
                        ? step
                        : 0),
                }),
              });
            }
          }}
        />
      ))}
    </div>
  );
}
