import { Settings2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { GraphicMotionDialog, type MotionRequest } from "./GraphicMotionDialog";
import type { GraphicDocument } from "./graphic-document";
import { nodeIsHidden, nodeIsLocked } from "./graphic-groups";
import {
  emptyMotion,
  type GraphicMotion,
  type MotionStep,
  type MotionTrack,
  newMotionTrack,
  setGraphicMotion,
} from "./graphic-motion";
import { MOTION_KIND_LABELS, MotionStepRow } from "./MotionStepRow";
import { MotionToolbar } from "./MotionToolbar";
import { MotionTrackInspector } from "./MotionTrackInspector";
import type { GraphicMotionController } from "./useGraphicMotion";
import "./graphic-motion.css";

/**
 * 데스크탑 프로 2단 애니메이션 타임라인 코디네이터.
 * - 상단: 통합 재생·스크러버·빠른 추가 툴바 (MotionToolbar)
 * - 좌측: 단계·레이어 시간축 트랙 리스트 (MotionStepRow)
 * - 우측: 선택 트랙 전용 속성 도크 (MotionTrackInspector)
 */
export function GraphicMotionPanel({
  doc,
  selected,
  editable,
  controller,
  motionEdit,
  onMotionEdit,
  onChange,
  onSelect,
  onNotice,
  beforePreview,
}: {
  doc: GraphicDocument;
  selected: string[];
  editable: boolean;
  controller: GraphicMotionController;
  motionEdit?: { stepId: string; trackId: string } | null;
  onMotionEdit?: (target: { stepId: string; trackId: string } | null) => void;
  onChange: (doc: GraphicDocument) => void;
  onSelect: (id: string) => void;
  onNotice: (message: string) => void;
  beforePreview: () => void;
}) {
  useLocale();
  const motion = doc.motion ?? emptyMotion();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [appendMode, setAppendMode] = useState<"new-step" | "current-step">(
    "new-step",
  );
  const [selectedTrack, setSelectedTrack] = useState<{
    stepId: string;
    trackId: string;
  } | null>(null);
  const [request, setRequest] = useState<MotionRequest | null>(null);

  const opener = useRef<HTMLElement | null>(null);
  const tree = useRef<HTMLElement | null>(null);
  const activeHeading = useRef<HTMLDivElement | null>(null);
  const activeId = controller.step?.id;

  // 활성 단계가 바뀔 때 타임라인 스크롤 위치를 자동으로 맞춥니다.
  useEffect(() => {
    if (!activeId || !tree.current || !activeHeading.current) return;
    const heading = activeHeading.current.getBoundingClientRect();
    const bounds = tree.current.getBoundingClientRect();
    if (heading.top < bounds.top || heading.bottom > bounds.bottom)
      tree.current.scrollTop += heading.top - bounds.top;
  }, [activeId]);

  const openDialog = (next: MotionRequest) => {
    beforePreview();
    controller.design();
    const active = document.activeElement as HTMLElement | null;
    if (active && !active.closest("[role=menuitem]")) opener.current = active;
    setRequest(next);
  };

  const closeDialog = () => {
    setRequest(null);
    requestAnimationFrame(() => {
      if (opener.current?.isConnected)
        opener.current.focus({ preventScroll: true });
    });
  };

  const commit = (next: GraphicMotion) => {
    if (!editable) return;
    try {
      onChange(setGraphicMotion(doc, next));
    } catch (error) {
      onNotice(
        error instanceof Error ? error.message : "동작 설정을 확인하세요.",
      );
    }
  };

  const changeTrack = (step: MotionStep, track: MotionTrack) => {
    const node = doc.elements.find((n) => n.id === track.nodeId);
    if (!node || nodeIsLocked(doc, node)) return;
    commit({
      ...motion,
      steps: motion.steps.map((s) =>
        s.id === step.id
          ? {
              ...s,
              tracks: s.tracks.map((t) => (t.id === track.id ? track : t)),
            }
          : s,
      ),
    });
  };

  const deleteTrack = (step: MotionStep, track: MotionTrack) => {
    if (motionEdit?.stepId === step.id && motionEdit.trackId === track.id)
      onMotionEdit?.(null);
    if (selectedTrack?.stepId === step.id && selectedTrack.trackId === track.id)
      setSelectedTrack(null);
    commit({
      ...motion,
      steps: motion.steps.map((s) =>
        s.id === step.id
          ? { ...s, tracks: s.tracks.filter((t) => t.id !== track.id) }
          : s,
      ),
    });
  };

  const moveStep = (index: number, offset: number) => {
    const next = [...motion.steps];
    const other = next[index + offset];
    const current = next[index];
    if (!other || !current) return;
    next[index] = other;
    next[index + offset] = current;
    commit({ ...motion, steps: next });
  };

  const preview = (action: () => void) => {
    beforePreview();
    onMotionEdit?.(null);
    action();
  };

  const quickTargets = doc.elements.filter(
    (node) =>
      selected.includes(node.id) &&
      !nodeIsLocked(doc, node) &&
      !nodeIsHidden(doc, node),
  );

  // 1단계: 현재 선택된 도형에 등장·이동·퇴장 동작을 한 번에 추가합니다.
  const quickAdd = (kind: MotionTrack["kind"]) => {
    if (!editable || !quickTargets.length) return;
    beforePreview();
    controller.design();

    const makeTrack = (nodeId: string): MotionTrack => ({
      ...newMotionTrack(nodeId),
      kind,
      preset: "fade",
      easing:
        kind === "change"
          ? "easeInOut"
          : kind === "exit"
            ? "easeIn"
            : "easeOut",
      durationMs: kind === "exit" ? 400 : 500,
    });

    const activeTargetStep =
      appendMode === "current-step"
        ? (motion.steps.find((s) => s.id === controller.step?.id) ??
          motion.steps[0])
        : undefined;

    if (activeTargetStep) {
      const existing = new Set(activeTargetStep.tracks.map((t) => t.nodeId));
      const addedTracks = quickTargets
        .filter((node) => !existing.has(node.id))
        .map((node) => makeTrack(node.id));
      if (!addedTracks.length) {
        onNotice(
          tr("선택한 요소는 이미 현재 단계에 동작이 등록되어 있습니다."),
        );
        return;
      }
      commit({
        ...motion,
        steps: motion.steps.map((s) =>
          s.id === activeTargetStep.id
            ? { ...s, tracks: [...s.tracks, ...addedTracks] }
            : s,
        ),
      });
      setOpen((prev) => ({ ...prev, [activeTargetStep.id]: true }));
      const firstAdded = addedTracks[0];
      if (firstAdded) {
        setSelectedTrack({
          stepId: activeTargetStep.id,
          trackId: firstAdded.id,
        });
        if (kind === "change")
          onMotionEdit?.({
            stepId: activeTargetStep.id,
            trackId: firstAdded.id,
          });
      }
      return;
    }

    if (motion.steps.length >= 20) {
      onNotice(tr("단계는 최대 20개까지 만들 수 있습니다."));
      return;
    }
    const stepId = crypto.randomUUID();
    const tracks = quickTargets.map((node) => makeTrack(node.id));
    const firstTarget = quickTargets[0];
    const stepName =
      firstTarget && quickTargets.length === 1
        ? `${firstTarget.name} ${MOTION_KIND_LABELS[kind]}`
        : `${motion.steps.length + 1}단계 · ${MOTION_KIND_LABELS[kind]}`;

    commit({
      ...motion,
      steps: [...motion.steps, { id: stepId, name: stepName, tracks }],
    });
    controller.selectForEdit(stepId);
    setOpen(
      Object.fromEntries([
        ...motion.steps.map((s) => [s.id, false]),
        [stepId, true],
      ]),
    );
    if (tracks[0]) {
      setSelectedTrack({ stepId, trackId: tracks[0].id });
      if (kind === "change") onMotionEdit?.({ stepId, trackId: tracks[0].id });
    }
  };

  // 2단계: 우측 속성 도크에 표시할 선택 트랙과 대상 노드를 해석합니다.
  const focusedStep = selectedTrack
    ? (motion.steps.find((s) => s.id === selectedTrack.stepId) ?? null)
    : null;
  const focusedTrack =
    focusedStep && selectedTrack
      ? (focusedStep.tracks.find((t) => t.id === selectedTrack.trackId) ?? null)
      : null;
  const focusedNode = focusedTrack
    ? (doc.elements.find((n) => n.id === focusedTrack.nodeId) ?? null)
    : null;
  const focusedLocked = focusedNode ? nodeIsLocked(doc, focusedNode) : true;
  const editingPose = Boolean(
    focusedStep &&
      focusedTrack &&
      motionEdit?.stepId === focusedStep.id &&
      motionEdit.trackId === focusedTrack.id,
  );

  return (
    <section
      aria-label={tr("단계 동작 편집")}
      className="gm-panel"
      onKeyDown={(event) => {
        if (!event.ctrlKey && !event.metaKey) event.stopPropagation();
      }}
    >
      <MotionToolbar
        motion={motion}
        editable={editable}
        controller={controller}
        onAddStep={() => openDialog({ kind: "step" })}
        onPreview={preview}
      />

      <div className="gm-workspace-split">
        <section
          ref={tree}
          className="gm-tree"
          aria-label={tr("애니메이션 단계 목록")}
        >
          {!motion.steps.length && (
            <div className="gm-empty">
              <strong>{tr("등록된 단계 없음")}</strong>
              <p>
                {tr(
                  "캔버스에서 도형을 선택해 우측 패널에서 모션을 추가하거나 ‘단계 추가’로 시작하세요.",
                )}
              </p>
            </div>
          )}

          {motion.steps.map((step, index) => {
            const isStepActive = controller.step?.id === step.id;
            const expanded = open[step.id] ?? isStepActive;
            return (
              <MotionStepRow
                key={step.id}
                doc={doc}
                step={step}
                index={index}
                stepCount={motion.steps.length}
                expanded={expanded}
                active={isStepActive}
                playingStep={
                  controller.active &&
                  controller.mode === "step" &&
                  isStepActive
                }
                playheadMs={isStepActive ? controller.time : 0}
                editable={editable}
                selectedElements={selected}
                selectedTrackId={
                  selectedTrack?.stepId === step.id
                    ? selectedTrack.trackId
                    : null
                }
                headingRef={(el) => {
                  if (step.id === activeId) activeHeading.current = el;
                }}
                onToggleExpand={() =>
                  setOpen((prev) => ({ ...prev, [step.id]: !expanded }))
                }
                onSelectStep={() => {
                  setOpen((prev) => ({ ...prev, [step.id]: true }));
                  preview(() => controller.selectStep(step.id));
                }}
                onAddTrack={() => openDialog({ kind: "track", step })}
                onRenameStep={() => openDialog({ kind: "step", step })}
                onMoveStep={(offset) => moveStep(index, offset)}
                onDeleteStep={() =>
                  commit({
                    ...motion,
                    steps: motion.steps.filter((s) => s.id !== step.id),
                  })
                }
                onSelectTrack={(track) => {
                  controller.selectForEdit(step.id);
                  onSelect(track.nodeId);
                  setSelectedTrack({ stepId: step.id, trackId: track.id });
                }}
                onChangeTrack={(track) => changeTrack(step, track)}
                onEditTrackDialog={(track, advanced) =>
                  openDialog({ kind: "track", step, track, advanced })
                }
                onDeleteTrack={(track) => deleteTrack(step, track)}
                onCaptureOpener={(el) => {
                  opener.current = el;
                }}
              />
            );
          })}

          {motion.steps.length > 0 && (
            <div className="gm-out-row">
              <span>
                {tr("공통 퇴장 ")}
                <small>{tr("어느 단계에서든")}</small>
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={tr("공통 퇴장 설정")}
                disabled={!editable}
                onClick={() => openDialog({ kind: "out" })}
              >
                <Settings2 size={14} />
              </Button>
            </div>
          )}
        </section>

        <MotionTrackInspector
          quickTargets={quickTargets}
          hasSteps={motion.steps.length > 0}
          appendMode={appendMode}
          onAppendModeChange={setAppendMode}
          onQuickAdd={quickAdd}
          step={focusedLocked ? null : focusedStep}
          track={focusedLocked ? null : focusedTrack}
          node={focusedLocked ? null : focusedNode}
          editable={editable}
          trackEditable={editable && !focusedLocked}
          editingPose={editingPose}
          onChangeTrack={changeTrack}
          onTogglePoseEdit={() => {
            if (!focusedStep || !focusedTrack) return;
            onMotionEdit?.(
              editingPose
                ? null
                : { stepId: focusedStep.id, trackId: focusedTrack.id },
            );
          }}
          onOpenAdvanced={() => {
            if (!focusedStep || !focusedTrack) return;
            openDialog({
              kind: "track",
              step: focusedStep,
              track: focusedTrack,
              advanced: true,
            });
          }}
          onDeleteTrack={() => {
            if (!focusedStep || !focusedTrack) return;
            deleteTrack(focusedStep, focusedTrack);
          }}
        />
      </div>

      {request && (
        <GraphicMotionDialog
          doc={doc}
          request={request}
          selected={selected}
          onClose={closeDialog}
          returnFocus={() =>
            opener.current?.isConnected &&
            opener.current.focus({ preventScroll: true })
          }
          onApply={(next) => {
            commit(next);
            if (next.steps.length > motion.steps.length) {
              const added = next.steps.at(-1);
              if (added) {
                controller.selectForEdit(added.id);
                setOpen(
                  Object.fromEntries(
                    next.steps.map((step) => [step.id, step.id === added.id]),
                  ),
                );
              }
            }
          }}
        />
      )}
    </section>
  );
}
