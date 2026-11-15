import { z } from "zod";
import { graphicReferenceSchema, revision } from "./values";

/** The existing scene publication remains the authority for native graphics. */
export const graphicSourceReferenceSchema = z.strictObject({
  kind: z.enum(["scene", "html"]),
  publication: graphicReferenceSchema.extend({ revision: revision.min(1) }),
});
export type GraphicSourceReference = z.infer<
  typeof graphicSourceReferenceSchema
>;

/** Reuse a validated JSON recipe without sharing identities or mutable input objects.
 * Parent relationships are optional for the flat mockup, mandatory in the v2 tree.
 */
export function copyGraphicItems<
  T extends { id: string; parentId?: string | null },
>(source: readonly T[], nextId: () => string): T[] {
  const oldIds = new Set(source.map((item) => item.id));
  if (oldIds.size !== source.length)
    throw new Error("bundle_identity_collision");
  const ids = new Map(source.map((item) => [item.id, nextId()]));
  if (
    new Set(ids.values()).size !== source.length ||
    [...ids.values()].some((id) => !id || oldIds.has(id))
  )
    throw new Error("bundle_identity_collision");
  return source.map((original) => {
    const item = JSON.parse(JSON.stringify(original)) as T;
    item.id = ids.get(original.id) as string;
    if (original.parentId) {
      const parent = ids.get(original.parentId);
      if (!parent) throw new Error("bundle_identity_missing");
      item.parentId = parent;
    }
    return item;
  });
}
