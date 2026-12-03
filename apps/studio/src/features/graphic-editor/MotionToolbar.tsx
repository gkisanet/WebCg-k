import {
  Pause,
  Play,
  Plus,
  RotateCcw,
  SkipForward,
  Square,
  Undo2,
} from "lucide-react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { type GraphicMotion, motionDuration } from "./graphic-motion";
import type { GraphicMotionController } from "./useGraphicMotion";

export function MotionToolbar({
  motion,
  editable,
  controller,
  onAddStep,
  onPreview,
}: {
  motion: GraphicMotion;
  editable: boolean;
  controller: GraphicMotionController;
  onAddStep: () => void;
  onPreview: (action: () => void) => void;
}) {
  useLocale();
  const hasSteps = motion.steps.length > 0;
  const outOrCut = controller.mode === "out" || controller.mode === "cut";

  return (
    <div className="gm-toolbar">
      {/* 1. 순수 재생 · 송출 미리보기 제어 (좌측) */}
      <div className="gm-transport-group">
        <Button
          variant="quiet"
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
          variant="quiet"
          size="sm"
          aria-pressed={controller.playing}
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
          variant="quiet"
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
          variant="quiet"
          size="sm"
          disabled={!hasSteps}
          onClick={() => onPreview(controller.out)}
        >
          {tr("퇴장")}
        </Button>
        <Button
          variant="quiet"
          size="sm"
          className="gm-cut-btn"
          disabled={!hasSteps}
          onClick={() => onPreview(controller.cut)}
        >
          <Square size={11} />
          CUT
        </Button>
        <Button
          variant="quiet"
          size="icon-sm"
          aria-label={tr("원본 디자인 보기")}
          title={tr("원본 디자인 보기")}
          disabled={!controller.active}
          onClick={controller.design}
        >
          <Undo2 size={14} />
        </Button>
      </div>

      {/* 2. 보더 없는 통합 스크러버 · 타임코드 (중앙) */}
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

      {/* 3. 단계 추가 단일 트리거 (우측) */}
      <div className="gm-toolbar-right">
        <Button
          className="gm-add-step"
          variant="quiet"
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
