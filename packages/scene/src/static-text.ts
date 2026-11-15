export type StaticTextSource = {
  text: string;
  width: number;
  height: number;
  fontSize: number;
  bold: boolean;
  align: "left" | "center" | "right";
  textFit?: "none" | "shrink" | "wrap" | "scale-x";
  minFontSize?: number;
  maxLines?: number;
  letterSpacing?: number;
  lineHeight?: number;
};
const graphicLeading = (node: StaticTextSource) => node.lineHeight ?? 125;
const graphicTracking = (node: StaticTextSource) => node.letterSpacing ?? 0;

export type TextMetrics = {
  width: number;
  ascent: number;
  descent: number;
  left?: number;
  right?: number;
};
export type MeasureText = (
  text: string,
  size: number,
  bold: boolean,
  letterSpacing?: number,
) => TextMetrics;
export type TextLayout = {
  contentWidth?: number;
  contentHeight?: number;
  fontSize: number;
  lines: { text: string; x: number; y: number; width: number }[];
  overflow: boolean;
  reason: "width" | "height" | "lines" | null;
  shrunk: boolean;
  scaleX?: number;
};
export const textFitProperties = [
  "textFit",
  "minFontSize",
  "maxLines",
] as const;
export const textFitMode = (node: StaticTextSource) => node.textFit ?? "none";
export const textFitMinimum = (node: StaticTextSource) =>
  Math.min(node.fontSize, node.minFontSize ?? 24);
export const textFitLines = (node: StaticTextSource) =>
  ["shrink", "scale-x"].includes(textFitMode(node)) ? 1 : (node.maxLines ?? 2);
const segmenter = new Intl.Segmenter("ko", { granularity: "grapheme" });
const normalizeBreaks = (text: string) => text.replace(/\r\n?/g, "\n");
// Leave room for ink extending beyond its advance (e.g. j, accents), for every alignment.
const inkWidth = (metrics: TextMetrics) =>
  metrics.width +
  2 *
    Math.max(
      0,
      metrics.left ?? 0,
      (metrics.right ?? metrics.width) - metrics.width,
    );

function wrap(
  text: string,
  width: number,
  limit: number,
  measure: (text: string) => TextMetrics,
) {
  const result: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (!paragraph) result.push("");
    else {
      const chars = Array.from(segmenter.segment(paragraph), (s) => s.segment);
      let start = 0;
      while (start < chars.length) {
        let low = start,
          high = chars.length;
        // Find a fitting grapheme boundary. Never split emoji or combining sequences.
        while (low < high) {
          const middle = Math.ceil((low + high) / 2);
          if (inkWidth(measure(chars.slice(start, middle).join(""))) <= width)
            low = middle;
          else high = middle - 1;
        }
        let end = Math.max(start + 1, low);
        if (end < chars.length && !/^\s$/u.test(chars[end] ?? "")) {
          for (let i = end - 1; i > start; i--) {
            if (/^\s$/u.test(chars[i] ?? "")) {
              end = i + 1;
              break;
            }
          }
        }
        result.push(chars.slice(start, end).join("").trimEnd());
        start = end;
        while (start < chars.length && /^\s$/u.test(chars[start] ?? ""))
          start++;
        // One extra line proves failure without measuring thousands of hidden lines.
        if (result.length > limit) return result;
      }
    }
    if (result.length > limit) return result;
  }
  return result;
}

/** Derived display only: source text, nominal font size and element bounds never change. */
export function layoutStaticText(
  node: StaticTextSource,
  measure: MeasureText,
): TextLayout {
  const mode = textFitMode(node);
  const text = normalizeBreaks(node.text);
  const limit = mode === "none" ? Infinity : textFitLines(node);
  const at = (size: number): TextLayout => {
    const metrics = (value: string) =>
      measure(value, size, node.bold, (size * graphicTracking(node)) / 100);
    const lines =
      mode === "shrink" || mode === "scale-x"
        ? [text.replaceAll("\n", " ")]
        : mode === "wrap"
          ? wrap(text, node.width, limit, metrics)
          : text.split("\n");
    const measurements = lines.map((line) => metrics(line));
    const baseline = Math.max(size, ...measurements.map((m) => m.ascent));
    const bottom =
      baseline +
      ((lines.length - 1) * size * graphicLeading(node)) / 100 +
      (measurements.at(-1)?.descent ?? 0);
    const reason = !text.trim()
      ? null
      : lines.length > limit
        ? "lines"
        : measurements.some((m) => inkWidth(m) > node.width + 0.01)
          ? "width"
          : bottom > node.height + 0.01
            ? "height"
            : null;
    return {
      contentWidth: Math.max(0, ...measurements.map(inkWidth)),
      contentHeight: bottom,
      fontSize: size,
      overflow: !!reason,
      reason,
      shrunk: size < node.fontSize,
      lines: lines.slice(0, limit).map((line, index) => {
        const m = measurements[index];
        return {
          text: line,
          x:
            node.align === "center"
              ? node.width / 2
              : node.align === "right"
                ? node.width -
                  Math.max(0, (m?.right ?? m?.width ?? 0) - (m?.width ?? 0))
                : Math.max(0, m?.left ?? 0),
          y: baseline + (index * size * graphicLeading(node)) / 100,
          width: m ? inkWidth(m) : 0,
        };
      }),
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
      text.trim() && (initial.contentHeight ?? 0) > node.height + 0.01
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
