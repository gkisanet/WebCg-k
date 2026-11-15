import type { SpanFormatting, SpanStyle } from "@webcg/contracts";
import {
  type StaticTextSource,
  type TextLayout,
  type TextMetrics,
  textFitLines,
  textFitMinimum,
  textFitMode,
} from "./static-text";

export type RichTextRun<Font extends object> = {
  text: string;
  x: number;
  width: number;
  ascent: number;
  descent: number;
  style: SpanStyle<Font>;
  sourceStart: number;
};
export type RichTextLayout<Font extends object> = Omit<TextLayout, "lines"> & {
  lines: {
    text: string;
    x: number;
    y: number;
    width: number;
    runs: RichTextRun<Font>[];
  }[];
};
const segmenter = new Intl.Segmenter("ko", { granularity: "grapheme" });

/** Editor and independent output use the same mixed-face measurement, wrapping,
 * fitting and baseline. UTF-16 source offsets never refer to normalized display text. */
export function layoutStaticRichText<Font extends object>(
  node: StaticTextSource & { textFormatting: SpanFormatting<Font> },
  measure: (
    text: string,
    size: number,
    spacing: number,
    style: SpanStyle<Font>,
  ) => TextMetrics,
): RichTextLayout<Font> {
  if (node.textFormatting.sourceText !== node.text)
    throw new Error("부분 서식의 원문을 다시 확인하세요.");
  const mode = textFitMode(node),
    limit = mode === "none" ? Infinity : textFitLines(node);
  const plain: SpanStyle<Font> = {};
  const paragraphs: {
    text: string;
    style: SpanStyle<Font>;
    sourceStart: number;
  }[][] = [[]];
  let runIndex = 0;
  for (const part of segmenter.segment(node.text)) {
    while (
      node.textFormatting.runs[runIndex] &&
      (node.textFormatting.runs[runIndex]?.end ?? 0) <= part.index
    )
      runIndex++;
    const run = node.textFormatting.runs[runIndex];
    const style = run && run.start <= part.index ? run.style : plain;
    if (/^[\r\n]+$/.test(part.segment)) {
      if (mode === "shrink" || mode === "scale-x")
        paragraphs[0]?.push({ text: " ", style, sourceStart: part.index });
      else paragraphs.push([]);
    } else
      paragraphs
        .at(-1)
        ?.push({ text: part.segment, style, sourceStart: part.index });
  }
  const at = (size: number): RichTextLayout<Font> => {
    const spacing = (size * (node.letterSpacing ?? 0)) / 100;
    const measured = (tokens: (typeof paragraphs)[number]) => {
      const spans: {
        text: string;
        style: SpanStyle<Font>;
        sourceStart: number;
      }[] = [];
      for (const token of tokens) {
        const last = spans.at(-1);
        if (last?.style === token.style) last.text += token.text;
        else spans.push({ ...token });
      }
      let width = 0,
        left = 0,
        right = 0,
        ascent = 0,
        descent = 0;
      const runs: RichTextRun<Font>[] = [];
      for (const span of spans) {
        const m = measure(span.text, size, spacing, span.style);
        left = Math.min(left, width - (m.left ?? 0));
        right = Math.max(right, width + (m.right ?? m.width));
        ascent = Math.max(ascent, m.ascent);
        descent = Math.max(descent, m.descent);
        runs.push({
          ...span,
          x: width,
          width: m.width,
          ascent: m.ascent,
          descent: m.descent,
        });
        width += m.width;
      }
      if (!spans.length) {
        const m = measure("", size, spacing, plain);
        ascent = m.ascent;
        descent = m.descent;
      }
      const overhang = Math.max(0, -left, right - width);
      return {
        text: tokens.map((t) => t.text).join(""),
        width,
        left: -left,
        right,
        inkWidth: width + 2 * overhang,
        ascent,
        descent,
        runs,
      };
    };
    const lines: ReturnType<typeof measured>[] = [];
    for (const tokens of paragraphs) {
      if (mode !== "wrap" || !tokens.length) lines.push(measured(tokens));
      else {
        let start = 0;
        while (start < tokens.length) {
          let low = start,
            high = tokens.length;
          while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            if (measured(tokens.slice(start, middle)).inkWidth <= node.width)
              low = middle;
            else high = middle - 1;
          }
          let end = Math.max(start + 1, low);
          if (end < tokens.length && !/^\s$/u.test(tokens[end]?.text ?? ""))
            for (let i = end - 1; i > start; i--)
              if (/^\s$/u.test(tokens[i]?.text ?? "")) {
                end = i + 1;
                break;
              }
          const slice = tokens.slice(start, end);
          while (slice.length && /^\s+$/u.test(slice.at(-1)?.text ?? ""))
            slice.pop();
          lines.push(measured(slice));
          start = end;
          while (
            start < tokens.length &&
            /^\s$/u.test(tokens[start]?.text ?? "")
          )
            start++;
          if (lines.length > limit) break;
        }
      }
      if (lines.length > limit) break;
    }
    const baseline = Math.max(size, ...lines.map((l) => l.ascent));
    const bottom =
      baseline +
      ((lines.length - 1) * size * (node.lineHeight ?? 125)) / 100 +
      (lines.at(-1)?.descent ?? 0);
    const reason = !node.text.trim()
      ? null
      : lines.length > limit
        ? "lines"
        : lines.some((l) => l.inkWidth > node.width + 0.01)
          ? "width"
          : bottom > node.height + 0.01
            ? "height"
            : null;
    return {
      contentWidth: Math.max(0, ...lines.map((line) => line.inkWidth)),
      contentHeight: bottom,
      fontSize: size,
      overflow: !!reason,
      reason,
      shrunk: size < node.fontSize,
      lines: lines.slice(0, limit).map((l, i) => ({
        text: l.text,
        width: l.width,
        runs: l.runs,
        x:
          node.align === "center"
            ? node.width / 2
            : node.align === "right"
              ? node.width - Math.max(0, l.right - l.width)
              : Math.max(0, l.left),
        y: baseline + (i * size * (node.lineHeight ?? 125)) / 100,
      })),
    };
  };
  const initial = at(node.fontSize);
  if (mode === "scale-x") {
    const needed = Math.min(
      1,
      node.width / Math.max(1, initial.contentWidth ?? 1),
    );
    const scaleX = Math.max(textFitMinimum(node) / node.fontSize, needed);
    const reason =
      node.text.trim() && (initial.contentHeight ?? 0) > node.height + 0.01
        ? "height"
        : needed < scaleX - 1e-8
          ? "width"
          : null;
    return { ...initial, scaleX, reason, overflow: !!reason };
  }
  if (mode === "none" || !initial.overflow) return initial;
  let low = Math.max(8, Math.ceil(textFitMinimum(node))),
    high = Math.floor(node.fontSize);
  const minimum = at(low);
  if (minimum.overflow) return minimum;
  let best = minimum;
  while (low < high) {
    const size = Math.ceil((low + high) / 2),
      candidate = at(size);
    if (candidate.overflow) high = size - 1;
    else {
      low = size;
      best = candidate;
    }
  }
  return best;
}
