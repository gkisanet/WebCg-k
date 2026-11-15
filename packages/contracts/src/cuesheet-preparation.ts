import { z } from "zod";
import { designTaskContextSchema, designTaskSchema } from "./design-tasks";
import { id } from "./values";

/** A current source receipt, not an assertion that browser assets/rendering are ready. */
export const cuesheetPreparationSchema = z.strictObject({
  workspaceId: id,
  actorId: id,
  cue: designTaskContextSchema.shape.cue,
  items: designTaskContextSchema.shape.items,
  stamp: z.string().regex(/^[0-9a-f]{64}$/),
  canUseAssets: z.boolean(),
  tasks: z.array(
    designTaskSchema
      .pick({
        id: true,
        title: true,
        sectionId: true,
        entryId: true,
        status: true,
        revision: true,
      })
      .extend({ needsReview: z.boolean(), appliedItemIds: z.array(id) }),
  ),
});
export type CuesheetPreparation = z.infer<typeof cuesheetPreparationSchema>;
