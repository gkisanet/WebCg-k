import { useRef, useState } from "react";
import { tr, useLocale } from "../../i18n";
import type { MotionTrack } from "./graphic-motion";

export function GraphicMotionBar({
  track,
  span,
  label,
  disabled,
  onChange,
  onSelect,
}: {
  track: MotionTrack;
  span: number;
  label: string;
  disabled: boolean;
  onChange: (track: MotionTrack) => void;
  onSelect: () => void;
}) {
  useLocale();
  const rail = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    before: MotionTrack;
    mode: "delay" | "duration";
    x: number;
    unit: number;
    next: MotionTrack;
  } | null>(null);
  const [draft, setDraft] = useState<MotionTrack | null>(null);
  const value = drag.current?.before === track ? (draft ?? track) : track;
  const bounded = (n: number) =>
    Math.max(0, Math.min(10000, Math.round(n / 10) * 10));
  const finish = (cancel = false) => {
    const active = drag.current;
    drag.current = null;
    setDraft(null);
    if (
      !cancel &&
      active?.before === track &&
      !disabled &&
      (active.next.delayMs !== track.delayMs ||
        active.next.durationMs !== track.durationMs)
    )
      onChange(active.next);
  };
  const handlers = (mode: "delay" | "duration") => ({
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (disabled || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      onSelect();
      drag.current = {
        before: track,
        mode,
        x: event.clientX,
        unit: span / Math.max(1, rail.current?.clientWidth ?? 1),
        next: track,
      };
      setDraft(track);
    },
    onPointerMove: (event: React.PointerEvent<HTMLButtonElement>) => {
      const active = drag.current;
      if (!active || active.before !== track) return;
      const key = active.mode === "delay" ? "delayMs" : "durationMs";
      active.next = {
        ...track,
        [key]: bounded(track[key] + (event.clientX - active.x) * active.unit),
      };
      setDraft(active.next);
    },
    onPointerUp: () => finish(),
    onPointerCancel: () => finish(true),
    onLostPointerCapture: () => finish(true),
    onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (
        !["ArrowLeft", "ArrowRight", "Home", "End", "Escape"].includes(
          event.key,
        )
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        finish(true);
        return;
      }
      const key = mode === "delay" ? "delayMs" : "durationMs";
      onChange({
        ...track,
        [key]:
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? 10000
              : bounded(
                  track[key] +
                    (event.key === "ArrowRight" ? 1 : -1) *
                      (event.shiftKey ? 100 : 10),
                ),
      });
    },
  });
  return (
    <div className="gm-rail" ref={rail}>
      <div
        className="gm-bar"
        data-kind={track.kind}
        style={{
          left: `${(value.delayMs / span) * 100}%`,
          width: `${Math.max(1, (value.durationMs / span) * 100)}%`,
        }}
      >
        <button
          type="button"
          disabled={disabled}
          aria-label={tr("{{value0}} 시작 시간 조절", { value0: label })}
          title={tr(
            "시작 {{value0}}초 · 길이 {{value1}}초 · 방향키 0.01초 / Shift 0.1초",
            {
              value0: (value.delayMs / 1000).toFixed(2),
              value1: (value.durationMs / 1000).toFixed(2),
            },
          )}
          {...handlers("delay")}
        >
          {[
            ...new Set(
              Object.values(value.keyframes ?? {}).flatMap((keys) =>
                (keys ?? []).map((key) => key.at),
              ),
            ),
          ].map((at) => (
            <span
              key={at}
              className="gm-bar-keyframe"
              style={{ left: `${at * 100}%` }}
              title={tr("키프레임 {{value0}}초", {
                value0: (
                  value.delayMs / 1000 +
                  (value.durationMs * at) / 1000
                ).toFixed(3),
              })}
              aria-hidden="true"
            >
              ◆
            </span>
          ))}
          {(value.durationMs / 1000).toFixed(2)}
          {tr("초")}
        </button>
        <button
          type="button"
          className="gm-duration-handle"
          disabled={disabled}
          aria-label={tr("{{value0}} 동작 길이 조절", { value0: label })}
          title={tr("드래그 또는 좌우 방향키로 동작 길이 조절")}
          {...handlers("duration")}
        />
      </div>
    </div>
  );
}
