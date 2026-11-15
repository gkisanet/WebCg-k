import { type KeyboardEvent, useEffect, useState } from "react";
import {
  type HtmlInputField,
  type HtmlInputRule,
  htmlFieldIssue,
  htmlInputIssues,
  parseHtmlTable,
} from "../../../../../packages/contracts/src/html-inputs";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import { HtmlTableInput } from "./HtmlTableInput";

export function HtmlValueInput({
  id,
  value,
  multiline,
  disabled,
  change,
  type = "text",
  field,
  validate: customValidate,
  label,
  document: doc,
  values,
}: {
  id: string;
  field?: HtmlInputField;
  label?: string;
  document?: { fields: HtmlInputField[]; inputRules?: HtmlInputRule[] };
  values?: Record<string, unknown>;
  validate?: (value: string) => string | undefined;
  value: string;
  multiline: boolean;
  disabled: boolean;
  change: (value: string) => void;
  type?: "text" | "number" | "color";
}) {
  useLocale();
  const [draft, setDraft] = useState(value);
  const [invalid, setInvalid] = useState("");
  useEffect(() => {
    setDraft(value);
    setInvalid("");
  }, [value]);
  const validate = (next: string) =>
    customValidate?.(next) ??
    (doc && values && field
      ? htmlInputIssues(doc, {
          ...values,
          [field.key]: type === "number" ? Number(next) : next,
        })[0]
      : undefined);
  const commit = () => {
    const issue =
      type === "number" && (!draft.trim() || !Number.isFinite(Number(draft)))
        ? "유효한 숫자를 입력하세요."
        : ((field
            ? htmlFieldIssue(field, type === "number" ? Number(draft) : draft)
            : undefined) ?? validate?.(draft));
    if (issue) {
      setInvalid(issue);
      return;
    }
    setInvalid("");
    if (draft !== value && !disabled) change(draft);
  };
  const keyboard = (
    e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      setDraft(value);
      setInvalid("");
      e.stopPropagation();
    }
    if (e.key === "Enter" && (!multiline || e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      commit();
    }
  };
  if (field?.table)
    return (
      <HtmlTableInput
        id={id}
        label={label ?? field.label}
        table={field.table}
        value={value}
        disabled={disabled}
        change={change}
        validate={validate}
      />
    );
  if (field?.optionsFrom && doc && values) {
    const source = doc.fields.find((f) => f.id === field.optionsFrom?.fieldId);
    let choices: string[] = [];
    try {
      if (source?.table)
        choices = [
          ...new Set(
            parseHtmlTable(source.table, values[source.key]).map((r) =>
              String(r[field.optionsFrom?.column ?? ""]),
            ),
          ),
        ];
    } catch {
      /* Source table reports its error. */
    }
    return (
      <select
        id={id}
        aria-label={label}
        disabled={disabled}
        value={value}
        onChange={(e) => change(e.target.value)}
      >
        {!choices.includes(value) && <option value={value}>{value}</option>}
        {choices.map((choice) => (
          <option key={choice}>{choice}</option>
        ))}
      </select>
    );
  }
  return multiline ? (
    <textarea
      id={id}
      aria-label={label}
      value={draft}
      disabled={disabled}
      rows={3}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={keyboard}
    />
  ) : (
    <>
      <Input
        type={type}
        id={id}
        value={draft}
        disabled={disabled}
        aria-label={label}
        min={field?.limits?.min}
        max={field?.limits?.max}
        step={field?.limits?.integer ? 1 : "any"}
        aria-invalid={!!invalid}
        aria-describedby={invalid ? `${id}-error` : undefined}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={keyboard}
      />
      {invalid && (
        <small id={`${id}-error`} role="alert" className="hg-error">
          {tr(invalid)}{" "}
          {tr("이 입력은 적용하지 않았습니다. 수정하거나 Esc로 되돌리세요.")}
        </small>
      )}
    </>
  );
}
