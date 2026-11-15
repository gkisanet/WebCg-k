import { z } from "zod";
import {
  communicationContextSchema,
  communicationTargetSchema,
} from "./communication";
import { communicationNoticeSchema } from "./communication-notices";
import { designTaskSchema } from "./design-tasks";
import {
  playoutNotificationIdSchema,
  playoutSourceNotificationSchema,
} from "./playout-notifications";
import { id, revision } from "./values";

export const communicationThreadSchema = z.strictObject({
  id: z.uuid(),
  sequence: playoutNotificationIdSchema,
  kind: z.enum(["announcement", "question"]),
  title: z.string().min(1).max(160),
  target: communicationTargetSchema,
  targetTitle: z.string().min(1).max(160),
  revision: revision.min(1),
  status: z.enum(["waiting", "answered", "resolved"]),
  effectiveDate: z.iso.date().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  canManage: z.boolean(),
  isAuthor: z.boolean(),
});
export const communicationThreadDetailSchema = z.strictObject({
  thread: communicationThreadSchema,
  context: communicationContextSchema,
  messages: z
    .array(
      z.strictObject({
        id: playoutNotificationIdSchema,
        body: z.string().min(1).max(10000),
        author: z.enum(["self", "manager", "author"]),
        createdAt: z.iso.datetime(),
      }),
    )
    .max(50),
  nextCursor: playoutNotificationIdSchema.nullable(),
});
export const communicationNewsItemSchema = z.discriminatedUnion("type", [
  playoutSourceNotificationSchema.omit({ id: true }).extend({
    type: z.literal("playout"),
    id: z.string().regex(/^source:[1-9]\d{0,18}$/),
  }),
  z.strictObject({
    type: z.literal("thread"),
    id: z.string().regex(/^(thread|authored):[1-9]\d{0,18}$/),
    event: z.enum(["announcement", "question", "reply", "status"]),
    notificationRevision: revision.min(1),
    read: z.boolean(),
    createdAt: z.iso.datetime(),
    thread: communicationThreadSchema,
  }),
  z.strictObject({
    type: z.literal("notice"),
    id: z.string().regex(/^notice:[1-9]\d{0,18}$/),
    read: z.boolean(),
    createdAt: z.iso.datetime(),
    notice: communicationNoticeSchema,
  }),
  z.strictObject({
    type: z.literal("task"),
    // A stable task sequence opens the same detail after later deliveries.
    id: z.string().regex(/^task:[1-9]\d{0,18}$/),
    notificationRevision: revision.min(1),
    read: z.boolean(),
    createdAt: z.iso.datetime(),
    task: designTaskSchema
      .pick({
        id: true,
        cuesheetId: true,
        title: true,
        status: true,
        revision: true,
        assignee: true,
      })
      .extend({ cuesheetTitle: z.string().min(1).max(160) }),
  }),
]);
export type CommunicationNewsItem = z.infer<typeof communicationNewsItemSchema>;
export const communicationNewsSummarySchema = z.strictObject({
  workspaceId: id,
  actorId: id,
  items: z.array(communicationNewsItemSchema).max(3),
  nextCursor: z.null(),
});
export const communicationNewsCutoffSchema = z.strictObject({
  playout: playoutNotificationIdSchema.nullable(),
  thread: playoutNotificationIdSchema.nullable(),
  notice: playoutNotificationIdSchema.nullable().default(null),
  task: playoutNotificationIdSchema.nullable().default(null),
});
export const communicationNewsCursorSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9_-]+$/);
export const communicationNewsPageSchema = z.strictObject({
  workspaceId: id,
  actorId: id,
  items: z.array(communicationNewsItemSchema).max(50),
  nextCursor: communicationNewsCursorSchema.nullable(),
  through: communicationNewsCutoffSchema,
  pinned: z.array(communicationNewsItemSchema).max(3).default([]),
  canManageNotices: z.boolean().default(false),
});
export const communicationNewsPositionSchema = z.strictObject({
  at: z.iso.datetime({ precision: 6 }),
  kind: z.enum(["thread", "playout", "notice", "authored", "task"]),
  id: playoutNotificationIdSchema,
});
export const communicationNewsFiltersSchema = z.strictObject({
  q: z.string().max(160).optional(),
  target: z
    .string()
    .max(170)
    .regex(/^(project|graphic|grid|html|program|workspace|cuesheet):.{1,160}$/)
    .optional(),
});

export type CommunicationNewsCutoff = z.infer<
  typeof communicationNewsCutoffSchema
>;
