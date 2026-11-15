import { z } from "zod";
import {
  formatSpanRange,
  graphemeBoundaries,
  rebaseSpanFormatting,
  spanStyleAt,
} from "./text-spans";
import { id, revision } from "./values";

export { graphemeBoundaries, snapTextRange } from "./text-spans";

export const MAX_TEXT_RUNS = 1024;
const color = z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/);
export const textStyleSchema = z.strictObject({
  font: z.strictObject({ id, revision }).optional(),
  color: color.optional(),
  highlight: color.nullable().optional(),
  underline: z.boolean().optional(),
});
export type TextStyle = z.infer<typeof textStyleSchema>;
export const textRunSchema = z.strictObject({
  start: z.number().int().min(0).max(20_000),
  end: z.number().int().min(1).max(20_000),
  style: textStyleSchema,
});
export type TextRun = z.infer<typeof textRunSchema>;
export const textFormattingSchema = z
  .strictObject({
    sourceText: z.string().max(20_000),
    runs: z.array(textRunSchema).max(MAX_TEXT_RUNS),
  })
  .superRefine((formatting, context) => {
    const boundaries = new Set(graphemeBoundaries(formatting.sourceText));
    let previousEnd = 0;
    formatting.runs.forEach((run, index) => {
      if (
        run.start < previousEnd ||
        run.end <= run.start ||
        !boundaries.has(run.start) ||
        !boundaries.has(run.end)
      )
        context.addIssue({
          code: "custom",
          path: ["runs", index],
          message:
            "서식 범위는 글자 경계의 정렬된 겹치지 않는 구간이어야 합니다.",
        });
      if (!Object.keys(run.style).length)
        context.addIssue({
          code: "custom",
          path: ["runs", index, "style"],
          message: "빈 서식 구간은 저장하지 않습니다.",
        });
      previousEnd = run.end;
    });
  });
export type TextFormatting = z.infer<typeof textFormattingSchema>;

export function styleAt(runs: readonly TextRun[], offset: number): TextStyle {
  return spanStyleAt([...runs], offset);
}

export function formatTextRange(
  text: string,
  formatting: TextFormatting | null | undefined,
  start: number,
  end: number,
  patch: TextStyle | null | ((style: TextStyle) => TextStyle),
): TextFormatting | null {
  const result = formatSpanRange(text, formatting, start, end, patch);
  return result ? textFormattingSchema.parse(result) : null;
}

export function rebaseTextFormatting(
  previous: string,
  next: string,
  formatting: TextFormatting | null | undefined,
): TextFormatting | null {
  const result = rebaseSpanFormatting(previous, next, formatting);
  return result ? textFormattingSchema.parse(result) : null;
}
