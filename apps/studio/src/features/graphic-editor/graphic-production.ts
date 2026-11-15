import {
  createGraphicAutoBox,
  type MeasureGraphicText,
} from "./graphic-auto-box";
import type {
  GraphicDocument,
  GraphicElement,
  GraphicGroup,
} from "./graphic-document";
import { nodeIsLocked, selectedGraphicLeafIds } from "./graphic-groups";
import { nextGraphicName } from "./graphic-names";

export type BroadcastPreset = "slug" | "interview" | "reporter";
export const broadcastPresets = [
  { id: "slug", name: "기사 제목 · 폭 늘림" },
  { id: "interview", name: "인터뷰 · 두 줄 고정" },
  { id: "reporter", name: "기자 이름 · 고정 폭 축소" },
] as const;

export function applyBroadcastPreset(
  doc: GraphicDocument,
  ids: string[],
  preset: BroadcastPreset,
  measure: MeasureGraphicText,
) {
  let group = doc.groups.find(
    (g) =>
      g.autoBox &&
      (ids.includes(g.id) ||
        ids.includes(g.autoBox.textId) ||
        ids.includes(g.autoBox.backgroundId)),
  );
  const existing = !!group;
  let next = doc;
  if (!group) {
    const result = createGraphicAutoBox(doc, ids, measure);
    next = result.document;
    group = next.groups.find((g) => g.id === result.id);
  }
  if (!group?.frame || !group.autoBox)
    throw Error("자동 상자의 텍스트를 선택하세요.");
  const text = next.elements.find((n) => n.id === group?.autoBox?.textId);
  if (!text || nodeIsLocked(next, text))
    throw Error("편집 가능한 텍스트를 선택하세요.");
  const f = group.frame,
    rule = group.autoBox;
  const height =
    preset === "interview"
      ? Math.max(f.baseHeight, text.fontSize * 2.8 + 16)
      : Math.max(f.baseHeight, text.fontSize * 1.6 + 16);
  const width =
    preset === "interview" && !existing
      ? Math.max(f.baseWidth, Math.min(doc.width - f.x, doc.width * 0.75))
      : preset === "reporter"
        ? Math.max(120, f.baseWidth)
        : f.baseWidth;
  const autoBox = {
    ...rule,
    padding: { left: 18, right: 18, top: 4, bottom: 4 },
    width: preset === "slug" ? ("hug" as const) : ("fixed" as const),
    height: "fixed" as const,
    minWidth: preset === "slug" ? 1 : width,
    maxWidth: Math.max(
      width,
      doc.width - f.x,
      rule.padding.left + rule.padding.right + 1,
    ),
    minHeight: height,
    maxHeight: height,
    textFit: preset === "interview" ? ("wrap" as const) : ("shrink" as const),
    maxLines: preset === "interview" ? 2 : 1,
    minFontSize: Math.max(
      8,
      Math.min(text.fontSize, Math.round(text.fontSize * 0.75)),
    ),
    verticalAlign: "middle" as const,
  };
  return {
    ...next,
    groups: next.groups.map((g) =>
      g.id === group?.id
        ? {
            ...g,
            autoBox,
            frame: {
              ...f,
              baseWidth: width,
              baseHeight: height,
              width: (width * f.width) / f.baseWidth,
              height: (height * f.height) / f.baseHeight,
            },
          }
        : g,
    ),
  };
}

const styleKeys = [
  "color",
  "fill",
  "stroke",
  "shadow",
  "opacity",
  "radius",
] as const;
const typeKeys = [
  "fontSize",
  "bold",
  "fontFamily",
  "fontWeight",
  "letterSpacing",
  "lineHeight",
  "align",
] as const;
export type GraphicStyle = {
  kind: GraphicElement["type"];
  common: Partial<GraphicElement>;
  text?: Partial<GraphicElement>;
};
export function copyGraphicStyle(node: GraphicElement): GraphicStyle {
  return structuredClone({
    kind: node.type,
    common: Object.fromEntries(styleKeys.map((k) => [k, node[k]])),
    ...(node.type === "text"
      ? { text: Object.fromEntries(typeKeys.map((k) => [k, node[k]])) }
      : {}),
  });
}
export function pasteGraphicStyle(
  doc: GraphicDocument,
  ids: string[],
  style: GraphicStyle,
) {
  const selected = new Set(selectedGraphicLeafIds(doc, ids));
  return {
    ...doc,
    elements: doc.elements.map((n) =>
      selected.has(n.id) &&
      n.type !== "image" &&
      n.type === style.kind &&
      !nodeIsLocked(doc, n)
        ? {
            ...n,
            ...structuredClone(style.common),
            ...(n.type === "text" && style.text
              ? { ...structuredClone(style.text), textFormatting: null }
              : {}),
          }
        : n,
    ),
  };
}

export function rightFade(color: string, length = 280) {
  const opacity =
    color.length === 9
      ? Math.round((parseInt(color.slice(7), 16) / 255) * 100)
      : 100;
  return {
    type: "linear" as const,
    start: { x: 0, y: 0.5 },
    end: { x: 1, y: 0.5 },
    edgeFade: length,
    stops: [
      { id: "fade-start", offset: 0, color: color.slice(0, 7), opacity },
      { id: "fade-solid", offset: 80, color: color.slice(0, 7), opacity },
      { id: "fade-end", offset: 100, color: color.slice(0, 7), opacity: 0 },
    ],
  };
}

export function flowSelectionError(doc: GraphicDocument, ids: string[]) {
  const nodes = doc.elements.filter((n) =>
    selectedGraphicLeafIds(doc, ids).includes(n.id),
  );
  return nodes.length < 2 ||
    nodes.length > 12 ||
    nodes.some(
      (n) =>
        n.type !== "text" ||
        n.groupId ||
        n.rotation ||
        n.parentTransform ||
        n.textFormatting?.runs.length ||
        nodeIsLocked(doc, n),
    ) ||
    doc.groups.length >= 100
    ? "그룹 밖의 회전·부분 서식 없는 텍스트 2~12개를 선택하세요."
    : null;
}
export function createGraphicFlow(doc: GraphicDocument, ids: string[]) {
  const error = flowSelectionError(doc, ids);
  if (error) throw Error(error);
  const leaves = new Set(selectedGraphicLeafIds(doc, ids));
  const nodes = doc.elements
    .filter((n) => leaves.has(n.id))
    .sort((a, b) => a.x - b.x);
  const x = Math.min(...nodes.map((n) => n.x)),
    y = Math.min(...nodes.map((n) => n.y));
  const width = Math.max(1, doc.width - x),
    height = Math.max(
      ...nodes.map((n) => Math.max(n.height, n.fontSize * 1.8)),
    );
  const id = crypto.randomUUID();
  const group: GraphicGroup = {
    id,
    name: nextGraphicName(doc, "가로 자동 배치"),
    flow: { gap: 16, align: "baseline" },
    frame: {
      x,
      y,
      width,
      height,
      baseX: 0,
      baseY: 0,
      baseWidth: width,
      baseHeight: height,
      rotation: 0,
      opacity: 100,
      origin: { x: 0, y: 0 },
    },
  };
  const children = nodes.map((n) => ({
    ...n,
    groupId: id,
    x: 0,
    y: 0,
    height: Math.max(n.height, n.fontSize * 1.8),
    textMetrics: undefined,
    textFit: "none" as const,
    align: "left" as const,
  }));
  let inserted = false;
  return {
    id,
    document: {
      ...doc,
      groups: [...doc.groups, group],
      elements: doc.elements.flatMap((n) => {
        if (!leaves.has(n.id)) return [n];
        if (inserted) return [];
        inserted = true;
        return children;
      }),
    },
  };
}

export function averageImageColor(bytes: Uint8ClampedArray) {
  let r = 0,
    g = 0,
    b = 0,
    weight = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    const a = (bytes[i + 3] ?? 0) / 255;
    r += (bytes[i] ?? 0) * a;
    g += (bytes[i + 1] ?? 0) * a;
    b += (bytes[i + 2] ?? 0) * a;
    weight += a;
  }
  if (!weight) throw Error("투명한 영역에서는 색을 추출할 수 없습니다.");
  return (
    "#" +
    [r, g, b]
      .map((n) =>
        Math.round(n / weight)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
      .toUpperCase()
  );
}
