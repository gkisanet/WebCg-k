import type {
  SpanFormatting,
  SpanStyle,
  TextElement,
  TextStyle,
} from "@webcg/contracts";

type SceneFont = NonNullable<TextStyle["font"]>;
type LineSource<Font extends object> = {
  width: number;
  wrap: "none" | "grapheme";
  textFormatting?: SpanFormatting<Font> | null;
};

export interface MeasuredTextRun<Font extends object = SceneFont> {
  text: string;
  width: number;
  x: number;
  style: SpanStyle<Font>;
  sourceStart: number;
  ascent?: number;
  descent?: number;
}

export interface TextLine<Font extends object = SceneFont> {
  text: string;
  x: number;
  y: number;
  width: number;
  runs?: MeasuredTextRun<Font>[];
}
export interface TextLayout<Font extends object = SceneFont> {
  id: string;
  lines: TextLine<Font>[];
  overflow: boolean;
  fontSize?: number;
  shrunk?: boolean;
  scaleX?: number;
  reason?: "width" | "height" | "lines" | null;
}
const segmenter = new Intl.Segmenter("ko", { granularity: "grapheme" });

export function textParagraphs(value: string): string[] {
  return value.replace(/\r\n?/g, "\n").split("\n");
}

/** measure includes the prepared font and letterSpacing, just as Canvas drawing does. */
export function measureTextLines<Font extends object = SceneFont>(
  element: LineSource<Font>,
  value: string,
  measure: (text: string, style?: SpanStyle<Font>) => number,
): { text: string; width: number; runs?: MeasuredTextRun<Font>[] }[] {
  if (element.textFormatting?.runs.length)
    return measureRichLines(element, value, measure);
  const lines: string[] = [];
  for (const paragraph of textParagraphs(value)) {
    if (element.wrap === "none") {
      lines.push(paragraph);
      continue;
    }
    let line = "";
    for (const { segment } of segmenter.segment(paragraph)) {
      if (line && measure(line + segment) > element.width) {
        lines.push(line);
        line = "";
      }
      line += segment;
    }
    lines.push(line);
  }
  return lines.map((text) => ({ text, width: measure(text) }));
}

function measureRichLines<Font extends object>(
  element: LineSource<Font>,
  value: string,
  measure: (text: string, style?: SpanStyle<Font>) => number,
) {
  const formatting = element.textFormatting;
  if (!formatting || formatting.sourceText !== value)
    throw new Error("텍스트 서식 원문이 일치하지 않습니다.");
  const lines: {
    text: string;
    width: number;
    runs: MeasuredTextRun<Font>[];
  }[] = [];
  let runs: MeasuredTextRun<Font>[] = [];
  let width = 0;
  let index = 0;
  let previousStyle: SpanStyle<Font> | null = null;
  const plain: SpanStyle<Font> = {};
  const finish = () => {
    lines.push({ text: runs.map((run) => run.text).join(""), width, runs });
    runs = [];
    width = 0;
    previousStyle = null;
  };
  for (const part of segmenter.segment(value)) {
    while (
      formatting.runs[index] &&
      (formatting.runs[index]?.end ?? 0) <= part.index
    )
      index++;
    const source = formatting.runs[index];
    const style = source && source.start <= part.index ? source.style : plain;
    if (/^[\r\n]+$/.test(part.segment)) {
      finish();
      continue;
    }
    const last = runs.at(-1);
    const joined = last && previousStyle === style;
    const candidate = joined ? last.text + part.segment : part.segment;
    const measured = measure(candidate, style);
    const total = width + measured - (joined ? last.width : 0);
    if (element.wrap === "grapheme" && runs.length && total > element.width) {
      finish();
      const size = measure(part.segment, style);
      runs.push({
        text: part.segment,
        width: size,
        x: 0,
        style,
        sourceStart: part.index,
      });
      width = size;
    } else if (joined) {
      last.text = candidate;
      last.width = measured;
      width = total;
    } else {
      runs.push({
        text: part.segment,
        width: measured,
        x: width,
        style,
        sourceStart: part.index,
      });
      width = total;
    }
    previousStyle = style;
  }
  finish();
  return lines;
}

export function layoutText<Font extends object = SceneFont>(
  element: LineSource<Font> &
    Pick<
      TextElement,
      "id" | "height" | "lineHeight" | "align" | "verticalAlign"
    > &
    Partial<Omit<TextElement, "textFormatting" | "type">>,
  value: string,
  measure: (text: string, style?: SpanStyle<Font>) => number,
): TextLayout<Font> {
  const lines = measureTextLines(element, value, measure);
  const contentHeight = lines.length * element.lineHeight;
  const extra = element.height - contentHeight;
  const top =
    element.verticalAlign === "middle"
      ? extra / 2
      : element.verticalAlign === "bottom"
        ? extra
        : 0;
  return {
    id: element.id,
    overflow:
      contentHeight > element.height ||
      lines.some((line) => line.width > element.width),
    lines: lines.map((line, index) => ({
      ...line,
      x:
        element.align === "center"
          ? element.width / 2
          : element.align === "right"
            ? element.width
            : 0,
      y: top + index * element.lineHeight + element.lineHeight / 2,
    })),
  };
}
