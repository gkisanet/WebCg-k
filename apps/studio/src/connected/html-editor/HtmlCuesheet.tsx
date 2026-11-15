import { Link } from "@tanstack/react-router";
import {
  type HtmlCuesheetUsage,
  type HtmlGraphicPublication,
  htmlPublicationSchema,
  resolveHtmlCuesheetUsage,
} from "@webcg/contracts";
import { ArrowUpRight, Maximize2 } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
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
import { CueFieldPage } from "../../features/cuesheet/CueFieldPage";
import { useHtmlAssets } from "../../features/html-editor/HtmlAssetSource";
import { HtmlControls } from "../../features/html-editor/HtmlControls";
import { HtmlPlayback } from "../../features/html-editor/HtmlPlayback";
import { HtmlValueInput } from "../../features/html-editor/HtmlValueInput";
import { validateHtmlAiPreview } from "../../features/html-editor/html-ai-client";
import {
  type HtmlValue,
  htmlEditorPath,
} from "../../features/html-editor/html-graphic-document";
import { tr, useLocale } from "../../i18n";
import {
  type CuesheetRecord,
  cuesheetMessageFor,
  type GraphicApi,
} from "../../services/api";
import { canInsert, type GraphicInsertion } from "../cuesheet/cuesheet-library";
import { ConnectedHtmlPhoto } from "./HtmlPhoto";
import {
  htmlChangedInputs,
  htmlReviewTarget,
  reviewHtmlInput,
} from "./html-cuesheet-input";
import "../../features/html-editor/html-cue.css";

export type HtmlCueDraft = { base: CuesheetRecord; item: HtmlCuesheetUsage };
export type HtmlInsertion = GraphicInsertion;
export function htmlEntry(
  publication: HtmlGraphicPublication,
  base: CuesheetRecord,
  id: string,
  title: string,
): HtmlCuesheetUsage {
  return {
    schemaVersion: 1,
    kind: "html",
    workspaceId: base.cuesheet.workspaceId,
    cuesheetId: base.cuesheet.id,
    id,
    revision: 1,
    title,
    parentId: null,
    ref: { id: publication.id, revision: publication.revision },
    htmlInputs: {},
    htmlStep: publication.document.steps[0]?.id ?? "",
  };
}
function usePublication(
  api: GraphicApi,
  ref: { id: string; revision: number },
) {
  const [publication, setPublication] = useState<HtmlGraphicPublication | null>(
      null,
    ),
    [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    setPublication(null);
    setError("");
    void api
      .request(
        `/html-publications/${encodeURIComponent(ref.id)}/revisions/${ref.revision}`,
        { signal: abort.signal },
      )
      .then(htmlPublicationSchema.parse)
      .then((value) => {
        if (
          value.workspaceId !== api.workspace ||
          value.id !== ref.id ||
          value.revision !== ref.revision
        )
          throw new Error("invalid_response");
        if (!abort.signal.aborted) setPublication(value);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(cuesheetMessageFor(e));
      });
    return () => abort.abort();
  }, [api, ref.id, ref.revision]);
  return { publication, error };
}

export function HtmlSubmittedUsage({
  api,
  item,
}: {
  api: GraphicApi;
  item: HtmlCuesheetUsage;
}) {
  useLocale();
  const { publication, error } = usePublication(api, item.ref);
  if (!publication)
    return (
      <p role={error ? "alert" : "status"}>
        {error || tr("HTML 제출본을 불러오는 중…")}
      </p>
    );
  try {
    const resolved = resolveHtmlCuesheetUsage(publication, item);
    return (
      <>
        <HtmlPlayback
          doc={resolved.document}
          values={resolved.values}
          step={resolved.step}
        />
        <details>
          <summary>{tr("제출 당시 입력 확인")}</summary>
          <p>
            {tr("시작 단계 ·{{value0}}{{value1}}", {
              value0: " ",
              value1: resolved.document.steps.find(
                (s) => s.id === resolved.step,
              )?.label,
            })}
          </p>
          <dl>
            {resolved.document.fields.map((field) => (
              <div key={field.id}>
                <dt>{field.label}</dt>
                <dd>
                  {field.type === "image"
                    ? tr("사진 · 위 미리보기에서 확인")
                    : String(resolved.values[field.key] ?? "")}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      </>
    );
  } catch (cause) {
    return (
      <p role="alert">
        {cause instanceof Error
          ? cause.message
          : tr("HTML 제출 입력을 확인하세요.")}
      </p>
    );
  }
}

/** Mirrors HtmlCueFields: same type controls, start-step picker and runtime preview. */
export function HtmlCuesheetFields({
  api,
  record,
  item,
  draft,
  remote,
  disabled,
  change,
  save,
  review,
  adopt,
  discard,
  place,
  renderPreview,
}: {
  api: GraphicApi;
  record: CuesheetRecord;
  item: HtmlCuesheetUsage;
  draft?: HtmlCueDraft;
  remote: CuesheetRecord | null;
  disabled: boolean;
  change: (item: HtmlCuesheetUsage) => void;
  save: (draft: HtmlCueDraft) => Promise<boolean>;
  review: (draft: HtmlCueDraft) => Promise<boolean>;
  adopt: () => void;
  discard: () => void;
  place: (sectionId: string) => void;
  renderPreview?: (tools: ReactNode) => ReactNode;
}) {
  useLocale();
  const fetchAsset = useHtmlAssets();
  const { publication, error: loadError } = usePublication(api, item.ref);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [reviewKeys, setReviewKeys] = useState<string[]>([]);
  const [reviewStep, setReviewStep] = useState(false);
  useEffect(() => {
    void remote;
    setReviewKeys([]);
    setReviewStep(false);
  }, [remote]);
  const controller = useRef<AbortController | null>(null);
  const shown = draft?.item ?? item;
  const latest = useRef({ shown, disabled, remote });
  latest.current = { shown, disabled, remote };
  useEffect(() => () => controller.current?.abort(), []);
  if (!publication)
    return (
      <p role={loadError ? "alert" : "status"}>
        {loadError || tr("HTML 게시본을 불러오는 중…")}
      </p>
    );
  const doc = publication.document;
  const persist = async (next: HtmlCueDraft, reviewed = false) => {
    if (disabled || busy) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError("");
    try {
      resolveHtmlCuesheetUsage(publication, next.item);
      await validateHtmlAiPreview(
        doc,
        next.item.htmlInputs,
        abort.signal,
        fetchAsset,
      );
      abort.signal.throwIfAborted();
      if (
        latest.current.disabled ||
        JSON.stringify(latest.current.shown) !== JSON.stringify(shown) ||
        (reviewed && latest.current.remote !== remote)
      )
        throw new Error(
          "검사 중 항목이나 입력이 바뀌었습니다. 입력을 다시 확인하세요.",
        );
      if (!(await (reviewed ? review(next) : save(next))))
        throw new Error(
          "저장 결과와 최신 항목을 확인하세요. 입력 초안은 유지됩니다.",
        );
    } catch (cause) {
      if (!abort.signal.aborted)
        setError(
          cause instanceof Error ? cause.message : "저장하지 못했습니다.",
        );
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        setBusy(false);
      }
    }
  };
  const values = Object.fromEntries([
    ...Object.entries(doc.values),
    ...doc.fields
      .filter((field) => Object.hasOwn(shown.htmlInputs, field.id))
      .map((field) => [field.key, shown.htmlInputs[field.id] as HtmlValue]),
  ]);
  const preview = (
    <HtmlPlayback doc={doc} values={values} step={shown.htmlStep} />
  );
  let sectionId = "";
  for (const entry of record.items) {
    if ("kind" in entry && entry.kind === "section") sectionId = entry.id;
    if (entry.id === item.id) break;
  }
  const tools = (
    <>
      <Link
        className="quiet-link"
        aria-label={tr("HTML 게시본 열기")}
        title={tr("HTML 게시본 열기 · r{{value0}}", {
          value0: item.ref.revision,
        })}
        to={htmlEditorPath(item.ref.id)}
        search={{
          workspace: api.workspace,
          cue: record.cuesheet.id,
          revision: `r${item.ref.revision}`,
          fromCueWork: item.id,
        }}
      >
        <ArrowUpRight size={16} />
      </Link>
      <label>
        <span className="sr-only">{tr("소속 섹션")}</span>
        <select
          aria-label={tr("소속 섹션")}
          value={sectionId}
          disabled={disabled || busy}
          onChange={(e) => place(e.target.value)}
        >
          {record.items
            .filter((entry) => "kind" in entry && entry.kind === "section")
            .map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.title}
              </option>
            ))}
        </select>
      </label>
      <label>
        <span className="sr-only">{tr("시작 단계")}</span>
        <select
          aria-label={tr("시작 단계")}
          title={tr("방송 시작 단계")}
          value={shown.htmlStep}
          disabled={disabled || busy}
          onChange={(e) => change({ ...shown, htmlStep: e.target.value })}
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
  return (
    <div className="cue-work-fields html-cue-fields">
      {renderPreview ? (
        renderPreview(tools)
      ) : (
        <>
          <div className="html-cue-preview">{preview}</div>
          <div className="html-cue-tools">
            <Dialog>
              <DialogTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("HTML 미리보기 확대")}
                  title={tr("HTML 미리보기 확대")}
                >
                  <Maximize2 size={15} />
                </Button>
              </DialogTrigger>
              <DialogContent className="cue-expanded-preview">
                <DialogHeader>
                  <DialogTitle>{tr("HTML 그래픽 미리보기")}</DialogTitle>
                  <DialogDescription>
                    {tr("r{{value0}} 게시본과 이번 방송 입력으로 실행합니다.", {
                      value0: item.ref.revision,
                    })}
                  </DialogDescription>
                </DialogHeader>
                {preview}
              </DialogContent>
            </Dialog>
            {tools}
          </div>
        </>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (draft) void persist(draft);
        }}
      >
        <HtmlControls
          document={doc}
          values={values}
          disabled={disabled || busy}
          change={(patch) =>
            change({ ...shown, htmlInputs: { ...shown.htmlInputs, ...patch } })
          }
        />
        <CueFieldPage
          fields={doc.fields}
          extraControls
          label={draft ? tr("방송 입력 · 미저장") : tr("방송 입력")}
        >
          {(field) => {
            const value =
              shown.htmlInputs[field.id] ?? doc.values[field.key] ?? "";
            const set = (value: HtmlValue) =>
              change({
                ...shown,
                htmlInputs: { ...shown.htmlInputs, [field.id]: value },
              });
            const id = `html-cue-${field.id}`,
              locked = disabled || busy;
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
                      change={set}
                      disabled={locked}
                      scope="workspace"
                      capability="cuesheet.edit"
                    />
                  </>
                ) : field.type === "boolean" ? (
                  <input
                    id={id}
                    type="checkbox"
                    checked={value === true}
                    disabled={locked}
                    onChange={(e) => set(e.target.checked)}
                  />
                ) : field.type === "select" ? (
                  <select
                    id={id}
                    value={String(value)}
                    disabled={locked}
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
                        shown.htmlInputs[f.id] ?? doc.values[f.key],
                      ]),
                    )}
                    type={
                      field.type === "number" || field.type === "color"
                        ? field.type
                        : "text"
                    }
                    value={String(value)}
                    disabled={locked}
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
        {busy && (
          <p role="status">
            {tr("이번 입력으로 단계 실행을 검사하고 있습니다.")}
          </p>
        )}
        {error && <p role="alert">{tr(error)}</p>}
        {api.allowed("cuesheet.edit") && (
          <div className="cue-work-form-actions">
            <span>{draft ? tr("저장하지 않은 입력") : tr("저장됨")}</span>
            <Button
              type="button"
              variant="outline"
              disabled={!draft || disabled || busy}
              onClick={discard}
            >
              {tr("변경 취소")}
            </Button>
            <Button type="submit" disabled={!draft || disabled || busy}>
              {tr("입력 저장")}
            </Button>
          </div>
        )}
      </form>
      {remote && draft && (
        <section
          className="connected-cue-conflict"
          aria-label={tr("HTML 입력 변경 비교")}
        >
          <h3>{tr("최신 저장본과 비교")}</h3>
          <p>
            {tr(
              "선택한 입력만 다시 저장합니다. 선택하지 않은 입력은 서버 값을 사용합니다.",
            )}
          </p>
          {htmlChangedInputs(draft).map((key) => {
            const field = doc.fields.find((f) => f.id === key);
            const server = remote.items.find((i) => i.id === item.id);
            const serverValue =
              server && "kind" in server && server.kind === "html"
                ? server.htmlInputs[key]
                : undefined;
            const display = (value: HtmlValue | undefined) =>
              field?.type === "image"
                ? value
                  ? "사진 선택됨"
                  : "게시본 기본 사진"
                : value === undefined
                  ? "게시본 기본값"
                  : String(value);
            return (
              <div className="connected-cue-comparison" key={key}>
                <label>
                  <input
                    type="checkbox"
                    aria-label={tr("{{value0}} 변경 선택", {
                      value0: field?.label ?? key,
                    })}
                    checked={reviewKeys.includes(key)}
                    disabled={
                      disabled || busy || !htmlReviewTarget(draft, remote)
                    }
                    onChange={(e) =>
                      setReviewKeys((old) =>
                        e.target.checked
                          ? [...old, key]
                          : old.filter((k) => k !== key),
                      )
                    }
                  />
                  {field?.label ?? tr("방송 입력")}
                </label>
                <span>
                  {tr("서버 · {{value0}}", { value0: display(serverValue) })}
                </span>
                <span>
                  {tr("내 입력 · {{value0}}", {
                    value0: display(draft.item.htmlInputs[key]),
                  })}
                </span>
              </div>
            );
          })}
          {draft.item.htmlStep !== item.htmlStep && (
            <label>
              <input
                type="checkbox"
                aria-label={tr("시작 단계 변경 선택")}
                checked={reviewStep}
                disabled={disabled || busy || !htmlReviewTarget(draft, remote)}
                onChange={(e) => setReviewStep(e.target.checked)}
              />
              {tr("시작 단계 · 내 선택")}{" "}
              {doc.steps.find((s) => s.id === draft.item.htmlStep)?.label}
              {tr(" / 서버")}{" "}
              {doc.steps.find(
                (s) => s.id === htmlReviewTarget(draft, remote)?.htmlStep,
              )?.label ?? tr("항목 확인 필요")}
            </label>
          )}
          {!htmlReviewTarget(draft, remote) && (
            <p role="alert">
              {tr(
                "항목 구조 또는 게시본이 바뀌었습니다. 입력을 보관해 두고 최신 저장본에서 다시 수정해 주세요.",
              )}
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={disabled || busy}
            onClick={adopt}
          >
            {tr("이 항목은 서버 입력 사용")}
          </Button>
          <Button
            type="button"
            disabled={
              disabled ||
              busy ||
              (!reviewKeys.length && !reviewStep) ||
              !htmlReviewTarget(draft, remote)
            }
            onClick={() => {
              const next = reviewHtmlInput(
                draft,
                remote,
                reviewKeys,
                reviewStep,
              );
              if (next) void persist(next, true);
            }}
          >
            {tr("선택 입력 다시 저장")}
          </Button>
        </section>
      )}
    </div>
  );
}

export function HtmlCuesheetInsert({
  api,
  edit,
  remote,
  disabled,
  pending,
  change,
  save,
  close,
  recovery,
}: {
  api: GraphicApi;
  edit: HtmlInsertion;
  remote: CuesheetRecord | null;
  disabled: boolean;
  pending: boolean;
  change: (title: string) => void;
  save: (
    edit: HtmlInsertion,
    publication: HtmlGraphicPublication,
  ) => Promise<boolean>;
  close: () => void;
  recovery: ReactNode;
}) {
  useLocale();
  const fetchAsset = useHtmlAssets();
  const { publication, error: loadError } = usePublication(api, edit.ref);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const latest = useRef(edit);
  latest.current = edit;
  useEffect(() => () => controller.current?.abort(), []);
  const execute = async (chosen: HtmlInsertion) => {
    if (!publication || busy || disabled) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError("");
    try {
      await validateHtmlAiPreview(
        publication.document,
        {},
        abort.signal,
        fetchAsset,
      );
      abort.signal.throwIfAborted();
      if (
        JSON.stringify(latest.current.ref) !== JSON.stringify(chosen.ref) ||
        latest.current.title !== chosen.title ||
        !api.allowed("cuesheet.edit")
      )
        throw new Error("선택한 게시본과 항목 이름을 다시 확인하세요.");
      await save(chosen, publication);
    } catch (e) {
      if (!abort.signal.aborted)
        setError(e instanceof Error ? e.message : "추가하지 못했습니다.");
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        setBusy(false);
      }
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending && !busy) close();
      }}
    >
      <DialogContent className="cue-work-dialog connected-cue-insert-dialog">
        <DialogHeader>
          <DialogTitle>{tr("그래픽 담기")}</DialogTitle>
          <DialogDescription>
            {tr(
              "선택한 섹션 끝에 독립된 HTML 그래픽으로 추가합니다. 문구와 사진은 담은 뒤 입력하세요.",
            )}
          </DialogDescription>
        </DialogHeader>
        <p>
          {tr("담을 섹션:")}{" "}
          <strong>
            {edit.base.items.find((i) => i.id === edit.sectionId)?.title}
          </strong>{" "}
          {tr("· HTML 게시 r")}
          {edit.ref.revision}
        </p>
        <label htmlFor="insert-graphic-title">{tr("큐시트 항목 이름")}</label>
        <Input
          id="insert-graphic-title"
          value={edit.title}
          maxLength={160}
          disabled={disabled || busy}
          onChange={(e) => change(e.target.value)}
        />
        {publication ? (
          <HtmlPlayback
            doc={publication.document}
            values={publication.document.values}
            step={publication.document.steps[0]?.id ?? ""}
          />
        ) : (
          <p role={loadError ? "alert" : "status"}>
            {loadError || tr("HTML 게시본을 불러오는 중…")}
          </p>
        )}
        {error && <p role="alert">{tr(error)}</p>}
        {recovery}
        {remote && (
          <section className="connected-cue-conflict">
            <h3>{tr("최신 큐시트와 비교")}</h3>
            <p>
              {tr(
                "최신본 r{{value0}}의 기존 입력을 유지하고 새 HTML 그래픽만 추가합니다.",
                { value0: remote.cuesheet.revision },
              )}
            </p>
            <Button
              disabled={
                disabled ||
                busy ||
                !publication ||
                !edit.title.trim() ||
                !canInsert(edit, remote)
              }
              onClick={() => {
                void execute({ ...edit, base: remote });
              }}
            >
              {tr("최신본에 새 그래픽만 담기")}
            </Button>
          </section>
        )}
        <div className="cue-work-form-actions">
          <Button variant="outline" disabled={pending || busy} onClick={close}>
            {tr("취소")}
          </Button>
          <Button
            disabled={disabled || busy || !publication || !edit.title.trim()}
            onClick={() => {
              void execute(edit);
            }}
          >
            {busy ? tr("실행 검사 중…") : tr("큐시트에 담기")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
