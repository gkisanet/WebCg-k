import { Crosshair, SlidersHorizontal, Trash2 } from "lucide-react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import type { GraphicElement } from "./graphic-document";
import {
  type MotionEasing,
  type MotionPreset,
  type MotionStep,
  type MotionTrack,
  motionEasings,
  motionPresets,
} from "./graphic-motion";
import { MOTION_KIND_LABELS } from "./MotionStepRow";

export function MotionTrackInspector({
  step,
  track,
  node,
  editable,
  editingPose,
  onChangeTrack,
  onTogglePoseEdit,
  onOpenAdvanced,
  onDeleteTrack,
}: {
  step: MotionStep | null;
  track: MotionTrack | null;
  node: GraphicElement | null;
  editable: boolean;
  editingPose: boolean;
  onChangeTrack: (step: MotionStep, track: MotionTrack) => void;
  onTogglePoseEdit: () => void;
  onOpenAdvanced: () => void;
  onDeleteTrack: () => void;
}) {
  useLocale();

  if (!step || !track || !node) {
    return (
      <aside className="gm-inspector-dock gm-inspector-empty">
        <p>
          {tr("트랙을 선택하면 효과·시간·이동 좌표를 여기서 바로 편집합니다.")}
        </p>
      </aside>
    );
  }

  return (
    <section
      className="gm-inspector-dock gm-track-inspector"
      aria-label={tr("선택 동작 빠른 편집")}
    >
      <header className="gm-inspector-head">
        <div className="gm-inspector-title">
          <strong>{node.name}</strong>
          <span>{step.name}</span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={!editable}
          aria-label={tr("선택 동작 삭제")}
          onClick={onDeleteTrack}
        >
          <Trash2 size={13} />
        </Button>
      </header>

      <div className="gm-inspector-body">
        {/* 동작 종류 (등장 / 변경 / 퇴장) */}
        <fieldset className="gm-inline-kinds" aria-label={tr("동작 종류")}>
          {(["enter", "change", "exit"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              disabled={!editable}
              aria-pressed={track.kind === kind}
              onClick={() => {
                onChangeTrack(step, { ...track, kind });
                if (kind !== "change" && editingPose) onTogglePoseEdit();
              }}
            >
              {tr(MOTION_KIND_LABELS[kind])}
            </button>
          ))}
        </fieldset>

        {/* 효과 & 속도 곡선 */}
        <div className="gm-inspector-grid">
          {track.kind !== "change" && (
            <label className="gm-inspector-field">
              <span>{tr("효과")}</span>
              <select
                aria-label={tr("빠른 효과")}
                disabled={!editable}
                value={track.preset}
                onChange={(e) =>
                  onChangeTrack(step, {
                    ...track,
                    preset: e.target.value as MotionPreset,
                  })
                }
              >
                {Object.entries(motionPresets).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="gm-inspector-field">
            <span>{tr("속도 변화")}</span>
            <select
              aria-label={tr("빠른 속도 변화")}
              value={track.easing}
              disabled={!editable || !!track.curve}
              onChange={(e) =>
                onChangeTrack(step, {
                  ...track,
                  easing: e.target.value as MotionEasing,
                })
              }
            >
              {Object.entries(motionEasings).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* 시작 시간 & 길이 */}
        <div className="gm-inspector-grid">
          <label className="gm-inline-num">
            <span>{tr("시작")}</span>
            <div className="gm-num-wrap">
              <input
                type="number"
                min={0}
                max={10}
                step={0.05}
                disabled={!editable}
                aria-label={tr("빠른 시작 시간")}
                value={Number((track.delayMs / 1000).toFixed(2))}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n))
                    onChangeTrack(step, {
                      ...track,
                      delayMs: Math.max(
                        0,
                        Math.min(10000, Math.round(n * 1000)),
                      ),
                    });
                }}
              />
              <small>{tr("초")}</small>
            </div>
          </label>

          <label className="gm-inline-num">
            <span>{tr("길이")}</span>
            <div className="gm-num-wrap">
              <input
                type="number"
                min={0}
                max={10}
                step={0.05}
                disabled={!editable}
                aria-label={tr("빠른 동작 길이")}
                value={Number((track.durationMs / 1000).toFixed(2))}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n))
                    onChangeTrack(step, {
                      ...track,
                      durationMs: Math.max(
                        0,
                        Math.min(10000, Math.round(n * 1000)),
                      ),
                    });
                }}
              />
              <small>{tr("초")}</small>
            </div>
          </label>
        </div>

        {/* 이동·변경 전용: 도착 위치 핸들 + ΔX / ΔY */}
        {track.kind === "change" && (
          <div className="gm-pose-box">
            <Button
              type="button"
              variant={editingPose ? "default" : "outline"}
              size="xs"
              disabled={!editable}
              aria-pressed={editingPose}
              onClick={onTogglePoseEdit}
            >
              <Crosshair size={12} aria-hidden="true" />
              {editingPose ? tr("위치 편집 완료") : tr("도착 위치 잡기")}
            </Button>
            <div className="gm-inspector-grid">
              <label className="gm-inline-num">
                <span>ΔX</span>
                <div className="gm-num-wrap">
                  <input
                    type="number"
                    step={1}
                    disabled={!editable}
                    aria-label={tr("빠른 가로 이동")}
                    value={Math.round(track.to.x)}
                    onChange={(e) => {
                      const x = Number(e.target.value);
                      if (Number.isFinite(x))
                        onChangeTrack(step, {
                          ...track,
                          to: {
                            ...track.to,
                            x: Math.max(-7680, Math.min(7680, x)),
                          },
                        });
                    }}
                  />
                  <small>px</small>
                </div>
              </label>
              <label className="gm-inline-num">
                <span>ΔY</span>
                <div className="gm-num-wrap">
                  <input
                    type="number"
                    step={1}
                    disabled={!editable}
                    aria-label={tr("빠른 세로 이동")}
                    value={Math.round(track.to.y)}
                    onChange={(e) => {
                      const y = Number(e.target.value);
                      if (Number.isFinite(y))
                        onChangeTrack(step, {
                          ...track,
                          to: {
                            ...track.to,
                            y: Math.max(-7680, Math.min(7680, y)),
                          },
                        });
                    }}
                  />
                  <small>px</small>
                </div>
              </label>
            </div>
          </div>
        )}
      </div>

      <footer className="gm-inspector-foot">
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={!editable}
          onClick={onOpenAdvanced}
        >
          <SlidersHorizontal size={12} aria-hidden="true" />
          {tr("곡선·키프레임")}
        </Button>
      </footer>
    </section>
  );
}
