import {
  Move,
  Pause,
  Play,
  Plus,
  RotateCcw,
  SkipForward,
  Sparkles,
  Square,
  Undo2,
} from "lucide-react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import type { GraphicElement } from "./graphic-document";
import {
  type GraphicMotion,
  type MotionTrack,
  motionDuration,
} from "./graphic-motion";
import type { GraphicMotionController } from "./useGraphicMotion";

export function MotionToolbar({
  motion,
  editable,
  controller,
  quickTargets,
  appendMode,
  onAppendModeChange,
  onQuickAdd,
  onAddStep,
  onPreview,
}: {
  motion: GraphicMotion;
  editable: boolean;
  controller: GraphicMotionController;
  quickTargets: GraphicElement[];
  appendMode: "new-step" | "current-step";
  onAppendModeChange: (mode: "new-step" | "current-step") => void;
  onQuickAdd: (kind: MotionTrack["kind"]) => void;
  onAddStep: () => void;
  onPreview: (action: () => void) => void;
}) {
  useLocale();
  const hasSteps = motion.steps.length > 0;
  const outOrCut = controller.mode === "out" || controller.mode === "cut";

  return (
    <div className="gm-toolbar">
      {/* 1. 재생·송출 제어 (좌측) */}
      <div className="gm-transport-group">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={tr("첫 단계부터 재생")}
          title={tr("처음부터")}
          disabled={!hasSteps}
          onClick={() =>
            onPreview(() => controller.playStep(motion.steps[0]?.id))
          }
        >
          <RotateCcw size={14} />
        </Button>
        <Button
          variant={controller.playing ? "default" : "secondary"}
          size="sm"
          aria-label={
            controller.playing
              ? tr("애니메이션 일시정지")
              : tr("선택 단계 재생")
          }
          disabled={!hasSteps}
          onClick={() => onPreview(controller.toggle)}
        >
          {controller.playing ? <Pause size={13} /> : <Play size={13} />}
          <span>{controller.playing ? tr("일시정지") : tr("재생")}</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={
            !hasSteps ||
            controller.playing ||
            (controller.mode === "step" &&
              controller.time < controller.duration)
          }
          onClick={() => onPreview(controller.next)}
        >
          <SkipForward size={13} />
          {tr("다음")}
        </Button>
        <span className="gm-divider" aria-hidden="true" />
        <Button
          variant="ghost"
          size="sm"
          disabled={!hasSteps}
          onClick={() => onPreview(controller.out)}
        >
          {tr("퇴장")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="gm-cut-btn"
          disabled={!hasSteps}
          onClick={() => onPreview(controller.cut)}
        >
          <Square size={11} />
          CUT
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={tr("원본 디자인 보기")}
          title={tr("원본 디자인 보기")}
          disabled={!controller.active}
          onClick={controller.design}
        >
          <Undo2 size={14} />
        </Button>
      </div>

      {/* 2. 통합 스크러버 · 타임코드 (중앙) */}
      {hasSteps && (
        <div className="gm-scrubber">
          <span className="gm-scrubber-step">
            {outOrCut ? tr("퇴장") : controller.step?.name}
          </span>
          <input
            type="range"
            aria-label={tr("단계 재생 위치")}
            min={0}
            max={Math.max(1, motionDuration(controller.step))}
            step={10}
            value={outOrCut ? 0 : controller.time}
            disabled={!controller.step || outOrCut}
            onChange={(e) =>
              onPreview(() => controller.seek(Number(e.target.value)))
            }
          />
          <output aria-label={tr("단계 시간")}>
            {tr("{{value0}} /{{value1}}{{value2}}초", {
              value0: (controller.time / 1000).toFixed(2),
              value1: " ",
              value2: (controller.duration / 1000).toFixed(2),
            })}
          </output>
        </div>
      )}

      {/* 3. 선택 도형 빠른 애니메이션 + 단계 추가 (우측) */}
      <div className="gm-toolbar-right">
        <section
          className="gm-quick-add"
          aria-label={tr("빠른 애니메이션 추가")}
        >
          <span className="gm-quick-target">
            {quickTargets.length
              ? quickTargets.length === 1 && quickTargets[0]
                ? quickTargets[0].name
                : tr("{{value0}}개 선택", { value0: quickTargets.length })
              : tr("도형 선택 후 클릭")}
          </span>
          <fieldset className="gm-quick-mode" aria-label={tr("단계 추가 방식")}>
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
          <div className="gm-quick-effects">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!editable || !quickTargets.length}
              onClick={() => onQuickAdd("enter")}
            >
              <Sparkles size={12} aria-hidden="true" />
              {tr("등장")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!editable || !quickTargets.length}
              onClick={() => onQuickAdd("change")}
            >
              <Move size={12} aria-hidden="true" />
              {tr("이동·변경")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-label={tr("빠른 퇴장 추가")}
              disabled={!editable || !quickTargets.length}
              onClick={() => onQuickAdd("exit")}
            >
              <Square size={11} aria-hidden="true" />
              {tr("퇴장")}
            </Button>
          </div>
        </section>

        <Button
          className="gm-add-step"
          variant="outline"
          size="sm"
          disabled={!editable || motion.steps.length >= 20}
          onClick={onAddStep}
        >
          <Plus size={14} />
          {tr("단계 추가")}
        </Button>
      </div>
    </div>
  );
}
