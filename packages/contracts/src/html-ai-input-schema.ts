import { z } from "zod";
import { htmlInputRulesSchema } from "./html-inputs";

const key = z
    .string()
    .regex(/^[a-zA-Z]\w*$/)
    .max(160),
  ref = z.string().min(1).max(160);
const limits = z.strictObject({
  min: z.number().finite().nullable(),
  max: z.number().finite().nullable(),
  integer: z.boolean().nullable(),
});
const table = z.strictObject({
  columns: z
    .array(
      z.strictObject({
        key,
        label: ref,
        type: z.enum(["text", "number", "select", "color"]),
        options: z.array(z.string().max(4000)).min(1).max(200).nullable(),
        limits: limits.nullable(),
        required: z.boolean().nullable(),
      }),
    )
    .min(1)
    .max(16),
  minRows: z.number().int().min(0).max(200),
  maxRows: z.number().int().min(1).max(200),
  filterColumn: key.nullable(),
  maxRowsPerGroup: z
    .strictObject({ column: key, max: z.number().int().min(1).max(200) })
    .nullable(),
  sums: z
    .array(
      z.strictObject({
        column: key,
        groupBy: key.nullable(),
        max: z.number().finite(),
      }),
    )
    .max(16)
    .nullable(),
});
/** Explicit nullable slots make this a closed, strict provider JSON Schema.
 * null at field metadata removes that setting; null rules preserves existing rules. */
export const htmlAiInputSchemaPatch = z.strictObject({
  fields: z
    .array(
      z.strictObject({
        fieldId: ref,
        limits: limits.nullable(),
        table: table.nullable(),
        optionsFrom: z.strictObject({ fieldId: ref, column: key }).nullable(),
      }),
    )
    .max(100),
  rules: htmlInputRulesSchema.nullable(),
});
export type HtmlAiInputSchemaPatch = z.infer<typeof htmlAiInputSchemaPatch>;
export const htmlAiInputSchemaJson = z.toJSONSchema(htmlAiInputSchemaPatch);
/** Convert wire nulls to absent optional properties, without discarding 0/false. */
export function compactHtmlInputMetadata(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(compactHtmlInputMetadata);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== null)
        .map(([k, v]) => [k, compactHtmlInputMetadata(v)]),
    );
  return value;
}
