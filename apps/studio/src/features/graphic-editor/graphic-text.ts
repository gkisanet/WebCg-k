import type { EditorTextFont, SpanStyle } from "@webcg/contracts";
import { layoutText } from "@webcg/scene";
import {
  layoutStaticRichText,
  type RichTextLayout,
} from "@webcg/scene/static-rich-text";
import {
  layoutStaticText,
  type MeasureText,
  type StaticTextSource,
  type TextLayout,
  type TextMetrics,
  textFitLines,
  textFitMode,
} from "@webcg/scene/static-text";
export type GraphicTextLayout = TextLayout | RichTextLayout<EditorTextFont>;
export const isRichTextLayout = (
  layout: GraphicTextLayout,
): layout is RichTextLayout<EditorTextFont> =>
  layout.lines.some((line) => "runs" in line);

import type { GraphicElement } from "./graphic-document";

export {
  type MeasureText,
  type TextLayout,
  type TextMetrics,
  textFitLines,
  textFitMinimum,
  textFitMode,
  textFitProperties,
} from "@webcg/scene/static-text";

export function textOverflowMessage(node: GraphicElement, layout: TextLayout) {
  const reason =
    layout.reason === "lines"
      ? `최대 ${textFitLines(node)}줄을 넘습니다.`
      : layout.reason === "height"
        ? "텍스트 영역의 높이가 부족합니다."
        : "텍스트 영역의 너비가 부족합니다.";
  const fit =
    node.textFit === "scale-x"
      ? `최소 자폭 ${Math.round((100 * (node.minFontSize ?? 24)) / node.fontSize)}%에서도 `
      : textFitMode(node) === "none"
        ? ""
        : `최소 ${layout.fontSize}px에서도 `;
  return `${node.name}: ${fit}${reason} 원문은 보존됩니다.`;
}

export const legacyGraphicText = (
  node: Pick<GraphicElement, "textMetrics" | "textFit">,
) =>
  node.textMetrics === "scene" &&
  textFitMode(node as StaticTextSource) === "none";
function legacySource(node: GraphicElement) {
  return {
    ...node,
    lineHeight: (node.fontSize * (node.lineHeight ?? 125)) / 100,
    verticalAlign: node.verticalAlign ?? "top",
    wrap: node.wrap ?? "none",
  };
}
export function layoutGraphicText(
  node: StaticTextSource &
    Partial<
      Pick<GraphicElement, "id" | "textMetrics" | "verticalAlign" | "wrap">
    >,
  measure: MeasureText,
): TextLayout {
  if (!legacyGraphicText(node)) return layoutStaticText(node, measure);
  const result = layoutText(
    {
      ...node,
      id: node.id ?? "text",
      lineHeight: (node.fontSize * (node.lineHeight ?? 125)) / 100,
      verticalAlign: node.verticalAlign ?? "top",
      wrap: node.wrap ?? "none",
    },
    node.text,
    (text) =>
      measure(
        text,
        node.fontSize,
        node.bold,
        (node.fontSize * (node.letterSpacing ?? 0)) / 100,
      ).width,
  );
  return {
    ...result,
    fontSize: node.fontSize,
    shrunk: false,
    reason: result.overflow
      ? (result.lines.length * node.fontSize * (node.lineHeight ?? 125)) / 100 >
        node.height
        ? "height"
        : "width"
      : null,
  };
}
export function layoutGraphicRichText(
  node: GraphicElement & {
    textFormatting: NonNullable<GraphicElement["textFormatting"]>;
  },
  measure: (
    text: string,
    size: number,
    spacing: number,
    style: SpanStyle<EditorTextFont>,
  ) => TextMetrics,
): RichTextLayout<EditorTextFont> {
  if (!legacyGraphicText(node)) return layoutStaticRichText(node, measure);
  const spacing = (node.fontSize * (node.letterSpacing ?? 0)) / 100;
  const result = layoutText(
    legacySource(node),
    node.text,
    (text, style) => measure(text, node.fontSize, spacing, style ?? {}).width,
  );
  return {
    ...result,
    fontSize: node.fontSize,
    shrunk: false,
    reason: result.overflow
      ? result.lines.length * legacySource(node).lineHeight > node.height
        ? "height"
        : "width"
      : null,
    lines: result.lines.map((line) => ({
      ...line,
      runs: (line.runs ?? []).map((run) => {
        const m = measure(run.text, node.fontSize, spacing, run.style);
        return { ...run, ascent: m.ascent, descent: m.descent };
      }),
    })),
  };
}
