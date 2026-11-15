import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCopy,
  ClipboardPaste,
  Code2,
  FileCheck,
  FileCode,
  Info,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import { htmlExternalAiPrompt } from "./html-external-prompt";
import { formatHtmlCode } from "./html-format-client";
import type { HtmlDocument } from "./html-graphic-document";
import {
  HTML_IMPORT_MAX_BYTES,
  type HtmlImportCandidate,
  parseHtmlImport,
} from "./html-import";

export function HtmlImportDialog({
  document: doc,
  text,
  changeText,
  hasDraft,
  close,
  apply,
}: {
  document: HtmlDocument;
  text: string;
  changeText: (value: string) => void;
  hasDraft: boolean;
  close: () => void;
  apply: (document: HtmlDocument, classic: boolean) => void;
}) {
  useLocale();
  const [entries, setEntries] = useState<HtmlImportCandidate[]>([]);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const latest = useRef({ doc, text });
  latest.current = { doc, text };
  const active = useRef(true);
  const request = useRef(0);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      request.current++;
    };
  }, []);

  const candidate = entries[index];

  const edit = (value: string) => {
    changeText(value);
    setEntries([]);
    setIndex(0);
    setError("");
    setNotice("");
    request.current++;
  };

  const finish = () => {
    active.current = false;
    request.current++;
    close();
  };

  const inspectCode = () => {
    try {
      setEntries(parseHtmlImport(text, doc));
      setIndex(0);
      setError("");
    } catch (cause) {
      setEntries([]);
      setError(
        cause instanceof Error ? cause.message : "가져올 내용을 확인하세요.",
      );
    }
  };

  const pasteFromClipboard = async () => {
    try {
      const clipText = await navigator.clipboard.readText();
      if (clipText) {
        edit(clipText);
        setNotice("클립보드 내용을 붙여넣었습니다.");
      }
    } catch {
      setError("클립보드 내용을 읽지 못했습니다. 직접 붙여넣으세요.");
    }
  };

  const lineCount = text ? text.split("\n").length : 0;
  const byteSize = new Blob([text]).size;
  const formattedSize =
    byteSize >= 1024 * 1024
      ? `${(byteSize / (1024 * 1024)).toFixed(2)} MB`
      : byteSize >= 1024
        ? `${(byteSize / 1024).toFixed(1)} KB`
        : `${byteSize} B`;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) finish();
      }}
    >
      <DialogContent className="hg-import-dialog sm:max-w-3xl">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-md bg-primary/10 text-primary">
              <Sparkles size={18} aria-hidden="true" />
            </div>
            <div>
              <DialogTitle>{tr("외부 AI 코드 가져오기")}</DialogTitle>
              <DialogDescription className="mt-1">
                {tr("AI 응답·HTML·JSON을 초안으로 가져옵니다.")}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* 상단 퀵 소스 선택 그리드 */}
        <div className="hg-import-quick-grid">
          <div className="hg-import-quick-card">
            <div className="hg-import-quick-header">
              <div className="hg-import-quick-icon">
                <Sparkles size={16} aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <h4 className="hg-import-quick-title">
                  {tr("외부 AI 프롬프트 생성")}
                </h4>
                <p className="hg-import-quick-desc">
                  {tr("현재 영역·입력 구조·작성 양식")}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              className="hg-import-quick-btn"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(
                    htmlExternalAiPrompt(doc),
                  );
                  setNotice(
                    "현재 제작 영역·조작 스키마·작성 양식을 복사했습니다. 채팅 AI에 붙여넣고 양식의 예시를 고쳐 요청하세요.",
                  );
                } catch {
                  setError(
                    "요청문을 복사하지 못했습니다. 브라우저의 클립보드 권한을 확인하세요.",
                  );
                }
              }}
            >
              <ClipboardCopy size={14} aria-hidden="true" />
              {tr("외부 AI 요청문 복사")}
            </Button>
          </div>

          <div className="hg-import-quick-card">
            <div className="hg-import-quick-header">
              <div className="hg-import-quick-icon">
                <FileCode size={16} aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <h4 className="hg-import-quick-title">
                  {tr("파일에서 불러오기")}
                </h4>
                <p className="hg-import-quick-desc">.html · .htm · .json</p>
              </div>
            </div>
            <label className="hg-import-file" htmlFor="hg-import-file">
              <Upload size={14} aria-hidden="true" />
              <span>{tr("HTML·JSON 파일")}</span>
              <Input
                id="hg-import-file"
                type="file"
                aria-label={tr("HTML·JSON 파일 선택")}
                accept=".html,.htm,.json,text/html,application/json"
                disabled={busy}
                className="sr-only"
                onChange={async (event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (!file) return;
                  const id = ++request.current;
                  setError("");
                  if (file.size > HTML_IMPORT_MAX_BYTES) {
                    setError("파일은 2MB 이하여야 합니다.");
                    return;
                  }
                  try {
                    const content = await file.text();
                    if (active.current && request.current === id) edit(content);
                  } catch {
                    if (active.current && request.current === id)
                      setError(
                        "파일을 읽지 못했습니다. 기존 입력은 보존했습니다.",
                      );
                  }
                }}
              />
            </label>
          </div>
        </div>

        {/* 중앙 코드 에디터 입력 박스 */}
        <div className="hg-import-editor-box">
          <div className="hg-import-editor-bar">
            <div className="hg-import-editor-meta">
              <Code2 size={15} className="text-primary" aria-hidden="true" />
              <label
                htmlFor="hg-import-code"
                className="hg-import-editor-label"
              >
                {tr("외부 AI 응답 또는 HTML 코드")}
              </label>
              <div className="hg-import-tags">
                <Badge
                  variant="outline"
                  className="text-[10px] px-1.5 py-0 font-normal"
                >
                  HTML5
                </Badge>
                <Badge
                  variant="outline"
                  className="text-[10px] px-1.5 py-0 font-normal"
                >
                  JSON
                </Badge>
                <Badge
                  variant="outline"
                  className="text-[10px] px-1.5 py-0 font-normal"
                >
                  {tr("AI 응답")}
                </Badge>
              </div>
            </div>
            <div className="hg-import-editor-actions">
              {text.length > 0 && (
                <>
                  <span className="hg-import-counter">
                    {tr("{{value0}}줄 · {{value1}}", {
                      value0: lineCount,
                      value1: formattedSize,
                    })}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => edit("")}
                    disabled={busy}
                    title={tr("입력 내용 지우기")}
                  >
                    <Trash2 size={12} aria-hidden="true" />
                    {tr("지우기")}
                  </Button>
                </>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                onClick={pasteFromClipboard}
                disabled={busy}
                title={tr("클립보드에서 붙여넣기")}
              >
                <ClipboardPaste size={12} aria-hidden="true" />
                {tr("붙여넣기")}
              </Button>
            </div>
          </div>

          <div className="hg-import-editor-body">
            <textarea
              id="hg-import-code"
              rows={12}
              value={text}
              disabled={busy}
              spellCheck={false}
              onChange={(event) => edit(event.target.value)}
              placeholder={tr(
                "HTML 전체 문서(<!DOCTYPE html>...), HTML/CSS/JS JSON, v1 플러그인 JSON 또는 외부 AI(Claude, ChatGPT 등)의 응답 코드 블록을 붙여넣으세요.",
              )}
              className="hg-import-textarea"
            />
          </div>

          <div className="hg-import-editor-footer">
            <div className="hg-import-validation-action">
              <Button
                type="button"
                variant={text.trim() ? "default" : "secondary"}
                size="sm"
                disabled={busy || !text.trim()}
                onClick={inspectCode}
              >
                <FileCheck size={14} aria-hidden="true" />
                {tr("내용 확인")}
              </Button>
              <span className="hg-muted text-xs">
                {text.trim()
                  ? tr("내용 확인을 눌러 코드 구조와 지원 요소를 분석하세요.")
                  : tr(
                      "코드를 입력하거나 파일에서 불러온 뒤 내용 확인을 누르세요.",
                    )}
              </span>
            </div>
            <span className="hg-muted text-xs shrink-0">
              {tr("최대 2MB · 현재 그리드 유지")}
            </span>
          </div>
        </div>

        {/* 다중 그래픽 선택기 */}
        {entries.length > 1 && (
          <div className="hg-import-entry-selector">
            <div className="flex items-center justify-between">
              <label
                htmlFor="hg-import-entry"
                className="hg-import-entry-label"
              >
                {tr("가져올 그래픽")}
              </label>
              <span className="text-xs text-muted-foreground">
                {tr("총 {{value0}}개 발견", { value0: entries.length })}
              </span>
            </div>
            <select
              id="hg-import-entry"
              value={index}
              disabled={busy}
              onChange={(event) => setIndex(Number(event.target.value))}
              className="hg-import-select"
            >
              {entries.map((entry, i) => (
                <option key={entry.id} value={i}>
                  {entry.title}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* 가져오기 후보 분석 요약 카드 */}
        {candidate && (
          <section
            className="hg-import-summary"
            aria-label={tr("가져오기 확인")}
          >
            <div className="hg-import-summary-header">
              <div className="hg-import-summary-title">
                <CheckCircle2
                  size={16}
                  className="text-emerald-500 shrink-0"
                  aria-hidden="true"
                />
                <strong>{candidate.title}</strong>
              </div>
              <div className="hg-import-summary-badges">
                <Badge variant="secondary">
                  {tr("입력 {{value0}}개", {
                    value0: candidate.document.fields.length,
                  })}
                </Badge>
                <Badge variant="secondary">
                  {tr("조작 {{value0}}개", {
                    value0: candidate.document.controls?.length ?? 0,
                  })}
                </Badge>
                <Badge variant="secondary">
                  {tr("단계 {{value0}}개", {
                    value0: candidate.document.steps.length,
                  })}
                </Badge>
              </div>
            </div>

            <p className="hg-import-summary-text">
              {tr(
                "입력 {{value0}}개 · 조작{{value1}}{{value2}}개 · 단계{{value3}}{{value4}}개",
                {
                  value0: candidate.document.fields.length,
                  value1: " ",
                  value2: candidate.document.controls?.length ?? 0,
                  value3: " ",
                  value4: candidate.document.steps.length,
                },
              )}
            </p>

            {candidate.warnings.length > 0 && (
              <div className="hg-import-warnings">
                {candidate.warnings.map((warning) => (
                  <div key={warning} className="hg-import-warning-item">
                    <AlertTriangle
                      size={13}
                      className="shrink-0 text-amber-500"
                      aria-hidden="true"
                    />
                    <p className="hg-muted">{tr(warning)}</p>
                  </div>
                ))}
              </div>
            )}

            {hasDraft && (
              <div className="hg-import-draft-notice">
                <Info
                  size={14}
                  className="shrink-0 text-sky-500"
                  aria-hidden="true"
                />
                <p>
                  {tr(
                    "현재 미적용 코드는 백업하고 새 코드로 교체합니다. 가져온 뒤 이전 코드로 복원할 수 있습니다.",
                  )}
                </p>
              </div>
            )}
          </section>
        )}

        {/* 상태 및 오류 알림 배너 */}
        {notice && (
          <div role="status" className="hg-import-notice-banner">
            <Check
              size={14}
              className="shrink-0 text-emerald-600 dark:text-emerald-400"
              aria-hidden="true"
            />
            <p className="hg-muted">{tr(notice)}</p>
          </div>
        )}
        {error && (
          <div role="alert" className="hg-import-error-banner">
            <AlertCircle
              size={14}
              className="shrink-0 text-destructive"
              aria-hidden="true"
            />
            <p className="hg-error">{tr(error)}</p>
          </div>
        )}

        <DialogFooter className="mt-2">
          <Button variant="outline" disabled={busy} onClick={finish}>
            {tr("취소")}
          </Button>
          <Button
            disabled={busy || !candidate}
            onClick={async () => {
              if (!candidate) return;
              const original = text;
              const revision = doc.revision;
              setBusy(true);
              setError("");
              try {
                const value = candidate.document;
                const [html, css, js] = await Promise.all([
                  formatHtmlCode("html", value.html),
                  formatHtmlCode("css", value.css),
                  formatHtmlCode("js", value.js),
                ]);
                if (
                  !active.current ||
                  latest.current.doc.revision !== revision ||
                  latest.current.text !== original
                )
                  throw new Error(
                    "확인 중 원본이나 입력이 바뀌었습니다. 내용을 다시 확인하세요.",
                  );
                apply(
                  {
                    ...value,
                    html: html.formatted,
                    css: css.formatted,
                    js: js.formatted,
                  },
                  candidate.classic,
                );
                finish();
              } catch (cause) {
                if (active.current)
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : "코드를 정렬하지 못했습니다. 입력은 보존했습니다.",
                  );
              } finally {
                if (active.current) setBusy(false);
              }
            }}
          >
            {busy ? tr("코드 정렬 중…") : tr("코드 초안으로 가져오기")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
