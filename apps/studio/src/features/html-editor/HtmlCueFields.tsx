import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import { useCueEditing } from "../cuesheet/CueEditing";
import { CueImageInput } from "../cuesheet/CueImageInput";
import { type Cue, usePrograms } from "../program/program-data";
import { useHtmlAssets } from "./HtmlAssetSource";
import { HtmlControls } from "./HtmlControls";
import { HtmlUsagePreview } from "./HtmlUsagePreview";
import { HtmlValueInput } from "./HtmlValueInput";
import { validateHtmlAiPreview } from "./html-ai-client";
import { type HtmlValue, htmlEditorPath } from "./html-graphic-document";
import { htmlPublication } from "./html-publication";
import "./html-cue.css";

type InputDraft = { inputs: Record<string, HtmlValue>; step: string };
const drafts = new Map<string, InputDraft>();
export const hasHtmlCueDraft = (prefix: string) =>
  [...drafts.keys()].some((key) => key.startsWith(`${prefix}:`));
export function HtmlCueFields({
  cue,
  entry,
  draftKey,
  editable,
  canPlace,
  onSaved,
}: {
  cue: Cue;
  entry: Cue["entries"][number];
  draftKey: string;
  editable: boolean;
  canPlace: boolean;
  onSaved: () => void;
}) {
  useLocale();
  const fetchAsset = useHtmlAssets();
  const { data } = usePrograms();
  const { commit } = useCueEditing();
  const publication = htmlPublication(data, entry.ref);
  const current = {
    inputs: entry.htmlInputs ?? {},
    step: entry.htmlStep ?? publication?.document.steps[0]?.id ?? "",
  };
  const [draft, setDraft] = useState<InputDraft>(() =>
    structuredClone(drafts.get(draftKey) ?? current),
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const latest = useRef({ entry, draft, editable, commit });
  latest.current = { entry, draft, editable, commit };
  useEffect(() => () => abort.current?.abort(), []);
  const values = editable ? draft : current;
  const dirty = JSON.stringify(draft) !== JSON.stringify(current);
  const change = (next: InputDraft) => {
    setDraft(next);
    if (JSON.stringify(next) === JSON.stringify(current))
      drafts.delete(draftKey);
    else drafts.set(draftKey, next);
    setError("");
  };
  const preview = (
    <HtmlUsagePreview
      entry={{ ...entry, htmlInputs: values.inputs, htmlStep: values.step }}
    />
  );
  if (!publication)
    return <p role="alert">{tr("연결된 HTML 게시본을 찾을 수 없습니다.")}</p>;
  const doc = publication.document;
  return (
    <div className="cue-work-fields html-cue-fields">
      {preview}
      <Dialog>
        <DialogTrigger asChild>
          <Button variant="ghost">{tr("미리보기 확대")}</Button>
        </DialogTrigger>
        <DialogContent className="cue-expanded-preview">
          <DialogHeader>
            <DialogTitle>{tr("HTML 그래픽 미리보기")}</DialogTitle>
            <DialogDescription>
              {tr("r{{value0}} 게시본과 이번 방송 입력으로 실행합니다.", {
                value0: entry.ref.revision,
              })}
            </DialogDescription>
          </DialogHeader>
          {preview}
        </DialogContent>
      </Dialog>
      <Link
        className="quiet-link"
        to={htmlEditorPath(entry.ref.graphicId)}
        search={{
          cue: cue.id,
          revision: `r${entry.ref.revision}`,
          fromCueWork: entry.id,
        }}
      >
        {tr("HTML 게시본 열기 · r{{value0}}", { value0: entry.ref.revision })}
      </Link>
      <label>
        {tr("소속 섹션")}
        <select
          value={entry.sectionId ?? ""}
          disabled={!canPlace}
          onChange={(e) =>
            commit({
              type: "place-entry",
              id: entry.id,
              sectionId: e.target.value,
            })
          }
        >
          {cue.sections?.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>
      </label>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!editable || busy) return;
          const controller = new AbortController();
          abort.current = controller;
          setBusy(true);
          setError("");
          try {
            await validateHtmlAiPreview(
              doc,
              draft.inputs,
              controller.signal,
              fetchAsset,
            );
            controller.signal.throwIfAborted();
            const now = latest.current;
            if (
              !now.editable ||
              JSON.stringify(now.entry) !== JSON.stringify(entry) ||
              JSON.stringify(now.draft) !== JSON.stringify(draft)
            )
              throw new Error(
                "검사 중 입력이나 게시본이 바뀌었습니다. 현재 입력을 다시 저장하세요.",
              );
            if (!now.commit({ type: "html-input", id: entry.id, ...draft }))
              throw new Error(
                "입력 형식과 시작 단계 또는 편집 권한을 확인하세요. 입력은 보존했습니다.",
              );
            drafts.delete(draftKey);
            onSaved();
          } catch (cause) {
            if (!controller.signal.aborted)
              setError(
                cause instanceof Error
                  ? cause.message
                  : "실행 검사를 완료하지 못했습니다.",
              );
          } finally {
            if (abort.current === controller) {
              abort.current = null;
              setBusy(false);
            }
          }
        }}
      >
        <HtmlControls
          document={doc}
          values={Object.fromEntries(
            doc.fields.map((f) => [
              f.key,
              values.inputs[f.id] ?? doc.values[f.key] ?? "",
            ]),
          )}
          disabled={!editable || busy}
          change={(patch) =>
            change({ ...draft, inputs: { ...draft.inputs, ...patch } })
          }
        />
        {doc.fields.map((field) => {
          const value = values.inputs[field.id] ?? doc.values[field.key] ?? "";
          const set = (value: HtmlValue) =>
            change({
              ...draft,
              inputs: { ...draft.inputs, [field.id]: value },
            });
          const id = `html-cue-${field.id}`;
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
                  {editable && (
                    <CueImageInput
                      image={field.label}
                      imageSource={String(value)}
                      onChange={(picture) => set(picture.imageSource ?? "")}
                    />
                  )}
                </>
              ) : field.type === "boolean" ? (
                <input
                  id={id}
                  type="checkbox"
                  checked={value === true}
                  disabled={!editable}
                  onChange={(e) => set(e.target.checked)}
                />
              ) : field.type === "select" ? (
                <select
                  id={id}
                  value={String(value)}
                  disabled={!editable}
                  onChange={(e) => set(e.target.value)}
                >
                  {field.options?.map((o) => (
                    <option key={o}>{o}</option>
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
                      values.inputs[f.id] ?? doc.values[f.key],
                    ]),
                  )}
                  type={
                    field.type === "number" || field.type === "color"
                      ? field.type
                      : "text"
                  }
                  value={String(value)}
                  disabled={!editable || busy}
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
            value={values.step}
            disabled={!editable}
            onChange={(e) => change({ ...draft, step: e.target.value })}
          >
            {doc.steps.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        {busy && (
          <p role="status">
            {tr("이번 입력으로 단계 실행을 검사하고 있습니다.")}
          </p>
        )}
        {error && <p role="alert">{tr(error)}</p>}
        {editable && (
          <div className="cue-work-form-actions">
            <span>{dirty ? tr("저장하지 않은 입력") : tr("저장됨")}</span>
            <Button
              type="button"
              variant="outline"
              disabled={!dirty}
              onClick={() => {
                setDraft(structuredClone(current));
                drafts.delete(draftKey);
                setError("");
              }}
            >
              {tr("변경 취소")}
            </Button>
            <Button type="submit" disabled={!dirty || busy}>
              {tr("입력 저장")}
            </Button>
          </div>
        )}
      </form>
    </div>
  );
}
