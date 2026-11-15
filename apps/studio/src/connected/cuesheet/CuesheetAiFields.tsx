import {
  type CuesheetItem,
  type HtmlValue,
  type ImageSource,
  isCuesheetGraphic,
  isCuesheetHtml,
} from "@webcg/contracts";
import { CueFieldPage } from "../../features/cuesheet/CueFieldPage";
import { HtmlPlayback } from "../../features/html-editor/HtmlPlayback";
import { HtmlValueInput } from "../../features/html-editor/HtmlValueInput";
import { tr, useLocale } from "../../i18n";
import type { CuesheetRecord, GraphicApi } from "../../services/api";
import { ConnectedHtmlPhoto } from "../html-editor/HtmlPhoto";
import { CuesheetGraphicPreview } from "./CuesheetGraphicPreview";
import { CuesheetImageField } from "./CuesheetImageField";
import type { CueAiPublications } from "./cuesheet-ai-draft";

export function CuesheetAiFields({
  api,
  record,
  item,
  publications,
  disabled,
  change,
}: {
  api: GraphicApi;
  record: CuesheetRecord;
  item: CuesheetItem;
  publications: CueAiPublications;
  disabled: boolean;
  change: (item: CuesheetItem, group?: string) => void;
}) {
  useLocale();
  if (isCuesheetGraphic(item)) {
    const ref = item.instance.definitionRef,
      pub = publications.native.get(`${ref.id}@${ref.revision}`);
    if (!pub) return <p role="status">{tr("고정 게시본을 불러오는 중…")}</p>;
    const set = (id: string, value: string | ImageSource | undefined) => {
      const values = new Map(Object.entries(item.data.values));
      if (value === undefined) values.delete(id);
      else values.set(id, value);
      change(
        { ...item, data: { ...item.data, values: Object.fromEntries(values) } },
        `${item.id}:${id}`,
      );
    };
    return (
      <>
        <CuesheetGraphicPreview
          api={api}
          record={record}
          selected={item.id}
          drafts={{}}
          publications={publications.native}
        />
        <CueFieldPage
          key={item.id}
          fields={pub.definition.base.fields}
          extraControls
          label={tr("초안 방송 입력")}
        >
          {(field) =>
            field.type === "image" ? (
              <CuesheetImageField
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
                onChange={(value) => set(field.id, value)}
              />
            ) : (
              <div>
                <label htmlFor={`ai-field-${field.id}`}>{field.label}</label>
                <textarea
                  id={`ai-field-${field.id}`}
                  aria-label={tr("초안 문구 {{value0}}", {
                    value0: field.label,
                  })}
                  value={
                    typeof item.data.values[field.id] === "string"
                      ? (item.data.values[field.id] as string)
                      : (field.default ?? "")
                  }
                  maxLength={10000}
                  disabled={disabled}
                  onChange={(e) => set(field.id, e.target.value)}
                />
              </div>
            )
          }
        </CueFieldPage>
      </>
    );
  }
  if (isCuesheetHtml(item)) {
    const pub = publications.html.get(`${item.ref.id}@${item.ref.revision}`);
    if (!pub) return <p role="status">{tr("HTML 게시본을 불러오는 중…")}</p>;
    const doc = pub.document,
      values = Object.fromEntries([
        ...Object.entries(doc.values),
        ...doc.fields
          .filter((field) => Object.hasOwn(item.htmlInputs, field.id))
          .map((field) => [field.key, item.htmlInputs[field.id]]),
      ]);
    return (
      <>
        <div className="cue-ai-html-preview">
          <HtmlPlayback doc={doc} values={values} step={item.htmlStep} />
        </div>
        <CueFieldPage
          key={item.id}
          fields={doc.fields}
          extraControls
          label={tr("초안 방송 입력")}
        >
          {(field) => {
            const value =
                item.htmlInputs[field.id] ?? doc.values[field.key] ?? "",
              id = `ai-html-field-${field.id}`,
              set = (value: HtmlValue) =>
                change(
                  {
                    ...item,
                    htmlInputs: Object.fromEntries([
                      ...Object.entries(item.htmlInputs),
                      [field.id, value],
                    ]),
                  },
                  `${item.id}:${field.id}`,
                );
            return (
              <div>
                <label htmlFor={id}>{field.label}</label>
                {field.type === "image" ? (
                  <ConnectedHtmlPhoto
                    field={field}
                    value={value}
                    change={set}
                    disabled={disabled}
                    scope="workspace"
                    capability="cuesheet.edit"
                  />
                ) : field.type === "boolean" ? (
                  <input
                    id={id}
                    type="checkbox"
                    checked={value === true}
                    disabled={disabled}
                    onChange={(e) => set(e.target.checked)}
                  />
                ) : field.type === "select" ? (
                  <select
                    id={id}
                    value={String(value)}
                    disabled={disabled}
                    onChange={(e) => set(e.target.value)}
                  >
                    {field.options?.map((option) => (
                      <option key={option}>{option}</option>
                    ))}
                  </select>
                ) : (
                  <HtmlValueInput
                    id={id}
                    field={field}
                    document={doc}
                    values={Object.fromEntries(
                      doc.fields.map((f) => [
                        f.key,
                        item.htmlInputs[f.id] ?? doc.values[f.key],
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
                      set(field.type === "number" ? Number(next) : next)
                    }
                  />
                )}
              </div>
            );
          }}
        </CueFieldPage>
        <label>
          {tr("시작 단계")}
          <select
            aria-label={tr("초안 시작 단계")}
            value={item.htmlStep}
            disabled={disabled}
            onChange={(e) => change({ ...item, htmlStep: e.target.value })}
          >
            {doc.steps.map((step) => (
              <option key={step.id} value={step.id}>
                {step.label}
              </option>
            ))}
          </select>
        </label>
      </>
    );
  }
  return null;
}
