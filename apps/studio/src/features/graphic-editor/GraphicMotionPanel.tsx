import { tr, useLocale } from "../../i18n";
import "./graphic-motion.css";
import {
  ChevronDown,
  ChevronRight,
  Crosshair,
  MoreHorizontal,
  Move,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Settings2,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Undo2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { GraphicMotionBar } from "./GraphicMotionBar";
import { GraphicMotionDialog, type MotionRequest } from "./GraphicMotionDialog";
import type { GraphicDocument } from "./graphic-document";
import { nodeIsHidden, nodeIsLocked } from "./graphic-groups";
import {
  emptyMotion,
  type GraphicMotion,
  type MotionEasing,
  type MotionPreset,
  type MotionStep,
  type MotionTrack,
  motionDuration,
  motionEasings,
  motionPresets,
  newMotionTrack,
  setGraphicMotion,
} from "./graphic-motion";
import type { GraphicMotionController } from "./useGraphicMotion";

const kindName = { enter: "등장", change: "변경", exit: "퇴장" };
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
  useEffect(() => {
    if (!activeId || !tree.current || !activeHeading.current) return;
    const heading = activeHeading.current.getBoundingClientRect();
    const bounds = tree.current.getBoundingClientRect();
    if (heading.top < bounds.top || heading.bottom > bounds.bottom)
      tree.current.scrollTop += heading.top - bounds.top;
  }, [activeId]);
  const dialog = (next: MotionRequest) => {
    beforePreview();
    controller.design();
    const active = document.activeElement as HTMLElement;
    if (!active.closest("[role=menuitem]")) opener.current = active;
    setRequest(next);
  };
  const close = () => {
    setRequest(null);
    requestAnimationFrame(
      () =>
        opener.current?.isConnected &&
        opener.current.focus({ preventScroll: true }),
    );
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
  const move = (index: number, offset: number) => {
    const next = [...motion.steps];
    const other = next[index + offset],
      current = next[index];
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
        ? `${firstTarget.name} ${kindName[kind]}`
        : `${motion.steps.length + 1}단계 · ${kindName[kind]}`;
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
  return (
    <section
      aria-label={tr("단계 동작 편집")}
      className="gm-panel"
      onKeyDown={(event) => {
        if (!event.ctrlKey && !event.metaKey) event.stopPropagation();
      }}
    >
      <div className="gm-controls">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={tr("첫 단계부터 재생")}
          title={tr("처음부터")}
          disabled={!motion.steps.length}
          onClick={() =>
            preview(() => controller.playStep(motion.steps[0]?.id))
          }
        >
          <RotateCcw size={15} />
        </Button>
        <Button
          variant="secondary"
          size="sm"
          aria-label={
            controller.playing
              ? tr("애니메이션 일시정지")
              : tr("선택 단계 재생")
          }
          disabled={!motion.steps.length}
          onClick={() => preview(controller.toggle)}
        >
          {controller.playing ? <Pause size={14} /> : <Play size={14} />}
          <span>{controller.playing ? tr("일시정지") : tr("재생")}</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={
            !motion.steps.length ||
            controller.playing ||
            (controller.mode === "step" &&
              controller.time < controller.duration)
          }
          onClick={() => preview(controller.next)}
        >
          <SkipForward size={14} />
          {tr("다음")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!motion.steps.length}
          onClick={() => preview(controller.out)}
        >
          {tr("퇴장")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!motion.steps.length}
          onClick={() => preview(controller.cut)}
        >
          <Square size={12} />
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
        <Button
          className="gm-add-step"
          variant="outline"
          size="sm"
          disabled={!editable || motion.steps.length >= 20}
          onClick={() => dialog({ kind: "step" })}
        >
          <Plus size={14} />
          {tr("단계 추가")}
        </Button>
      </div>
      <section className="gm-quick-add" aria-label={tr("빠른 애니메이션 추가")}>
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
            onClick={() => setAppendMode("new-step")}
          >
            {tr("새 단계로")}
          </button>
          <button
            type="button"
            aria-pressed={appendMode === "current-step"}
            disabled={!editable || !motion.steps.length}
            onClick={() => setAppendMode("current-step")}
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
            onClick={() => quickAdd("enter")}
          >
            <Sparkles size={12} aria-hidden="true" />
            {tr("등장")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={!editable || !quickTargets.length}
            onClick={() => quickAdd("change")}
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
            onClick={() => quickAdd("exit")}
          >
            <Square size={11} aria-hidden="true" />
            {tr("퇴장")}
          </Button>
        </div>
      </section>
      {motion.steps.length > 0 && (
        <div className="gm-scrubber">
          <span>
            {controller.mode === "out" || controller.mode === "cut"
              ? tr("퇴장")
              : controller.step?.name}
          </span>
          <input
            type="range"
            aria-label={tr("단계 재생 위치")}
            min={0}
            max={Math.max(1, motionDuration(controller.step))}
            step={10}
            value={
              controller.mode === "out" || controller.mode === "cut"
                ? 0
                : controller.time
            }
            disabled={
              !controller.step ||
              controller.mode === "out" ||
              controller.mode === "cut"
            }
            onChange={(e) =>
              preview(() => controller.seek(Number(e.target.value)))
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
      <section
        ref={tree}
        className="gm-tree"
        aria-label={tr("애니메이션 단계 목록")}
      >
        {!motion.steps.length && (
          <div className="gm-empty">
            <strong>{tr("등록된 단계 없음")}</strong>
          </div>
        )}
        {motion.steps.map((step, index) => {
          const expanded = open[step.id] ?? controller.step?.id === step.id;
          const span = Math.max(
            1000,
            Math.ceil(motionDuration(step) / 500) * 500 + 500,
          );
          return (
            <section
              key={step.id}
              className="gm-step"
              aria-label={tr("단계 {{value0}}: {{value1}}", {
                value0: index + 1,
                value1: step.name,
              })}
            >
              <div
                className="gm-step-heading"
                ref={(el) => {
                  if (step.id === activeId) activeHeading.current = el;
                }}
                data-selected={controller.step?.id === step.id}
              >
                <button
                  type="button"
                  aria-label={`${step.name} ${expanded ? "접기" : "펼치기"}`}
                  aria-expanded={expanded}
                  onClick={() => setOpen({ ...open, [step.id]: !expanded })}
                >
                  {expanded ? (
                    <ChevronDown size={14} />
                  ) : (
                    <ChevronRight size={14} />
                  )}
                </button>
                <button
                  type="button"
                  className="gm-step-name"
                  aria-label={tr("{{value0}} 완료 화면", { value0: step.name })}
                  aria-pressed={
                    controller.active &&
                    controller.mode === "step" &&
                    controller.step?.id === step.id
                  }
                  onClick={() => {
                    setOpen({ ...open, [step.id]: true });
                    preview(() => controller.selectStep(step.id));
                  }}
                >
                  <b>{index + 1}</b>
                  <span>{step.name}</span>
                  <small>{tr("완료 후 대기")}</small>
                </button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("{{value0}} 동작 추가", { value0: step.name })}
                  title={tr("동작 추가")}
                  disabled={!editable}
                  onClick={() => dialog({ kind: "track", step })}
                >
                  <Plus size={14} />
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={tr("{{value0}} 단계 메뉴", {
                        value0: step.name,
                      })}
                      onFocus={(e) => {
                        opener.current = e.currentTarget;
                      }}
                      onPointerDown={(e) => {
                        opener.current = e.currentTarget;
                      }}
                    >
                      <MoreHorizontal size={15} />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      disabled={!editable}
                      onSelect={() => dialog({ kind: "step", step })}
                    >
                      {tr("이름 변경")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!editable || index === 0}
                      onSelect={() => move(index, -1)}
                    >
                      {tr("위로 이동")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!editable || index === motion.steps.length - 1}
                      onSelect={() => move(index, 1)}
                    >
                      {tr("아래로 이동")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={
                        !editable ||
                        step.tracks.some((t) =>
                          (() => {
                            const node = doc.elements.find(
                              (n) => n.id === t.nodeId,
                            );
                            return !node || nodeIsLocked(doc, node);
                          })(),
                        )
                      }
                      onSelect={() =>
                        commit({
                          ...motion,
                          steps: motion.steps.filter((s) => s.id !== step.id),
                        })
                      }
                    >
                      {tr("단계 삭제")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              {expanded && (
                <>
                  {step.tracks.length > 0 && (
                    <div className="gm-track-row gm-ruler">
                      <span>{tr("요소 · 동작")}</span>
                      <div>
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
                    const node = doc.elements.find(
                      (n) => n.id === track.nodeId,
                    );
                    if (!node) return null;
                    const select = () => {
                      controller.selectForEdit(step.id);
                      onSelect(node.id);
                      setSelectedTrack({ stepId: step.id, trackId: track.id });
                    };
                    const trackFocused =
                      selectedTrack?.stepId === step.id &&
                      selectedTrack.trackId === track.id;
                    const editingPose =
                      motionEdit?.stepId === step.id &&
                      motionEdit.trackId === track.id;
                    return (
                      <div key={track.id} className="gm-track-group">
                        <div
                          className="gm-track-row"
                          data-selected={selected.includes(node.id)}
                          data-track-focused={trackFocused}
                        >
                          <button
                            type="button"
                            className="gm-track-name"
                            aria-label={tr("{{value0}} 동작 대상: {{value1}}", {
                              value0: step.name,
                              value1: node.name,
                            })}
                            aria-pressed={selected.includes(node.id)}
                            onClick={select}
                          >
                            <span>{node.name}</span>
                            <small>
                              {kindName[track.kind]}
                              {nodeIsHidden(doc, node)
                                ? tr(" · 숨김")
                                : nodeIsLocked(doc, node)
                                  ? tr(" · 잠금")
                                  : ""}
                            </small>
                          </button>
                          <GraphicMotionBar
                            track={track}
                            span={span}
                            label={`${step.name} ${node.name}`}
                            disabled={!editable || nodeIsLocked(doc, node)}
                            onSelect={select}
                            onChange={(value) => changeTrack(step, value)}
                          />
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={tr(
                                  "{{value0}} {{value1}} 동작 메뉴",
                                  { value0: step.name, value1: node.name },
                                )}
                                onFocus={(e) => {
                                  opener.current = e.currentTarget;
                                }}
                                onPointerDown={(e) => {
                                  opener.current = e.currentTarget;
                                }}
                              >
                                <MoreHorizontal size={14} />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem
                                disabled={!editable || nodeIsLocked(doc, node)}
                                onSelect={() =>
                                  dialog({ kind: "track", step, track })
                                }
                              >
                                {tr("동작 설정")}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                disabled={!editable || nodeIsLocked(doc, node)}
                                onSelect={() =>
                                  dialog({
                                    kind: "track",
                                    step,
                                    track,
                                    advanced: true,
                                  })
                                }
                              >
                                {tr("키프레임·곡선 편집")}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                disabled={!editable || nodeIsLocked(doc, node)}
                                onSelect={() => {
                                  if (
                                    motionEdit?.stepId === step.id &&
                                    motionEdit.trackId === track.id
                                  )
                                    onMotionEdit?.(null);
                                  commit({
                                    ...motion,
                                    steps: motion.steps.map((s) =>
                                      s.id === step.id
                                        ? {
                                            ...s,
                                            tracks: s.tracks.filter(
                                              (t) => t.id !== track.id,
                                            ),
                                          }
                                        : s,
                                    ),
                                  });
                                }}
                              >
                                {tr("동작 삭제")}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                        {trackFocused &&
                          editable &&
                          !nodeIsLocked(doc, node) && (
                            <section
                              className="gm-track-inspector"
                              aria-label={tr("선택 동작 빠른 편집")}
                            >
                              <fieldset
                                className="gm-inline-kinds"
                                aria-label={tr("동작 종류")}
                              >
                                {(["enter", "change", "exit"] as const).map(
                                  (kind) => (
                                    <button
                                      key={kind}
                                      type="button"
                                      aria-pressed={track.kind === kind}
                                      onClick={() => {
                                        changeTrack(step, { ...track, kind });
                                        if (kind !== "change" && editingPose)
                                          onMotionEdit?.(null);
                                      }}
                                    >
                                      {tr(kindName[kind])}
                                    </button>
                                  ),
                                )}
                              </fieldset>
                              {track.kind !== "change" && (
                                <select
                                  aria-label={tr("빠른 효과")}
                                  value={track.preset}
                                  onChange={(e) =>
                                    changeTrack(step, {
                                      ...track,
                                      preset: e.target.value as MotionPreset,
                                    })
                                  }
                                >
                                  {Object.entries(motionPresets).map(
                                    ([value, label]) => (
                                      <option key={value} value={value}>
                                        {label}
                                      </option>
                                    ),
                                  )}
                                </select>
                              )}
                              <select
                                aria-label={tr("빠른 속도 변화")}
                                value={track.easing}
                                disabled={!!track.curve}
                                onChange={(e) =>
                                  changeTrack(step, {
                                    ...track,
                                    easing: e.target.value as MotionEasing,
                                  })
                                }
                              >
                                {Object.entries(motionEasings).map(
                                  ([value, label]) => (
                                    <option key={value} value={value}>
                                      {label}
                                    </option>
                                  ),
                                )}
                              </select>
                              <label className="gm-inline-num">
                                <span>{tr("시작")}</span>
                                <input
                                  type="number"
                                  min={0}
                                  max={10}
                                  step={0.05}
                                  aria-label={tr("빠른 시작 시간")}
                                  value={Number(
                                    (track.delayMs / 1000).toFixed(2),
                                  )}
                                  onChange={(e) => {
                                    const n = Number(e.target.value);
                                    if (Number.isFinite(n))
                                      changeTrack(step, {
                                        ...track,
                                        delayMs: Math.max(
                                          0,
                                          Math.min(10000, Math.round(n * 1000)),
                                        ),
                                      });
                                  }}
                                />
                                <small>{tr("초")}</small>
                              </label>
                              <label className="gm-inline-num">
                                <span>{tr("길이")}</span>
                                <input
                                  type="number"
                                  min={0}
                                  max={10}
                                  step={0.05}
                                  aria-label={tr("빠른 동작 길이")}
                                  value={Number(
                                    (track.durationMs / 1000).toFixed(2),
                                  )}
                                  onChange={(e) => {
                                    const n = Number(e.target.value);
                                    if (Number.isFinite(n))
                                      changeTrack(step, {
                                        ...track,
                                        durationMs: Math.max(
                                          0,
                                          Math.min(10000, Math.round(n * 1000)),
                                        ),
                                      });
                                  }}
                                />
                                <small>{tr("초")}</small>
                              </label>
                              {track.kind === "change" && (
                                <>
                                  <Button
                                    type="button"
                                    variant={
                                      editingPose ? "secondary" : "outline"
                                    }
                                    size="xs"
                                    aria-pressed={editingPose}
                                    onClick={() =>
                                      onMotionEdit?.(
                                        editingPose
                                          ? null
                                          : {
                                              stepId: step.id,
                                              trackId: track.id,
                                            },
                                      )
                                    }
                                  >
                                    <Crosshair size={12} aria-hidden="true" />
                                    {editingPose
                                      ? tr("위치 편집 완료")
                                      : tr("도착 위치 잡기")}
                                  </Button>
                                  <label className="gm-inline-num">
                                    <span>ΔX</span>
                                    <input
                                      type="number"
                                      step={1}
                                      aria-label={tr("빠른 가로 이동")}
                                      value={Math.round(track.to.x)}
                                      onChange={(e) => {
                                        const x = Number(e.target.value);
                                        if (Number.isFinite(x))
                                          changeTrack(step, {
                                            ...track,
                                            to: {
                                              ...track.to,
                                              x: Math.max(
                                                -7680,
                                                Math.min(7680, x),
                                              ),
                                            },
                                          });
                                      }}
                                    />
                                  </label>
                                  <label className="gm-inline-num">
                                    <span>ΔY</span>
                                    <input
                                      type="number"
                                      step={1}
                                      aria-label={tr("빠른 세로 이동")}
                                      value={Math.round(track.to.y)}
                                      onChange={(e) => {
                                        const y = Number(e.target.value);
                                        if (Number.isFinite(y))
                                          changeTrack(step, {
                                            ...track,
                                            to: {
                                              ...track.to,
                                              y: Math.max(
                                                -7680,
                                                Math.min(7680, y),
                                              ),
                                            },
                                          });
                                      }}
                                    />
                                  </label>
                                </>
                              )}
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onClick={() =>
                                  dialog({
                                    kind: "track",
                                    step,
                                    track,
                                    advanced: true,
                                  })
                                }
                              >
                                <SlidersHorizontal
                                  size={12}
                                  aria-hidden="true"
                                />
                                {tr("곡선·키프레임")}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                aria-label={tr("선택 동작 삭제")}
                                onClick={() => {
                                  if (editingPose) onMotionEdit?.(null);
                                  commit({
                                    ...motion,
                                    steps: motion.steps.map((s) =>
                                      s.id === step.id
                                        ? {
                                            ...s,
                                            tracks: s.tracks.filter(
                                              (t) => t.id !== track.id,
                                            ),
                                          }
                                        : s,
                                    ),
                                  });
                                }}
                              >
                                <Trash2 size={12} />
                              </Button>
                            </section>
                          )}
                      </div>
                    );
                  })}
                  {!step.tracks.length && (
                    <p className="gm-step-empty">
                      {tr(
                        "이전 화면을 유지합니다. + 버튼으로 동작을 넣으세요.",
                      )}
                    </p>
                  )}
                </>
              )}
            </section>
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
              onClick={() => dialog({ kind: "out" })}
            >
              <Settings2 size={14} />
            </Button>
          </div>
        )}
      </section>
      {request && (
        <GraphicMotionDialog
          doc={doc}
          request={request}
          selected={selected}
          onClose={close}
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
