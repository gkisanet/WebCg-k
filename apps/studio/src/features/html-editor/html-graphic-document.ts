import type { HtmlFontBinding, HtmlValue } from "@webcg/contracts";
// Also bundled into the reference Vite config; avoid Node loading the source-only package barrel.
import { isHtmlImageValue } from "../../../../../packages/contracts/src/html-assets";
import {
  type HtmlControl,
  validHtmlControls,
} from "../../../../../packages/contracts/src/html-controls";
import {
  type HtmlInputField,
  type HtmlInputRule,
  htmlFieldIssue,
  htmlFieldSchema,
  htmlInputIssues,
  htmlInputRulesSchema,
} from "../../../../../packages/contracts/src/html-inputs";
import type { Item } from "../../model.ts";
import {
  createGrid,
  type GridDocument,
  type GridRect,
  gridLayout,
  gridMergeIssue,
  gridPixels,
} from "../grid/grid-model.ts";
import { htmlScoreboardStarter } from "./html-starter";

export type HtmlLayout = {
  sourceId: string | null;
  sourceTitle: string;
  sourceSignature: string;
  sourceDraft: boolean;
  grid: GridDocument;
  selectedIds: string[];
  mode: "combined" | "separate";
};
export type HtmlField = HtmlInputField;
export type { HtmlValue } from "@webcg/contracts";
export type HtmlDocument = {
  revision: string;
  layout: HtmlLayout;
  html: string;
  css: string;
  fonts?: HtmlFontBinding[];
  defaultFont?: string;
  js: string;
  renderProfile?: "webgl-managed";
  playoutMotion?: { in: boolean; out: boolean };
  controls?: HtmlControl[];
  inputRules?: HtmlInputRule[];
  fields: HtmlField[];
  // Original defaults. Personal test values live only in HtmlSession.
  values: Record<string, HtmlValue>;
  steps: { id: string; label: string }[];
};
export type HtmlPublication = {
  revision: number;
  sourceVersion: number;
  document: HtmlDocument;
  createdAt: string;
};
export type HtmlGraphic = Item & {
  document: HtmlDocument;
  version: number;
  programId?: string;
  publications?: HtmlPublication[];
};
export type HtmlCodeEdit = {
  language: "html" | "css" | "js" | "schema";
  draft: HtmlSession["codeDraft"];
  diagnostics: string[];
};
export type HtmlTurn = {
  id: string;
  request: string;
  reply: string;
  status:
    | "pending"
    | "applied"
    | "failed"
    | "cancelled"
    | "stale"
    | "review"
    | "answered"
    | "rejected";
  baseRevision: string;
  resultRevision?: string;
  model?: string;
  phase?: "generating" | "preview";
  candidate?: HtmlDocument;
  review?: string[];
  codeEdit?: HtmlCodeEdit;
  context: {
    layout: HtmlLayout;
    fieldIds: string[];
    stepIds: string[];
    target: string;
  };
};
export type HtmlSession = {
  version: 1;
  history: { doc: HtmlDocument; label: string }[];
  cursor: number;
  turns: HtmlTurn[];
  prompt: string;
  aiModel: string;
  brief: string;
  savedVersion: number;
  savedRevision: string;
  view: "chat" | "html" | "css" | "js" | "schema";
  tool: "inputs" | "steps" | "checks";
  mobile: "chat" | "preview";
  focused: boolean;
  target: string;
  panelWidth: number;
  toolsHeight?: number;
  previewInteractive?: boolean;
  testValues: Record<string, HtmlValue>; // Stable field IDs preserve renamed/orphaned inputs.
  inputMode: "test" | "defaults";
  importBackup?: NonNullable<HtmlSession["codeDraft"]> | null;
  codeDraft: {
    baseRevision: string;
    html: string;
    css: string;
    js: string;
    definition: string;
  } | null;
};
export const htmlEditorPath = (id: string) =>
  `/html-graphics/${encodeURIComponent(id)}/edit/`;

export function validHtmlCodeDraft(
  value: unknown,
): value is NonNullable<HtmlSession["codeDraft"]> {
  if (!value || typeof value !== "object") return false;
  const draft = value as Record<string, unknown>;
  return ["baseRevision", "html", "css", "js", "definition"].every(
    (key) => typeof draft[key] === "string" && draft[key].length <= 500_000,
  );
}
export function sameHtmlCodeDraft(
  a: HtmlSession["codeDraft"],
  b: HtmlSession["codeDraft"],
) {
  return a === null || b === null
    ? a === b
    : (["baseRevision", "html", "css", "js", "definition"] as const).every(
        (key) => a[key] === b[key],
      );
}
export function validHtmlCodeEdit(value: unknown): value is HtmlCodeEdit {
  if (!value || typeof value !== "object") return false;
  const edit = value as Record<string, unknown>;
  return (
    typeof edit.language === "string" &&
    ["html", "css", "js", "schema"].includes(edit.language) &&
    (edit.draft === null || validHtmlCodeDraft(edit.draft)) &&
    Array.isArray(edit.diagnostics) &&
    edit.diagnostics.length <= 50 &&
    edit.diagnostics.every(
      (message) => typeof message === "string" && message.length <= 2000,
    )
  );
}
export const htmlCatalogKey = (workspace: string) =>
  `webcg-html-catalog-v1:${workspace}`;
export const htmlSessionKey = (workspace: string, person: string, id: string) =>
  `webcg-html-session-v1:${workspace}:${person}:${id}`;
export const newHtmlRevision = () => crypto.randomUUID();
export const gridSignature = (grid: GridDocument) =>
  JSON.stringify({ ...grid, reference: null });

export function htmlLayout(
  grid = createGrid("empty"),
  selectedIds = gridLayout(grid.root).areas.map((a) => a.node.id),
  source: { id: string; title: string; saved: GridDocument } | null = null,
  mode: HtmlLayout["mode"] = "combined",
): HtmlLayout {
  const snapshot = structuredClone(grid);
  // A guide image is not implicitly an output asset or an AI attachment.
  snapshot.reference = null;
  return {
    sourceId: source?.id ?? null,
    sourceTitle: source?.title ?? "전체 화면",
    sourceSignature: source ? gridSignature(source.saved) : "",
    sourceDraft:
      !!source && gridSignature(source.saved) !== gridSignature(grid),
    grid: snapshot,
    selectedIds: [...new Set(selectedIds)],
    mode,
  };
}

export function layoutIssue(layout: HtmlLayout): string | null {
  const ids = new Set(layout.selectedIds);
  const areas = gridLayout(layout.grid.root).areas;
  if (!ids.size) return "제작할 영역을 하나 이상 선택하세요.";
  if (
    ids.size !== layout.selectedIds.length ||
    [...ids].some((id) => !areas.some((a) => a.node.id === id))
  )
    return "선택한 영역이 변경되었습니다. 다시 선택하세요.";
  return layout.mode === "combined" && ids.size > 1
    ? gridMergeIssue(layout.grid, layout.selectedIds)
    : null;
}

export function htmlTargets(layout: HtmlLayout) {
  const areas = gridLayout(layout.grid.root).areas.filter((a) =>
    layout.selectedIds.includes(a.node.id),
  );
  if (!areas.length || layoutIssue(layout)) return [];
  if (layout.mode === "separate")
    return areas.map((a) => ({
      id: a.node.id,
      label: a.node.name,
      ...gridPixels(a, layout.grid),
    }));
  const x = Math.min(...areas.map((a) => a.x));
  const y = Math.min(...areas.map((a) => a.y));
  const rect: GridRect = {
    x,
    y,
    width: Math.max(...areas.map((a) => a.x + a.width)) - x,
    height: Math.max(...areas.map((a) => a.y + a.height)) - y,
  };
  return [
    {
      id: "combined",
      label: areas.map((a) => a.node.name).join(" + "),
      ...gridPixels(rect, layout.grid),
    },
  ];
}

export function layoutLabel(layout: HtmlLayout) {
  const targets = htmlTargets(layout);
  const first = targets[0];
  return first
    ? targets.length === 1
      ? `${first.label} · ${first.width}×${first.height}`
      : `${targets.length}개 영역 · 영역별 사용`
    : "선택 영역 없음";
}

export function createHtmlDocument(layout = htmlLayout()): HtmlDocument {
  return {
    revision: newHtmlRevision(),
    layout,
    html: `<article class="graphic"><div class="tier-main"><span class="eyebrow">LIVE BRIEFING</span><h1 data-field="headline"></h1></div><p data-field="detail"></p></article>`,
    css: `/* 투명 알파 캔버스 위의 90% Title-Safe 방송 플레이트입니다. */
:host { --accent: #c8102e; --surface: #0b0f17; --ivory: #f4f1ea; }
* { box-sizing: border-box; }
html, body { margin: 0; width: 100%; height: 100%; background: transparent; font-family: 'WebCG Preview', sans-serif; }
.graphic { position: absolute; left: 5%; bottom: 7%; max-width: 82%; display: flex; flex-direction: column; border-left: 8px solid var(--accent); border-radius: 2px; overflow: hidden; box-shadow: 0 10px 28px rgba(0, 0, 0, 0.34); font-variant-numeric: tabular-nums; }
.tier-main { padding: 1.6cqh 2.4cqw; background: var(--surface); color: #f8fafc; }
.eyebrow { display: inline-block; padding: 0.3cqh 0.8cqw; margin-bottom: 0.7cqh; background: var(--accent); color: #ffffff; font-size: clamp(11px, 1.5cqh, 18px); font-weight: 800; letter-spacing: 0.1em; }
h1 { margin: 0; font-size: clamp(22px, 4.4cqh, 52px); font-weight: 800; line-height: 1.15; letter-spacing: -0.02em; }
p { margin: 0; padding: 1.1cqh 2.4cqw; background: var(--ivory); color: #111827; font-size: clamp(14px, 2.5cqh, 28px); font-weight: 600; line-height: 1.3; }
p:empty { display: none; }
@container (max-height: 400px) { .graphic { position: relative; inset: auto; left: auto; bottom: auto; max-width: 100%; width: 100%; height: 100%; justify-content: center; } .tier-main { padding: 2.2cqh 3cqw; } h1 { font-size: clamp(20px, 24cqh, 52px); } p { padding: 1.6cqh 3cqw; font-size: clamp(14px, 15cqh, 30px); } }`,
    js: "// 선택 사항: export default (graphic) => ({ prepare, show, update, goto, out, dispose })\n// graphic.targets: { id, width, height, root }[]; root는 영역 안의 ShadowRoot입니다.\n// 각 동작은 ({ data, step, signal })을 받고 Promise 완료까지 기다립니다.",
    fields: [
      { id: "field-headline", key: "headline", label: "제목", type: "text" },
      { id: "field-detail", key: "detail", label: "설명", type: "multiline" },
    ],
    values: {
      headline: "방송 그래픽을 시작하세요",
      detail:
        "입력값을 바꾸거나 코드 보기에서 HTML · CSS · JS · 입력 구조를 확인하세요.",
    },
    steps: [{ id: "intro", label: "소개" }],
  };
}

/** Shared by product and reference creation; existing documents stay intact. */
export function createHtmlStarterDocument(layout = htmlLayout()): HtmlDocument {
  return { ...createHtmlDocument(layout), ...htmlScoreboardStarter() };
}

export const portraitExample = (alternate = false) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="360" viewBox="0 0 320 360"><rect width="320" height="360" fill="${alternate ? "#b9d8b7" : "#b7cbd8"}"/><circle cx="160" cy="131" r="62" fill="#f0dfcc"/><path d="M94 127c-4-88 137-96 133 4-32-8-60-39-76-42-15 29-37 38-57 38" fill="#293d45"/><path d="M35 360v-36c0-141 250-141 250 0v36" fill="${alternate ? "#465d50" : "#37566d"}"/><path d="m130 217 30 55 30-55" fill="#fbf7ee"/></svg>`)}`;

const exampleCss =
  `:host, :root { --accent: #c8102e; --surface: #0b0f17; --ivory: #f4f1ea; }
* { box-sizing: border-box; }
html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; background: transparent; }
body { font-family: 'WebCG Preview', sans-serif; color: #f8fafc; }
.graphic { position: absolute; left: 5%; bottom: 7%; max-width: 78%; display: flex; align-items: stretch; background: var(--surface); border-left: 8px solid var(--accent); border-radius: 2px; overflow: hidden; box-shadow: 0 12px 32px rgba(0, 0, 0, 0.38); font-variant-numeric: tabular-nums; }
.portrait { width: clamp(88px, 8cqw, 146px); min-height: 100%; object-fit: cover; flex-shrink: 0; border-right: 1px solid rgba(255, 255, 255, 0.14); }
.copy { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; }
.eyebrow { display: inline-block; align-self: flex-start; margin: 1.3cqh 2cqw 0.4cqh; padding: 0.35cqh 0.9cqw; background: var(--accent); color: #ffffff; font-size: clamp(11px, 1.3cqh, 16px); font-weight: 800; letter-spacing: 0.1em; }
.copy > section { display: flex; flex-direction: column; }
.copy > section[hidden] { display: none !important; }
h1 { font-size: clamp(22px, 3.8cqw, 64px); font-weight: 800; margin: 0 2cqw 1.1cqh; line-height: 1.1; letter-spacing: -0.02em; color: #f8fafc; overflow-wrap: anywhere; }
p { margin: 0; padding: 1.1cqh 2cqw; background: var(--ivory); color: #111827; font-size: clamp(14px, 1.75cqw, 30px); font-weight: 600; white-space: pre-line; overflow-wrap: anywhere; line-height: 1.32; }
.rule { display: none; }
@media (max-height: 400px) { .graphic { position: relative; inset: auto; left: auto; bottom: auto; max-width: 100%; width: 100%; height: 100%; } .portrait { width: 13%; height: 100%; } .eyebrow { margin: 10px 20px 4px; font-size: 14px; } h1 { font-size: 46px; margin: 0 20px 8px; } p { font-size: 24px; padding: 10px 20px; } }
@media (max-width: 650px) and (min-height: 401px) { .graphic { position: relative; inset: auto; max-width: 100%; width: 100%; height: 100%; flex-direction: column; justify-content: center; align-items: stretch; } .portrait { width: 100%; height: 34%; border-right: 0; border-bottom: 1px solid rgba(255,255,255,0.14); } }
@media (prefers-reduced-motion: reduce) { * { animation: none !important; } }`
    .replaceAll("vw", "cqw")
    .replaceAll("@media (max-height", "@container (max-height")
    .replaceAll("@media (max-width", "@container (max-width");

export function personExample(doc: HtmlDocument): HtmlDocument {
  return {
    ...doc,
    controls: [],
    html: `<article class="graphic">\n  <img class="portrait" data-field="photo" alt="인물 예시" />\n  <div class="copy">\n    <div class="eyebrow">SPECIAL COVERAGE · LIVE</div>\n    <section data-step="intro">\n      <h1 data-field="personName"></h1>\n      <div class="rule"></div>\n      <p data-field="jobTitle"></p>\n    </section>\n  </div>\n</article>`,
    css: exampleCss,
    js: `export default (graphic) => {
  const animate = ({ signal }, leaving = false) => Promise.all(graphic.targets.map(({ root }) => {
    const plate = root.querySelector('.graphic') ?? root.querySelector('body');
    const animation = plate.animate(
      leaving
        ? [{ opacity: 1, clipPath: 'inset(0 0% 0 0)' }, { opacity: 0, clipPath: 'inset(0 0 0 100%)' }]
        : [{ opacity: 0, clipPath: 'inset(0 100% 0 0)', transform: 'translate3d(-16px,0,0)' }, { opacity: 1, clipPath: 'inset(0 0% 0 0)', transform: 'translate3d(0,0,0)' }],
      { duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 280, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }
    );
    const cancel = () => animation.cancel();
    signal.addEventListener('abort', cancel, { once: true });
    return animation.finished.finally(() => signal.removeEventListener('abort', cancel));
  }));
  return { show: animate, goto: animate, out: (context) => animate(context, true), dispose: () => graphic.targets.forEach(({ root }) => (root.querySelector('.graphic') ?? root.querySelector('body')).getAnimations().forEach(a => a.cancel())) };
};`,
    fields: [
      { id: "field-name", key: "personName", label: "이름", type: "text" },
      { id: "field-job", key: "jobTitle", label: "직함", type: "text" },
      { id: "field-photo", key: "photo", label: "사진", type: "image" },
    ],
    values: {
      personName: doc.values.personName ?? "김민서",
      jobTitle: doc.values.jobTitle ?? "도시의 내일을 연구하는 건축가",
      photo: doc.values.photo ?? portraitExample(),
    },
    steps: [{ id: "intro", label: "소개" }],
  };
}

export function seedHtmlDocument(title: string): HtmlDocument {
  const doc = personExample(createHtmlDocument());
  return {
    ...doc,
    html: `<article class="graphic"><div class="copy"><div class="eyebrow">WEBCG · SPECIAL BRIEFING</div><h1 data-field="headline"></h1><div class="rule"></div><p data-field="detail"></p></div></article>`,
    fields: [
      { id: "field-headline", key: "headline", label: "제목", type: "text" },
      { id: "field-detail", key: "detail", label: "설명", type: "multiline" },
    ],
    values: {
      headline: title,
      detail: "오늘의 변화를 한눈에\n2026.09.27 · 예시 데이터",
    },
  };
}

export function mockHtmlChange(
  doc: HtmlDocument,
  request: string,
  target: string,
) {
  let next = structuredClone(doc);
  let reply = "";
  if (!doc.html || /인물.*(소개|만들)|처음.*만들/.test(request)) {
    next = personExample(next);
    reply =
      "선택한 제작 영역에 인물 소개 예시를 만들었습니다. 이름·직함·사진을 입력값으로 연결했습니다.";
  } else if (/단계|경력|step/i.test(request)) {
    if (!next.steps.some((step) => step.id === "career")) {
      next.steps.push({ id: "career", label: "경력" });
      next.fields.push({
        id: "field-career",
        key: "career",
        label: "경력",
        type: "multiline",
      });
      next.values.career =
        "도시재생 프로젝트 총괄\n공공건축 자문위원\n지속 가능한 공간 연구";
      next.html = next.html.replace(
        "</div>\n</article>",
        '  <section class="career-panel" data-step="career"><div class="eyebrow">EXPERIENCE</div><h1>주요 경력</h1><p data-field="career"></p></section>\n  </div>\n</article>',
      );
      if (!next.html.includes('data-step="career"')) {
        next.html +=
          '\n<section class="career-panel" data-step="career"><div class="eyebrow">EXPERIENCE</div><h1>주요 경력</h1><p data-field="career"></p></section>';
      }
      next.css +=
        "\n.career-panel { background: var(--surface); color: #f8fafc; }\n.career-panel h1 { font-size: clamp(22px, 2.8cqw, 52px); margin: 0 2cqw 1cqh; }";
    }
    reply =
      "경력 단계 예시를 추가했습니다. 기존 입력과 제작 영역을 유지했습니다. 단계 탭에서 두 화면을 비교할 수 있습니다.";
  } else if (/밝|색|배경/.test(request)) {
    next.css = next.css
      .replace(/--accent:\s*[^;]+;/, "--accent: #0284c7;")
      .replace(/--surface:\s*[^;]+;/, "--surface: #1e293b;");
    reply =
      "밝은 색상 예시를 적용했습니다. 입력값·단계·제작 영역은 유지했습니다.";
  } else if (/작게|크기|제목/.test(request)) {
    const field =
      next.fields.find((f) => f.id === target) ??
      next.fields.find((f) => f.type === "text");
    if (!field) return { error: "수정할 텍스트 입력을 먼저 만들어 주세요." };
    next.css += `\n[data-field="${field.key}"] { font-size: clamp(24px, 3.5cqw, 56px); }`;
    reply = `${field.label} 크기 조정 예시를 적용했습니다. 다른 입력은 그대로 유지했습니다.`;
  } else {
    return {
      error:
        "이 목업은 아래 예시 요청으로 제작 흐름을 확인합니다. 인물 소개·밝은 색상·경력 단계·글자 크기 중 하나를 선택해 주세요.",
    };
  }
  next.revision = newHtmlRevision();
  return { doc: next, reply };
}

export function htmlSchema(doc: HtmlDocument) {
  return {
    type: "object",
    properties: Object.fromEntries(
      doc.fields.map((field) => [
        field.key,
        {
          type:
            field.type === "number" || field.type === "boolean"
              ? field.type
              : "string",
          title: field.label,
          ...(field.type === "select" ? { enum: field.options } : {}),
        },
      ]),
    ),
    additionalProperties: false,
  };
}

export function validHtmlValue(
  field: HtmlField,
  value: unknown,
): value is HtmlValue {
  return !htmlFieldIssue(field, value);
}

export function htmlTestData(
  doc: HtmlDocument,
  values: HtmlSession["testValues"],
) {
  return Object.fromEntries(
    doc.fields.map((field) => [
      field.key,
      validHtmlValue(field, values[field.id])
        ? values[field.id]
        : doc.values[field.key],
    ]),
  ) as Record<string, HtmlValue>;
}

export function htmlDefinition(doc: HtmlDocument) {
  return JSON.stringify(
    {
      fields: doc.fields,
      controls: doc.controls ?? [],
      ...(doc.inputRules ? { inputRules: doc.inputRules } : {}),
      defaults: doc.values,
      steps: doc.steps,
      ...(doc.playoutMotion ? { playoutMotion: doc.playoutMotion } : {}),
      ...(doc.renderProfile ? { renderProfile: doc.renderProfile } : {}),
    },
    null,
    2,
  );
}

export function htmlCodeDraft(
  doc: HtmlDocument,
): NonNullable<HtmlSession["codeDraft"]> {
  return {
    baseRevision: doc.revision,
    html: doc.html,
    css: doc.css,
    js: doc.js,
    definition: htmlDefinition(doc),
  };
}

export function applyHtmlCodeDraft(
  doc: HtmlDocument,
  draft: NonNullable<HtmlSession["codeDraft"]>,
): HtmlDocument {
  if (draft.baseRevision !== doc.revision)
    throw new Error(
      "코드 편집을 시작한 뒤 문서가 바뀌었습니다. 수정 코드를 복사한 뒤 현재 문서로 다시 열어 주세요.",
    );
  const schema = JSON.parse(draft.definition);
  const next = {
    ...doc,
    html: draft.html,
    css: draft.css,
    js: draft.js,
    fields: schema.fields,
    controls: schema.controls,
    inputRules: schema.inputRules,
    values: schema.defaults,
    steps: schema.steps,
    playoutMotion: schema.playoutMotion,
    renderProfile: schema.renderProfile,
  };
  if (!validHtmlDocument(next))
    throw new Error(
      "입력 구조를 확인하세요. 필드 ID·key와 단계 ID는 고유해야 하며 기본값의 타입이 맞아야 합니다.",
    );
  return next;
}

export function newHtmlSession(graphic: HtmlGraphic): HtmlSession {
  return {
    version: 1,
    history: [{ doc: structuredClone(graphic.document), label: "작업 시작" }],
    cursor: 0,
    turns: [],
    prompt: "",
    aiModel: "",
    brief: "",
    savedVersion: graphic.version,
    savedRevision: graphic.document.revision,
    view: "chat",
    tool: "inputs",
    mobile: "chat",
    focused: false,
    target: "all",
    panelWidth: 35,
    toolsHeight: 340,
    testValues: {},
    inputMode: "defaults",
    codeDraft: null,
  };
}

export function commitHtmlSession(
  session: HtmlSession,
  doc: HtmlDocument,
  label: string,
): HtmlSession {
  const history = [
    ...session.history.slice(0, session.cursor + 1).slice(-39),
    { doc: { ...doc, revision: newHtmlRevision() }, label },
  ];
  return { ...session, history, cursor: history.length - 1 };
}

export function validHtmlDocument(value: unknown): value is HtmlDocument {
  try {
    const d = value as HtmlDocument;
    const g = d.layout.grid;
    return (
      typeof d.revision === "string" &&
      (d.renderProfile === undefined || d.renderProfile === "webgl-managed") &&
      (d.playoutMotion === undefined ||
        (!!d.playoutMotion &&
          typeof d.playoutMotion.in === "boolean" &&
          typeof d.playoutMotion.out === "boolean")) &&
      [d.html, d.css, d.js].every(
        (s) => typeof s === "string" && s.length <= 500_000,
      ) &&
      [g.width, g.height].every(
        (n) => Number.isInteger(n) && n >= 64 && n <= 8192,
      ) &&
      ["combined", "separate"].includes(d.layout.mode) &&
      (d.layout.sourceId === null || typeof d.layout.sourceId === "string") &&
      typeof d.layout.sourceTitle === "string" &&
      typeof d.layout.sourceSignature === "string" &&
      Array.isArray(d.layout.selectedIds) &&
      d.layout.selectedIds.every((id) => typeof id === "string") &&
      gridLayout(g.root).areas.every(
        (a) =>
          [a.x, a.y, a.width, a.height].every(Number.isFinite) &&
          a.x >= 0 &&
          a.y >= 0 &&
          a.width > 0 &&
          a.height > 0 &&
          a.x + a.width <= 1.000001 &&
          a.y + a.height <= 1.000001,
      ) &&
      !layoutIssue(d.layout) &&
      Array.isArray(d.fields) &&
      d.fields.every(
        (f) =>
          typeof f.id === "string" &&
          !!f.id.trim() &&
          /^[a-zA-Z][\w]*$/.test(f.key) &&
          typeof f.label === "string" &&
          [
            "text",
            "multiline",
            "image",
            "number",
            "boolean",
            "select",
            "color",
          ].includes(f.type) &&
          (f.type !== "select" ||
            (Array.isArray(f.options) &&
              f.options.length > 0 &&
              f.options.every((o) => typeof o === "string"))),
      ) &&
      d.fields.every((f) => htmlFieldSchema.safeParse(f).success) &&
      (d.inputRules === undefined ||
        htmlInputRulesSchema.safeParse(d.inputRules).success) &&
      !htmlInputIssues(d, d.values).length &&
      validHtmlControls(d.controls, d.fields) &&
      new Set(d.fields.map((f) => f.id)).size === d.fields.length &&
      new Set(d.fields.map((f) => f.key)).size === d.fields.length &&
      !!d.values &&
      typeof d.values === "object" &&
      Object.values(d.values).every(
        (v) =>
          isHtmlImageValue(v) ||
          typeof v === "string" ||
          typeof v === "boolean" ||
          (typeof v === "number" && Number.isFinite(v)),
      ) &&
      d.fields.every((f) => validHtmlValue(f, d.values[f.key])) &&
      Array.isArray(d.steps) &&
      d.steps.length > 0 &&
      new Set(d.steps.map((s) => s.id)).size === d.steps.length &&
      d.steps.every(
        (s) =>
          typeof s.id === "string" &&
          !!s.id.trim() &&
          typeof s.label === "string",
      )
    );
  } catch {
    return false;
  }
}

export function readHtmlCatalog(
  workspace: string,
  fallback: HtmlGraphic[],
): HtmlGraphic[] {
  try {
    const value: unknown = JSON.parse(
      sessionStorage.getItem(htmlCatalogKey(workspace)) ??
        localStorage.getItem(htmlCatalogKey(workspace)) ??
        "null",
    );
    if (
      Array.isArray(value) &&
      value.every(
        (g) =>
          typeof g.id === "string" &&
          typeof g.title === "string" &&
          typeof g.program === "string" &&
          [g.owner, g.status, g.detail, g.date].every(
            (v) => typeof v === "string",
          ) &&
          Number.isFinite(g.variant) &&
          Number.isInteger(g.version) &&
          validHtmlDocument(g.document) &&
          (g.programId === undefined || typeof g.programId === "string") &&
          validHtmlPublications(g.publications),
      )
    )
      return value;
  } catch {
    /* Invalid session data never prevents entry. */
  }
  return fallback;
}

export function validHtmlPublications(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  return value.every(
    (p, index) =>
      p &&
      p.revision === index + 1 &&
      Number.isSafeInteger(p.sourceVersion) &&
      p.sourceVersion > 0 &&
      typeof p.createdAt === "string" &&
      validHtmlDocument(p.document),
  );
}

export function readHtmlSession(
  key: string,
  graphic: HtmlGraphic,
): HtmlSession {
  try {
    const value = JSON.parse(
      sessionStorage.getItem(key) ?? localStorage.getItem(key) ?? "null",
    ) as HtmlSession;
    if (
      value?.version === 1 &&
      Array.isArray(value.history) &&
      value.history.length > 0 &&
      value.history.length <= 40 &&
      value.history.every(
        (h) => typeof h.label === "string" && validHtmlDocument(h.doc),
      ) &&
      Number.isInteger(value.cursor) &&
      value.cursor >= 0 &&
      value.cursor < value.history.length &&
      typeof value.prompt === "string" &&
      Array.isArray(value.turns) &&
      value.turns.every(
        (t) =>
          typeof t.id === "string" &&
          typeof t.request === "string" &&
          typeof t.reply === "string" &&
          [
            "pending",
            "applied",
            "failed",
            "cancelled",
            "stale",
            "review",
            "answered",
            "rejected",
          ].includes(t.status) &&
          !!t.context &&
          validHtmlDocument({
            ...graphic.document,
            layout: t.context.layout,
          }) &&
          Array.isArray(t.context.fieldIds) &&
          t.context.fieldIds.every((id) => typeof id === "string") &&
          Array.isArray(t.context.stepIds) &&
          t.context.stepIds.every((id) => typeof id === "string"),
      ) &&
      typeof value.savedRevision === "string" &&
      Number.isInteger(value.savedVersion)
    ) {
      return {
        ...newHtmlSession(graphic),
        ...value,
        aiModel: typeof value.aiModel === "string" ? value.aiModel : "",
        brief:
          typeof value.brief === "string" ? value.brief.slice(0, 8000) : "",
        testValues:
          value.testValues &&
          typeof value.testValues === "object" &&
          !Array.isArray(value.testValues)
            ? Object.fromEntries(
                Object.entries(value.testValues).filter(
                  ([, v]) =>
                    isHtmlImageValue(v) ||
                    ["string", "boolean"].includes(typeof v) ||
                    (typeof v === "number" && Number.isFinite(v)),
                ),
              )
            : {},
        inputMode: value.inputMode === "test" ? "test" : "defaults",
        codeDraft: validHtmlCodeDraft(value.codeDraft) ? value.codeDraft : null,
        previewInteractive: value.previewInteractive === true,
        importBackup: validHtmlCodeDraft(value.importBackup)
          ? value.importBackup
          : null,
        view: ["chat", "html", "css", "js", "schema"].includes(value.view)
          ? value.view
          : "chat",
        tool: ["inputs", "steps", "checks"].includes(value.tool)
          ? value.tool
          : "inputs",
        mobile: value.mobile === "preview" ? "preview" : "chat",
        panelWidth: Number.isFinite(value.panelWidth)
          ? Math.min(55, Math.max(28, value.panelWidth))
          : 35,
        toolsHeight: Number.isFinite(value.toolsHeight)
          ? Math.min(8192, Math.max(180, value.toolsHeight ?? 340))
          : 340,
        turns: value.turns.map((turn) => {
          const t = {
            ...turn,
            codeEdit: validHtmlCodeEdit(turn.codeEdit)
              ? turn.codeEdit
              : undefined,
            candidate: validHtmlDocument(turn.candidate)
              ? turn.candidate
              : undefined,
            review: Array.isArray(turn.review)
              ? turn.review.filter((v) => typeof v === "string")
              : undefined,
          };
          return t.status === "pending"
            ? {
                ...t,
                status: "cancelled",
                reply:
                  "화면을 닫아 생성을 중단했습니다. 현재 작업본에서 다시 요청할 수 있습니다.",
              }
            : t;
        }),
      };
    }
  } catch {
    /* A damaged draft falls back to the saved mock document. */
  }
  return newHtmlSession(graphic);
}

export function writeHtmlSession(
  key: string,
  value: unknown,
  options: { separatePreferences?: boolean } = {},
) {
  // Retain draft and conversation recovery; panel geometry has its own personal store.
  let packed = value;
  if (
    options.separatePreferences &&
    value &&
    typeof value === "object" &&
    "history" in value &&
    Array.isArray(value.history)
  ) {
    const {
      panelWidth: _panelWidth,
      toolsHeight: _toolsHeight,
      ...session
    } = value as Record<string, unknown>;
    packed = session;
  }
  const encoded = JSON.stringify(packed);
  let temporary = false;
  let durable = false;
  try {
    sessionStorage.setItem(key, encoded);
    temporary = true;
  } catch {
    /* Try the browser backup even when this tab's quota is full. */
  }
  try {
    localStorage.setItem(key, encoded);
    durable = true;
  } catch {
    /* Tell the user when durable recovery is not available. */
  }
  return temporary && durable;
}
