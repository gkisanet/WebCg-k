import { parse, serialize, type DefaultTreeAdapterTypes as Tree } from "parse5";
import { htmlDocumentSchema } from "../../../../../packages/contracts/src/catalog-resources";
import { gridLayout } from "../grid/grid-model";
import {
  type HtmlDocument,
  type HtmlField,
  type HtmlValue,
  validHtmlDocument,
} from "./html-graphic-document";
import {
  repairHtmlImportJson,
  repairHtmlImportTags,
} from "./html-import-repair";
import classicRuntime from "./html-import-runtime.js?raw";

export const HTML_IMPORT_MAX_BYTES = 2_000_000;
export type HtmlImportCandidate = {
  id: string;
  title: string;
  document: HtmlDocument;
  warnings: string[];
  classic: boolean;
};
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (node: Tree.Node): string =>
  "value" in node
    ? node.value
    : "childNodes" in node
      ? node.childNodes.map(text).join("")
      : "";
const attr = (node: Tree.Element, name: string) =>
  node.attrs.find((attr) => attr.name === name)?.value;
const elements = (node: Tree.Node): Tree.Element[] =>
  "childNodes" in node
    ? node.childNodes.flatMap((child) =>
        "tagName" in child ? [child, ...elements(child)] : [],
      )
    : [];
function splitHtml(source: string) {
  const repaired = repairHtmlImportTags(source);
  const tree = parse(repaired.source);
  const nodes = elements(tree);
  const body = nodes.find((node) => node.tagName === "body");
  if (!body) throw new Error("HTML 본문을 찾을 수 없습니다.");
  const styles: string[] = [],
    scripts: string[] = [],
    events: string[] = [],
    warnings: string[] = [...repaired.warnings];
  const steps = new Map<string, { id: string; label: string }>();
  const inferred = new Map<
    string,
    { type: HtmlField["type"]; value: HtmlValue }
  >();
  let hasInteractive = false;
  let hasDataScript = false;
  let hasLegacyBindings = false;
  for (const node of nodes) {
    if (["iframe", "object", "embed", "base"].includes(node.tagName))
      throw new Error(
        `${node.tagName} 포함 문서는 지원하지 않습니다. 자체 HTML/CSS/JS로 구성한 그래픽을 가져오세요.`,
      );
    if (node.tagName === "link" && attr(node, "rel") === "stylesheet")
      throw new Error(
        "외부 스타일시트는 가져올 수 없습니다. CSS를 HTML의 style 또는 JSON의 css에 포함하세요.",
      );
    if (node.tagName === "script") {
      if (attr(node, "src"))
        throw new Error(
          "외부 스크립트는 가져올 수 없습니다. CDN 없이 동작하는 코드를 요청하세요.",
        );
      const type = attr(node, "type") ?? "";
      if (
        !["", "text/javascript", "application/javascript", "module"].includes(
          type,
        )
      )
        hasDataScript = true;
      if (
        ["", "text/javascript", "application/javascript", "module"].includes(
          type,
        )
      ) {
        scripts.push(text(node));
        if (node.parentNode)
          node.parentNode.childNodes = node.parentNode.childNodes.filter(
            (child) => child !== node,
          );
      }
    }
    if (node.tagName === "style") {
      styles.push(text(node));
      if (node.parentNode)
        node.parentNode.childNodes = node.parentNode.childNodes.filter(
          (child) => child !== node,
        );
    }
    if (
      ["button", "input", "textarea", "select", "form"].includes(node.tagName)
    )
      hasInteractive = true;
    const handlers = node.attrs.filter((item) => /^on[a-z]+$/i.test(item.name));
    if (handlers.length) {
      const id = events.length;
      node.attrs.push({ name: "data-webcg-import-event", value: String(id) });
      for (const handler of handlers) {
        const bodyLoad = node.tagName === "body" && handler.name === "onload";
        events.push(
          `{ const node = document.querySelector('[data-webcg-import-event="${id}"]'); if (node) ${bodyLoad ? "document" : "node"}.addEventListener(${JSON.stringify(bodyLoad ? "DOMContentLoaded" : handler.name.slice(2))}, function(event) { const result = (function(event) {\n${handler.value}\n}).call(node, event); if (result === false) event.preventDefault(); }); }`,
        );
      }
      node.attrs = node.attrs.filter((item) => !/^on[a-z]+$/i.test(item.name));
    }
    const step = attr(node, "data-step");
    if (step)
      steps.set(step, {
        id: step,
        label: attr(node, "data-step-label") ?? step,
      });
    const modernKey = attr(node, "data-field");
    if (modernKey) {
      let parent = node.parentNode;
      while (parent) {
        if ("tagName" in parent && attr(parent, "data-field"))
          throw new Error(
            `입력 ${modernKey}가 다른 data-field 요소 안에 있습니다. 닫는 태그와 들여쓰기를 확인하세요. 입력값 반영 시 내부 요소가 삭제되므로 가져오지 않았습니다.`,
          );
        parent = "parentNode" in parent ? parent.parentNode : null;
      }
    }
    const legacyRules = attr(node, "data-cg-bind")?.trim().split(/\s+/) ?? [];
    if (
      legacyRules.length ||
      attr(node, "data-cg-class") ||
      attr(node, "data-cg-if")
    )
      hasLegacyBindings = true;
    const bindings = modernKey
      ? [{ key: modernKey, property: "" }]
      : legacyRules.map((rule) => {
          const split = rule.indexOf(":");
          return split > 0
            ? { property: rule.slice(0, split), key: rule.slice(split + 1) }
            : { key: rule, property: "" };
        });
    for (const binding of bindings) {
      const { key, property } = binding;
      if (!/^[a-zA-Z]\w*$/.test(key))
        throw new Error(`입력 key를 확인하세요: ${key}`);
      if (
        !modernKey &&
        bindings.length === 1 &&
        (!property || (property === "src" && node.tagName === "img"))
      )
        node.attrs.push({ name: "data-field", value: key });
      if (!inferred.has(key))
        inferred.set(key, {
          type:
            node.tagName === "img" && (!property || property === "src")
              ? "image"
              : "text",
          value: property
            ? (attr(node, property) ?? "")
            : node.tagName === "img"
              ? (attr(node, "src") ?? "")
              : text(node),
        });
    }
    const condition = attr(node, "data-cg-if");
    if (condition && !inferred.has(condition))
      inferred.set(condition, {
        type: "boolean",
        value: attr(node, "hidden") === undefined,
      });
    for (const rule of (attr(node, "data-cg-class") ?? "").split(/\s+/)) {
      const [name, key] = rule.split(":");
      if (name && key && !inferred.has(key))
        inferred.set(key, {
          type: "boolean",
          value: (attr(node, "class") ?? "").split(/\s+/).includes(name),
        });
    }
    for (const item of node.attrs) {
      if (
        ["src", "href", "srcset", "xlink:href"].includes(item.name) &&
        /^(?:https?:|\/\/|\.\.?\/)/i.test(item.value)
      )
        warnings.push(
          "외부/상대 경로 자산은 실행 환경에서 차단됩니다. 포함 이미지나 작업공간 자산으로 교체하세요.",
        );
    }
  }
  const bodyAttributes = body.attrs
    .filter((item) => !/^on/i.test(item.name))
    .map((item) => [item.name, item.value]);
  const css = styles.join("\n").replace(/(^|[},])(\s*)html\b/g, "$1$2:host");
  if (/(?:url\(\s*['"]?(?:https?:|\/\/)|@import)/i.test(css))
    warnings.push("외부 CSS 자산/서체는 실행 환경에서 불러오지 않습니다.");
  return {
    html: serialize(body),
    css,
    js: scripts.join("\n;\n"),
    events,
    inferred,
    bodyAttributes,
    hasInteractive,
    hasDataScript,
    hasLegacyBindings,
    steps: [...steps.values()],
    warnings,
  };
}
function normalize(
  value: unknown,
  base: HtmlDocument,
  index: number,
): HtmlImportCandidate {
  if (!record(value))
    throw new Error("HTML 문자열 또는 그래픽 JSON을 가져오세요.");
  const source =
    value.document ??
    value.source_code ??
    value.code ??
    (record(value.proposal) ? value.proposal.patch : undefined) ??
    value.patch ??
    value;
  if (!record(source) || typeof source.html !== "string" || !source.html.trim())
    throw new Error("그래픽 JSON의 html 문자열이 필요합니다.");
  for (const part of ["css", "js"] as const)
    if (source[part] != null && typeof source[part] !== "string")
      throw new Error(`${part}는 문자열이어야 합니다.`);
  const parts = splitHtml(source.html);
  const js = [parts.js, source.js].filter(Boolean).join("\n;\n");
  const module = /^\s*export\s+default\b/m.test(js);
  if (module && (parts.events.length || parts.hasInteractive))
    throw new Error(
      "실행 hook 형식에서는 HTML 내부 버튼 대신 controls 또는 addEventListener를 사용하세요. 일반 script 형식의 HTML은 내부 버튼을 지원합니다.",
    );
  const legacySchema =
    source.dashboard_schema ?? value.dashboard_schema ?? value.schema;
  const suppliedDefaults =
    source.values ??
    source.defaults ??
    source.replicant_defaults ??
    value.replicant_defaults ??
    value.defaults;
  const defaults = record(suppliedDefaults) ? suppliedDefaults : {};
  let fields: HtmlField[];
  if (Array.isArray(source.fields)) fields = source.fields as HtmlField[];
  else if (record(legacySchema) && record(legacySchema.properties))
    fields = Object.entries(legacySchema.properties).map(([key, property]) => {
      if (!record(property)) throw new Error(`입력 구조를 확인하세요: ${key}`);
      const type = Array.isArray(property.enum)
        ? "select"
        : property.type === "string"
          ? "text"
          : property.type;
      if (
        ![
          "text",
          "number",
          "boolean",
          "color",
          "select",
          "multiline",
          "image",
        ].includes(String(type))
      )
        throw new Error(`현재 지원하지 않는 v1 입력 타입입니다: ${key}`);
      if (!Object.hasOwn(defaults, key) && property.default !== undefined)
        defaults[key] = property.default;
      return {
        id:
          base.fields.find((field) => field.key === key)?.id ?? `import-${key}`,
        key,
        label: String(property.title ?? key),
        type: type as HtmlField["type"],
        ...(Array.isArray(property.enum)
          ? { options: property.enum as string[] }
          : {}),
      };
    });
  else
    fields = [...parts.inferred].map(([key, entry]) => ({
      id: base.fields.find((field) => field.key === key)?.id ?? `import-${key}`,
      key,
      label: base.fields.find((field) => field.key === key)?.label ?? key,
      type: entry.type,
    }));
  const values = Object.fromEntries(
    fields.map((field) => [
      field.key,
      Object.hasOwn(defaults, field.key)
        ? defaults[field.key]
        : (parts.inferred.get(field.key)?.value ??
          (field.type === "number"
            ? 0
            : field.type === "boolean"
              ? false
              : field.type === "color"
                ? "#ffffff"
                : field.type === "select"
                  ? (field.options?.[0] ?? "")
                  : "")),
    ]),
  );
  const classic =
    !module &&
    (!!js.trim() ||
      !!parts.events.length ||
      parts.hasInteractive ||
      parts.hasLegacyBindings ||
      parts.bodyAttributes.length > 0);
  const runtime = classic
    ? `export default graphic => createImportedGraphic(graphic, function(document, window, webcgk, setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame, cancelAnimationFrame, globalThis, self) {\n${js}\n${parts.events.join("\n")}\n}, ${JSON.stringify(parts.hasInteractive || parts.hasDataScript ? parts.html : null)}, ${JSON.stringify(parts.bodyAttributes)});\n${classicRuntime}`
    : js;
  const document = {
    ...base,
    html: parts.html,
    css: [
      parts.hasInteractive
        ? "button,input,select,textarea { font-family: inherit; }"
        : "",
      parts.css,
      source.css,
    ]
      .filter(Boolean)
      .join("\n")
      .replace(/(^|[},])(\s*)html\b/g, "$1$2:host"),
    js: runtime,
    fields,
    values,
    controls: source.controls ?? [],
    inputRules: source.inputRules,
    steps:
      source.steps ??
      (parts.steps.length ? parts.steps : [{ id: "intro", label: "소개" }]),
    playoutMotion: source.playoutMotion,
    renderProfile: source.renderProfile,
  };
  if (!validHtmlDocument(document))
    throw new Error(
      "입력 필드·기본값·조작·단계 또는 코드 크기를 확인하세요. 현재 그래픽은 변경하지 않았습니다.",
    );
  const wire = {
    ...document,
    layout: {
      ...document.layout,
      grid: {
        ...document.layout.grid,
        root: {
          kind: "layout" as const,
          cells: gridLayout(document.layout.grid.root).areas.map((area) => ({
            kind: "area" as const,
            id: area.node.id,
            name: area.node.name,
            x: area.x,
            y: area.y,
            width: area.width,
            height: area.height,
          })),
        },
      },
    },
  };
  if (!htmlDocumentSchema.safeParse(wire).success)
    throw new Error(
      "저장 가능한 HTML 문서 계약과 맞지 않습니다. 필드/단계 ID·선택값·기본값·코드 크기를 확인하세요.",
    );
  const warnings = [...parts.warnings];
  if (/(?:url\(\s*['"]?(?:https?:|\/\/)|@import)/i.test(document.css))
    warnings.push("외부 CSS 자산/서체는 실행 환경에서 불러오지 않습니다.");
  if (source.motion || value.motion)
    warnings.push(
      "v1 선언형 motion은 자동 변환하지 않습니다. JS 등장/퇴장 동작을 확인하세요.",
    );
  if (classic)
    warnings.push(
      "일반 script는 영역별 document/window와 관리되는 타이머로 연결합니다. 입력·등장·퇴장은 v1 webcgk hook을 지원합니다.",
    );
  return {
    id: `entry-${index}`,
    title: String(
      value.name ?? value.title ?? `가져온 그래픽 ${index + 1}`,
    ).slice(0, 160),
    document,
    classic,
    warnings: [...new Set(warnings)],
  };
}
/** Pure HTML parsing: never mounts DOM, loads assets or evaluates imported code. */
export function parseHtmlImport(
  raw: string,
  base: HtmlDocument,
): HtmlImportCandidate[] {
  if (new TextEncoder().encode(raw).byteLength > HTML_IMPORT_MAX_BYTES)
    throw new Error("가져올 내용은 2MB 이하로 나누어 주세요.");
  const blocks = [...raw.matchAll(/```([\w-]*)[^\n]*\n([\s\S]*?)```/g)];
  const json = blocks.filter((block) => block[1]?.toLowerCase() === "json");
  let input = raw.trim();
  if (json.length === 1 && json[0]?.[2]) input = json[0][2].trim();
  else if (
    blocks.some((block) =>
      ["html", "htm"].includes(block[1]?.toLowerCase() ?? ""),
    )
  )
    return [
      normalize(
        {
          html: blocks
            .filter((block) => /^(html|htm)$/i.test(block[1] ?? ""))
            .map((block) => block[2])
            .join("\n"),
          css: blocks
            .filter((block) => /^css$/i.test(block[1] ?? ""))
            .map((block) => block[2])
            .join("\n"),
          js: blocks
            .filter((block) => /^(js|javascript)$/i.test(block[1] ?? ""))
            .map((block) => block[2])
            .join("\n"),
        },
        base,
        0,
      ),
    ];
  else if (blocks.length === 1 && blocks[0]?.[2]) input = blocks[0][2].trim();
  if (input.startsWith("<")) return [normalize({ html: input }, base, 0)];
  let parsed: unknown;
  let warnings: string[] = [];
  try {
    parsed = JSON.parse(input);
  } catch {
    if (!input.startsWith("{") && !input.startsWith("["))
      throw new Error(
        "HTML 전체 문서나 HTML/CSS/JS가 포함된 JSON·코드 블록을 붙여넣으세요.",
      );
    const repaired = repairHtmlImportJson(input);
    if (
      new TextEncoder().encode(repaired.source).byteLength >
      HTML_IMPORT_MAX_BYTES
    )
      throw new Error(
        "복구한 내용이 2MB를 넘습니다. 내용을 나누어 가져오세요.",
      );
    parsed = JSON.parse(repaired.source);
    warnings = repaired.warnings;
  }
  const entries = Array.isArray(parsed)
    ? parsed
    : record(parsed) && Array.isArray(parsed.plugins)
      ? parsed.plugins
      : [parsed];
  if (!entries.length || entries.length > 16)
    throw new Error("한 번에 1~16개 그래픽이 든 파일을 가져오세요.");
  return entries.map((entry, index) => {
    const candidate = normalize(entry, base, index);
    candidate.warnings.unshift(...warnings);
    return candidate;
  });
}
