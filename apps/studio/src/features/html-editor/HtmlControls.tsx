import { useState } from "react";
import {
  applyHtmlControl,
  type HtmlControl,
} from "../../../../../packages/contracts/src/html-controls";
import { htmlInputIssues } from "../../../../../packages/contracts/src/html-inputs";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { htmlControlLayout } from "./html-control-layout";
import type {
  HtmlDocument,
  HtmlField,
  HtmlValue,
} from "./html-graphic-document";
import "./html-controls.css";

export type HtmlControlWidgetKind =
  | "batch"
  | "stepper"
  | "segmented"
  | "toggle"
  | "timer"
  | "actions";

type ControlGroup = ReturnType<typeof htmlControlLayout>[number];

const isToggleControl = (control: HtmlControl) =>
  control.kind === "toggle" ||
  ((control.kind === "timer" || control.kind === "timer-group") &&
    control.operation === "toggle");

const singleIncrementAmount = (control: HtmlControl): number | null => {
  if (control.kind !== "action" || control.effects.length !== 1) return null;
  const effect = control.effects[0];
  return effect?.op === "increment" ? effect.amount : null;
};

/**
 * 컨트롤 그룹과 대상 필드 타입을 분석해 방송 오퍼레이터에게 적합한 위젯 패턴을 결정한다.
 */
export function classifyControlGroup(
  group: ControlGroup,
  field?: Pick<HtmlField, "type">,
): HtmlControlWidgetKind {
  // 1. 타이머 / 타이머 그룹 조작(일괄 슬롯 포함)은 전용 타이머 콘솔 바로 묶는다.
  if (
    group.controls.some(
      (control) => control.kind === "timer" || control.kind === "timer-group",
    )
  ) {
    // 단, timer-group select는 세그먼트, toggle 전용은 토글로 세분화한다.
    if (
      group.controls.length === 1 &&
      group.controls[0]?.kind === "timer-group" &&
      group.controls[0].operation === "select"
    ) {
      return "segmented";
    }
    if (
      group.controls.length > 0 &&
      group.controls.every((control) => isToggleControl(control))
    ) {
      return "toggle";
    }
    return "timer";
  }
  // 2. 다중 필드 초기화/일괄 액션은 별도 하단 안전 유틸리티 영역으로 격리한다.
  if (group.id === "batch") return "batch";
  // 3. 숫자 필드 + 단일 increment 액션 조합은 수평 스텝퍼([-] 값 [+])로 묶는다.
  if (
    field?.type === "number" &&
    group.controls.length > 0 &&
    group.controls.every((control) => singleIncrementAmount(control) !== null)
  ) {
    return "stepper";
  }
  // 4. 단일 choice는 연결된 세그먼트 필 컨트롤로 표시한다.
  if (group.controls.length === 1 && group.controls[0]?.kind === "choice") {
    return "segmented";
  }
  // 5. 이진 토글 그룹은 상태 LED 점과 함께 표시한다.
  if (
    group.controls.length > 0 &&
    group.controls.every((control) => isToggleControl(control))
  ) {
    return "toggle";
  }
  return "actions";
}

function isControlActive(
  control: HtmlControl,
  fields: Pick<HtmlField, "id" | "key">[],
  field: Pick<HtmlField, "id" | "key"> | undefined,
  values: Record<string, HtmlValue>,
): boolean | undefined {
  if (!isToggleControl(control)) return undefined;
  const key =
    control.kind === "timer" || control.kind === "timer-group"
      ? (fields.find((item) => item.id === control.runningFieldId)?.key ?? "")
      : (field?.key ?? "");
  return values[key] === true;
}

export function HtmlControls({
  document: doc,
  values,
  disabled,
  change,
  invoke,
  now,
}: {
  document: Pick<HtmlDocument, "controls" | "fields" | "inputRules">;
  values: Record<string, HtmlValue>;
  disabled: boolean;
  change: (patch: Record<string, HtmlValue>) => void;
  invoke?: (controlId: string, choice?: string) => void;
  now?: () => number;
}) {
  useLocale();
  const [error, setError] = useState("");
  if (!doc.controls?.length) return null;
  const run = (control: HtmlControl, choice?: string) => {
    if (disabled) return;
    try {
      if (invoke) {
        invoke(control.id, choice);
        setError("");
        return;
      }
      const patch = applyHtmlControl(
        control,
        doc.fields,
        values,
        choice,
        now?.(),
      );
      const next = {
        ...values,
        ...Object.fromEntries(
          doc.fields
            .filter((f) => Object.hasOwn(patch, f.id))
            .map((f) => [f.key, patch[f.id]]),
        ),
      };
      const issues = htmlInputIssues(doc, next);
      if (issues.length) throw new Error(issues.join(" "));
      change(patch);
      setError("");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "조작을 적용하지 못했습니다.",
      );
    }
  };
  const renderChoice = (
    control: HtmlControl,
    field: HtmlField | undefined,
    segmented: boolean,
  ) => (
    <fieldset
      key={control.id}
      aria-label={control.label}
      className={
        segmented
          ? "html-control-choice html-control-segmented"
          : "html-control-choice"
      }
    >
      <legend className="sr-only">{control.label}</legend>
      {field?.options?.map((option) => {
        const active = values[field.key] === option;
        return (
          <Button
            key={option}
            type="button"
            size="sm"
            variant={active ? "secondary" : segmented ? "ghost" : "outline"}
            aria-pressed={active}
            disabled={disabled}
            onClick={() => run(control, option)}
          >
            {option}
          </Button>
        );
      })}
    </fieldset>
  );
  const renderActionButton = (
    control: HtmlControl,
    field: HtmlField | undefined,
    extraClass?: string,
    variant: "outline" | "ghost" = "outline",
  ) => {
    const active = isControlActive(control, doc.fields, field, values);
    const toggle = active !== undefined;
    return (
      <Button
        key={control.id}
        type="button"
        size="sm"
        variant={variant}
        className={extraClass}
        disabled={disabled}
        aria-pressed={active}
        onClick={() => run(control)}
      >
        {toggle && <span className="html-toggle-dot" aria-hidden="true" />}
        {control.label}
        {toggle ? (active ? tr(" · 켜짐") : tr(" · 꺼짐")) : ""}
      </Button>
    );
  };
  return (
    <fieldset className="html-controls" disabled={disabled}>
      <legend>{tr("그래픽 조작")}</legend>
      <div className="html-control-grid">
        {htmlControlLayout(doc).map((group) => {
          const field = doc.fields.find((item) => item.id === group.fieldId);
          const widget = classifyControlGroup(group, field);
          if (widget === "stepper" && field) {
            const decrements = group.controls
              .filter((control) => (singleIncrementAmount(control) ?? 0) < 0)
              .sort(
                (a, b) =>
                  (singleIncrementAmount(a) ?? 0) -
                  (singleIncrementAmount(b) ?? 0),
              );
            const increments = group.controls
              .filter((control) => (singleIncrementAmount(control) ?? 0) > 0)
              .sort(
                (a, b) =>
                  (singleIncrementAmount(a) ?? 0) -
                  (singleIncrementAmount(b) ?? 0),
              );
            return (
              <fieldset
                key={group.id}
                className="html-control-card"
                data-widget="stepper"
              >
                <legend>{group.label}</legend>
                <div className="html-control-stepper">
                  <div className="html-stepper-group">
                    {decrements.map((control) =>
                      renderActionButton(control, field, "html-stepper-btn"),
                    )}
                  </div>
                  <output
                    className="html-control-value"
                    aria-label={tr("{{value0}} 현재 값", {
                      value0: field.label,
                    })}
                  >
                    {String(values[field.key] ?? 0)}
                  </output>
                  <div className="html-stepper-group">
                    {increments.map((control) =>
                      renderActionButton(control, field, "html-stepper-btn"),
                    )}
                  </div>
                </div>
              </fieldset>
            );
          }
          return (
            <fieldset
              key={group.id}
              className={`html-control-card ${widget === "batch" ? "html-control-batch" : ""}`}
              data-widget={widget}
            >
              <legend>{group.label}</legend>
              {field?.type === "number" && (
                <output
                  className="html-control-value"
                  aria-label={tr("{{value0}} 현재 값", { value0: field.label })}
                >
                  {String(values[field.key] ?? 0)}
                </output>
              )}
              <div className="html-control-actions">
                {group.controls.map((control) =>
                  control.kind === "choice" ||
                  (control.kind === "timer-group" &&
                    control.operation === "select")
                    ? renderChoice(control, field, widget === "segmented")
                    : renderActionButton(
                        control,
                        field,
                        widget === "toggle" || isToggleControl(control)
                          ? "html-toggle-btn"
                          : undefined,
                        widget === "batch" ? "ghost" : "outline",
                      ),
                )}
              </div>
            </fieldset>
          );
        })}
      </div>
      {error && <p role="alert">{tr(error)}</p>}
    </fieldset>
  );
}
