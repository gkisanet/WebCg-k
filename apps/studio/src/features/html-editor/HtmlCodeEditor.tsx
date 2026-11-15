import { indentWithTab, isolateHistory } from "@codemirror/commands";
import { javascriptLanguage } from "@codemirror/lang-javascript";
import {
  type Diagnostic,
  forceLinting,
  linter,
  lintGutter,
  openLintPanel,
} from "@codemirror/lint";
import { openSearchPanel } from "@codemirror/search";
import {
  Annotation,
  Compartment,
  EditorState,
  Prec,
  Transaction,
} from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import {
  type HtmlCodeLanguage,
  htmlCodeLanguage,
  htmlCodeLint,
  htmlRuntimeCompletion,
} from "./html-code-tools";
import { formatHtmlCode } from "./html-format-client";
import type { HtmlDocument } from "./html-graphic-document";
import "./html-code-editor.css";

type Props = {
  language: HtmlCodeLanguage;
  value: string;
  document: HtmlDocument;
  readOnly: boolean;
  dark: boolean;
  aiDisabled: boolean;
  hasDraft: boolean;
  onChange: (value: string) => void;
  onAiReview: (diagnostics: string[]) => void;
};

// Reading formatted source must not create a pending edit or block other tools.
const presentationFormat = Annotation.define<boolean>();

const options = (
  language: HtmlCodeLanguage,
  readOnly: boolean,
  dark: boolean,
) => [
  EditorState.readOnly.of(readOnly),
  EditorView.editable.of(!readOnly),
  dark ? oneDark : [],
  EditorView.contentAttributes.of({
    "aria-label": `${language.toUpperCase()} 코드 보기`,
    "aria-readonly": String(readOnly),
    "aria-describedby": "hg-code-shortcuts",
    spellcheck: "false",
    autocapitalize: "off",
  }),
];

export function HtmlCodeEditor(props: Props) {
  useLocale();
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const cache = useRef(new Map<HtmlCodeLanguage, EditorState>());
  const presented = useRef(
    new Map<HtmlCodeLanguage, { source: string; formatted: string }>(),
  );
  const configuration = useRef(new Compartment());
  const revision = useRef(props.document.revision);
  const part = useRef(props.language);
  const [issues, setIssues] = useState<Diagnostic[] | null>(null);
  const [position, setPosition] = useState("1:1");
  const [formatStatus, setFormatStatus] = useState("");
  const formatSerial = useRef(0);
  const autoFormatTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const format = useRef<(view: EditorView, automatic?: boolean) => void>(
    () => {},
  );
  format.current = (view, automatic = true) => {
    if (latest.current.readOnly || view.composing) return;
    const source = view.state.doc.toString();
    const language = part.current;
    const selection = view.state.selection;
    const generation = ++formatSerial.current;
    const revision = latest.current.document.revision;
    setFormatStatus("코드 정렬 중");
    void formatHtmlCode(language, source, view.state.selection.main.head)
      .then((result) => {
        if (
          generation !== formatSerial.current ||
          editor.current !== view ||
          part.current !== language ||
          latest.current.readOnly ||
          latest.current.document.revision !== revision ||
          view.state.doc.toString() !== source ||
          !view.state.selection.eq(selection) ||
          view.composing
        ) {
          if (
            generation === formatSerial.current &&
            editor.current === view &&
            part.current === language
          )
            setFormatStatus("");
          return;
        }
        if (result.formatted !== source) {
          const presentation = automatic && !latest.current.hasDraft;
          if (presentation)
            presented.current.set(language, {
              source: latest.current.value,
              formatted: result.formatted,
            });
          view.dispatch({
            changes: { from: 0, to: source.length, insert: result.formatted },
            selection: { anchor: result.cursorOffset },
            annotations: presentation
              ? [
                  presentationFormat.of(true),
                  Transaction.addToHistory.of(false),
                ]
              : isolateHistory.of("full"),
            userEvent: "input.format",
          });
        }
        setFormatStatus(automatic ? "자동 정렬됨" : "코드 정렬됨");
      })
      .catch((error) => {
        if (
          generation === formatSerial.current &&
          editor.current === view &&
          part.current === language &&
          view.state.doc.toString() === source
        )
          setFormatStatus(
            error instanceof Error
              ? error.message
              : "입력 코드를 보존했습니다.",
          );
      });
  };

  const createState = useCallback(
    (language: HtmlCodeLanguage, value: string) =>
      EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          htmlCodeLanguage(language, latest.current.document),
          language === "js"
            ? javascriptLanguage.data.of({
                autocomplete: htmlRuntimeCompletion,
              })
            : [],
          lintGutter(),
          linter(
            (view) => {
              const found = htmlCodeLint(
                view,
                language,
                latest.current.document,
              );
              if (editor.current === view && part.current === language)
                setIssues(found);
              return found;
            },
            { delay: 250 },
          ),
          keymap.of([
            indentWithTab,
            {
              key: "Shift-Alt-f",
              run: (view) => {
                format.current(view, false);
                return true;
              },
            },
          ]),
          EditorView.domEventHandlers({
            blur(event, view) {
              // Apply formats all files atomically; avoid racing that operation.
              if (
                !(
                  event.relatedTarget instanceof HTMLElement &&
                  event.relatedTarget.closest(".hg-code-actions")
                )
              )
                format.current(view);
            },
            paste(_event, view) {
              if (autoFormatTimer.current)
                clearTimeout(autoFormatTimer.current);
              autoFormatTimer.current = setTimeout(
                () => format.current(view),
                200,
              );
            },
          }),
          // Search/completion can consume Escape before the view's default
          // handler. Always arm the accessible Tab escape first.
          Prec.highest(
            keymap.of([
              {
                key: "Escape",
                run: (view) => {
                  view.setTabFocusMode(2000);
                  return false;
                },
              },
            ]),
          ),
          configuration.current.of(
            options(language, latest.current.readOnly, latest.current.dark),
          ),
          EditorState.phrases.of({
            Find: "찾기",
            Replace: "바꾸기",
            next: "다음",
            previous: "이전",
            all: "전체",
            "match case": "대소문자 구분",
            "by word": "단어 단위",
            replace: "바꾸기",
            "replace all": "모두 바꾸기",
            close: "닫기",
            "No diagnostics": "표시할 문법 오류가 없습니다",
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              if (
                !update.transactions.every((transaction) =>
                  transaction.annotation(presentationFormat),
                )
              ) {
                presented.current.delete(language);
                latest.current.onChange(update.state.doc.toString());
              }
              if (
                !update.transactions.some((transaction) =>
                  transaction.isUserEvent("input.format"),
                )
              ) {
                formatSerial.current++;
                setFormatStatus("");
              }
            }
            if (update.docChanged || update.selectionSet) {
              const at = update.state.selection.main.head;
              const line = update.state.doc.lineAt(at);
              setPosition(`${line.number}:${at - line.from + 1}`);
            }
          }),
        ],
      }),
    [],
  );

  // One view, separate in-memory histories per language tab. No remote CDN or
  // source evaluation. Programmatic document replacements reset local undo.
  useLayoutEffect(() => {
    if (!host.current) return;
    const view = new EditorView({
      state: createState(latest.current.language, latest.current.value),
      parent: host.current,
    });
    editor.current = view;
    queueMicrotask(() => {
      if (editor.current === view) format.current(view);
    });
    return () => {
      formatSerial.current++;
      if (autoFormatTimer.current) clearTimeout(autoFormatTimer.current);
      editor.current = null;
      view.destroy();
      cache.current.clear();
      presented.current.clear();
    };
  }, [createState]);
  useLayoutEffect(() => {
    const view = editor.current;
    if (!view) return;
    const changedRevision = revision.current !== props.document.revision;
    if (changedRevision) {
      cache.current.clear();
      presented.current.clear();
    } else cache.current.set(part.current, view.state);
    const presentation = presented.current.get(props.language);
    const matches = (state: EditorState) =>
      state.doc.toString() === props.value ||
      (presentation?.source === props.value &&
        state.doc.toString() === presentation.formatted);
    if (
      part.current !== props.language ||
      changedRevision ||
      !matches(view.state)
    ) {
      const cached = cache.current.get(props.language);
      part.current = props.language;
      revision.current = props.document.revision;
      view.setState(
        cached && matches(cached)
          ? cached
          : createState(props.language, props.value),
      );
      setIssues(null);
      setFormatStatus("");
      queueMicrotask(() => {
        if (editor.current === view) format.current(view);
      });
      const at = view.state.selection.main.head;
      const line = view.state.doc.lineAt(at);
      setPosition(`${line.number}:${at - line.from + 1}`);
    }
    view.dispatch({
      effects: configuration.current.reconfigure(
        options(props.language, props.readOnly, props.dark),
      ),
    });
  }, [
    props.language,
    props.value,
    props.document.revision,
    props.readOnly,
    props.dark,
    createState,
  ]);

  return (
    <div className="hg-code-editor">
      <fieldset className="hg-code-tools" aria-label={tr("코드 편집 도구")}>
        <Button
          size="sm"
          variant="ghost"
          disabled={props.readOnly}
          onClick={() => {
            if (editor.current) format.current(editor.current, false);
          }}
        >
          {tr("코드 정렬")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            if (editor.current) openSearchPanel(editor.current);
          }}
        >
          {tr("찾기")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            if (editor.current) {
              forceLinting(editor.current);
              openLintPanel(editor.current);
            }
          }}
        >
          {tr("문법 검사{{value0}}", {
            value0: issues?.length ? ` · ${issues.length}` : "",
          })}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={props.readOnly || props.aiDisabled}
          onClick={() => {
            const view = editor.current;
            if (!view) return;
            const found = htmlCodeLint(view, props.language, props.document);
            props.onAiReview(
              found.map(
                (issue) =>
                  `${props.language.toUpperCase()} ${view.state.doc.lineAt(issue.from).number}행: ${issue.message}`,
              ),
            );
          }}
        >
          {tr("AI 코드 수정 제안")}
        </Button>
      </fieldset>
      <div
        ref={host}
        className="hg-codemirror"
        data-language={props.language}
      />
      <div className="hg-code-status" role="status">
        <span>
          {issues === null
            ? tr("문법 검사 중")
            : issues.length
              ? tr("문법 확인 {{value0}}건", { value0: issues.length })
              : tr("현재 파일의 문법 오류 없음")}
        </span>
        <span>
          {props.readOnly ? tr("읽기 전용 · ") : ""}
          {position} · CodeMirror 6
        </span>
      </div>
      {formatStatus && (
        <p className="hg-muted" role="status">
          {formatStatus}
        </p>
      )}
      <p id="hg-code-shortcuts" className="sr-only">
        {tr(
          "자동 정렬 · Shift+Alt+F 정렬 · Ctrl/⌘+Space 제안 · Ctrl/⌘+F 찾기 · Esc 다음 Tab으로 나가기",
        )}
      </p>
    </div>
  );
}
