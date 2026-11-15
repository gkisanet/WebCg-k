import { z } from "zod";
import { canonicalJson } from "./values";

/** Persist immutable output identity, never credentials or display object URLs. */
export const htmlImageValueSchema = z
  .strictObject({
    kind: z.literal("image-asset"),
    asset: z.strictObject({
      id: z.string().min(1).max(160),
      revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      url: z.string().min(1).max(2048),
    }),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    byteLength: z
      .number()
      .int()
      .positive()
      .max(68 * 1024 * 1024),
    width: z.number().int().positive().max(16384),
    height: z.number().int().positive().max(16384),
  })
  .refine((v) => v.width * v.height <= 16_777_216, "HTML image pixel budget");
export type HtmlImageValue = z.infer<typeof htmlImageValueSchema>;
export const MAX_HTML_VALUE_TEXT_LENGTH = 20_000_000;
export const htmlValueSchema = z.union([
  z.string().max(MAX_HTML_VALUE_TEXT_LENGTH),
  z.number().finite(),
  z.boolean(),
  htmlImageValueSchema,
]);
export type HtmlValue = z.infer<typeof htmlValueSchema>;
const htmlValueEntrySchema = z.tuple([
  z.string().min(1).max(160),
  htmlValueSchema,
]);
/** Stable field IDs can be prototype-like own keys; never silently discard input. */
export const htmlValuesSchema = z
  .unknown()
  .transform((value, context): Record<string, HtmlValue> => {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.entries(value).length > 200
    ) {
      context.addIssue({
        code: "custom",
        message: "HTML 입력 객체를 확인하세요.",
      });
      return z.NEVER;
    }
    const entries: [string, HtmlValue][] = [];
    for (const [key, raw] of Object.entries(value)) {
      const parsed = htmlValueEntrySchema.safeParse([key, raw]);
      if (!parsed.success) {
        context.addIssue({
          code: "custom",
          path: [key],
          message: "HTML 입력을 확인하세요.",
        });
        return z.NEVER;
      }
      entries.push(parsed.data);
    }
    return Object.fromEntries(entries);
  });
export function isHtmlImageValue(value: unknown): value is HtmlImageValue {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    htmlImageValueSchema.safeParse(value).success
  );
}

/** Retain both defaults and overrides, with one unambiguous identity per file. */
export function htmlRequiredImages(
  document: { values: Record<string, HtmlValue> },
  data: Record<string, HtmlValue> = {},
): HtmlImageValue[] {
  const images = new Map<string, HtmlImageValue>();
  for (const value of [
    ...Object.values(document.values),
    ...Object.values(data),
  ]) {
    if (!isHtmlImageValue(value)) continue;
    const key = canonicalJson([value.asset.id, value.asset.revision]);
    const prior = images.get(key);
    if (prior && canonicalJson(prior) !== canonicalJson(value))
      throw new Error("html_image_identity_conflict");
    images.set(key, value);
  }
  // Limit the retained preparation, not just individual decoder inputs.
  if (
    [...images.values()].reduce((n, image) => n + image.byteLength, 0) >
    128 * 1024 * 1024
  )
    throw new Error("html_image_asset_budget");
  return [...images.values()];
}
