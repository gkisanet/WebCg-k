import { z } from "zod";
import { playoutNotificationIdSchema } from "./playout-notifications";
import { id, revision } from "./values";

export const communicationNoticeCommandSchema = z.discriminatedUnion(
  "command",
  [
    z.strictObject({
      command: z.literal("create"),
      title: z.string().trim().min(1).max(160),
      body: z.string().trim().min(1).max(10000),
      programId: id.nullable(),
      pinned: z.boolean(),
    }),
    z.strictObject({
      command: z.literal("pin"),
      noticeId: z.uuid(),
      expectedRevision: revision.min(1),
      pinned: z.boolean(),
    }),
  ],
);
export type CommunicationNoticeCommand = z.infer<
  typeof communicationNoticeCommandSchema
>;
export const communicationNoticeReceiptSchema = z.strictObject({
  noticeId: z.uuid(),
  revision: revision.min(1),
});
export type CommunicationNoticeReceipt = z.infer<
  typeof communicationNoticeReceiptSchema
>;
export const communicationNoticeSchema = z.strictObject({
  id: z.uuid(),
  sequence: playoutNotificationIdSchema,
  title: z.string().min(1).max(160),
  programId: id.nullable(),
  programTitle: z.string().min(1).max(160).nullable(),
  authorLabel: z.string().min(1).max(160),
  revision: revision.min(1),
  pinned: z.boolean(),
  createdAt: z.iso.datetime(),
  canManage: z.boolean(),
  isAuthor: z.boolean(),
});
export type CommunicationNotice = z.infer<typeof communicationNoticeSchema>;
export const communicationNoticeDetailSchema = z.strictObject({
  workspaceId: id,
  actorId: id,
  notice: communicationNoticeSchema,
  body: z.string().min(1).max(10000),
  read: z.boolean(),
});
export type CommunicationNoticeDetail = z.infer<
  typeof communicationNoticeDetailSchema
>;
export const communicationNoticeProgramsSchema = z.object({
  items: z
    .array(z.object({ id, workspaceId: id, title: z.string().min(1).max(160) }))
    .max(100),
  nextCursor: id.nullable(),
});
export type CommunicationNoticeProgram = z.infer<
  typeof communicationNoticeProgramsSchema
>["items"][number];
export const communicationNoticePendingSchema = z.strictObject({
  workspaceId: id,
  actorId: id,
  surface: z.string().min(1).max(200),
  command: z.strictObject({
    action: z.literal("communication.notice.write"),
    path: z.literal("/communication/notices/commands"),
    method: z.literal("POST"),
    body: communicationNoticeCommandSchema,
    key: z.uuid(),
    uncertain: z.boolean(),
  }),
});
