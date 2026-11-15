import { z } from "zod";
import { id, revision } from "./values";

export const playoutNotificationIdSchema = z
  .string()
  .regex(/^[1-9]\d{0,18}$/)
  .refine((value) => BigInt(value) <= 9223372036854775807n);
export const playoutSourceNotificationSchema = z.strictObject({
  id: playoutNotificationIdSchema,
  projectId: id,
  projectTitle: z.string().min(1).max(160),
  cuesheetId: id,
  cuesheetTitle: z.string().min(1).max(160),
  cuesheetRevision: revision.min(1),
  read: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type PlayoutSourceNotification = z.infer<
  typeof playoutSourceNotificationSchema
>;
export const playoutSourceNotificationsSchema = z.strictObject({
  workspaceId: id,
  actorId: id,
  items: z.array(playoutSourceNotificationSchema).max(50),
  nextCursor: playoutNotificationIdSchema.nullable(),
  readThrough: playoutNotificationIdSchema.nullable(),
});
