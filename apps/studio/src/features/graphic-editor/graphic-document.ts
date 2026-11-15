import {
  type EditorTextFormatting,
  type FieldValue,
  rebaseEditorTextFormatting,
  type StaticEditorDocument,
  type StaticEditorGroup,
  type SvgImageSource,
} from "@webcg/contracts";
import type { Matrix } from "@webcg/scene";
import { compoundSizePatch, type GraphicCompound } from "./graphic-boolean";
import type { GraphicShadow, GraphicStroke } from "./graphic-effects";
import {
  alignGraphicSelection,
  duplicateGraphicSelection,
  groupDescendantIds,
  groupGraphicSelection,
  moveGraphicSelectionLayer,
  nodeIsLocked,
  removeGraphicSelection,
  ungroupGraphicSelection,
} from "./graphic-groups";
import type { GraphicImageAdjust, GraphicImageCrop } from "./graphic-image";
import type { GraphicMotion } from "./graphic-motion";
import type { GraphicGradient } from "./graphic-paint";

/** Reviewed editor units. API retains this source and compiles a validated output Scene. */
export type GraphicElement = {
  id: string;
  name: string;
  type: "text" | "rect" | "image";
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
  hidden: boolean;
  locked: boolean;
  groupId?: string;
  parentTransform?: Matrix;
  fieldId?: string;
  contentDefault?: "field" | "node";
  textMetrics?: "scene";
  verticalAlign?: "top" | "middle" | "bottom";
  wrap?: "none" | "grapheme";
  imageFamily?: { id: string; revision: number; previewSource: string };
  exposed?: GraphicProperty[];
  color: string;
  /** Missing/null keeps the legacy solid color. Gradients are local authoring data. */
  fill?: GraphicGradient | null;
  stroke?: GraphicStroke | null;
  shadow?: GraphicShadow | null;
  text: string;
  textFormatting?: EditorTextFormatting | null;
  fontSize: number;
  bold: boolean;
  fontFamily?: string;
  fontWeight?: number;
  /** Percent of the rendered font size; absent values preserve legacy typography. */
  letterSpacing?: number;
  lineHeight?: number;
  align: "left" | "center" | "right";
  textFit?: "none" | "shrink" | "wrap" | "scale-x";
  minFontSize?: number;
  maxLines?: number;
  radius: number;
  source: string;
  fit: "cover" | "contain";
  imageCrop?: GraphicImageCrop | null;
  imageAdjust?: GraphicImageAdjust | null;
  compound?: GraphicCompound;
  /** SVG source/provenance; source resolves to its registered output PNG. */
  vector?: SvgImageSource;
};
export const graphicProperties = [
  "x",
  "y",
  "width",
  "height",
  "rotation",
  "opacity",
  "color",
  "fill",
  "stroke",
  "shadow",
  "fontSize",
  "textFormatting",
  "bold",
  "fontFamily",
  "fontWeight",
  "letterSpacing",
  "lineHeight",
  "align",
  "textFit",
  "minFontSize",
  "maxLines",
  "radius",
  "fit",
  "imageCrop",
  "imageAdjust",
] as const;
export type GraphicProperty = (typeof graphicProperties)[number];
export type GraphicField = {
  id: string;
  label: string;
  type: "text" | "image";
  required?: boolean;
  default?: FieldValue;
  defaultPreviewSource?: string;
};
export type GraphicInputs = Record<
  string,
  string | { name: string; source: string }
>;
export type GraphicAdjustments = Record<
  string,
  Partial<Pick<GraphicElement, GraphicProperty>>
>;
export type GraphicGroup = StaticEditorGroup;
export type GraphicDocument = {
  background?: string;
  width: number;
  height: number;
  elements: GraphicElement[];
  groups: GraphicGroup[];
  fields?: GraphicField[];
  motion?: GraphicMotion;
  authoring?: StaticEditorDocument["authoring"];
};
export const portraitSource = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="760" viewBox="0 0 600 760"><rect width="600" height="760" fill="#dedbd0"/><circle cx="485" cy="160" r="180" fill="#c6cbbb"/><path d="M30 760v-90c0-163 121-230 270-230s270 67 270 230v90" fill="#3d5c53"/><path d="m227 430 73 108 73-108" fill="#eee9df"/><path d="M192 282c-15-129 206-139 216 0v64c0 76-52 128-108 128s-108-52-108-128z" fill="#d1aa8f"/><path d="M183 288c-57-168 213-239 237-55l-10 76-36-104c-35 69-108 66-169 45l-12 67z" fill="#303937"/><path d="M165 668h270" stroke="#789083" stroke-width="2"/></svg>')}`;
export const landscapeSource = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800"><rect width="1200" height="800" fill="#d1dedb"/><circle cx="870" cy="230" r="110" fill="#dfbd7c"/><path d="m0 690 380-430 400 540H0" fill="#71897e"/><path d="m430 800 480-420 420 420" fill="#3e6558"/></svg>')}`;
export const graphicImages = [
  { name: "인물 일러스트 예시", source: portraitSource },
  { name: "풍경 일러스트 예시", source: landscapeSource },
];
export function newGraphicElement(
  type: GraphicElement["type"],
  index = 0,
): GraphicElement {
  return {
    id: crypto.randomUUID(),
    name: type === "text" ? "텍스트" : type === "rect" ? "사각형" : "이미지",
    type,
    x: 200 + index * 20,
    y: 180 + index * 20,
    width: type === "text" ? 600 : 420,
    height: type === "text" ? 100 : 320,
    rotation: 0,
    opacity: 100,
    hidden: false,
    locked: false,
    color: type === "text" ? "#ffffff" : "#1c6957",
    text: "텍스트를 입력하세요",
    fontSize: 56,
    bold: true,
    align: "left",
    radius: 0,
    source: portraitSource,
    fit: "cover",
  };
}
export function createGraphicDocument(
  preset: "empty" | "person" | "lower" = "person",
  variant = 0,
): GraphicDocument {
  const doc: GraphicDocument = {
    width: 1920,
    height: 1080,
    elements: [],
    groups: [],
  };
  if (preset === "empty") return doc;
  const make = (
    id: string,
    type: GraphicElement["type"],
    patch: Partial<GraphicElement>,
  ): GraphicElement => ({ ...newGraphicElement(type), id, ...patch });
  const accent =
    ["#286956", "#355a79", "#655174", "#875336"][variant % 4] ?? "#286956";
  if (preset === "lower") {
    doc.elements = [
      make("bar", "rect", {
        name: "자막 배경",
        x: 120,
        y: 810,
        width: 1680,
        height: 160,
        color: accent,
      }),
      make("headline", "text", {
        name: "자막 문구",
        fieldId: "headline",
        exposed: ["fontSize", "color", "textFormatting"],
        x: 176,
        y: 850,
        width: 1540,
        height: 80,
        text: "우리의 일상, 그 안의 새로운 이야기",
        fontSize: 58,
        textFit: "shrink",
        minFontSize: 28,
        maxLines: 1,
      }),
    ];
    doc.fields = [{ id: "headline", label: "방송 문구", type: "text" }];
    return doc;
  }
  doc.elements = [
    make("backdrop", "rect", {
      name: "화면 배경",
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      color: "#eae8df",
    }),
    make("accent", "rect", {
      name: "포인트 배경",
      x: 1180,
      y: 0,
      width: 740,
      height: 1080,
      color: accent,
    }),
    make("photo", "image", {
      name: "인물 사진",
      fieldId: "image",
      exposed: ["fit"],
      x: 1100,
      y: 150,
      width: 630,
      height: 790,
    }),
    make("eyebrow", "text", {
      name: "소개 문구",
      x: 170,
      y: 236,
      width: 780,
      height: 58,
      color: accent,
      text: "사람과 이야기를 잇다",
      fontSize: 34,
    }),
    make("name", "text", {
      name: "이름",
      fieldId: "headline",
      exposed: ["fontSize", "color", "textFormatting"],
      x: 164,
      y: 367,
      width: 800,
      height: 150,
      color: "#243b34",
      text: "김민서",
      fontSize: 116,
      textFit: "shrink",
      minFontSize: 48,
      maxLines: 1,
    }),
    make("job", "text", {
      name: "직함",
      fieldId: "job",
      exposed: ["fontSize", "textFormatting"],
      x: 170,
      y: 541,
      width: 780,
      height: 80,
      color: "#53665e",
      text: "문화기획자 · 오늘의 이야기",
      fontSize: 40,
      textFit: "wrap",
      minFontSize: 24,
      maxLines: 2,
      bold: false,
    }),
    make("rule", "rect", {
      name: "구분선",
      x: 170,
      y: 701,
      width: 90,
      height: 5,
      color: accent,
    }),
    make("caption", "text", {
      name: "하단 문구",
      x: 170,
      y: 762,
      width: 780,
      height: 92,
      color: "#53665e",
      text: "함께 만드는 새로운 내일\nINTERVIEW / 2026",
      fontSize: 30,
      bold: false,
    }),
  ];
  doc.fields = [
    { id: "headline", label: "이름", type: "text" },
    { id: "job", label: "직함", type: "text" },
    { id: "image", label: "사진", type: "image" },
  ];
  return doc;
}
export const graphicSignature = (doc: GraphicDocument) => JSON.stringify(doc);
export function selectionIds(
  doc: GraphicDocument,
  id: string,
  individual = false,
) {
  if (doc.groups.some((group) => group.id === id)) return [id];
  const node = doc.elements.find((element) => element.id === id);
  if (!node) return [];
  if (!node.groupId || individual) return [id];
  let groupId = node.groupId;
  const seen = new Set<string>();
  while (!seen.has(groupId)) {
    seen.add(groupId);
    const parent = doc.groups.find((group) => group.id === groupId)?.groupId;
    if (!parent) break;
    groupId = parent;
  }
  const descendants = groupDescendantIds(doc, groupId);
  // A single remaining child must still distinguish group clicks from direct leaf selection.
  return descendants.length === 1 ? [groupId] : descendants;
}

export function boundsOf(nodes: GraphicElement[]) {
  const x = Math.min(...nodes.map((node) => node.x));
  const y = Math.min(...nodes.map((node) => node.y));
  return {
    x,
    y,
    width: Math.max(...nodes.map((node) => node.x + node.width)) - x,
    height: Math.max(...nodes.map((node) => node.y + node.height)) - y,
  };
}
export function patchElements(
  doc: GraphicDocument,
  ids: string[],
  patch:
    | Partial<GraphicElement>
    | ((node: GraphicElement) => Partial<GraphicElement>),
): GraphicDocument {
  return {
    ...doc,
    elements: doc.elements.map((node) => {
      if (!ids.includes(node.id) || nodeIsLocked(doc, node)) return node;
      const requested = typeof patch === "function" ? patch(node) : patch;
      const automatic = doc.groups.some(
        (g) => g.id === node.groupId && g.autoBox,
      );
      const delta = automatic
        ? (Object.fromEntries(
            Object.entries(requested).filter(
              ([key]) =>
                ![
                  "x",
                  "y",
                  "width",
                  "height",
                  "rotation",
                  "parentTransform",
                  "compound",
                  "groupId",
                  "textFit",
                  "minFontSize",
                  "maxLines",
                ].includes(key),
            ),
          ) as Partial<GraphicElement>)
        : requested;
      return {
        ...node,
        ...compoundSizePatch(node, delta),
        ...(node.type === "text" &&
        node.textFormatting &&
        typeof delta.text === "string" &&
        !Object.hasOwn(delta, "textFormatting")
          ? {
              textFormatting: rebaseEditorTextFormatting(
                node.text,
                delta.text,
                node.textFormatting,
              ),
            }
          : {}),
        id: node.id,
        type: node.type,
      };
    }),
  };
}
export function removeGraphicElements(doc: GraphicDocument, ids: string[]) {
  return removeGraphicSelection(doc, ids);
}
export function duplicateGraphicElements(
  doc: GraphicDocument,
  ids: string[],
): { doc: GraphicDocument; ids: string[] } {
  return duplicateGraphicSelection(doc, ids);
}
export function groupGraphicElements(doc: GraphicDocument, ids: string[]) {
  return groupGraphicSelection(doc, ids);
}
export function ungroupGraphicElements(doc: GraphicDocument, ids: string[]) {
  const groups = [
    ...new Set(
      ids
        .map((id) =>
          doc.groups.some((group) => group.id === id)
            ? id
            : doc.elements.find((node) => node.id === id)?.groupId,
        )
        .filter((id): id is string => !!id),
    ),
  ];
  return ungroupGraphicSelection(doc, groups);
}
export function alignGraphicElements(
  doc: GraphicDocument,
  ids: string[],
  mode: "left" | "center" | "right" | "top" | "middle" | "bottom",
  geometry = doc,
) {
  return alignGraphicSelection(doc, ids, mode, geometry);
}
export function moveGraphicLayer(
  doc: GraphicDocument,
  ids: string[],
  direction: 1 | -1,
) {
  return moveGraphicSelectionLayer(doc, ids, direction);
}
export function resizeGraphicElement(
  node: GraphicElement,
  point: { x: number; y: number },
  proportional: boolean,
) {
  const radians = (node.rotation * Math.PI) / 180,
    c = Math.cos(radians),
    s = Math.sin(radians);
  const anchor = {
    x: node.x + node.width / 2 - (c * node.width) / 2 + (s * node.height) / 2,
    y: node.y + node.height / 2 - (s * node.width) / 2 - (c * node.height) / 2,
  };
  const dx = point.x - anchor.x,
    dy = point.y - anchor.y;
  let width = Math.max(12, c * dx + s * dy),
    height = Math.max(12, -s * dx + c * dy);
  if (proportional) {
    const scale = Math.max(width / node.width, height / node.height);
    width = node.width * scale;
    height = node.height * scale;
  }
  width = Math.min(7680, Math.round(width));
  height = Math.min(7680, Math.round(height));
  if (node.compound) {
    const scale = Math.min(
      Math.max(width / node.width, height / node.height),
      7680 / node.width,
      7680 / node.height,
    );
    width = node.width * scale;
    height = node.height * scale;
  }
  return {
    width,
    height,
    x: Math.round(anchor.x + (c * width) / 2 - (s * height) / 2 - width / 2),
    y: Math.round(anchor.y + (s * width) / 2 + (c * height) / 2 - height / 2),
  };
}
