import { ChevronDown, ChevronRight, MoreHorizontal, Plus } from "lucide-react";
import { Button } from "../../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { tr, useLocale } from "../../i18n";
import { GraphicMotionBar } from "./GraphicMotionBar";
import type { GraphicDocument } from "./graphic-document";
import { nodeIsHidden, nodeIsLocked } from "./graphic-groups";
import {
  type MotionStep,
  type MotionTrack,
  motionDuration,
} from "./graphic-motion";

export const MOTION_KIND_LABELS: Record<MotionTrack["kind"], string> = {
  enter: "등장",
  change: "변경",
  exit: "퇴장",
};

export function MotionStepRow({
  doc,
  step,
  index,
  stepCount,
  expanded,
  active,
  playingStep,
  playheadMs,
  editable,
  selectedElements,
  selectedTrackId,
  headingRef,
  onToggleExpand,
  onSelectStep,
  onAddTrack,
  onRenameStep,
  onMoveStep,
  onDeleteStep,
  onSelectTrack,
  onChangeTrack,
  onEditTrackDialog,
  onDeleteTrack,
  onCaptureOpener,
}: {
  doc: GraphicDocument;
  step: MotionStep;
  index: number;
  stepCount: number;
  expanded: boolean;
  active: boolean;
  playingStep: boolean;
  playheadMs: number;
  editable: boolean;
  selectedElements: string[];
  selectedTrackId: string | null;
  headingRef?: (el: HTMLDivElement | null) => void;
  onToggleExpand: () => void;
  onSelectStep: () => void;
  onAddTrack: () => void;
  onRenameStep: () => void;
  onMoveStep: (offset: number) => void;
  onDeleteStep: () => void;
  onSelectTrack: (track: MotionTrack) => void;
  onChangeTrack: (track: MotionTrack) => void;
  onEditTrackDialog: (track: MotionTrack, advanced?: boolean) => void;
  onDeleteTrack: (track: MotionTrack) => void;
  onCaptureOpener: (el: HTMLElement) => void;
}) {
  useLocale();
  const duration = motionDuration(step);
  const span = Math.max(1000, Math.ceil(duration / 500) * 500 + 500);
  const playheadPct = Math.max(0, Math.min(100, (playheadMs / span) * 100));
  const hasLockedTrack = step.tracks.some((t) => {
    const node = doc.elements.find((n) => n.id === t.nodeId);
    return !node || nodeIsLocked(doc, node);
  });

  return (
    <section
      className="gm-step"
      aria-label={tr("단계 {{value0}}: {{value1}}", {
        value0: index + 1,
        value1: step.name,
      })}
    >
      <div
        className="gm-step-heading"
        ref={headingRef}
        data-selected={active ? "true" : "false"}
      >
        <button
          type="button"
          className="gm-expand-btn"
          aria-label={`${step.name} ${expanded ? "접기" : "펼치기"}`}
          aria-expanded={expanded}
          onClick={onToggleExpand}
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>

        <button
          type="button"
          className="gm-step-name"
          aria-label={tr("{{value0}} 완료 화면", { value0: step.name })}
          aria-pressed={playingStep}
          onClick={onSelectStep}
        >
          <span className="gm-step-badge">{index + 1}</span>
          <span className="gm-step-title">{step.name}</span>
          <span className="gm-step-meta">
            {(duration / 1000).toFixed(2)}s · {step.tracks.length}
          </span>
        </button>

        <Button
          variant="quiet"
          size="icon-sm"
          className="gm-step-hover-action"
          aria-label={tr("{{value0}} 동작 추가", { value0: step.name })}
          title={tr("동작 추가")}
          disabled={!editable}
          onClick={onAddTrack}
        >
          <Plus size={14} />
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="quiet"
              size="icon-sm"
              className="gm-step-hover-action"
              aria-label={tr("{{value0}} 단계 메뉴", { value0: step.name })}
              onFocus={(e) => onCaptureOpener(e.currentTarget)}
              onPointerDown={(e) => onCaptureOpener(e.currentTarget)}
            >
              <MoreHorizontal size={15} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={!editable} onSelect={onRenameStep}>
              {tr("이름 변경")}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!editable || index === 0}
              onSelect={() => onMoveStep(-1)}
            >
              {tr("위로 이동")}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!editable || index === stepCount - 1}
              onSelect={() => onMoveStep(1)}
            >
              {tr("아래로 이동")}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!editable || hasLockedTrack}
              onSelect={onDeleteStep}
            >
              {tr("단계 삭제")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {expanded && (
        <div className="gm-step-tracks">
          {step.tracks.length > 0 && (
            <div className="gm-track-row gm-ruler">
              <span>{tr("요소 · 동작")}</span>
              <div className="gm-ruler-ticks">
                {[0, 1, 2, 3, 4].map((tick) => (
                  <span key={tick}>
                    {tr("{{value0}}초", {
                      value0: ((span * tick) / 4000).toFixed(2),
                    })}
                  </span>
                ))}
              </div>
              <span />
            </div>
          )}

          {step.tracks.map((track) => {
            const node = doc.elements.find((n) => n.id === track.nodeId);
            if (!node) return null;
            const locked = nodeIsLocked(doc, node);
            const hidden = nodeIsHidden(doc, node);
            const isSelected = selectedElements.includes(node.id);
            const isFocused = selectedTrackId === track.id;

            return (
              <div
                key={track.id}
                className="gm-track-row"
                data-selected={isSelected ? "true" : "false"}
                data-track-focused={isFocused ? "true" : "false"}
              >
                <button
                  type="button"
                  className="gm-track-name"
                  aria-label={tr("{{value0}} 동작 대상: {{value1}}", {
                    value0: step.name,
                    value1: node.name,
                  })}
                  aria-pressed={isSelected}
                  onClick={() => onSelectTrack(track)}
                >
                  <span className="gm-kind-dot" data-kind={track.kind} />
                  <span className="gm-track-label">{node.name}</span>
                  <small>
                    {tr(MOTION_KIND_LABELS[track.kind])}
                    {hidden ? tr(" · 숨김") : locked ? tr(" · 잠금") : ""}
                  </small>
                </button>

                <div className="gm-rail-wrap">
                  <GraphicMotionBar
                    track={track}
                    span={span}
                    label={`${step.name} ${node.name}`}
                    disabled={!editable || locked}
                    onSelect={() => onSelectTrack(track)}
                    onChange={onChangeTrack}
                  />
                  {active && (
                    <span
                      className="gm-playhead"
                      style={{ left: `${playheadPct}%` }}
                      aria-hidden="true"
                    />
                  )}
                </div>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={tr("{{value0}} {{value1}} 동작 메뉴", {
                        value0: step.name,
                        value1: node.name,
                      })}
                      onFocus={(e) => onCaptureOpener(e.currentTarget)}
                      onPointerDown={(e) => onCaptureOpener(e.currentTarget)}
                    >
                      <MoreHorizontal size={14} />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      disabled={!editable || locked}
                      onSelect={() => onEditTrackDialog(track, false)}
                    >
                      {tr("동작 설정")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!editable || locked}
                      onSelect={() => onEditTrackDialog(track, true)}
                    >
                      {tr("키프레임·곡선 편집")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!editable || locked}
                      onSelect={() => onDeleteTrack(track)}
                    >
                      {tr("동작 삭제")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            );
          })}

          {!step.tracks.length && (
            <p className="gm-step-empty">
              {tr("이전 화면을 유지합니다. + 버튼으로 동작을 넣으세요.")}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
