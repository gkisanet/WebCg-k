import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";

type Repair = { source: string; warnings: string[] };
type JsonContext = "entry" | "source" | "proposal" | "plain";
const codeParts = new Set(["html", "css", "js"]);

/** A JSON-only fallback. Only code strings in recognized import envelopes are repaired. */
export function repairHtmlImportJson(source: string): Repair {
  let cursor = 0;
  let repairs = 0;
  const edits: { start: number; end: number; value: string }[] = [];
  const fail = () => {
    throw new Error(
      "JSON을 자동 복구할 수 없습니다. html/css/js 문자열의 따옴표와 나머지 JSON 문법을 확인하세요. 원문은 유지했습니다.",
    );
  };
  const whitespace = () => {
    while (/[\t\n\r ]/.test(source[cursor] ?? "x")) cursor++;
  };
  const string = (): string => {
    const start = cursor++;
    while (cursor < source.length) {
      const char = source[cursor++];
      if (char === "\\") cursor++;
      else if (char === '"') return JSON.parse(source.slice(start, cursor));
    }
    return fail();
  };
  const propertyAt = (offset: number) => {
    if (source[offset++] !== '"') return false;
    while (offset < source.length) {
      const char = source[offset++];
      if (char === "\\") offset++;
      else if (char === '"') {
        while (/[\t\n\r ]/.test(source[offset] ?? "x")) offset++;
        return source[offset] === ":";
      } else if (char && char.charCodeAt(0) < 32) return false;
    }
    return false;
  };
  const codeEnd = (offset: number) => {
    while (/[\t\n\r ]/.test(source[offset] ?? "x")) offset++;
    if (source[offset] === "}") return true;
    if (source[offset++] !== ",") return false;
    while (/[\t\n\r ]/.test(source[offset] ?? "x")) offset++;
    return propertyAt(offset);
  };
  const codeString = () => {
    const start = cursor++;
    const chunks: string[] = ['"'];
    let segment = cursor;
    let changed = false;
    while (cursor < source.length) {
      const char = source[cursor];
      if (char === "\\") {
        cursor += 2;
        continue;
      }
      if (char === '"' && codeEnd(cursor + 1)) {
        chunks.push(source.slice(segment, ++cursor));
        const value = chunks.join("");
        JSON.parse(value);
        if (changed) {
          edits.push({ start, end: cursor, value });
          repairs++;
        }
        return;
      }
      // A property start inside an unfinished code string is ambiguous. Never
      // absorb the following css/fields/defaults into the preceding code part.
      if (char === '"' && propertyAt(cursor)) fail();
      if (char === '"' || (char && char.charCodeAt(0) < 32)) {
        chunks.push(
          source.slice(segment, cursor),
          JSON.stringify(char).slice(1, -1),
        );
        segment = cursor + 1;
        changed = true;
      }
      cursor++;
    }
    fail();
  };
  const childContext = (context: JsonContext, key: string): JsonContext => {
    if (context === "entry") {
      if (["document", "source_code", "code", "patch"].includes(key))
        return "source";
      if (key === "proposal") return "proposal";
      if (key === "plugins") return "entry";
    }
    return context === "proposal" && key === "patch" ? "source" : "plain";
  };
  const value = (context: JsonContext, depth: number): void => {
    if (depth > 128) fail();
    whitespace();
    const char = source[cursor];
    if (char === "{") {
      cursor++;
      whitespace();
      if (source[cursor] === "}") {
        cursor++;
        return;
      }
      while (cursor < source.length) {
        if (source[cursor] !== '"') fail();
        const key = string();
        whitespace();
        if (source[cursor++] !== ":") fail();
        whitespace();
        if (
          (context === "entry" || context === "source") &&
          codeParts.has(key) &&
          source[cursor] === '"'
        )
          codeString();
        else value(childContext(context, key), depth + 1);
        whitespace();
        if (source[cursor] === "}") {
          cursor++;
          return;
        }
        if (source[cursor++] !== ",") fail();
        whitespace();
      }
      fail();
    } else if (char === "[") {
      cursor++;
      whitespace();
      if (source[cursor] === "]") {
        cursor++;
        return;
      }
      while (cursor < source.length) {
        value(context, depth + 1);
        whitespace();
        if (source[cursor] === "]") {
          cursor++;
          return;
        }
        if (source[cursor++] !== ",") fail();
      }
      fail();
    } else if (char === '"') string();
    else {
      const start = cursor;
      while (cursor < source.length && !/[\s,}\]]/.test(source[cursor] ?? ""))
        cursor++;
      JSON.parse(source.slice(start, cursor));
    }
  };
  try {
    value("entry", 0);
    whitespace();
    if (cursor !== source.length || !repairs) fail();
    let repaired = source;
    for (const edit of edits.reverse())
      repaired =
        repaired.slice(0, edit.start) + edit.value + repaired.slice(edit.end);
    JSON.parse(repaired);
    return {
      source: repaired,
      warnings: [
        `JSON 코드 문자열 ${repairs}곳의 따옴표·줄바꿈을 자동 복구했습니다. 원문은 입력창에 유지했습니다.`,
      ],
    };
  } catch {
    return fail();
  }
}

const voidTags = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const optionalEnds = new Set([
  "html",
  "head",
  "body",
  "p",
  "li",
  "dt",
  "dd",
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
const opaqueTags = new Set([
  "script",
  "style",
  "svg",
  "math",
  "template",
  "pre",
  "textarea",
  "title",
]);

/** Infer only missing ends; existing explicit nesting and opaque content remain intact. */
export function repairHtmlImportTags(source: string): Repair {
  const tree = parse(source, { sourceCodeLocationInfo: true });
  type Event = {
    offset: number;
    node: Tree.Element;
    end: boolean;
    opaque: boolean;
  };
  const events: Event[] = [];
  let missing = false;
  const pending: Tree.Node[] = [tree];
  while (pending.length) {
    const node = pending.pop();
    if (!node) continue;
    if ("tagName" in node) {
      const location = node.sourceCodeLocation;
      if (location?.startTag) {
        const opaque =
          opaqueTags.has(node.tagName) || voidTags.has(node.tagName);
        events.push({
          offset: location.startTag.startOffset,
          node,
          end: false,
          opaque,
        });
        if (location.endTag)
          events.push({
            offset: location.endTag.startOffset,
            node,
            end: true,
            opaque,
          });
        else if (!optionalEnds.has(node.tagName) && !voidTags.has(node.tagName))
          missing = true;
        if (opaque) continue;
      }
    }
    if ("childNodes" in node) pending.push(...node.childNodes);
  }
  if (!missing) return { source, warnings: [] };
  const fail = () => {
    throw new Error(
      "HTML 닫는 태그의 위치를 자동으로 판단할 수 없습니다. 태그의 짝과 들여쓰기를 확인하세요. 원문은 유지했습니다.",
    );
  };
  events.sort((a, b) => a.offset - b.offset);
  const stack: { node: Tree.Element; indent: number | null }[] = [];
  const edits: { offset: number; text: string }[] = [];
  const starts = new Set<number>();
  let repairedCount = 0;
  const close = (offset: number) => {
    const item = stack.pop();
    if (!item || item.node.sourceCodeLocation?.endTag) return fail();
    edits.push({ offset, text: `</${item.node.tagName}>` });
    repairedCount++;
  };
  for (const event of events) {
    if (
      event.opaque &&
      !voidTags.has(event.node.tagName) &&
      !event.node.sourceCodeLocation?.endTag
    )
      fail();
    if (event.end) {
      if (event.opaque) continue;
      const index = stack.findIndex((item) => item.node === event.node);
      if (index < 0) return fail();
      while (stack.length - 1 > index) close(event.offset);
      stack.pop();
      continue;
    }
    if (starts.has(event.offset)) return fail();
    starts.add(event.offset);
    const lineStart = source.lastIndexOf("\n", event.offset - 1) + 1;
    const prefix = source.slice(lineStart, event.offset);
    const indent = /^[\t ]*$/.test(prefix)
      ? prefix.replace(/\t/g, "    ").length
      : null;
    if (indent !== null) {
      let last = stack.at(-1);
      while (
        last &&
        last.indent !== null &&
        last.indent >= indent &&
        !last.node.sourceCodeLocation?.endTag
      ) {
        close(event.offset);
        last = stack.at(-1);
      }
    }
    if (!event.opaque) stack.push({ node: event.node, indent });
    if (stack.length > 128) return fail();
  }
  while (stack.length) close(source.length);
  let cursor = 0;
  const chunks: string[] = [];
  for (const edit of edits) {
    chunks.push(source.slice(cursor, edit.offset), edit.text);
    cursor = edit.offset;
  }
  chunks.push(source.slice(cursor));
  return {
    source: chunks.join(""),
    warnings: [
      `HTML 닫는 태그 ${repairedCount}개를 들여쓰기와 태그 구조로 추정해 복구했습니다. 미리보기에서 배치를 확인하세요.`,
    ],
  };
}
