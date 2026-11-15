import { z } from "zod";
import {
  playoutProjectSourceApplySchema,
  playoutProjectSourceReviewSchema,
} from "./playout-source-project";
import { id, revision } from "./values";

export const playoutSourceReviewResponseSchema = z.strictObject({
  review: playoutProjectSourceReviewSchema,
  token: z.string().regex(/^[0-9a-f]{64}$/),
  output: z.strictObject({
    blockIds: z.array(id).max(16),
    confirmed: z.boolean(),
    serverNowMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    lastConfirmedAtMs: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .nullable(),
  }),
});
export type PlayoutSourceReviewResponse = z.infer<
  typeof playoutSourceReviewResponseSchema
>;
export const playoutSourceApplyRequestSchema =
  playoutProjectSourceApplySchema.extend({
    expectedProjectRevision: revision.min(1),
    expectedCuesheetRevision: revision.min(1),
    reviewToken: z.string().regex(/^[0-9a-f]{64}$/),
  });
export type PlayoutSourceApplyRequest = z.infer<
  typeof playoutSourceApplyRequestSchema
>;
