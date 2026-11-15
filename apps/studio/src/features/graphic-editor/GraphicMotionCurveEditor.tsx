import {
  type MotionCurve,
  type MotionEasing,
  sampleMotionCurve,
} from "@webcg/contracts";
import { useRef } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { GraphicNumber } from "./GraphicNumber";

const linear: MotionCurve = { x1: 0.25, y1: 0.25, x2: 0.75, y2: 0.75 };
export function GraphicMotionCurveEditor({
  curve,
  onChange,
  label = tr("속도 곡선"),
  inherited,
}: {
  curve?: MotionCurve;
  onChange: (curve: MotionCurve | undefined) => void;
  label?: string;
  inherited?: MotionEasing;
}) {
  useLocale();
  const graph = useRef<HTMLDivElement>(null);
  const drag = useRef<MotionCurve | null>(null);
  const value = curve ?? linear;
  const clamp = (n: number) =>
    Math.round(Math.max(0, Math.min(1, n)) * 1000) / 1000;
  const update = (index: 1 | 2, x: number, y: number) =>
    onChange({ ...value, [`x${index}`]: clamp(x), [`y${index}`]: clamp(y) });
  return (
    <fieldset className="gm-curve-editor">
      <legend>{label}</legend>
      <label className="gm-check">
        <input
          type="checkbox"
          checked={!!curve}
          onChange={(event) =>
            onChange(event.target.checked ? { ...linear } : undefined)
          }
        />
        {tr("직접 곡선 편집")}
      </label>
      {curve ? (
        <>
          <div className="gm-curve-graph" ref={graph}>
            <svg
              viewBox="0 0 240 180"
              role="img"
              aria-label={`${label} 미리보기`}
            >
              <path
                d="M20 20V160H220 M20 90H220 M120 20V160"
                className="gm-curve-grid"
              />
              <path d="M20 160L220 20" className="gm-curve-diagonal" />
              <path
                d={`M20 160L${20 + value.x1 * 200} ${160 - value.y1 * 140} M220 20L${20 + value.x2 * 200} ${160 - value.y2 * 140}`}
                className="gm-curve-tangents"
              />
              <path
                d={Array.from(
                  { length: 65 },
                  (_, i) =>
                    `${i ? "L" : "M"}${20 + (i / 64) * 200} ${160 - sampleMotionCurve(i / 64, value) * 140}`,
                ).join(" ")}
                className="gm-curve-line"
              />
            </svg>
            {([1, 2] as const).map((index) => (
              <button
                key={index}
                type="button"
                className="gm-curve-handle"
                aria-label={tr("{{value0}} 조절점 {{value1}}", {
                  value0: label,
                  value1: index,
                })}
                title={tr(
                  "드래그 또는 방향키로 조절 · Shift 10배 · Escape 취소",
                )}
                style={{
                  left: `${((20 + value[`x${index}`] * 200) / 240) * 100}%`,
                  top: `${((160 - value[`y${index}`] * 140) / 180) * 100}%`,
                }}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  event.currentTarget.focus();
                  event.currentTarget.setPointerCapture(event.pointerId);
                  drag.current = value;
                }}
                onPointerMove={(event) => {
                  if (!drag.current || !graph.current) return;
                  const box = graph.current.getBoundingClientRect();
                  update(
                    index,
                    (((event.clientX - box.left) / box.width) * 240 - 20) / 200,
                    1 -
                      (((event.clientY - box.top) / box.height) * 180 - 20) /
                        140,
                  );
                }}
                onPointerUp={() => {
                  drag.current = null;
                }}
                onPointerCancel={() => {
                  if (drag.current) onChange(drag.current);
                  drag.current = null;
                }}
                onLostPointerCapture={() => {
                  if (drag.current) onChange(drag.current);
                  drag.current = null;
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && drag.current) {
                    event.preventDefault();
                    event.stopPropagation();
                    onChange(drag.current);
                    drag.current = null;
                    return;
                  }
                  if (
                    ![
                      "ArrowLeft",
                      "ArrowRight",
                      "ArrowUp",
                      "ArrowDown",
                    ].includes(event.key)
                  )
                    return;
                  event.preventDefault();
                  event.stopPropagation();
                  const step = event.shiftKey ? 0.1 : 0.01;
                  update(
                    index,
                    value[`x${index}`] +
                      (event.key === "ArrowLeft"
                        ? -step
                        : event.key === "ArrowRight"
                          ? step
                          : 0),
                    value[`y${index}`] +
                      (event.key === "ArrowDown"
                        ? -step
                        : event.key === "ArrowUp"
                          ? step
                          : 0),
                  );
                }}
              >
                {index}
              </button>
            ))}
          </div>
          <div className="ga-property-pair">
            {(["x1", "y1", "x2", "y2"] as const).map((key) => (
              <GraphicNumber
                key={key}
                label={`${label} ${key.toUpperCase()}`}
                shortLabel={key.toUpperCase()}
                value={value[key]}
                min={0}
                max={1}
                step={0.01}
                onChange={(next) => onChange({ ...value, [key]: next })}
              />
            ))}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onChange(undefined)}
          >
            {tr("곡선 초기화")}
          </Button>
        </>
      ) : (
        <p className="ga-hint">
          {inherited
            ? tr("선택한 속도 변화를 사용합니다.")
            : tr("동작의 기본 속도 곡선을 사용합니다.")}
        </p>
      )}
    </fieldset>
  );
}
