import {
  Crosshair,
  Move,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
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
  quickTargets,
  hasSteps,
  appendMode,
  onAppendModeChange,
  onQuickAdd,
  step,
  track,
  node,
  editable,
  trackEditable,
  editingPose,
  onChangeTrack,
  onTogglePoseEdit,
  onOpenAdvanced,
  onDeleteTrack,
}: {
  quickTargets: GraphicElement[];
  hasSteps: boolean;
  appendMode: "new-step" | "current-step";
  onAppendModeChange: (mode: "new-step" | "current-step") => void;
  onQuickAdd: (kind: MotionTrack["kind"]) => void;
  step: MotionStep | null;
  track: MotionTrack | null;
  node: GraphicElement | null;
  editable: boolean;
  trackEditable: boolean;
  editingPose: boolean;
  onChangeTrack: (step: MotionStep, track: MotionTrack) => void;
  onTogglePoseEdit: () => void;
  onOpenAdvanced: () => void;
  onDeleteTrack: () => void;
}) {
  useLocale();
  const hasQuick = quickTargets.length > 0;
  const hasTrack = Boolean(step && track && node);

  if (!hasQuick && !hasTrack) {
    return (
      <aside className="gm-inspector-dock gm-inspector-empty">
        <p>
          {tr(
            "캔버스에서 도형을 선택하면 모션을 추가하거나 트랙을 편집할 수 있습니다.",
          )}
        </p>
      </aside>
    );
  }

  return (
    <aside className="gm-inspector-dock">
      {/* Tier 4 Contextual Emergence: 도형이 선택되었을 때만 빠른 모션 추가 셸프가 나타남 */}
      {hasQuick && (
        <section
          className="gm-dock-quick"
          aria-label={tr("빠른 애니메이션 추가")}
        >
          <div className="gm-dock-quick-head">
            <span className="gm-quick-target">
              {quickTargets.length === 1 && quickTargets[0]
                ? quickTargets[0].name
                : tr("{{value0}}개 선택", { value0: quickTargets.length })}
            </span>
            <fieldset
              className="ui-segmented gm-quick-mode"
              aria-label={tr("단계 추가 방식")}
            >
              <button
                type="button"
                aria-pressed={appendMode === "new-step"}
                disabled={!editable}
                onClick={() => onAppendModeChange("new-step")}
              >
                {tr("새 단계로")}
              </button>
              <button
                type="button"
                aria-pressed={appendMode === "current-step"}
                disabled={!editable || !hasSteps}
                onClick={() => onAppendModeChange("current-step")}
              >
                {tr("현재 단계에 함께")}
              </button>
            </fieldset>
          </div>
          <div className="gm-dock-quick-actions">
            <Button
              type="button"
              variant="quiet"
              size="xs"
              disabled={!editable}
              onClick={() => onQuickAdd("enter")}
            >
              <Sparkles size={12} aria-hidden="true" />
              {tr("등장")}
            </Button>
            <Button
              type="button"
              variant="quiet"
              size="xs"
              disabled={!editable}
              onClick={() => onQuickAdd("change")}
            >
              <Move size={12} aria-hidden="true" />
              {tr("이동·변경")}
            </Button>
            <Button
              type="button"
              variant="quiet"
              size="xs"
              aria-label={tr("빠른 퇴장 추가")}
              disabled={!editable}
              onClick={() => onQuickAdd("exit")}
            >
              <Square size={11} aria-hidden="true" />
              {tr("퇴장")}
            </Button>
          </div>
        </section>
      )}

      {step && track && node ? (
        <section
          className="gm-track-inspector"
          aria-label={tr("선택 동작 빠른 편집")}
        >
          <header className="gm-inspector-head">
            <div className="gm-inspector-title">
              <strong>{node.name}</strong>
              <span>{step.name}</span>
            </div>
            <Button
              type="button"
              variant="quiet"
              size="icon-xs"
              disabled={!trackEditable}
              aria-label={tr("선택 동작 삭제")}
              onClick={onDeleteTrack}
            >
              <Trash2 size={13} />
            </Button>
          </header>

          <div className="gm-inspector-body">
            {/* 동작 종류 (등장 / 변경 / 퇴장) */}
            <fieldset
              className="ui-segmented gm-inline-kinds"
              aria-label={tr("동작 종류")}
            >
              {(["enter", "change", "exit"] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  disabled={!trackEditable}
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
                    disabled={!trackEditable}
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
                  disabled={!trackEditable || !!track.curve}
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
                    disabled={!trackEditable}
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
                    disabled={!trackEditable}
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
                  variant={editingPose ? "default" : "quiet"}
                  size="xs"
                  disabled={!trackEditable}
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
                        disabled={!trackEditable}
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
                        disabled={!trackEditable}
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
              variant="quiet"
              size="xs"
              disabled={!trackEditable}
              onClick={onOpenAdvanced}
            >
              <SlidersHorizontal size={12} aria-hidden="true" />
              {tr("곡선·키프레임")}
            </Button>
          </footer>
        </section>
      ) : (
        <p className="gm-inspector-hint">
          {tr("좌측 타임라인 트랙을 클릭하면 세부 속성을 편집할 수 있습니다.")}
        </p>
      )}
    </aside>
  );
}
