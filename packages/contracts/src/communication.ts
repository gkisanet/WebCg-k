import { z } from "zod";

export const communicationTargetSchema = z
  .strictObject({
    kind: z.enum(["graphic", "grid", "html"]),
    id: z.string().min(1).max(160),
    source: z.enum(["draft", "publication", "catalog"]),
    revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  })
  .refine((v) => (v.kind === "graphic") === (v.source !== "catalog"));
export type CommunicationTarget = z.infer<typeof communicationTargetSchema>;
export const communicationCommandSchema = z.discriminatedUnion("command", [
  z.strictObject({
    command: z.literal("create"),
    target: communicationTargetSchema,
    kind: z.enum(["announcement", "question"]),
    title: z.string().trim().min(1).max(160),
    body: z.string().trim().min(1).max(10000),
    effectiveDate: z.iso.date().nullable(),
  }),
  z.strictObject({
    command: z.literal("reply"),
    threadId: z.uuid(),
    expectedRevision: z.number().int().positive(),
    body: z.string().trim().min(1).max(10000),
  }),
  z.strictObject({
    command: z.literal("status"),
    threadId: z.uuid(),
    expectedRevision: z.number().int().positive(),
    status: z.enum(["waiting", "resolved"]),
  }),
]);
export type CommunicationCommand = z.infer<typeof communicationCommandSchema>;
export type CommunicationContext = {
  target: CommunicationTarget;
  title: string;
  href: string;
  scope: "private" | "workspace";
  canManage: boolean;
};
export type ThreadSummary = {
  id: string;
  sequence: string;
  kind: "announcement" | "question";
  title: string;
  target: CommunicationTarget;
  targetTitle: string;
  revision: number;
  status: "waiting" | "answered" | "resolved";
  effectiveDate: string | null;
  createdAt: string;
  updatedAt: string;
  canManage: boolean;
  isAuthor: boolean;
};
export type CommunicationMessage = {
  id: string;
  body: string;
  author: "self" | "manager" | "author";
  createdAt: string;
};
export type ThreadDetail = {
  thread: ThreadSummary;
  context: CommunicationContext;
  messages: CommunicationMessage[];
  nextCursor: string | null;
};
export type CommunicationReceipt = { threadId: string; revision: number };
export const communicationReceiptSchema = z.strictObject({
  threadId: z.uuid(),
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
export const communicationContextSchema = z.strictObject({
  target: communicationTargetSchema,
  title: z.string().min(1).max(160),
  href: z.string().min(1).max(2000),
  scope: z.enum(["private", "workspace"]),
  canManage: z.boolean(),
});
export const communicationPendingSchema = z.strictObject({
  workspaceId: z.string().min(1).max(160),
  actorId: z.string().min(1).max(160),
  surface: z.string().min(1).max(512),
  command: z.strictObject({
    action: z.literal("communication.write"),
    path: z.literal("/communication/commands"),
    method: z.literal("POST"),
    body: communicationCommandSchema,
    key: z.uuid(),
    uncertain: z.boolean(),
  }),
});
export type NotificationItem = {
  id: string;
  event: "announcement" | "question" | "reply" | "status";
  read: boolean;
  createdAt: string;
  thread: ThreadSummary;
};
