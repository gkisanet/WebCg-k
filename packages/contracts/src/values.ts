import { z } from "zod";

export const id = z.string().min(1).max(160);
export const revision = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER);
export const graphicReferenceSchema = z.strictObject({ id, revision });

/** For already validated JSON values. Preserve own keys, including __proto__. */
export function canonicalJson(input: unknown): string {
  return JSON.stringify(input, (_key, value: unknown) => {
    if (value && typeof value === "object" && !Array.isArray(value))
      return Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      );
    return value;
  });
}
