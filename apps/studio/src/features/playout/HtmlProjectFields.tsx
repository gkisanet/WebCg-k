import {
  canonicalJson,
  type HtmlCuesheetUsage,
  type HtmlGraphicPublication,
  resolveHtmlCuesheetUsage,
} from "@webcg/contracts";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { ConnectedHtmlPhoto } from "../../connected/html-editor/HtmlPhoto";
import { tr, useLocale } from "../../i18n";
import { useHtmlAssets } from "../html-editor/HtmlAssetSource";
import { HtmlControls } from "../html-editor/HtmlControls";
import { HtmlValueInput } from "../html-editor/HtmlValueInput";
import { validateHtmlAiPreview } from "../html-editor/html-ai-client";
import type { HtmlValue } from "../html-editor/html-graphic-document";

export type HtmlProjectDraft = {
  base: HtmlCuesheetUsage;
  item: HtmlCuesheetUsage;
  revision: number;
  outputKey?: string;
};
export function HtmlProjectFields({
  item,
  ariaPrefix = tr("프로젝트"),
  compact = false,
  staged = false,
  now,
  publication,
  revision,
  draft,
  disabled,
  change,
  discard,
  refresh,
  save,
}: {
  ariaPrefix?: string;
  compact?: boolean;
  staged?: boolean;
  now?: () => number;
  item: HtmlCuesheetUsage;
  publication?: HtmlGraphicPublication;
  revision: number;
  draft?: HtmlProjectDraft;
  disabled: boolean;
  change: (draft: HtmlProjectDraft) => void;
  discard: () => void;
  refresh: () => void;
  save: (item: HtmlCuesheetUsage, expectedRevision: number) => void;
}) {
  useLocale();
  const fieldScope = useId();
  const [fieldsOpen, setFieldsOpen] = useState(false);
  const fetchAsset = useHtmlAssets();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const shown = draft?.item ?? item;
  const latest = useRef({ shown, disabled, revision, draft, item });
  latest.current = { shown, disabled, revision, draft, item };
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    void revision;
    setSelected([]);
  }, [revision]);
  if (!publication)
    return <p role="status">{tr("HTML 게시본을 확인하고 있습니다.")}</p>;
  const doc = publication.document;
  const value = (usage: HtmlCuesheetUsage, fieldId: string, key: string) =>
    Object.hasOwn(usage.htmlInputs, fieldId)
      ? (usage.htmlInputs[fieldId] ?? "")
      : (doc.values[key] ?? "");
  const edit = (next: HtmlCuesheetUsage) => {
    setError("");
    const current = latest.current;
    if (current.disabled) return;
    change(
      current.draft
        ? { ...current.draft, item: next }
        : { base: current.item, item: next, revision: current.revision },
    );
  };
  const stale = !staged && !!draft && draft.revision !== revision;
  const changed = draft
    ? doc.fields
        .filter(
          (field) =>
            canonicalJson(value(draft.base, field.id, field.key)) !==
            canonicalJson(value(shown, field.id, field.key)),
        )
        .map((field) => ({
          id: `field:${field.id}`,
          label: field.label,
          base: value(draft.base, field.id, field.key),
          current: value(item, field.id, field.key),
          mine: value(shown, field.id, field.key),
          image: field.type === "image",
        }))
    : [];
  if (draft && draft.base.htmlStep !== shown.htmlStep)
    changed.push({
      id: "step",
      get label() {
        return tr("시작 단계");
      },
      base: draft.base.htmlStep,
      current: item.htmlStep,
      mine: shown.htmlStep,
      image: false,
    });
  const persist = async (next: HtmlCuesheetUsage, expectedRevision: number) => {
    if (disabled || busy) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError("");
    try {
      resolveHtmlCuesheetUsage(publication, next);
      await validateHtmlAiPreview(
        doc,
        next.htmlInputs,
        abort.signal,
        fetchAsset,
      );
      abort.signal.throwIfAborted();
      if (
        latest.current.disabled ||
        latest.current.revision !== revision ||
        canonicalJson(latest.current.shown) !== canonicalJson(shown)
      )
        throw new Error(
          "검사 중 프로젝트나 입력이 바뀌었습니다. 다시 확인하세요.",
        );
      save(next, expectedRevision);
    } catch (cause) {
      if (!abort.signal.aborted)
        setError(
          cause instanceof Error ? cause.message : "HTML 입력을 확인하세요.",
        );
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        setBusy(false);
      }
    }
  };
  const locked = disabled || busy;
  return (
    <div className="html-cue-fields">
      <HtmlControls
        now={now}
        document={doc}
        values={Object.fromEntries(
          doc.fields.map((f) => [f.key, value(shown, f.id, f.key)]),
        )}
        disabled={locked}
        change={(patch) =>
          edit({ ...shown, htmlInputs: { ...shown.htmlInputs, ...patch } })
        }
      />
      {compact && (
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={fieldsOpen}
          aria-controls={`${fieldScope}:fields`}
          onClick={() => setFieldsOpen((value) => !value)}
        >
          {tr("입력·시작 단계")}
        </Button>
      )}
      <div id={`${fieldScope}:fields`} hidden={compact && !fieldsOpen}>
        {doc.fields.map((field) => {
          const current = value(shown, field.id, field.key);
          const set = (next: HtmlValue) => {
            const current = latest.current.shown;
            edit({
              ...current,
              htmlInputs: { ...current.htmlInputs, [field.id]: next },
            });
          };
          if (field.type === "image")
            return (
              <ConnectedHtmlPhoto
                key={field.id}
                field={field}
                value={current}
                change={set}
                disabled={locked}
                scope="workspace"
                capability="playout.edit"
              />
            );
          const label = `${ariaPrefix} 입력 ${field.label}`;
          const fieldDomId = `${fieldScope}:${item.id}:${field.id}`;
          return (
            <div key={field.id}>
              <label htmlFor={fieldDomId}>{field.label}</label>
              {field.type === "boolean" ? (
                <input
                  id={fieldDomId}
                  aria-label={label}
                  type="checkbox"
                  checked={current === true}
                  disabled={locked}
                  onChange={(e) => set(e.target.checked)}
                />
              ) : field.type === "select" ? (
                <select
                  id={fieldDomId}
                  aria-label={label}
                  value={String(current)}
                  disabled={locked}
                  onChange={(e) => set(e.target.value)}
                >
                  {(field.options ?? []).map((option) => (
                    <option key={option}>{option}</option>
                  ))}
                </select>
              ) : (
                <HtmlValueInput
                  id={fieldDomId}
                  label={label}
                  field={field}
                  document={doc}
                  values={Object.fromEntries(
                    doc.fields.map((f) => [f.key, value(shown, f.id, f.key)]),
                  )}
                  type={
                    field.type === "number" || field.type === "color"
                      ? field.type
                      : "text"
                  }
                  value={String(current)}
                  disabled={locked}
                  multiline={field.type === "multiline"}
                  change={(next) =>
                    set(field.type === "number" ? Number(next) : next)
                  }
                />
              )}
            </div>
          );
        })}
        <label>
          {tr("시작 단계")}
          <select
            aria-label={tr("{{value0}} 시작 단계", { value0: ariaPrefix })}
            value={shown.htmlStep}
            disabled={locked}
            onChange={(e) => edit({ ...shown, htmlStep: e.target.value })}
          >
            {doc.steps.map((step) => (
              <option key={step.id} value={step.id}>
                {step.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {stale && (
        <div className="playout-field">
          <p role="alert">
            {tr(
              "프로젝트가 변경되었습니다. 현재 값과 비교해 적용할 입력을 선택하세요.",
            )}
          </p>
          {changed.map((row) => (
            <label key={row.id}>
              <input
                type="checkbox"
                aria-label={tr("{{value0}} 내 입력 선택", {
                  value0: row.label,
                })}
                checked={selected.includes(row.id)}
                disabled={locked}
                onChange={(e) =>
                  setSelected((old) =>
                    e.target.checked
                      ? [...old, row.id]
                      : old.filter((id) => id !== row.id),
                  )
                }
              />
              {row.label}
              <small>
                {tr(
                  "이전: {{value0}} / 현재:{{value1}}{{value2}} / 내 입력:{{value3}}{{value4}}",
                  {
                    value0: row.image ? tr("사진") : String(row.base),
                    value1: " ",
                    value2: row.image ? tr("사진") : String(row.current),
                    value3: " ",
                    value4: row.image ? tr("사진") : String(row.mine),
                  },
                )}
              </small>
            </label>
          ))}
          <Button
            variant="quiet"
            className="ui-tonal-action"
            disabled={locked || !selected.length}
            onClick={() => {
              const next = structuredClone(item);
              for (const id of selected)
                if (id === "step") next.htmlStep = shown.htmlStep;
                else {
                  const fieldId = id.slice(6);
                  if (Object.hasOwn(shown.htmlInputs, fieldId))
                    next.htmlInputs = {
                      ...next.htmlInputs,
                      [fieldId]: shown.htmlInputs[fieldId] as HtmlValue,
                    };
                  else delete next.htmlInputs[fieldId];
                }
              void persist(next, revision);
            }}
          >
            {tr("선택한 입력 프로젝트에 적용")}
          </Button>
        </div>
      )}
      {error && <p role="alert">{tr(error)}</p>}
      {draft && !staged && (
        <div className="playout-tools">
          <Button
            disabled={locked || stale}
            onClick={() => void persist(shown, draft.revision)}
          >
            {busy ? tr("입력 확인 중…") : tr("프로젝트에 입력 적용")}
          </Button>
          <Button variant="quiet" disabled={locked} onClick={discard}>
            {tr("초안 버리기")}
          </Button>
          <Button variant="quiet" disabled={locked} onClick={refresh}>
            {tr("최신 프로젝트 확인")}
          </Button>
        </div>
      )}
      <p className="playout-muted">
        {staged
          ? tr(
              "입력은 PVW에 먼저 반영됩니다. 갱신 또는 다음을 눌러 PGM에 적용하세요.",
            )
          : tr(
              "저장한 입력과 시작 단계는 다음 송출 준비에 사용합니다. 현재 출력은 별도 명령으로 바꿉니다.",
            )}
      </p>
    </div>
  );
}
