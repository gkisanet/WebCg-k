import {
  type CompletionContext,
  completeFromList,
  snippetCompletion,
} from "@codemirror/autocomplete";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json, jsonLanguage, jsonParseLinter } from "@codemirror/lang-json";
import { ensureSyntaxTree } from "@codemirror/language";
import type { Diagnostic } from "@codemirror/lint";
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import {
  applyHtmlCodeDraft,
  type HtmlDocument,
  htmlCodeDraft,
} from "./html-graphic-document";

export type HtmlCodeLanguage = "html" | "css" | "js" | "schema";
// HTML permits these end tags to be omitted. Void/self-closing elements have
// SelfClosingTag nodes and never enter the missing-close check.
const optionalEndTags = new Set([
  "html",
  "head",
  "body",
  "li",
  "dt",
  "dd",
  "p",
  "rt",
  "rp",
  "optgroup",
  "option",
  "colgroup",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
]);
export function htmlCodeLanguage(part: HtmlCodeLanguage, doc: HtmlDocument) {
  if (part === "html")
    return html({
      extraGlobalAttributes: {
        "data-field": doc.fields.map((field) => field.key),
        "data-step": doc.steps.map((step) => step.id),
      },
    });
  return part === "css"
    ? css()
    : part === "js"
      ? javascript()
      : [
          json(),
          jsonLanguage.data.of({
            autocomplete: completeFromList([
              ...[
                "fields",
                "defaults",
                "controls",
                "steps",
                "playoutMotion",
                "renderProfile",
                "id",
                "key",
                "label",
                "kind",
                "fieldId",
                "effects",
                "op",
                "value",
                "amount",
                "min",
                "max",
              ].map((label) => ({ label, type: "property" })),
              snippetCompletion(
                // biome-ignore lint/suspicious/noTemplateCurlyInString: CodeMirror snippet placeholders.
                '{"id":"${id}","label":"${label}","kind":"toggle","fieldId":"${fieldId}"}',
                {
                  label: "control-toggle",
                  type: "text",
                  detail: "boolean 입력 토글",
                },
              ),
              snippetCompletion(
                // biome-ignore lint/suspicious/noTemplateCurlyInString: CodeMirror snippet placeholders.
                '{"id":"${id}","label":"${label}","kind":"choice","fieldId":"${fieldId}"}',
                {
                  label: "control-choice",
                  type: "text",
                  detail: "select 입력 선택 버튼",
                },
              ),
              snippetCompletion(
                // biome-ignore lint/suspicious/noTemplateCurlyInString: CodeMirror snippet placeholders.
                '{"id":"${id}","label":"${label}","kind":"action","effects":[{"op":"increment","fieldId":"${fieldId}","amount":1,"min":0,"max":999}]}',
                {
                  label: "control-increment",
                  type: "text",
                  detail: "범위를 제한한 증감 버튼",
                },
              ),
            ]),
          }),
        ];
}

/** Parse only; never evaluate code in the editor page. Lezer is incremental
 * and error-tolerant, so this is syntax assistance, not a full compiler. */
export function htmlCodeDiagnostics(
  state: EditorState,
  part: HtmlCodeLanguage,
  doc: HtmlDocument,
): Diagnostic[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 60);
  if (!tree)
    return [
      {
        from: 0,
        to: 0,
        severity: "warning",
        message:
          "문서가 커서 문법 검사를 완료하지 못했습니다. 미리보기 실행 결과도 확인하세요.",
      },
    ];
  const issues: Diagnostic[] = [];
  tree.iterate({
    enter(node) {
      if (issues.length >= 40) return false;
      const mismatchedTag = node.name === "MismatchedCloseTag";
      if (node.type.isError || mismatchedTag) {
        const from = Math.min(node.from, Math.max(0, state.doc.length - 1));
        issues.push({
          from,
          to: Math.max(node.to, Math.min(from + 1, state.doc.length)),
          severity: "error",
          message: mismatchedTag
            ? "여는 태그와 닫는 태그가 일치하지 않습니다."
            : "문법이 맞지 않습니다. 이 위치의 괄호·태그·구분자를 확인하세요.",
        });
      }
      if (node.name === "Element" && !node.node.getChild("CloseTag")) {
        const open = node.node.getChild("OpenTag");
        const name = open?.getChild("TagName");
        const tag = name && state.sliceDoc(name.from, name.to);
        if (open && tag && !optionalEndTags.has(tag.toLowerCase()))
          issues.push({
            from: open.from,
            to: open.to,
            severity: "error",
            message: `닫는 태그가 없습니다: </${tag}>`,
          });
      }
    },
  });
  if (part === "schema" && !issues.length) {
    try {
      applyHtmlCodeDraft(doc, {
        ...htmlCodeDraft(doc),
        definition: state.doc.toString(),
      });
    } catch (error) {
      issues.push({
        from: 0,
        to: Math.min(1, state.doc.length),
        severity: "error",
        message:
          error instanceof Error ? error.message : "입력 구조를 확인하세요.",
      });
    }
  }
  return issues;
}

export function htmlCodeLint(
  view: EditorView,
  part: HtmlCodeLanguage,
  doc: HtmlDocument,
) {
  if (part === "schema") {
    const issues = jsonParseLinter()(view);
    if (issues.length) return issues;
  }
  return htmlCodeDiagnostics(view.state, part, doc);
}

const runtimeCompletions = completeFromList([
  {
    label: "graphic",
    type: "variable",
    info: "방송 그래픽 인스턴스: targets, width, height, steps",
  },
  ...["prepare", "show", "update", "goto", "out", "dispose"].map((label) => ({
    label,
    type: "method",
    info: "({ data, step, signal })을 받는 실행 hook",
  })),
  snippetCompletion(
    // biome-ignore lint/suspicious/noTemplateCurlyInString: CodeMirror snippet placeholders are literal.
    "export default (graphic) => ({\n  async show({ data, step, signal }) {\n    ${}\n  },\n});",
    {
      label: "graphic-lifecycle",
      type: "function",
      detail: "방송 그래픽 실행 hook",
    },
  ),
]);
export function htmlRuntimeCompletion(context: CompletionContext) {
  const member = context.matchBefore(/graphic\.[\w]*/);
  if (member)
    return {
      from: member.from + "graphic.".length,
      options: ["targets", "width", "height", "steps", "instance"].map(
        (label) => ({ label, type: "property" }),
      ),
      validFor: /^\w*$/,
    };
  return runtimeCompletions(context);
}
