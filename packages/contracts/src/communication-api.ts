import { z } from "zod";
import { automationApiSchemas } from "./automation-api";
import {
  communicationCommandSchema,
  communicationContextSchema,
  communicationReceiptSchema,
} from "./communication";
import {
  communicationNewsCursorSchema,
  communicationNewsCutoffSchema,
  communicationNewsFiltersSchema,
  communicationNewsPageSchema,
  communicationNewsSummarySchema,
  communicationThreadDetailSchema,
  communicationThreadSchema,
} from "./communication-news";
import {
  communicationNoticeCommandSchema,
  communicationNoticeDetailSchema,
  communicationNoticeReceiptSchema,
} from "./communication-notices";
import {
  designTaskCommandSchema,
  designTaskContextSchema,
  designTaskDetailSchema,
  designTaskPageSchema,
  designTaskReceiptSchema,
} from "./design-tasks";
import { playoutNotificationIdSchema } from "./playout-notifications";
import type { ProductionApiOperation } from "./production-api";
import { id, revision } from "./values";

export const communicationCursorSchema = playoutNotificationIdSchema;
export const communicationListQuerySchema = z.strictObject({
  kind: z.enum(["announcement", "question"]).optional(),
  targetKind: z.enum(["graphic", "grid", "html"]).optional(),
  targetId: id.optional(),
  before: communicationCursorSchema.optional(),
  unread: z.enum(["true", "false"]).optional(),
});
export const communicationAfterQuerySchema = z.strictObject({
  after: communicationCursorSchema.optional(),
});
export const communicationReadRevisionSchema = z.strictObject({
  revision: revision.min(1),
});
export const communicationNewsQuerySchema =
  communicationNewsFiltersSchema.extend({
    before: communicationNewsCursorSchema.optional(),
    unread: z.enum(["true", "false"]).optional(),
    item: z
      .string()
      .regex(/^(source|thread|notice|authored|task):[1-9]\d{0,18}$/)
      .optional(),
  });
export const communicationNewsReadSchema =
  communicationNewsFiltersSchema.extend({
    through: communicationNewsCutoffSchema,
  });
export const communicationTaskQuerySchema = z.strictObject({
  subset: z.enum(["mine", "requested", "team", "done", "all"]).default("mine"),
  before: communicationCursorSchema.optional(),
  q: z.string().max(160).optional(),
  cuesheetId: id.optional(),
});
export const communicationReceiptSchemas = {
  "communication.write": communicationReceiptSchema,
  "communication.notice.write": communicationNoticeReceiptSchema,
  "design.task.write": designTaskReceiptSchema,
};
const receipt = z.union(Object.values(communicationReceiptSchemas));
export const communicationOperationSchema = z.union([
  z.strictObject({ status: z.literal("unknown") }),
  z.strictObject({ status: z.literal("committed"), result: receipt }),
]);
export const communicationApiSchemas = {
  Context: communicationContextSchema,
  Threads: z.strictObject({
    items: z.array(communicationThreadSchema).max(30),
    nextCursor: communicationCursorSchema.nullable(),
  }),
  Thread: communicationThreadDetailSchema,
  Notifications: z.strictObject({
    items: z
      .array(
        z.strictObject({
          id: communicationCursorSchema,
          event: z.enum(["announcement", "question", "reply", "status"]),
          read: z.boolean(),
          createdAt: z.iso.datetime(),
          thread: communicationThreadSchema,
        }),
      )
      .max(30),
    nextCursor: communicationCursorSchema.nullable(),
  }),
  Unread: z.strictObject({
    unread: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    designUnread: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    sourceUnread: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  }),
  Read: z.strictObject({ read: z.literal(true) }),
  ReadRevision: communicationReadRevisionSchema,
  ThreadCommand: communicationCommandSchema,
  ThreadReceipt: communicationReceiptSchema,
  Notice: communicationNoticeDetailSchema,
  NoticeCommand: communicationNoticeCommandSchema,
  NoticeReceipt: communicationNoticeReceiptSchema,
  Tasks: designTaskPageSchema,
  Task: designTaskDetailSchema,
  TaskContext: designTaskContextSchema,
  TaskCommand: designTaskCommandSchema,
  TaskReceipt: designTaskReceiptSchema,
  News: communicationNewsPageSchema,
  NewsSummary: communicationNewsSummarySchema,
  NewsRead: communicationNewsReadSchema,
  Receipt: communicationOperationSchema,
  ApiError: automationApiSchemas.ApiError,
};
export type CommunicationApiSchemaName = keyof typeof communicationApiSchemas;
export type CommunicationApiOperation = Omit<
  ProductionApiOperation,
  "body" | "response"
> & { body?: CommunicationApiSchemaName; response: CommunicationApiSchemaName };
const base = "/workspaces/{workspaceId}/communication";
const read =
  "Current draft.read and resource/thread visibility. Private questions require author or current resource manager; task details are workspace-readable.";
const recover =
  "Retain actor/workspace/action/key and exact command. Query the corresponding /operations/{action}/{key} before retry. Historical results do not reapply state or restore revoked access.";
const operations: CommunicationApiOperation[] = [];
function add(
  method: CommunicationApiOperation["method"],
  suffix: string,
  operationId: string,
  response: CommunicationApiSchemaName,
  extra: Partial<CommunicationApiOperation> = {},
) {
  operations.push({
    method,
    path: base + suffix,
    operationId,
    response,
    summary: operationId,
    status: 200,
    bodyLimit: 2 * 1024 * 1024,
    authority: read,
    recovery:
      "Read current state; read acknowledgement is repeatable and has no operation receipt.",
    ...extra,
  });
}
add("GET", "/context", "getCommunicationContext", "Context", {
  query: z.strictObject({
    kind: z.enum(["graphic", "grid", "html"]),
    id,
    source: z.enum(["draft", "publication", "catalog"]),
    revision: revision.min(1),
  }),
  recovery:
    "Graphic targets use draft/publication, grid and HTML use catalog. Draft/catalog context reports current revision; creating a thread checks the requested revision.",
});
add("GET", "/threads", "listCommunicationThreads", "Threads", {
  query: communicationListQuerySchema,
  recovery:
    "30 newest threads; before is descending thread sequence. unread is accepted but ignored on this route.",
});
add("GET", "/threads/{id}", "getCommunicationThread", "Thread", {
  parameters: { id: z.uuid() },
  query: communicationAfterQuerySchema,
  recovery:
    "50 oldest messages after the ascending message ID. Load all pages before confirming the displayed revision as read.",
});
add("POST", "/commands", "writeCommunicationThread", "ThreadReceipt", {
  body: "ThreadCommand",
  idempotencyKey: true,
  recovery: recover,
  authority:
    "Current draft.read. Announcement creation requires resource manager; question replies/status require author or current manager. Expected thread revision; resolved questions must reopen before reply.",
});
add(
  "GET",
  "/notifications",
  "listCommunicationNotifications",
  "Notifications",
  {
    query: communicationListQuerySchema,
    recovery:
      "30 newest actor deliveries; before is descending notification ID, not thread sequence; unread=true filters deliveries.",
  },
);
add(
  "PUT",
  "/notifications/{id}/read",
  "readCommunicationNotification",
  "Read",
  { parameters: { id: communicationCursorSchema } },
);
add("PUT", "/threads/{id}/read", "readCommunicationThread", "Read", {
  parameters: { id: z.uuid() },
  body: "ReadRevision",
});
add("GET", "/unread", "countCommunicationUnread", "Unread", {
  recovery:
    "Aggregate source, thread, notice and design delivery counts; designUnread includes previous handoff plus tasks. Counts are deliveries, not unique threads.",
});
add("POST", "/notices/commands", "writeCommunicationNotice", "NoticeReceipt", {
  body: "NoticeCommand",
  idempotencyKey: true,
  recovery: recover,
  authority:
    "Current draft.read and draft.edit or cuesheet.edit. Workspace pin cap is three, including concurrent requests; pin changes do not notify again.",
});
add("GET", "/notices/{id}", "getCommunicationNotice", "Notice", {
  parameters: { id: z.uuid() },
  authority:
    "Current workspace draft.read; program target is a filter, not a membership boundary.",
});
add("PUT", "/notices/{id}/read", "readCommunicationNotice", "Read", {
  parameters: { id: z.uuid() },
});
add("GET", "/tasks", "listDesignTasks", "Tasks", {
  query: communicationTaskQuerySchema,
  recovery:
    "50 newest tasks by task sequence. Subset is a view filter; canDesign denotes designer menu/team visibility, not permission to claim or submit.",
});
add("GET", "/tasks/{id}", "getDesignTask", "Task", {
  parameters: { id: z.uuid() },
  query: communicationAfterQuerySchema,
  recovery:
    "50 oldest messages after ascending message ID; read only through the displayed revision after all pages.",
});
add(
  "GET",
  "/tasks/{id}/result-context",
  "getDesignTaskResultContext",
  "TaskContext",
  {
    parameters: { id: z.uuid() },
    recovery:
      "Current cue, candidate items and design/application stamps. Context does not apply results or change output.",
  },
);
add("PUT", "/tasks/{id}/read", "readDesignTask", "Read", {
  parameters: { id: z.uuid() },
  body: "ReadRevision",
});
add("POST", "/tasks/commands", "writeDesignTask", "TaskReceipt", {
  body: "TaskCommand",
  idempotencyKey: true,
  recovery: recover,
  authority:
    "Current draft.read plus command-specific input/designer/reviewer grants and relationship. Creation compares cue revision; later commands compare task revision. Applying uses a reviewed stamp and changes cue content, not the playout project or output.",
});
add("GET", "/news", "listCommunicationNews", "News", {
  query: communicationNewsQuerySchema,
  recovery:
    "50 newest mixed deliveries using microsecond timestamp/kind/numeric ID cursor. Pinned notices are separate (at most three). Keep returned through and filters for bulk read; task links use task sequence while cutoffs use notification ID.",
});
add("GET", "/news/summary", "summarizeCommunicationNews", "NewsSummary", {
  recovery:
    "At most two board notices (pinned first) and one asset announcement. Not an exhaustive inbox.",
});
add("PUT", "/news/read", "readCommunicationNews", "Read", {
  body: "NewsRead",
  recovery:
    "Acknowledge current visible deliveries through returned per-stream cutoffs and the same q/target filters. Do not replace a cutoff with a task sequence or mark later arrivals as read.",
});
export const communicationApiOperations: readonly CommunicationApiOperation[] =
  operations;
