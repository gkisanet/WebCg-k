import { z } from "zod";
import {
  staticEditorFaceWeights,
  staticEditorFontFamilySchema,
} from "./static-editor-fonts";
import { MAX_TEXT_RUNS, textStyleSchema } from "./text-runs";
import {
  formatSpanRange,
  graphemeBoundaries,
  rebaseSpanFormatting,
  spanStyleAt,
} from "./text-spans";

export const editorTextFontSchema = z
  .strictObject({
    family: staticEditorFontFamilySchema,
    weight: z.number().int().min(100).max(900),
  })
  .refine(
    (v) => staticEditorFaceWeights(v.family).includes(v.weight),
    "서체가 제공하는 굵기를 선택하세요.",
  );
export type EditorTextFont = z.infer<typeof editorTextFontSchema>;
export const editorTextStyleSchema = textStyleSchema
  .omit({ font: true })
  .extend({ font: editorTextFontSchema.optional() });
export type EditorTextStyle = z.infer<typeof editorTextStyleSchema>;
export const editorTextFormattingSchema = z
  .strictObject({
    sourceText: z.string().max(4000),
    runs: z
      .array(
        z.strictObject({
          start: z.number().int().min(0).max(4000),
          end: z.number().int().min(1).max(4000),
          style: editorTextStyleSchema,
        }),
      )
      .max(MAX_TEXT_RUNS),
  })
  .superRefine((v, context) => {
    const edges = new Set(graphemeBoundaries(v.sourceText));
    let end = 0;
    v.runs.forEach((run, i) => {
      if (
        run.start < end ||
        run.end <= run.start ||
        !edges.has(run.start) ||
        !edges.has(run.end)
      )
        context.addIssue({
          code: "custom",
          path: ["runs", i],
          message: "글자 경계의 겹치지 않는 서식 범위를 사용하세요.",
        });
      if (!Object.keys(run.style).length)
        context.addIssue({
          code: "custom",
          path: ["runs", i, "style"],
          message: "빈 서식 범위는 저장하지 않습니다.",
        });
      end = run.end;
    });
  });
export type EditorTextFormatting = z.infer<typeof editorTextFormattingSchema>;
export function editorTextStyleAt(
  formatting: EditorTextFormatting | null | undefined,
  offset: number,
): EditorTextStyle {
  return spanStyleAt(formatting?.runs ?? [], offset);
}
export function formatEditorTextRange(
  text: string,
  formatting: EditorTextFormatting | null | undefined,
  start: number,
  end: number,
  patch: EditorTextStyle | null | ((style: EditorTextStyle) => EditorTextStyle),
): EditorTextFormatting | null {
  const result = formatSpanRange(text, formatting, start, end, patch);
  return result ? editorTextFormattingSchema.parse(result) : null;
}
export function rebaseEditorTextFormatting(
  previous: string,
  next: string,
  formatting: EditorTextFormatting | null | undefined,
): EditorTextFormatting | null {
  const result = rebaseSpanFormatting(previous, next, formatting);
  return result ? editorTextFormattingSchema.parse(result) : null;
}
