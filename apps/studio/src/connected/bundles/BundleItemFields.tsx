import {
  type CuesheetItem,
  type GraphicPublication,
  type HtmlGraphicPublication,
  htmlPublicationSchema,
  type ImageSource,
  isCuesheetGraphic,
  isCuesheetHtml,
  isCuesheetSection,
  parseGraphicPublication,
  resolveHtmlCuesheetUsage,
} from "@webcg/contracts";
import { useEffect, useState } from "react";
import { UsagePreview } from "../../components/UsagePreview";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { HtmlGraphicPreview } from "../../features/html-editor/HtmlGraphicPreview";
import { HtmlValueInput } from "../../features/html-editor/HtmlValueInput";
import type { HtmlValue } from "../../features/html-editor/html-graphic-document";
import { tr, useLocale } from "../../i18n";
import { type GraphicApi, messageFor } from "../../services/api";
import { CuesheetImageField } from "../cuesheet/CuesheetImageField";
import { ConnectedHtmlPhoto } from "../html-editor/HtmlPhoto";
import { BundleItemAdjustments } from "./BundleItemAdjustments";

/** Edits only this recipe's values. Published graphics and existing cues are untouched. */
export function BundleItemFields({
  api,
  item,
  disabled,
  change,
  onBusyChange,
  invalidChange,
  adjustmentView,
  adjustmentViewChange,
}: {
  api: GraphicApi;
  item: CuesheetItem;
  disabled: boolean;
  change: (update: (current: CuesheetItem) => CuesheetItem) => void;
  onBusyChange: (busy: boolean) => void;
  invalidChange: (id: string, invalid: boolean) => void;
  adjustmentView?: { nodeId: string; open: boolean };
  adjustmentViewChange: (
    id: string,
    patch: { nodeId?: string; open?: boolean },
  ) => void;
}) {
  useLocale();
  const [native, setNative] = useState<GraphicPublication | null>(null);
  const [html, setHtml] = useState<HtmlGraphicPublication | null>(null);
  const [loading, setLoading] = useState(!isCuesheetSection(item));
  const [photoBusy, setPhotoBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const kind = isCuesheetSection(item)
    ? "section"
    : isCuesheetHtml(item)
      ? "html"
      : "native";
  const ref = isCuesheetHtml(item)
    ? item.ref
    : isCuesheetGraphic(item)
      ? item.instance.definitionRef
      : null;
  const graphicId = ref?.id,
    revision = ref?.revision;
  useEffect(() => {
    onBusyChange(loading || photoBusy);
  }, [loading, photoBusy, onBusyChange]);
  useEffect(() => () => onBusyChange(false), [onBusyChange]);
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setNative(null);
    setHtml(null);
    setError("");
    if (!graphicId || !revision) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const path =
      kind === "html"
        ? `/html-publications/${encodeURIComponent(graphicId)}/revisions/${revision}`
        : `/publications/${encodeURIComponent(graphicId)}/revisions/${revision}`;
    void api
      .request(path, { signal: abort.signal })
      .then((raw) => {
        if (kind === "html") {
          const publication = htmlPublicationSchema.parse(raw);
          if (
            publication.workspaceId !== api.workspace ||
            publication.id !== graphicId ||
            publication.revision !== revision
          )
            throw Error("invalid_response");
          if (!abort.signal.aborted) setHtml(publication);
        } else {
          const publication = parseGraphicPublication(raw);
          if (
            publication.workspaceId !== api.workspace ||
            publication.definition.id !== graphicId ||
            publication.definition.revision !== revision
          )
            throw Error("invalid_response");
          if (!abort.signal.aborted) setNative(publication);
        }
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(messageFor(cause));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, kind, graphicId, revision, attempt]);

  const setNativeValue = (id: string, value?: string | ImageSource) =>
    change((current) => {
      if (!isCuesheetGraphic(current)) return current;
      const values = { ...current.data.values };
      if (value === undefined) delete values[id];
      else values[id] = value;
      return { ...current, data: { ...current.data, values } };
    });
  const setHtmlValue = (id: string, value?: HtmlValue) =>
    change((current) => {
      if (!isCuesheetHtml(current)) return current;
      const htmlInputs = { ...current.htmlInputs };
      if (value === undefined) delete htmlInputs[id];
      else htmlInputs[id] = value;
      return { ...current, htmlInputs };
    });
  let previewError = "";
  let resolved: ReturnType<typeof resolveHtmlCuesheetUsage> | null = null;
  if (html && isCuesheetHtml(item)) {
    try {
      resolved = resolveHtmlCuesheetUsage(html, item);
    } catch (cause) {
      previewError =
        cause instanceof Error ? cause.message : "입력을 확인하세요.";
    }
  }
  return (
    <section
      className="bundle-item-fields cue-work-fields"
      aria-label={tr("묶음 항목 내용 편집")}
    >
      <h3>
        {item.title} ·{" "}
        {kind === "section"
          ? tr("섹션")
          : kind === "html"
            ? "HTML"
            : tr("정적")}
      </h3>
      <label htmlFor={`bundle-item-name-${item.id}`}>
        {tr("항목 이름")}
        <Input
          id={`bundle-item-name-${item.id}`}
          aria-label={tr("묶음 항목 이름")}
          value={item.title}
          maxLength={160}
          disabled={disabled}
          onChange={(e) =>
            change((current) => ({ ...current, title: e.target.value }))
          }
        />
      </label>
      {loading && <p role="status">{tr("고정 게시본을 확인하는 중…")}</p>}
      {error && (
        <p role="alert">
          {tr(error)}
          <Button
            variant="outline"
            disabled={disabled || loading}
            onClick={() => retry((n) => n + 1)}
          >
            {tr("게시본 다시 확인")}
          </Button>
        </p>
      )}
      {native && isCuesheetGraphic(item) && (
        <>
          <div className="graphic-preview bundle-item-preview">
            <UsagePreview
              api={api}
              blocks={[{ id: item.id, usage: item }]}
              publications={new Map([[`${graphicId}@${revision}`, native]])}
              label={tr("묶음 항목 미리보기")}
            />
          </div>
          {native.definition.base.fields.map((field) =>
            field.type === "image" ? (
              <CuesheetImageField
                key={field.id}
                api={api}
                label={field.label}
                required={field.required}
                source={
                  typeof item.data.values[field.id] === "object"
                    ? (item.data.values[field.id] as ImageSource)
                    : field.default
                }
                selected={Object.hasOwn(item.data.values, field.id)}
                disabled={disabled}
                writeCapability="draft.edit"
                onChange={(value) => setNativeValue(field.id, value)}
              />
            ) : (
              <div key={field.id}>
                <label htmlFor={`bundle-field-${item.id}-${field.id}`}>
                  {field.label}
                </label>
                <textarea
                  id={`bundle-field-${item.id}-${field.id}`}
                  aria-label={tr("방송 문구 {{value0}}", {
                    value0: field.label,
                  })}
                  rows={2}
                  disabled={disabled}
                  value={
                    typeof item.data.values[field.id] === "string"
                      ? (item.data.values[field.id] as string)
                      : typeof field.default === "string"
                        ? field.default
                        : ""
                  }
                  onChange={(e) => setNativeValue(field.id, e.target.value)}
                />
                <Button
                  variant="ghost"
                  disabled={
                    disabled || !Object.hasOwn(item.data.values, field.id)
                  }
                  onClick={() => setNativeValue(field.id)}
                >
                  {tr("{{value0}}{{value1}} 기본값 사용", {
                    value0: " ",
                    value1: field.label,
                  })}
                </Button>
              </div>
            ),
          )}
          {!native.definition.base.fields.length && (
            <p>{tr("공개 입력 필드가 없습니다.")}</p>
          )}
          <BundleItemAdjustments
            api={api}
            publication={native}
            item={item}
            disabled={disabled}
            invalidChange={invalidChange}
            view={adjustmentView}
            viewChange={adjustmentViewChange}
            change={(update) =>
              change((current) =>
                isCuesheetGraphic(current) ? update(current) : current,
              )
            }
          />
        </>
      )}
      {html && isCuesheetHtml(item) && (
        <>
          {resolved && (
            <div className="graphic-preview bundle-item-preview">
              <HtmlGraphicPreview
                compact
                guides={false}
                doc={{ ...resolved.document, values: resolved.values }}
                step={resolved.step}
                label={tr("묶음 HTML 항목 미리보기")}
              />
            </div>
          )}
          {previewError && (
            <p role="alert">
              {tr("미리보기 입력 확인 · {{value0}}", { value0: previewError })}
            </p>
          )}
          {html.document.fields.map((field) => {
            const value =
              item.htmlInputs[field.id] ??
              html.document.values[field.key] ??
              "";
            const id = `bundle-field-${item.id}-${field.id}`;
            return (
              <div key={field.id}>
                <label htmlFor={id}>{field.label}</label>
                {field.type === "image" ? (
                  <>
                    <Input
                      id={id}
                      readOnly
                      value={value ? "이미지 선택됨" : "이미지 없음"}
                    />
                    <ConnectedHtmlPhoto
                      field={field}
                      value={value}
                      disabled={disabled}
                      change={(value) => setHtmlValue(field.id, value)}
                      scope="workspace"
                      capability="draft.edit"
                      onBusyChange={setPhotoBusy}
                    />
                  </>
                ) : field.type === "boolean" ? (
                  <input
                    id={id}
                    type="checkbox"
                    disabled={disabled}
                    checked={value === true}
                    onChange={(e) => setHtmlValue(field.id, e.target.checked)}
                  />
                ) : field.type === "select" ? (
                  <select
                    id={id}
                    disabled={disabled}
                    value={String(value)}
                    onChange={(e) => setHtmlValue(field.id, e.target.value)}
                  >
                    {field.options?.map((option) => (
                      <option key={option}>{option}</option>
                    ))}
                  </select>
                ) : (
                  <HtmlValueInput
                    id={id}
                    field={field}
                    document={html.document}
                    values={Object.fromEntries(
                      html.document.fields.map((f) => [
                        f.key,
                        item.htmlInputs[f.id] ?? html.document.values[f.key],
                      ]),
                    )}
                    type={
                      field.type === "number" || field.type === "color"
                        ? field.type
                        : "text"
                    }
                    value={String(value)}
                    disabled={disabled}
                    multiline={field.type === "multiline"}
                    change={(next) =>
                      setHtmlValue(
                        field.id,
                        field.type === "number" ? Number(next) : next,
                      )
                    }
                  />
                )}
                <Button
                  variant="ghost"
                  disabled={
                    disabled ||
                    photoBusy ||
                    !Object.hasOwn(item.htmlInputs, field.id)
                  }
                  onClick={() => setHtmlValue(field.id)}
                >
                  {tr("{{value0}} 기본값 사용", { value0: field.label })}
                </Button>
              </div>
            );
          })}
          <label>
            {tr("시작 단계")}
            <select
              aria-label={tr("묶음 시작 단계")}
              value={item.htmlStep}
              disabled={disabled}
              onChange={(e) =>
                change((current) =>
                  isCuesheetHtml(current)
                    ? { ...current, htmlStep: e.target.value }
                    : current,
                )
              }
            >
              {html.document.steps.map((step) => (
                <option key={step.id} value={step.id}>
                  {step.label}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      <small>
        {tr(
          "묶음에 보관할 입력입니다. 새 버전 저장 후 큐시트에 담아 사용합니다.",
        )}
      </small>
    </section>
  );
}
