import {
  isCuesheetHtml,
  type PlayoutSequence,
  type PlayoutTimePlan,
} from "@webcg/contracts";
import {
  ArrowDown,
  ArrowUp,
  Clock3,
  Play,
  Plus,
  Square,
  Trash2,
} from "lucide-react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import { hasConfirmedExecutionOutput } from "./ExecutionControls";
import { HintButton } from "./HintButton";
import type { PlayoutExecution } from "./usePlayoutExecution";

export type TimePlanDraft = { revision: number; events: PlayoutTimePlan };
export function TimePlanControls({
  sequence,
  revision,
  disabled,
  blocked,
  execution,
  open,
  onOpenChange,
  draft,
  change,
  save,
}: {
  sequence: PlayoutSequence;
  revision: number;
  disabled: boolean;
  blocked: boolean;
  execution: PlayoutExecution;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: TimePlanDraft | null;
  change: (draft: TimePlanDraft | null) => void;
  save: (events: PlayoutTimePlan, revision: number) => void;
}) {
  useLocale();
  const events = draft?.events ?? sequence.timePlan ?? [];
  const stale = !!draft && draft.revision !== revision;
  const patch = (events: PlayoutTimePlan) =>
    change({ revision: draft?.revision ?? revision, events });
  const update = (index: number, value: Partial<PlayoutTimePlan[number]>) =>
    patch(
      events.map((event, i) => (i === index ? { ...event, ...value } : event)),
    );
  const valid = events.every(
    (event) =>
      Number.isInteger(event.delayMs) &&
      event.delayMs >= 0 &&
      event.delayMs <= 3600000 &&
      sequence.blocks.some(
        (block) =>
          block.id === event.blockId &&
          (event.action !== "next" || isCuesheetHtml(block.usage)),
      ),
  );
  const reason = draft
    ? "시간 계획을 저장하거나 버리세요."
    : blocked
      ? "미적용 입력과 요청 결과를 정리하세요."
      : !execution.session
        ? "조작하기로 출력을 준비하세요."
        : execution.role !== "main" || !execution.eligible
          ? "메인 조작권이 필요합니다."
          : execution.session.armedSequence.id !== sequence.id
            ? "현재 시퀀스를 다음 TAKE부터 사용하도록 지정하세요."
            : !events.length
              ? "시간 계획에 단계를 추가하세요."
              : !hasConfirmedExecutionOutput(
                    execution.session,
                    execution.serverNow(),
                  )
                ? "출력 창을 연결하고 적용 확인을 기다리세요."
                : execution.busy ||
                    execution.uncertain ||
                    execution.commandPending
                  ? "현재 요청의 결과를 확인하세요."
                  : null;
  return (
    <>
      <HintButton
        variant="ghost"
        size="icon-sm"
        aria-label={tr("시간 진행 계획")}
        hint={tr("시간 진행 계획 · {{value0}}단계", { value0: events.length })}
        onClick={() => onOpenChange(true)}
      >
        <Clock3 aria-hidden="true" />
      </HintButton>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="playout-time-plan-dialog">
          <DialogHeader>
            <DialogTitle>
              {tr("시간 진행 계획 · {{value0}}", { value0: sequence.title })}
            </DialogTitle>
            <DialogDescription>
              {tr(
                "각 단계는 이전 출력의 적용 확인 후 지정한 시간을 기다립니다. 타임라인 배치와 별개입니다. 완료·중단은 후속 단계를 멈추며 이미 접수한 명령은 적용될 수 있습니다.",
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="playout-time-plan-events">
            {events.map((event, index) => (
              <div key={event.id} className="playout-time-plan-event">
                <span>{index + 1}</span>
                <label>
                  {tr("대상")}
                  <select
                    aria-label={tr("시간 단계 {{value0}} 대상", {
                      value0: index + 1,
                    })}
                    value={event.blockId}
                    disabled={disabled || execution.autoRunning}
                    onChange={(e) =>
                      update(index, { blockId: e.target.value, action: "take" })
                    }
                  >
                    {sequence.blocks.map((block) => (
                      <option key={block.id} value={block.id}>
                        {block.usage.title}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {tr("동작")}
                  <select
                    aria-label={tr("시간 단계 {{value0}} 동작", {
                      value0: index + 1,
                    })}
                    value={event.action}
                    disabled={disabled || execution.autoRunning}
                    onChange={(e) =>
                      update(index, {
                        action: e.target.value as "take" | "next" | "out",
                      })
                    }
                  >
                    <option value="take">TAKE</option>
                    {sequence.blocks.some(
                      (block) =>
                        block.id === event.blockId &&
                        isCuesheetHtml(block.usage),
                    ) && <option value="next">NEXT</option>}
                    <option value="out">OUT</option>
                  </select>
                </label>
                <label htmlFor={`time-delay-${event.id}`}>
                  {tr("대기 · 초")}
                  <Input
                    id={`time-delay-${event.id}`}
                    aria-label={tr("시간 단계 {{value0}} 대기 초", {
                      value0: index + 1,
                    })}
                    type="number"
                    min={0}
                    max={3600}
                    step={0.001}
                    disabled={disabled || execution.autoRunning}
                    value={
                      Number.isFinite(event.delayMs) ? event.delayMs / 1000 : ""
                    }
                    onChange={(e) =>
                      update(index, {
                        delayMs: e.target.value.trim()
                          ? Math.round(Number(e.target.value) * 1000)
                          : Number.NaN,
                      })
                    }
                  />
                </label>
                <div className="playout-tools">
                  {([-1, 1] as const).map((direction) => (
                    <HintButton
                      key={direction}
                      variant="ghost"
                      size="icon-sm"
                      disabled={
                        disabled ||
                        execution.autoRunning ||
                        index + direction < 0 ||
                        index + direction >= events.length
                      }
                      aria-label={tr("시간 단계 {{value0}} {{value1}}", {
                        value0: index + 1,
                        value1: direction < 0 ? tr("위로") : tr("아래로"),
                      })}
                      onClick={() => {
                        const next = [...events];
                        const other = next[index + direction];
                        if (other) {
                          next[index + direction] = event;
                          next[index] = other;
                          patch(next);
                        }
                      }}
                    >
                      {direction < 0 ? <ArrowUp /> : <ArrowDown />}
                    </HintButton>
                  ))}
                  <HintButton
                    variant="ghost"
                    size="icon-sm"
                    disabled={disabled || execution.autoRunning}
                    aria-label={tr("시간 단계 {{value0}} 삭제", {
                      value0: index + 1,
                    })}
                    onClick={() =>
                      patch(events.filter((item) => item.id !== event.id))
                    }
                  >
                    <Trash2 />
                  </HintButton>
                </div>
              </div>
            ))}
          </div>
          <Button
            variant="quiet"
            className="ui-tonal-action"
            disabled={
              disabled ||
              execution.autoRunning ||
              !sequence.blocks.length ||
              events.length >= 200
            }
            onClick={() => {
              const block = sequence.blocks[0];
              if (block)
                patch([
                  ...events,
                  {
                    id: crypto.randomUUID(),
                    blockId: block.id,
                    action: "take",
                    delayMs: 1000,
                  },
                ]);
            }}
          >
            <Plus />
            {tr(" 단계 추가")}
          </Button>
          {stale && (
            <p role="alert">
              {tr(
                "저장본이 변경됐습니다. 최신 계획을 확인한 뒤 입력을 다시 작성하세요.",
              )}
            </p>
          )}
          <div className="playout-tools">
            <Button
              disabled={
                disabled || execution.autoRunning || !draft || stale || !valid
              }
              onClick={() => save(events, draft?.revision ?? revision)}
            >
              {tr("시간 계획 저장")}
            </Button>
            <Button
              variant="quiet"
              disabled={!draft || execution.autoRunning}
              onClick={() => change(null)}
            >
              {tr("계획 초안 버리기")}
            </Button>
          </div>
          <p role="status" className="playout-auto-status">
            {execution.autoStatus}
          </p>
          <div className="playout-tools">
            <HintButton
              aria-label={tr("시간 계획 자동 시작")}
              disabled={!!reason || execution.autoRunning}
              reason={reason}
              onClick={() => void execution.startAuto(sequence.id, events)}
            >
              <Play />
              {tr(" 자동 시작")}
            </HintButton>
            <Button
              variant="quiet"
              className="ui-tonal-action"
              disabled={!execution.autoRunning}
              onClick={() => execution.stopAuto()}
            >
              <Square />
              {tr(" 자동 진행 중단")}
            </Button>
          </div>
          <p className="playout-muted">
            {tr(
              "이 화면을 켠 상태에서 선택한 출력으로 자동 진행합니다. 화면 비활성화·권한 변경·저장본 변경·출력 확인 실패 시 중단하며 새로고침 후 자동 재개하지 않습니다.",
            )}
          </p>
        </DialogContent>
      </Dialog>
    </>
  );
}
