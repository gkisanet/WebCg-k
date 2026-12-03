import {
  initialMotionFrame,
  type MotionKeyframe,
  type MotionProperty,
  type MotionTrack,
  motionDuration,
  motionProperties,
  motionPropertyLimits,
  motionTrackEndpoints,
  restPose,
  sampleMotionStep,
  sampleMotionTrack,
} from "@webcg/contracts";
import { Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { GraphicMotionCurveEditor } from "./GraphicMotionCurveEditor";
import { GraphicNumber } from "./GraphicNumber";
import type { GraphicDocument } from "./graphic-document";

const labels: Record<MotionProperty, string> = {
  x: "가로 이동",
  y: "세로 이동",
  scale: "상대 크기",
  rotation: "추가 회전",
  opacity: "상대 불투명도",
};
export function GraphicMotionKeyframes({
  doc,
  stepId,
  track,
  onChange,
}: {
  doc: GraphicDocument;
  stepId: string;
  track: MotionTrack;
  onChange: (track: MotionTrack) => void;
}) {
  useLocale();
  const rail = useRef<HTMLFieldSetElement>(null);
  const drag = useRef<{
    id: string;
    frames: MotionKeyframe[];
    box: DOMRect;
  } | null>(null);
  const [property, setProperty] = useState<MotionProperty>("x");
  const [selected, setSelected] = useState("");
  const [time, setTime] = useState(0.5);
  const [error, setError] = useState("");
  const frames = track.keyframes?.[property] ?? [];
  const key = frames.find((frame) => frame.id === selected);
  const previous =
    doc.motion?.steps[
      (doc.motion?.steps.findIndex((s) => s.id === stepId) ?? 0) - 1
    ];
  const before =
    (previous
      ? sampleMotionStep(doc, previous.id, motionDuration(previous))
      : initialMotionFrame(doc))[track.nodeId] ?? restPose;
  const endpoints = motionTrackEndpoints(before, track);
  const factor = property === "scale" || property === "opacity" ? 100 : 1;
  const unit =
    property === "scale" || property === "opacity"
      ? "%"
      : property === "rotation"
        ? "°"
        : "px";
  const sample = sampleMotionTrack(
    before,
    track,
    track.delayMs + time * track.durationMs,
  );
  const update = (next: MotionKeyframe[]) => {
    setError("");
    const keyframes = { ...track.keyframes };
    if (next.length) keyframes[property] = next.sort((a, b) => a.at - b.at);
    else delete keyframes[property];
    onChange({
      ...track,
      keyframes: Object.keys(keyframes).length ? keyframes : undefined,
    });
  };
  const patch = (delta: Partial<MotionKeyframe>) => {
    if (!key) return;
    if (
      delta.at !== undefined &&
      frames.some(
        (frame) =>
          frame.id !== key.id && Math.abs(frame.at - (delta.at ?? 0)) < 0.00001,
      )
    ) {
      setError("같은 시간에는 키프레임을 하나만 둘 수 있습니다.");
      return;
    }
    update(
      frames.map((frame) =>
        frame.id === key.id ? { ...frame, ...delta } : frame,
      ),
    );
    if (delta.at !== undefined) setTime(delta.at);
  };
  const choose = (frame: MotionKeyframe) => {
    setSelected(frame.id);
    setTime(frame.at);
    setError("");
  };
  const total = Object.values(track.keyframes ?? {}).reduce(
    (sum, keys) => sum + (keys?.length ?? 0),
    0,
  );
  return (
    <section className="gm-keyframes" aria-label={tr("키프레임 편집")}>
      <h3>{tr("속성별 키프레임")}</h3>
      <div className="gm-keyframe-controls">
        <label>
          {tr("속성")}
          <select
            aria-label={tr("키프레임 속성")}
            value={property}
            onChange={(e) => {
              setProperty(e.target.value as MotionProperty);
              setSelected("");
              setError("");
            }}
          >
            {motionProperties.map((p) => (
              <option key={p} value={p}>
                {tr(labels[p])}
              </option>
            ))}
          </select>
        </label>
        <GraphicNumber
          label={tr("키프레임 입력 시점")}
          shortLabel={tr("시점")}
          unit="%"
          value={time * 100}
          min={0}
          max={100}
          step={0.1}
          onChange={(value) => setTime(value / 100)}
        />
        <Button
          variant="quiet"
          size="sm"
          className="ga-inspector-action"
          disabled={
            track.durationMs === 0 ||
            frames.length >= 32 ||
            total >= 64 ||
            frames.some((frame) => Math.abs(frame.at - time) < 0.00001)
          }
          onClick={() => {
            const next = {
              id: crypto.randomUUID(),
              at: time,
              value: sample[property],
            };
            update([...frames, next]);
            choose(next);
          }}
        >
          <Plus size={14} />
          {tr("키프레임 추가")}
        </Button>
      </div>
      <fieldset
        className="gm-keyframe-rail"
        ref={rail}
        aria-label={tr("{{value0}} 키프레임 위치", {
          value0: labels[property],
        })}
      >
        <span
          style={{ left: `${time * 100}%` }}
          className="gm-keyframe-cursor"
        />
        {frames.map((frame) => (
          <button
            key={frame.id}
            type="button"
            className="gm-keyframe-point"
            style={{ left: `${frame.at * 100}%` }}
            aria-label={tr("{{value0}} {{value1}}% 키프레임", {
              value0: labels[property],
              value1: (frame.at * 100).toFixed(1),
            })}
            aria-pressed={frame.id === selected}
            onClick={() => choose(frame)}
            onPointerDown={(event) => {
              if (event.button !== 0 || !rail.current) return;
              event.preventDefault();
              event.currentTarget.focus();
              event.currentTarget.setPointerCapture(event.pointerId);
              choose(frame);
              drag.current = {
                id: frame.id,
                frames: structuredClone(frames),
                box: rail.current.getBoundingClientRect(),
              };
            }}
            onPointerMove={(event) => {
              const active = drag.current;
              if (!active) return;
              const at =
                Math.round(
                  Math.max(
                    0,
                    Math.min(
                      1,
                      (event.clientX - active.box.left) /
                        Math.max(1, active.box.width),
                    ),
                  ) * 1000,
                ) / 1000;
              if (
                active.frames.some(
                  (f) => f.id !== active.id && Math.abs(f.at - at) < 0.00001,
                )
              )
                return;
              update(
                active.frames.map((f) =>
                  f.id === active.id ? { ...f, at } : f,
                ),
              );
              setTime(at);
            }}
            onPointerUp={() => {
              drag.current = null;
            }}
            onPointerCancel={() => {
              if (drag.current) update(drag.current.frames);
              drag.current = null;
            }}
            onLostPointerCapture={() => {
              if (drag.current) update(drag.current.frames);
              drag.current = null;
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && drag.current) {
                event.preventDefault();
                event.stopPropagation();
                update(drag.current.frames);
                drag.current = null;
                return;
              }
              if (
                !["ArrowLeft", "ArrowRight", "Delete", "Backspace"].includes(
                  event.key,
                )
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              if (event.key === "Delete" || event.key === "Backspace") {
                update(frames.filter((f) => f.id !== frame.id));
                setSelected("");
                return;
              }
              const at =
                Math.round(
                  Math.max(
                    0,
                    Math.min(
                      1,
                      frame.at +
                        (event.key === "ArrowRight" ? 1 : -1) *
                          (event.shiftKey ? 0.1 : 0.01),
                    ),
                  ) * 1000,
                ) / 1000;
              if (
                frames.some(
                  (f) => f.id !== frame.id && Math.abs(f.at - at) < 0.00001,
                )
              )
                return;
              update(frames.map((f) => (f.id === frame.id ? { ...f, at } : f)));
              setTime(at);
            }}
          >
            ◆
          </button>
        ))}
      </fieldset>
      <div className="gm-keyframe-endpoints">
        <span>
          {tr("시작 {{value0}}{{value1}}", {
            value0: Number(endpoints.from[property].toFixed(3)) * factor,
            value1: unit,
          })}
        </span>
        <span>
          {tr("끝 {{value0}}{{value1}}", {
            value0: Number(endpoints.to[property].toFixed(3)) * factor,
            value1: unit,
          })}
        </span>
      </div>
      <label>
        {tr("동작 내 미리보기")}
        <input
          type="range"
          aria-label={tr("키프레임 미리보기 위치")}
          min={0}
          max={1000}
          value={Math.round(time * 1000)}
          onChange={(e) => setTime(Number(e.target.value) / 1000)}
        />
      </label>
      <output aria-label={tr("키프레임 미리보기 값")}>
        {tr("{{value0}}초 · {{value1}}{{value2}}{{value3}}{{value4}}", {
          value0: ((time * track.durationMs) / 1000).toFixed(3),
          value1: labels[property],
          value2: " ",
          value3: (sample[property] * factor).toFixed(2),
          value4: unit,
        })}
      </output>
      {key && (
        <div className="gm-keyframe-detail">
          <div className="ga-property-pair">
            <GraphicNumber
              label={tr("선택 키프레임 시간")}
              shortLabel={tr("시점")}
              value={key.at * 100}
              unit="%"
              min={0}
              max={100}
              step={0.1}
              onChange={(value) => patch({ at: value / 100 })}
            />
            <GraphicNumber
              label={tr("선택 키프레임 값")}
              shortLabel={tr(labels[property])}
              value={key.value * factor}
              unit={unit}
              min={motionPropertyLimits[property][0] * factor}
              max={motionPropertyLimits[property][1] * factor}
              step={0.1}
              onChange={(value) => patch({ value: value / factor })}
            />
          </div>
          {key.at < 1 && (
            <GraphicMotionCurveEditor
              label={tr("다음 구간 곡선")}
              curve={key.curve}
              onChange={(curve) => patch({ curve })}
            />
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              update(frames.filter((frame) => frame.id !== key.id));
              setSelected("");
            }}
          >
            <Trash2 size={14} />
            {tr("키프레임 삭제")}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="gm-error">
          {tr(error)}
        </p>
      )}
    </section>
  );
}
