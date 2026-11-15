import { z } from "zod";
import { graphicUsageSchema, isCuesheetHtml } from "./authoring";
import { htmlCuesheetUsageSchema } from "./html-cuesheet";

/** Native scenes and HTML keep their actual executable publication/input models. */
export const playoutUsageSchema = z.union([
  graphicUsageSchema,
  htmlCuesheetUsageSchema,
]);
export type PlayoutUsage = z.infer<typeof playoutUsageSchema>;
export function playoutUsageReference(usage: PlayoutUsage) {
  return isCuesheetHtml(usage) ? usage.ref : usage.instance.definitionRef;
}
export function copyPlayoutUsage(
  value: PlayoutUsage,
  id: string,
  parentId: string | null,
  nextId: () => string,
): PlayoutUsage {
  const usage = playoutUsageSchema.parse(value);
  return isCuesheetHtml(usage)
    ? { ...usage, id, parentId, revision: 1 }
    : {
        ...usage,
        id,
        parentId,
        revision: 1,
        instance: { ...usage.instance, id: nextId(), revision: 1 },
      };
}
