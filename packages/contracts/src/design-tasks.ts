import { z } from "zod";
import { cuesheetItemSchema, graphicUsageSchema } from "./authoring";
import { playoutNotificationIdSchema } from "./playout-notifications";
import { id, revision } from "./values";

const person = z.strictObject({ id, label: z.string().min(1).max(160) });
const stamp = z.string().regex(/^[0-9a-f]{64}$/);
const usages = z
  .array(graphicUsageSchema)
  .min(1)
  .max(500)
  .refine(
    (items) => new Set(items.map((item) => item.id)).size === items.length,
  );
export const designTaskResultInputSchema = z.strictObject({
  designStamp: stamp,
  baseline: usages,
  drafts: usages,
});
export const designTaskResultSchema = designTaskResultInputSchema.extend({
  id: z.uuid(),
});
export const designTaskAppliedSchema = z.strictObject({
  items: usages,
  stamp,
  scope: z.strictObject({
    programId: id.nullable(),
    designRef: z.strictObject({ id, revision }).nullable(),
    sources: z
      .record(
        id,
        z.union([
          z.strictObject({
            programId: id,
            design: z.strictObject({ id, revision }),
          }),
          z.null(),
          z.literal("unknown"),
        ]),
      )
      .default({}),
    sections: z.record(id, id.nullable()).default({}),
  }),
});
export const designTaskStatusSchema = z.enum([
  "requested",
  "working",
  "review",
  "applied",
  "cancelled",
]);
export const designTaskSchema = z.strictObject({
  id: z.uuid(),
  cuesheetId: id,
  sectionId: id.nullable(),
  entryId: id.nullable(),
  title: z.string().min(1).max(160),
  body: z.string().min(1).max(2000),
  author: person,
  assignee: person.nullable(),
  due: z.iso.datetime().nullable(),
  status: designTaskStatusSchema,
  revision: revision.min(1),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  result: designTaskResultSchema.nullable().default(null),
  applied: designTaskAppliedSchema.nullable().default(null),
});
export type DesignTask = z.infer<typeof designTaskSchema>;
export const designTaskSummarySchema = designTaskSchema.extend({
  sequence: playoutNotificationIdSchema,
  cuesheetTitle: z.string().min(1).max(160),
  targetMissing: z.boolean(),
  read: z.boolean(),
  canStart: z.boolean(),
  canComment: z.boolean(),
  canCancel: z.boolean(),
  canReview: z.boolean(),
  needsReview: z.boolean().default(false),
});
export type DesignTaskSummary = z.infer<typeof designTaskSummarySchema>;
export const designTaskMessageSchema = z.strictObject({
  id: playoutNotificationIdSchema,
  author: person,
  body: z.string().min(1).max(4000),
  system: z.boolean(),
  createdAt: z.iso.datetime(),
});
export const designTaskDetailSchema = z.strictObject({
  workspaceId: id,
  actorId: id,
  task: designTaskSummarySchema,
  messages: z.array(designTaskMessageSchema).max(50),
  nextCursor: playoutNotificationIdSchema.nullable(),
});
export type DesignTaskDetail = z.infer<typeof designTaskDetailSchema>;
export const designTaskContextSchema = z.strictObject({
  workspaceId: id,
  actorId: id,
  taskId: z.uuid(),
  taskRevision: revision.min(1),
  cue: z.object({
    schemaVersion: z.literal(1),
    workspaceId: id,
    id,
    revision: revision.min(1),
    title: z.string().min(1).max(160),
    airDate: z.string().nullable(),
    programId: id.nullable(),
  }),
  items: z.array(cuesheetItemSchema).max(500),
  designStamp: stamp,
  canSubmit: z.boolean(),
  needsReview: z.boolean(),
  applicationStamp: stamp.nullable(),
  review: z
    .strictObject({
      items: z.array(graphicUsageSchema).max(500),
      stamp,
      contentChanged: z.boolean(),
      error: z.string().max(400),
    })
    .nullable(),
});
export type DesignTaskContext = z.infer<typeof designTaskContextSchema>;
export const designTaskPageSchema = z.strictObject({
  workspaceId: id,
  actorId: id,
  items: z.array(designTaskSummarySchema).max(50),
  nextCursor: playoutNotificationIdSchema.nullable(),
  canDesign: z.boolean(),
});
export const designTaskCommandSchema = z.discriminatedUnion("command", [
  z.strictObject({
    command: z.literal("create"),
    cuesheetId: id,
    expectedCuesheetRevision: revision.min(1),
    target: z.strictObject({ kind: z.enum(["section", "entry"]), id }),
    body: z.string().trim().min(1).max(2000),
    assigneeId: id.nullable(),
    due: z.iso.datetime().nullable(),
  }),
  z.strictObject({
    command: z.literal("start"),
    taskId: z.uuid(),
    expectedRevision: revision.min(1),
  }),
  z.strictObject({
    command: z.literal("cancel"),
    taskId: z.uuid(),
    expectedRevision: revision.min(1),
  }),
  z.strictObject({
    command: z.literal("comment"),
    taskId: z.uuid(),
    expectedRevision: revision.min(1),
    body: z.string().trim().min(1).max(4000),
  }),
  z.strictObject({
    command: z.literal("submit"),
    taskId: z.uuid(),
    expectedRevision: revision.min(1),
    result: designTaskResultInputSchema,
  }),
  z.strictObject({
    command: z.literal("revise"),
    taskId: z.uuid(),
    expectedRevision: revision.min(1),
    body: z.string().trim().min(1).max(4000),
  }),
  z.strictObject({
    command: z.literal("apply"),
    taskId: z.uuid(),
    expectedRevision: revision.min(1),
    stamp,
  }),
  z.strictObject({
    command: z.literal("recheck"),
    taskId: z.uuid(),
    expectedRevision: revision.min(1),
    stamp,
  }),
  z.strictObject({
    command: z.literal("prepare"),
    taskId: z.uuid(),
    expectedRevision: revision.min(1),
  }),
]);
export type DesignTaskCommand = z.infer<typeof designTaskCommandSchema>;
export const designTaskReceiptSchema = z.strictObject({
  taskId: z.uuid(),
  revision: revision.min(1),
});
export type DesignTaskReceipt = z.infer<typeof designTaskReceiptSchema>;
export const designTaskPendingSchema = z.strictObject({
  workspaceId: id,
  actorId: id,
  surface: z.string().min(1).max(600),
  command: z.strictObject({
    action: z.literal("design.task.write"),
    path: z.literal("/communication/tasks/commands"),
    method: z.literal("POST"),
    body: designTaskCommandSchema,
    key: z.uuid(),
    uncertain: z.boolean(),
  }),
});
