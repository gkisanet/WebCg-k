import { z } from "zod";
import { id, revision } from "./values";

export const catalogAssetReviewSchema = z
  .strictObject({
    workspaceId: id,
    sourceId: id,
    sourceRevision: revision,
    title: z.string().min(1).max(160),
    purpose: z.enum(["publication", "share"]),
    candidateDigest: z.string().regex(/^[a-f0-9]{64}$/),
    assets: z
      .array(
        z.strictObject({
          id,
          revision,
          kind: z.enum(["font", "image"]),
          name: z.string().min(1).max(255),
          sha256: z.string().regex(/^[a-f0-9]{64}$/),
          byteLength: z
            .number()
            .int()
            .positive()
            .max(68 * 1024 * 1024),
          workspaceUsable: z.boolean(),
          license: z.string().max(4000).optional(),
        }),
      )
      .max(232),
  })
  .refine(
    (r) =>
      new Set(r.assets.map((a) => JSON.stringify([a.id, a.revision]))).size ===
      r.assets.length,
    "Duplicate catalog dependency",
  );
export type CatalogAssetReview = z.infer<typeof catalogAssetReviewSchema>;
export const catalogAssetDisclosureSchema = z.strictObject({
  candidateDigest: catalogAssetReviewSchema.shape.candidateDigest,
  confirmed: z.literal(true),
});
export type CatalogAssetDisclosure = z.infer<
  typeof catalogAssetDisclosureSchema
>;
