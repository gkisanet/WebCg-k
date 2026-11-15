import {
  normalizeSvg,
  type SvgAiRequest,
  type SvgAiResponse,
  type SvgImageSource,
  type SvgLayout,
  type SvgVector,
  svgDataUrl,
  svgRequestTarget,
  svgTarget,
} from "@webcg/contracts";
import { tr } from "../../i18n";
import { createGrid, type GridDocument, gridLayout } from "../grid/grid-model";
import {
  type GraphicDocument,
  type GraphicElement,
  newGraphicElement,
} from "./graphic-document";

export type SvgAiConfig = {
  enabled: boolean;
  defaultModelId: string;
  models: { id: string; label: string; configured: boolean }[];
};
export type SvgAiTransport = {
  reference?: boolean;
  config: (signal: AbortSignal) => Promise<SvgAiConfig>;
  generate: (
    input: SvgAiRequest,
    signal: AbortSignal,
  ) => Promise<SvgAiResponse>;
  register: (
    vector: SvgVector,
    key: string,
    signal: AbortSignal,
  ) => Promise<string>;
};
export type SvgDraft = {
  layout: SvgLayout;
  prompt: string;
  modelId: string;
  background: "transparent" | "solid";
  color: string;
  padding: number;
  candidate: {
    vector: SvgImageSource;
    baseRevision: string;
    settings: string;
    reply: string;
    requestId: string;
  } | null;
};
export const svgDrafts = new Map<string, SvgDraft>();
export function svgLayout(
  grid: GridDocument,
  output: Pick<GraphicDocument, "width" | "height">,
  source?: { id: string; title: string },
  ids?: string[],
): SvgLayout {
  return {
    sourceId: source?.id ?? null,
    sourceTitle: source?.title ?? "전체 화면",
    grid: {
      ...structuredClone(grid),
      root: {
        kind: "layout",
        cells: gridLayout(grid.root).areas.map((area) => ({
          id: area.node.id,
          name: area.node.name,
          kind: "area",
          x: area.x,
          y: area.y,
          width: area.width,
          height: area.height,
        })),
      },
      reference: null,
    },
    selectedIds: ids ?? [],
    output: { width: output.width, height: output.height },
  };
}
export function newSvgDraft(document: GraphicDocument): SvgDraft {
  return {
    layout: svgLayout(
      createGrid("empty", document.width, document.height),
      document,
    ),
    prompt: "",
    modelId: "",
    color: "#102b39",
    padding: 4,
    background: "transparent",
    candidate: null,
  };
}
export function svgElement(vector: SvgVector, source: string): GraphicElement {
  const { x, y, width, height } = svgTarget(vector.layout);
  return {
    ...newGraphicElement("image"),
    x,
    y,
    width,
    height,
    name: "SVG",
    fit: "contain",
    source,
    vector: structuredClone(vector),
  };
}
export function svgSettings(value: SvgDraft) {
  return JSON.stringify({
    layout: value.layout,
    background: value.background,
    color: value.color,
    padding: value.padding,
  });
}
const aborted = (signal: AbortSignal) => signal.throwIfAborted();
export const referenceSvgAi: SvgAiTransport = {
  reference: true,
  config: async () => ({
    enabled: true,
    defaultModelId: "example",
    models: [
      {
        id: "example",
        get label() {
          return tr("예시 생성 · AI 미연결");
        },
        configured: true,
      },
    ],
  }),
  generate: async (input, signal) => {
    await new Promise<void>((resolve) => setTimeout(resolve, 450));
    aborted(signal);
    const { width: w, height: h } = svgRequestTarget(input),
      inset = (Math.min(w, h) * input.padding) / 100;
    const { svg } = normalizeSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><rect x="${inset}" y="${inset}" width="${w - inset * 2}" height="${h - inset * 2}" rx="${Math.min(16, h / 8)}" fill="${input.color}"/><path d="M ${inset} ${inset} H ${inset + Math.max(4, w * 0.007)} V ${h - inset} H ${inset} Z" fill="#82dfca"/></svg>`,
    );
    return {
      requestId: input.requestId,
      baseRevision: input.baseRevision,
      svg,
      reply:
        "예시 시안입니다. 실제 AI 호출은 제품의 SVG 작업 설정을 사용합니다.",
      model: "example",
      provider: "openrouter",
      usage: { inputTokens: null, outputTokens: null, costUsd: null },
    };
  },
  register: async (vector, _key, signal) => {
    aborted(signal);
    return svgDataUrl(vector.svg).length <= 20000 ? svgDataUrl(vector.svg) : "";
  },
};
