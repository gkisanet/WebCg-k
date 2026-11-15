import { z } from "zod";
import { cuesheetItemSchema } from "./authoring";
import {
  automationApiSchemas,
  automationOperationKeySchema,
} from "./automation-api";
import { cuesheetPlayoutStatusSchema } from "./cuesheet-playout";
import { cuesheetPreparationSchema } from "./cuesheet-preparation";
import { workflowStages } from "./cuesheet-workflow";
import {
  playoutMonitorDetailSchema,
  playoutMonitorPageSchema,
} from "./playout-monitor";
import {
  playoutNotificationIdSchema,
  playoutSourceNotificationsSchema,
} from "./playout-notifications";
import type { ProductionApiOperation } from "./production-api";

const id = z.string().min(1).max(160);
const counter = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const revision = counter.min(1);
const fingerprint = z.union([
  z.literal(""),
  z.string().regex(/^[0-9a-f]{64}$/),
]);
export const workflowActorSchema = z.strictObject({
  id,
  label: z.string(),
  at: z.iso.datetime(),
});
export const handoffPersonSchema = workflowActorSchema.pick({
  id: true,
  label: true,
});
const attachment = z.strictObject({ id, revision });
const namedAttachment = attachment.extend({ name: z.string() });
export const sectionHandoffSchema = z.strictObject({
  revision: counter,
  requestRevision: counter,
  body: z.string().max(10000),
  attachments: z.array(namedAttachment).max(12),
  assignee: handoffPersonSchema.nullable(),
  delivery: z
    .strictObject({ audience: z.literal("designers"), recipientCount: counter })
    .optional(),
  updatedBy: workflowActorSchema.nullable(),
  submission: z
    .strictObject({
      revision,
      actor: workflowActorSchema,
      fingerprint,
      valid: z.boolean(),
      requestRevision: counter,
      body: z.string().max(10000),
      attachments: z.array(namedAttachment).max(12),
      items: z.array(cuesheetItemSchema).max(500),
    })
    .nullable(),
  review: z
    .strictObject({
      submissionRevision: counter,
      decision: z.enum(["approved", "changes"]),
      comment: z.string().max(2000),
      actor: workflowActorSchema,
    })
    .nullable(),
});
const step = z.strictObject({
  revision,
  state: z.enum(["waiting", "working", "done"]),
  actor: workflowActorSchema,
  fingerprint,
});
export const sectionWorkflowSchema = z.strictObject({
  sectionId: id,
  createdBy: workflowActorSchema.nullable(),
  dataEditedBy: workflowActorSchema.nullable(),
  graphicEditedBy: workflowActorSchema.nullable(),
  steps: z.strictObject({
    request: step.optional(),
    graphics: step.optional(),
    data: step.optional(),
    finish: step.optional(),
    review: step.optional(),
  }),
  fingerprint,
  fingerprints: z.strictObject({
    request: fingerprint,
    graphics: fingerprint,
    data: fingerprint,
    finish: fingerprint,
    review: fingerprint,
  }),
  handoff: sectionHandoffSchema.optional(),
});
export const workflowCatalogSchema = z.strictObject({
  cuesheetRevision: revision,
  sections: z.array(sectionWorkflowSchema).max(500),
});
const common = {
  expectedRevision: counter.max(Number.MAX_SAFE_INTEGER - 1),
  fingerprint: z.string().length(64),
};
export const workflowUpdateRequestSchema = z.strictObject({
  ...common,
  state: z.enum(["waiting", "working", "done"]),
});
export const handoffCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({
    ...common,
    action: z.literal("request"),
    body: z.string().trim().min(1).max(10000),
    attachments: z
      .array(attachment)
      .max(12)
      .refine(
        (v) => new Set(v.map((a) => a.id)).size === v.length,
        "중복 첨부",
      ),
  }),
  z.strictObject({ ...common, action: z.literal("claim") }),
  z.strictObject({ ...common, action: z.literal("submit") }),
  z.strictObject({
    ...common,
    action: z.literal("review"),
    submissionRevision: counter.max(Number.MAX_SAFE_INTEGER - 1),
    decision: z.enum(["approved", "changes"]),
    comment: z.string().max(2000),
  }),
]);
export const cueWorkflowActionSchema = z.enum([
  "cuesheet.workflow",
  "cuesheet.handoff",
]);
export const cueWorkflowReceiptSchema = z.union([
  z.strictObject({ status: z.literal("unknown") }),
  z.strictObject({
    status: z.literal("committed"),
    action: cueWorkflowActionSchema,
    key: automationOperationKeySchema,
    result: workflowCatalogSchema,
  }),
]);
export const cuePlayoutQuerySchema = z.strictObject({ after: id.optional() });
export const monitorQuerySchema = cuePlayoutQuerySchema.extend({
  outlet: z.enum(["1TV", "2TV"]),
});
export const monitorDetailQuerySchema = z.strictObject({});
// Handoff queries historically strip unknown keys; preserve that input behavior.
export const handoffNotificationQuerySchema = z.object({
  before: playoutNotificationIdSchema.optional(),
  unread: z.enum(["true", "false"]).optional(),
});
export const sourceNotificationFiltersSchema = z.strictObject({
  q: z.string().max(160).optional(),
  projectId: id.optional(),
});
export const sourceNotificationQuerySchema =
  sourceNotificationFiltersSchema.extend({
    before: playoutNotificationIdSchema.optional(),
    notificationId: playoutNotificationIdSchema.optional(),
    unread: z.enum(["true", "false"]).optional(),
  });
export const sourceNotificationReadSchema =
  sourceNotificationFiltersSchema.extend({
    through: playoutNotificationIdSchema,
  });
export const handoffNotificationPageSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id: playoutNotificationIdSchema,
        cuesheetId: id,
        sectionId: id,
        requestRevision: revision,
        title: z.string(),
        cuesheetTitle: z.string(),
        assignee: handoffPersonSchema.nullable(),
        read: z.boolean(),
        createdAt: z.iso.datetime(),
      }),
    )
    .max(50),
  nextCursor: playoutNotificationIdSchema.nullable(),
});
export const cueWorkflowApiSchemas = {
  Preparation: cuesheetPreparationSchema,
  PlayoutStatus: cuesheetPlayoutStatusSchema,
  Workflow: workflowCatalogSchema,
  UpdateWorkflow: workflowUpdateRequestSchema,
  Handoff: handoffCommandSchema,
  HandoffNotifications: handoffNotificationPageSchema,
  Observations: playoutMonitorPageSchema,
  Observation: playoutMonitorDetailSchema,
  SourceNotifications: playoutSourceNotificationsSchema,
  ReadSourceNotifications: sourceNotificationReadSchema,
  Read: z.strictObject({ read: z.literal(true) }),
  Receipt: cueWorkflowReceiptSchema,
  ApiError: automationApiSchemas.ApiError,
};
export type CueWorkflowSchemaName = keyof typeof cueWorkflowApiSchemas;
export type CueWorkflowApiOperation = Omit<
  ProductionApiOperation,
  "body" | "response"
> & { body?: CueWorkflowSchemaName; response: CueWorkflowSchemaName };
const w = "/workspaces/{workspaceId}",
  c = `${w}/cuesheets/{cuesheetId}`;
const recovery =
  "Reads never change output or renew execution authority. A preparation stamp is current source evidence, not browser readiness or an output ACK.";
const retry =
  "Retain actor/workspace/action/key/target/body. Read the original receipt before retrying identical input. Historical results do not overwrite current workflow.";
const read = "Current draft.read.";
const edit =
  "Current draft.read + cuesheet.edit. Handoff claim additionally requires designer role; attached images require asset.use and current asset availability.";
export const cueWorkflowApiOperations: readonly CueWorkflowApiOperation[] = [
  {
    operationId: "getCuesheetPreparation",
    method: "GET",
    path: `${w}/cuesheets/{id}/preparation`,
    summary: "Read current cue preparation inputs and tasks",
    response: "Preparation",
    authority: read,
    recovery,
  },
  {
    operationId: "getCuesheetPlayoutStatus",
    method: "GET",
    path: `${c}/playout-status`,
    summary: "Read observed output related to a cuesheet",
    response: "PlayoutStatus",
    query: cuePlayoutQuerySchema,
    authority: read,
    recovery,
  },
  {
    operationId: "getCuesheetWorkflow",
    method: "GET",
    path: `${c}/workflow`,
    summary: "Read section workflow and handoff",
    response: "Workflow",
    authority: read,
    recovery,
  },
  {
    operationId: "updateCuesheetWorkflow",
    method: "PUT",
    path: `${c}/workflow/{sectionId}/{stage}`,
    summary: "Update one section workflow stage",
    body: "UpdateWorkflow",
    response: "Workflow",
    parameters: { stage: z.enum(workflowStages) },
    idempotencyKey: true,
    authority: "Current draft.read + cuesheet.edit.",
    recovery: retry,
  },
  {
    operationId: "commandCuesheetHandoff",
    method: "PUT",
    path: `${c}/workflow/{sectionId}/handoff`,
    summary: "Request, claim, submit or review a section handoff",
    body: "Handoff",
    response: "Workflow",
    idempotencyKey: true,
    authority: edit,
    recovery: retry,
  },
  {
    operationId: "listHandoffNotifications",
    method: "GET",
    path: `${w}/handoff-notifications`,
    summary: "Read own currently visible designer deliveries",
    response: "HandoffNotifications",
    query: handoffNotificationQuerySchema,
    authority: read,
    recovery:
      "Current designer role and surviving section determine visibility. Page size 50; descending decimal-string before cursor.",
  },
  {
    operationId: "readHandoffNotification",
    method: "PUT",
    path: `${w}/handoff-notifications/{id}/read`,
    summary: "Mark an own visible handoff notification read",
    response: "Read",
    parameters: { id: playoutNotificationIdSchema },
    authority: read,
    recovery:
      "Repeat safely without an idempotency key. Current visibility is checked again; unavailable notification is 404.",
  },
  {
    operationId: "listPlayoutObservations",
    method: "GET",
    path: `${w}/playout-observations`,
    summary: "List observed sessions by outlet",
    response: "Observations",
    query: monitorQuerySchema,
    authority: read,
    recovery,
  },
  {
    operationId: "getPlayoutObservation",
    method: "GET",
    path: `${w}/playout-observations/{sessionId}`,
    summary: "Read an observed frozen output snapshot",
    response: "Observation",
    query: monitorDetailQuerySchema,
    authority: "Current draft.read + asset.use.",
    recovery,
  },
  {
    operationId: "listSourceNotifications",
    method: "GET",
    path: `${w}/playout-source-notifications`,
    summary: "List own source change notifications",
    response: "SourceNotifications",
    query: sourceNotificationQuerySchema,
    authority: "Current draft.read + playout.edit.",
    recovery:
      "Page size 50, descending before cursor. readThrough is the newest visible result; preserve filters for bulk acknowledgement.",
  },
  {
    operationId: "readSourceNotifications",
    method: "PUT",
    path: `${w}/playout-source-notifications/read`,
    summary: "Mark filtered notifications through a visible boundary read",
    body: "ReadSourceNotifications",
    response: "Read",
    authority: "Current draft.read + playout.edit.",
    recovery:
      "Repeat same through/q/projectId safely without an idempotency key. Later arrivals remain unread; no source acceptance or output command occurs.",
  },
  {
    operationId: "readSourceNotification",
    method: "PUT",
    path: `${w}/playout-source-notifications/{id}/read`,
    summary: "Mark one own source notification read",
    response: "Read",
    parameters: { id: playoutNotificationIdSchema },
    authority: "Current draft.read + playout.edit.",
    recovery:
      "Repeat safely without an idempotency key; current project/source relationship and visibility are checked again.",
  },
].map(
  (op) =>
    ({
      ...op,
      status: 200 as const,
      bodyLimit: 2 * 1024 * 1024,
    }) as CueWorkflowApiOperation,
);
