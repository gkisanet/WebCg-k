import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  fontRevision,
  fontStatus,
  loadFontFace,
  retryFontFace,
  subscribeFonts,
} from "../assets/font-loader";
import { resolveGraphicAutoBoxes } from "./graphic-auto-box";
import type { GraphicDocument, GraphicElement } from "./graphic-document";
import {
  type GraphicTextLayout,
  layoutGraphicRichText,
  layoutGraphicText,
} from "./graphic-text";
import {
  graphicFont,
  graphicFontFamily,
  graphicFontStyle,
  graphicFontWeight,
  graphicTracking,
} from "./graphic-typography";

const layouts = new Map<string, GraphicTextLayout>();
let cacheRevision = -1;
let context: CanvasRenderingContext2D | null = null;
let trackingSupported = false;
const serverSnapshot = () => 0;
export function measuredLayout(node: GraphicElement) {
  if (cacheRevision !== fontRevision()) {
    layouts.clear();
    cacheRevision = fontRevision();
  }
  const key = JSON.stringify([
    node.text,
    node.fontSize,
    node.bold,
    node.fontFamily,
    node.fontWeight,
    node.letterSpacing,
    node.lineHeight,
    node.align,
    node.width,
    node.height,
    node.textFit,
    node.textMetrics,
    node.verticalAlign,
    node.wrap,
    node.minFontSize,
    node.maxLines,
    node.textFormatting,
  ]);
  const cached = layouts.get(key);
  if (cached) return cached;
  if (!context) {
    context = document.createElement("canvas").getContext("2d");
    trackingSupported = !!context && "letterSpacing" in context;
  }
  const canvas = context;
  const measure = (
    text: string,
    size: number,
    spacing: number,
    face = node,
  ) => {
    if (!canvas) return { width: Infinity, ascent: size, descent: 0 };
    canvas.font = `${graphicFontStyle(face)} ${graphicFontWeight(face)} ${size}px ${graphicFontFamily(face)}`;
    if (spacing && !trackingSupported)
      return { width: Infinity, ascent: size, descent: 0 };
    if (trackingSupported) canvas.letterSpacing = `${spacing}px`;
    canvas.fontKerning = "normal";
    // Match SVG's unhinted geometry; pixel-snapped metrics change at thumbnail zoom.
    canvas.textRendering = "geometricPrecision";
    const m = canvas.measureText(text);
    return {
      width: m.width,
      // SVG line boxes reserve the font's full ascent/descent, including a last line
      // made only of capitals. Account for that space before declaring the box fitted.
      ascent: Math.max(m.actualBoundingBoxAscent, m.fontBoundingBoxAscent ?? 0),
      descent: Math.max(
        m.actualBoundingBoxDescent,
        m.fontBoundingBoxDescent ?? 0,
      ),
      left: m.actualBoundingBoxLeft,
      right: m.actualBoundingBoxRight,
    };
  };
  const result =
    node.textFormatting?.sourceText !== undefined &&
    node.textFormatting.sourceText !== node.text
      ? {
          fontSize: node.fontSize,
          lines: [],
          overflow: true,
          reason: null,
          shrunk: false,
        }
      : node.textFormatting?.runs.length
        ? layoutGraphicRichText(
            { ...node, textFormatting: node.textFormatting },
            (text, size, spacing, style) =>
              measure(
                text,
                size,
                spacing,
                style.font
                  ? {
                      ...node,
                      fontFamily: style.font.family,
                      fontWeight: style.font.weight,
                    }
                  : node,
              ),
          )
        : layoutGraphicText(node, (text, size, _bold, spacing = 0) =>
            measure(text, size, spacing),
          );
  if (layouts.size >= 500) layouts.clear();
  layouts.set(key, result);
  return result;
}
export function useGraphicText(doc: GraphicDocument) {
  const revision = useSyncExternalStore(
    subscribeFonts,
    fontRevision,
    serverSnapshot,
  );
  const nodes = useMemo(
    () => doc.elements.filter((node) => node.type === "text" && !node.hidden),
    [doc],
  );
  const faces = useMemo(
    () =>
      nodes.flatMap((node) => [
        { font: graphicFont(node), weight: graphicFontWeight(node) },
        ...(node.textFormatting?.runs ?? []).flatMap((run) =>
          run.style.font
            ? [
                {
                  font: graphicFont({ fontFamily: run.style.font.family }),
                  weight: run.style.font.weight,
                },
              ]
            : [],
        ),
      ]),
    [nodes],
  );
  useEffect(() => {
    // Asset registration can replace a failed placeholder without changing the document.
    void revision;
    for (const { font, weight } of faces)
      void loadFontFace(font, weight).catch(() => undefined);
  }, [faces, revision]);
  return useMemo(() => {
    const ready = faces.every(
      ({ font, weight }) => fontStatus(font, weight) === "ready",
    );
    const fontError = faces.some(
      ({ font, weight }) => fontStatus(font, weight) === "error",
    );
    const displayed = resolveGraphicAutoBoxes(doc, measuredLayout);
    const result = new Map(
      displayed.elements
        .filter((node) => node.type === "text" && !node.hidden)
        .map((node) => [node.id, measuredLayout(node)]),
    );
    const measurementError =
      !trackingSupported && nodes.some((node) => graphicTracking(node) !== 0);
    const formattingError = nodes.some(
      (node) =>
        node.textFormatting && node.textFormatting.sourceText !== node.text,
    );
    return {
      ready: ready && !measurementError && !formattingError,
      formattingError,
      fontError,
      measurementError,
      layouts: result,
      fontRevision: revision,
      retryFonts: () => {
        for (const { font, weight } of faces)
          if (fontStatus(font, weight) === "error")
            void retryFontFace(font, weight).catch(() => undefined);
      },
    };
  }, [doc, nodes, faces, revision]);
}

export function useGraphicAutoBoxes(doc: GraphicDocument) {
  const { fontRevision } = useGraphicText(doc);
  return useMemo(() => {
    void fontRevision;
    return resolveGraphicAutoBoxes(doc, measuredLayout);
  }, [doc, fontRevision]);
}

/** Ink bounds exclude a font's invisible ascent/descent and keep glyphs editable. */
export function measuredInkBounds(node: GraphicElement) {
  const layout = measuredLayout(node),
    canvas = context;
  if (!canvas || !node.text.trim()) return null;
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  const sx = layout.scaleX ?? 1,
    size = layout.fontSize;
  for (const line of layout.lines) {
    const spans =
      "runs" in line ? line.runs : [{ text: line.text, x: 0, style: {} }];
    const advance = line.width;
    const origin =
      line.x -
      (node.align === "center"
        ? (advance * sx) / 2
        : node.align === "right"
          ? advance * sx
          : 0);
    for (const span of spans) {
      const style = span.style;
      const face =
        "font" in style && style.font
          ? {
              ...node,
              fontFamily: style.font.family,
              fontWeight: style.font.weight,
            }
          : node;
      canvas.font = `${graphicFontStyle(face)} ${graphicFontWeight(face)} ${size}px ${graphicFontFamily(face)}`;
      if (trackingSupported)
        canvas.letterSpacing = `${(size * graphicTracking(node)) / 100}px`;
      canvas.textAlign = "left";
      canvas.textBaseline = "alphabetic";
      const m = canvas.measureText(span.text);
      if (!span.text.trim()) continue;
      const x =
        "runs" in line
          ? origin + span.x * sx
          : line.x -
            (node.align === "center"
              ? (m.width * sx) / 2
              : node.align === "right"
                ? m.width * sx
                : 0);
      left = Math.min(left, x - m.actualBoundingBoxLeft * sx);
      right = Math.max(right, x + m.actualBoundingBoxRight * sx);
      top = Math.min(top, line.y - m.actualBoundingBoxAscent);
      bottom = Math.max(bottom, line.y + m.actualBoundingBoxDescent);
    }
  }
  return Number.isFinite(left)
    ? { x: left, y: top, width: right - left, height: bottom - top }
    : null;
}
