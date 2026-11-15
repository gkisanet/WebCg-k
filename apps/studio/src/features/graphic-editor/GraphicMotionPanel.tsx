import { tr, useLocale } from "../../i18n";
import "./graphic-motion.css";
import {
  ChevronDown,
  ChevronRight,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Settings2,
  SkipForward,
  Square,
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
  type MotionStep,
  type MotionTrack,
  motionDuration,
  setGraphicMotion,
} from "./graphic-motion";
import type { GraphicMotionController } from "./useGraphicMotion";

const kindName = { enter: "등장", change: "변경", exit: "퇴장" };
export function GraphicMotionPanel({
  doc,
  selected,
  editable,
  controller,
  onChange,
  onSelect,
  onNotice,
  beforePreview,
}: {
  doc: GraphicDocument;
  selected: string[];
  editable: boolean;
  controller: GraphicMotionController;
  onChange: (doc: GraphicDocument) => void;
  onSelect: (id: string) => void;
  onNotice: (message: string) => void;
  beforePreview: () => void;
}) {
  useLocale();
  const motion = doc.motion ?? emptyMotion();
  const [open, setOpen] = useState<Record<string, boolean>>({});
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
    action();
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
                    };
                    return (
                      <div
                        key={track.id}
                        className="gm-track-row"
                        data-selected={selected.includes(node.id)}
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
                              onSelect={() =>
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
                                })
                              }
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
