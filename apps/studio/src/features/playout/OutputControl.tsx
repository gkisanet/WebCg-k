import { CircleOff, LoaderCircle } from "lucide-react";
import { RadioGroup } from "radix-ui";
import type { ReactNode } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { HintButton } from "./HintButton";
import {
  hasConfirmedExecutionOutput,
  isRendererSilent,
  outputControlState,
} from "./output-control-state";
import type { PlayoutExecution } from "./usePlayoutExecution";

export function OutputControl({
  execution,
  projectTitle,
  children,
}: {
  execution: PlayoutExecution;
  projectTitle: string;
  children: ReactNode;
}) {
  useLocale();
  const state = outputControlState(execution, execution.serverNow());
  const modeBlocked =
    execution.role !== "main" ||
    !execution.eligible ||
    execution.busy ||
    execution.uncertain ||
    execution.autoRunning ||
    !!execution.commandPending;

  const force =
    state.cutPending ||
    execution.uncertain ||
    !hasConfirmedExecutionOutput(execution.session, execution.serverNow()) ||
    isRendererSilent(execution.session, execution.serverNow());
  const isSpinning = execution.cutBusy;
  const stopDisabled =
    !execution.session ||
    (!force && execution.role !== "main") ||
    !execution.eligible ||
    !!execution.session?.forcedStop ||
    isSpinning;

  const reason =
    !force && execution.role !== "main"
      ? "현재 창의 조작권이 필요합니다."
      : !execution.eligible
        ? "출력 조작 권한이 필요합니다."
        : undefined;

  return (
    <fieldset
      className="playout-output-control"
      aria-label={tr("출력 제어")}
      data-mode={execution.mode}
    >
      <RadioGroup.Root
        className="playout-mode-toggle"
        aria-label={tr("출력 모드")}
        orientation="horizontal"
        value={execution.mode}
        disabled={modeBlocked}
        onValueChange={(value) => {
          if (value === "rehearsal" || value === "live")
            void execution.switchMode(value);
        }}
      >
        <RadioGroup.Item value="rehearsal" asChild>
          <Button
            variant="ghost"
            size="sm"
            className="playout-mode-option"
            title={tr(
              "같은 출력에 리허설 고지를 표시합니다. 현재 그래픽은 유지됩니다.",
            )}
          >
            {tr("리허설")}
          </Button>
        </RadioGroup.Item>
        <RadioGroup.Item value="live" asChild>
          <Button
            variant="ghost"
            size="sm"
            className="playout-mode-option"
            title={tr(
              "같은 출력의 리허설 고지를 제거하고 현재 그래픽을 본방송으로 전환합니다.",
            )}
          >
            {tr("본방송")}
          </Button>
        </RadioGroup.Item>
      </RadioGroup.Root>

      <div className="playout-output-divider" aria-hidden="true" />

      <HintButton
        variant="ghost"
        size="sm"
        className="playout-stop-output"
        aria-label={tr("송출 중단")}
        aria-busy={isSpinning}
        disabled={stopDisabled}
        reason={reason}
        hint={
          force
            ? tr(
                "{{value0}} · 현재 송출을 중단합니다. 고정 출력 주소는 유지되며 재연결 후에도 빈 화면을 유지합니다.",
                { value0: projectTitle },
              )
            : tr("{{value0}} · {{value1}}의 그래픽을 모두 즉시 끕니다.", {
                value0: projectTitle,
                value1: execution.mode === "live" ? tr("본방송") : tr("리허설"),
              })
        }
        onClick={() => void (force ? execution.forceStop() : execution.cut())}
      >
        {isSpinning ? (
          <LoaderCircle
            className="animate-spin shrink-0"
            width={14}
            height={14}
            aria-hidden="true"
          />
        ) : (
          <CircleOff
            className="shrink-0"
            width={14}
            height={14}
            aria-hidden="true"
          />
        )}
        {tr("송출 중단")}
      </HintButton>
      <div className="playout-output-divider" aria-hidden="true" />
      {children}
    </fieldset>
  );
}
