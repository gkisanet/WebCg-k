import { useState } from "react";
import {
  applyHtmlControl,
  type HtmlControl,
} from "../../../../../packages/contracts/src/html-controls";
import { htmlInputIssues } from "../../../../../packages/contracts/src/html-inputs";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { htmlControlLayout } from "./html-control-layout";
import type { HtmlDocument, HtmlValue } from "./html-graphic-document";
import "./html-controls.css";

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
  return (
    <fieldset className="html-controls" disabled={disabled}>
      <legend>{tr("그래픽 조작")}</legend>
      <div className="html-control-grid">
        {htmlControlLayout(doc).map((group) => {
          const field = doc.fields.find((field) => field.id === group.fieldId);
          return (
            <fieldset
              key={group.id}
              className={`html-control-card ${group.id === "batch" ? "html-control-batch" : ""}`}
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
                    control.operation === "select") ? (
                    <fieldset
                      key={control.id}
                      aria-label={control.label}
                      className="html-control-choice"
                    >
                      <legend className="sr-only">{control.label}</legend>
                      {field?.options?.map((option) => (
                        <Button
                          key={option}
                          type="button"
                          size="sm"
                          variant={
                            values[field.key] === option
                              ? "secondary"
                              : "outline"
                          }
                          aria-pressed={values[field.key] === option}
                          disabled={disabled}
                          onClick={() => run(control, option)}
                        >
                          {option}
                        </Button>
                      ))}
                    </fieldset>
                  ) : (
                    <Button
                      key={control.id}
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={disabled}
                      aria-pressed={
                        control.kind === "toggle" ||
                        ((control.kind === "timer" ||
                          control.kind === "timer-group") &&
                          control.operation === "toggle")
                          ? values[
                              control.kind === "timer" ||
                              control.kind === "timer-group"
                                ? (doc.fields.find(
                                    (f) => f.id === control.runningFieldId,
                                  )?.key ?? "")
                                : (field?.key ?? "")
                            ] === true
                          : undefined
                      }
                      onClick={() => run(control)}
                    >
                      {control.label}
                      {control.kind === "toggle" ||
                      ((control.kind === "timer" ||
                        control.kind === "timer-group") &&
                        control.operation === "toggle")
                        ? values[
                            control.kind === "timer" ||
                            control.kind === "timer-group"
                              ? (doc.fields.find(
                                  (f) => f.id === control.runningFieldId,
                                )?.key ?? "")
                              : (field?.key ?? "")
                          ] === true
                          ? tr(" · 켜짐")
                          : tr(" · 꺼짐")
                        : ""}
                    </Button>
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
