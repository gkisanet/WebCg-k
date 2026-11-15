import { ClipboardCopy, NotebookPen } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { tr, useLocale } from "../../i18n";
import type { HtmlDocument } from "./html-graphic-document";
import {
  appendHtmlRequestTemplate,
  type HtmlRequestTemplateId,
  htmlRequestScope,
  htmlRequestTemplate,
  htmlRequestTemplates,
} from "./html-request-templates";

export function HtmlPromptTemplates({
  document,
  prompt,
  disabled,
  demo,
  insert,
  focusInput,
  notify,
}: {
  document: HtmlDocument;
  prompt: string;
  disabled: boolean;
  demo: boolean;
  insert: (template: string) => void;
  focusInput: () => void;
  notify: (message: string) => void;
}) {
  useLocale();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<HtmlRequestTemplateId>("basic");
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const inserted = useRef(false);
  const template = htmlRequestTemplate(document, kind);
  let limitError = "";
  try {
    appendHtmlRequestTemplate(prompt, template);
  } catch (cause) {
    limitError =
      cause instanceof Error ? cause.message : "요청 길이를 확인하세요.";
  }
  const copy = async (text: string) => {
    setFeedback("");
    setError("");
    try {
      await navigator.clipboard.writeText(text);
      const message =
        "작성 양식을 복사했습니다. 원하는 항목을 고쳐 사용하세요.";
      setFeedback(message);
      notify(message);
    } catch {
      const message =
        "양식을 복사하지 못했습니다. 양식 미리보기에서 내용을 선택해 직접 복사하세요.";
      setError(message);
      notify(message);
    }
  };
  return (
    <fieldset className="hg-prompt-tools">
      <legend className="sr-only">{tr("AI 요청 작성 도움")}</legend>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          setError("");
          setFeedback("");
        }}
      >
        <DialogTrigger asChild>
          <Button type="button" size="sm" variant="outline">
            <NotebookPen size={15} aria-hidden="true" />
            {tr("작성 양식")}
          </Button>
        </DialogTrigger>
        <DialogContent
          className="hg-prompt-dialog"
          onCloseAutoFocus={(event) => {
            if (inserted.current) {
              event.preventDefault();
              inserted.current = false;
              focusInput();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{tr("AI 요청 작성 양식")}</DialogTitle>
            <DialogDescription>
              {tr("예시 내용을 원하는 조건으로 바꿔 요청하세요.")}
            </DialogDescription>
          </DialogHeader>
          <div className="hg-prompt-template-layout">
            <section className="hg-prompt-template">
              <label htmlFor={`${id}-kind`}>{tr("양식 종류")}</label>
              <select
                id={`${id}-kind`}
                value={kind}
                onChange={(event) => {
                  setKind(event.target.value as HtmlRequestTemplateId);
                  setError("");
                  setFeedback("");
                }}
              >
                {htmlRequestTemplates.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
              <p className="hg-muted">
                {htmlRequestTemplates.find((item) => item.id === kind)?.summary}
              </p>
              <label htmlFor={`${id}-body`}>{tr("양식 미리보기")}</label>
              <textarea
                id={`${id}-body`}
                value={template}
                readOnly
                rows={18}
                spellCheck={false}
              />
            </section>
            <aside className="hg-prompt-scope" aria-labelledby={`${id}-scope`}>
              <h3 id={`${id}-scope`}>{tr("어디까지 요청할 수 있나요?")}</h3>
              <dl>
                {htmlRequestScope.map((item) => (
                  <div key={item.title}>
                    <dt>{item.title}</dt>
                    <dd>{item.text}</dd>
                  </div>
                ))}
              </dl>
              <p className="hg-prompt-tool-note">
                {tr("영역은 ‘그리드·제작 영역’, 자체 모션은 ‘단계’에서 설정")}
              </p>
              <p className="hg-muted">{tr("조작 버튼 · 입력값 변경만 지원")}</p>
            </aside>
          </div>
          {demo && <p className="hg-muted">{tr("예시 모델 · 고정 응답")}</p>}
          {prompt && (
            <p className="hg-muted">
              {tr("작성 중인 요청은 유지하고 뒤에 양식을 추가합니다.")}
            </p>
          )}
          {limitError && (
            <p className="hg-error" role="alert">
              {limitError}
            </p>
          )}
          {error && (
            <p className="hg-error" role="alert">
              {tr(error)}
            </p>
          )}
          {feedback && (
            <p className="hg-muted" role="status">
              {feedback}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setOpen(false)}
            >
              {tr("닫기")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => void copy(template)}
            >
              <ClipboardCopy size={15} aria-hidden="true" />
              {tr("양식 복사")}
            </Button>
            <Button
              type="button"
              disabled={disabled || !!limitError}
              onClick={() => {
                try {
                  insert(template);
                  inserted.current = true;
                  setOpen(false);
                } catch (cause) {
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : "양식을 추가하지 못했습니다.",
                  );
                }
              }}
            >
              {prompt ? tr("기존 요청 뒤에 추가") : tr("입력창에 넣기")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => void copy(htmlRequestTemplate(document))}
      >
        <ClipboardCopy size={15} aria-hidden="true" />
        {tr("기본 양식 복사")}
      </Button>
    </fieldset>
  );
}
