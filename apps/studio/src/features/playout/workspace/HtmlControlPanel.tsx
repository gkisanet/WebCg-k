import { isHtmlPlayoutInput, type PlayoutExecute } from "@webcg/contracts";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/button";
import { tr, useLocale } from "../../../i18n";
import { HtmlControls } from "../../html-editor/HtmlControls";
import { HtmlValueInput } from "../../html-editor/HtmlValueInput";
import type { usePlayoutExecution } from "../usePlayoutExecution";

type Execution = ReturnType<typeof usePlayoutExecution>;
type Operation = Extract<
  PlayoutExecute["command"],
  { kind: "html-control" }
>["operation"];
type Target = {
  sessionId: string;
  epoch: number;
  executionId: string;
  blockId: string;
  title: string;
  mode: string;
};
export function HtmlControlPanel({
  execution,
  preparation,
  libraryTools,
  blockId,
}: {
  execution: Execution;
  preparation: ReactNode;
  libraryTools?: ReactNode;
  blockId?: string;
}) {
  useLocale();
  const [target, setTarget] = useState<Target | null>(null);
  const [queue, setQueue] = useState<Operation[]>([]);
  const [notice, setNotice] = useState("");
  const sending = useRef(false);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (retry.current) clearTimeout(retry.current);
    },
    [],
  );
  const failed = useRef("");
  const session = execution.session;
  const layers =
    session?.observed.snapshot.layers.filter(
      (layer) =>
        isHtmlPlayoutInput(layer.input) &&
        (!blockId || layer.blockId === blockId),
    ) ?? [];
  const layer =
    target && session?.identity.sessionId === target.sessionId
      ? layers.find(
          (item) =>
            item.blockId === target.blockId &&
            item.executionId === target.executionId,
        )
      : undefined;
  const valid = !!layer && execution.eligible;
  const latest = useRef({ execution, target, valid });
  latest.current = { execution, target, valid };
  useEffect(() => {
    if (target && !valid) {
      setQueue([]);
      setNotice(
        "연결한 대상이 종료·교체되었거나 송출 권한이 바뀌었습니다. 대상을 다시 선택하세요.",
      );
    }
  }, [target, valid]);
  useEffect(() => {
    const command = execution.command;
    if (
      command?.action.kind === "html-control" &&
      command.action.blockId === target?.blockId &&
      command.action.executionId === target?.executionId &&
      command.status === "applied"
    )
      setNotice("출력 적용 확인됨");
    if (
      command?.action.kind === "html-control" &&
      command.action.blockId === target?.blockId &&
      command.action.executionId === target?.executionId &&
      ["failed", "unconfirmed"].includes(command.status) &&
      failed.current !== command.id
    ) {
      failed.current = command.id;
      setQueue([]);
      setNotice(
        "적용을 확인하지 못해 대기 조작을 취소했습니다. 출력 상태를 확인하세요.",
      );
    }
  }, [execution.command, target]);
  useEffect(() => {
    if (
      !queue.length ||
      sending.current ||
      !valid ||
      execution.busy ||
      execution.uncertain ||
      execution.commandPending
    )
      return;
    const operation = queue[0];
    const pinned = target;
    if (!operation || !pinned) return;
    sending.current = true;
    void execution
      .controlHtml(pinned, operation)
      .then((accepted) => {
        if (latest.current.target !== pinned) return;
        if (accepted === null) {
          retry.current = setTimeout(() => {
            if (latest.current.target === pinned && latest.current.valid)
              setQueue((old) => [...old]);
          }, 100);
          return;
        }
        setQueue((old) => (accepted ? old.slice(1) : []));
        setNotice(
          accepted
            ? "접수됨 · 출력 적용 확인 중"
            : "명령 결과를 확인하세요. 대기 조작은 취소했습니다.",
        );
      })
      .finally(() => {
        sending.current = false;
      });
  }, [queue, valid, execution, execution.commandPending, target]);
  const disabled = !valid || execution.uncertain || queue.length >= 20;
  const enqueue = (operation: Operation) => {
    if (disabled) return;
    setNotice("");
    setQueue((old) => (old.length < 20 ? [...old, operation] : old));
  };
  const input =
    layer && isHtmlPlayoutInput(layer.input) ? layer.input : undefined;
  return (
    <div className="html-execution-panel">
      {libraryTools && (
        <div className="html-execution-library">{libraryTools}</div>
      )}
      <div className="html-execution-target">
        <label>
          {tr("조작 대상")}
          <select
            aria-label={tr("HTML 조작 대상")}
            value={target ? "program" : "preview"}
            onChange={(event) => {
              setQueue([]);
              setNotice("");
              if (event.target.value === "preview") setTarget(null);
              else {
                const first = layers.find((item) => item.executionId);
                if (first?.executionId && session)
                  setTarget({
                    sessionId: session.identity.sessionId,
                    epoch: session.lease.epoch,
                    executionId: first.executionId,
                    blockId: first.blockId,
                    title: first.block.usage.title,
                    mode: execution.mode,
                  });
              }
            }}
          >
            <option value="preview">{tr("PVW 준비")}</option>
            <option
              value="program"
              disabled={!layers.some((item) => item.executionId)}
            >
              {tr("현재 출력 제어")}
            </option>
          </select>
        </label>
        {target && !blockId && (
          <label>
            {tr("고정 실행 대상")}
            <select
              aria-label={tr("HTML 출력 인스턴스")}
              value={layer ? layer.executionId : ""}
              onChange={(event) => {
                const item = layers.find(
                  (item) => item.executionId === event.target.value,
                );
                if (item?.executionId && session) {
                  setQueue([]);
                  setNotice("");
                  setTarget({
                    sessionId: session.identity.sessionId,
                    epoch: session.lease.epoch,
                    executionId: item.executionId,
                    blockId: item.blockId,
                    title: item.block.usage.title,
                    mode: execution.mode,
                  });
                }
              }}
            >
              <option value="" disabled>
                {tr("대상을 다시 선택하세요")}
              </option>
              {layers
                .filter((item) => item.executionId)
                .map((item) => (
                  <option key={item.executionId} value={item.executionId}>
                    {item.block.usage.title} · {item.executionId?.slice(0, 8)}
                  </option>
                ))}
            </select>
          </label>
        )}
        <small>
          {target
            ? tr("{{value0}} · {{value1}} · {{value2}}에 고정", {
                value0: target.mode === "live" ? tr("본방") : tr("리허설"),
                value1: target.title,
                value2: target.executionId.slice(0, 8),
              })
            : blockId
              ? tr("카드 입력을 적용하고 PVW에서 확인하세요.")
              : tr(
                  "타임라인 선택을 따라 준비합니다. 입력 적용 후 PVW에서 확인하세요.",
                )}
        </small>
        {target && (
          <p role="status">
            {!valid
              ? notice
              : execution.uncertain
                ? tr("응답 확인 필요 · 같은 요청 결과를 확인하세요.")
                : queue.length
                  ? tr("대기 {{value0}}건 · 순서대로 적용", {
                      value0: queue.length,
                    })
                  : execution.command?.action.kind === "html-control" &&
                      execution.command.action.blockId === target.blockId &&
                      execution.command.status === "applied"
                    ? tr("출력 적용 확인됨")
                    : notice ||
                      tr("버튼 조작은 고정한 현재 출력에만 적용됩니다.")}
          </p>
        )}
      </div>
      <div className="html-execution-body">
        {!target ? (
          preparation
        ) : (
          <>
            {input && (
              <>
                <HtmlControls
                  document={input.document}
                  values={input.data}
                  disabled={disabled}
                  change={() => {}}
                  invoke={(controlId, choice) =>
                    enqueue({
                      kind: "control",
                      controlId,
                      ...(choice === undefined ? {} : { choice }),
                    })
                  }
                />
                <fieldset disabled={disabled}>
                  <legend>{tr("실행 단계")}</legend>
                  <div className="playout-tools">
                    {input.document.steps.map((step) => (
                      <Button
                        key={step.id}
                        size="sm"
                        variant="quiet"
                        className="ui-tonal-action"
                        aria-pressed={input.step === step.id}
                        onClick={() => enqueue({ kind: "step", step: step.id })}
                      >
                        {step.label}
                      </Button>
                    ))}
                  </div>
                </fieldset>
                <details>
                  <summary>{tr("고급 입력")}</summary>
                  {input.document.fields
                    .filter((field) => field.type !== "image")
                    .map((field) => (
                      <div key={`${target.executionId}:${field.id}`}>
                        <label
                          htmlFor={`html-live:${target.executionId}:${field.id}`}
                        >
                          {tr("출력 입력 ")}
                          {field.label}
                        </label>
                        {field.type === "boolean" ? (
                          <input
                            id={`html-live:${target.executionId}:${field.id}`}
                            type="checkbox"
                            checked={input.data[field.key] === true}
                            disabled={disabled}
                            onChange={(event) =>
                              enqueue({
                                kind: "field",
                                fieldId: field.id,
                                value: event.target.checked,
                              })
                            }
                          />
                        ) : field.type === "select" ? (
                          <select
                            id={`html-live:${target.executionId}:${field.id}`}
                            value={String(input.data[field.key] ?? "")}
                            disabled={disabled}
                            onChange={(event) =>
                              enqueue({
                                kind: "field",
                                fieldId: field.id,
                                value: event.target.value,
                              })
                            }
                          >
                            {field.options?.map((option) => (
                              <option key={option}>{option}</option>
                            ))}
                          </select>
                        ) : (
                          <HtmlValueInput
                            field={field}
                            document={input.document}
                            values={input.data}
                            id={`html-live:${target.executionId}:${field.id}`}
                            value={String(input.data[field.key] ?? "")}
                            multiline={field.type === "multiline"}
                            type={
                              field.type === "number"
                                ? "number"
                                : field.type === "color"
                                  ? "color"
                                  : "text"
                            }
                            disabled={disabled}
                            change={(value) =>
                              enqueue({
                                kind: "field",
                                fieldId: field.id,
                                value:
                                  field.type === "number"
                                    ? Number(value)
                                    : value,
                              })
                            }
                          />
                        )}
                      </div>
                    ))}
                </details>
              </>
            )}
            {execution.error && <p role="alert">{execution.error}</p>}
            {execution.uncertain && (
              <Button
                variant="quiet"
                className="ui-tonal-action"
                onClick={() => void execution.resolve()}
              >
                {tr("같은 요청 결과 확인")}
              </Button>
            )}
            {queue.length > 0 && (
              <Button variant="quiet" onClick={() => setQueue([])}>
                {tr("대기 조작 취소")}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
