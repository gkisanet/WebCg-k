import { canonicalJson } from "./values";

export type SpanStyle<Font extends object> = {
  font?: Font;
  color?: string;
  highlight?: string | null;
  underline?: boolean;
};
export type SpanFormatting<Font extends object> = {
  sourceText: string;
  runs: { start: number; end: number; style: SpanStyle<Font> }[];
};
const segmenter = new Intl.Segmenter("ko", { granularity: "grapheme" });
export function graphemeBoundaries(text: string): number[] {
  return [...Array.from(segmenter.segment(text), (p) => p.index), text.length];
}
export function snapTextRange(text: string, start: number, end: number) {
  const edges = graphemeBoundaries(text);
  const lo = Math.max(0, Math.min(text.length, start, end));
  const hi = Math.max(lo, Math.min(text.length, Math.max(start, end)));
  return {
    start: edges.filter((offset) => offset <= lo).at(-1) ?? 0,
    end:
      lo === hi
        ? (edges.filter((offset) => offset <= lo).at(-1) ?? 0)
        : (edges.find((offset) => offset >= hi) ?? text.length),
  };
}
export function spanStyleAt<Font extends object>(
  runs: SpanFormatting<Font>["runs"],
  offset: number,
): SpanStyle<Font> {
  return runs.find((r) => r.start <= offset && offset < r.end)?.style ?? {};
}
function append<Font extends object>(
  runs: SpanFormatting<Font>["runs"],
  start: number,
  end: number,
  style: SpanStyle<Font>,
) {
  if (start >= end || !Object.keys(style).length) return;
  const previous = runs.at(-1);
  if (
    previous?.end === start &&
    canonicalJson(previous.style) === canonicalJson(style)
  )
    previous.end = end;
  else
    runs.push({
      start,
      end,
      style: { ...style, ...(style.font ? { font: { ...style.font } } : {}) },
    });
}
/** Shared range math for named editor faces and immutable registered font refs.
 * Callers validate the result with their own strict, bounded document schema. */
export function formatSpanRange<Font extends object>(
  text: string,
  formatting: SpanFormatting<Font> | null | undefined,
  start: number,
  end: number,
  patch: SpanStyle<Font> | null | ((style: SpanStyle<Font>) => SpanStyle<Font>),
): SpanFormatting<Font> | null {
  const range = snapTextRange(text, start, end);
  const existing = formatting?.sourceText === text ? formatting.runs : [];
  if (range.start === range.end)
    return formatting?.sourceText === text ? formatting : null;
  const edges = [
    ...new Set([
      0,
      text.length,
      range.start,
      range.end,
      ...existing.flatMap((r) => [r.start, r.end]),
    ]),
  ].sort((a, b) => a - b);
  const runs: SpanFormatting<Font>["runs"] = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const from = edges[i] as number,
      to = edges[i + 1] as number;
    const current = spanStyleAt(existing, from);
    const inside = from >= range.start && to <= range.end;
    append(
      runs,
      from,
      to,
      inside
        ? patch === null
          ? {}
          : typeof patch === "function"
            ? patch(current)
            : { ...current, ...patch }
        : current,
    );
  }
  return runs.length ? { sourceText: text, runs } : null;
}
/** Local typing inherits the edited span; external replacement still requires review. */
export function rebaseSpanFormatting<Font extends object>(
  previous: string,
  next: string,
  formatting: SpanFormatting<Font> | null | undefined,
): SpanFormatting<Font> | null {
  if (!formatting || formatting.sourceText !== previous) return null;
  if (previous === next) return formatting;
  const before = Array.from(segmenter.segment(previous)),
    after = Array.from(segmenter.segment(next));
  let prefix = 0,
    suffix = 0;
  while (
    prefix < before.length &&
    prefix < after.length &&
    before[prefix]?.segment === after[prefix]?.segment
  )
    prefix++;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - suffix - 1]?.segment ===
      after[after.length - suffix - 1]?.segment
  )
    suffix++;
  const start = before[prefix]?.index ?? previous.length;
  const oldEnd = before[before.length - suffix]?.index ?? previous.length;
  const newEnd = after[after.length - suffix]?.index ?? next.length;
  const delta = newEnd - oldEnd;
  const runs: SpanFormatting<Font>["runs"] = [];
  for (const run of formatting.runs)
    append(runs, run.start, Math.min(run.end, start), run.style);
  append(
    runs,
    start,
    newEnd,
    spanStyleAt(
      formatting.runs,
      start === oldEnd && start > 0 ? start - 1 : start,
    ),
  );
  for (const run of formatting.runs)
    append(
      runs,
      Math.max(run.start, oldEnd) + delta,
      run.end + delta,
      run.style,
    );
  return runs.length ? { sourceText: next, runs } : null;
}
