import { z } from "zod";
import { sessionAccessSchema } from "./access";
import {
  automationApiSchemas,
  automationOperationKeySchema,
} from "./automation-api";
import {
  createPlayoutSchema,
  playoutBlockSchema,
  playoutEditSchema,
  playoutProjectSchema,
  playoutSequenceSchema,
  playoutSummarySchema,
} from "./playout";
import { playoutExecutionCommandStatusSchema } from "./playout-execution";
import { storedPlayoutProjectSchema } from "./playout-legacy";
import { workspaceMemberDirectorySchema } from "./workspace-members";

const id = z.string().min(1).max(160);
const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const playoutProjectHistorySchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[1-9][0-9]*$/),
        action: z.string().min(1),
        actorId: id,
        at: z.string().datetime(),
        actorLabel: z.string().max(200).optional(),
        beforeRevision: revision.nullable().optional(),
        afterRevision: revision.optional(),
        sequenceId: id.nullable().optional(),
        targetIds: z.array(id).max(500).optional(),
        fieldIds: z.array(id).max(200).optional(),
      }),
    )
    .max(50),
  executions: z
    .array(
      z.strictObject({
        id,
        sessionId: id,
        actorId: id,
        actorLabel: z.string().max(200),
        kind: z.enum([
          "take",
          "position",
          "update",
          "next",
          "out",
          "cut",
          "whiteboard",
          "html-control",
        ]),
        status: playoutExecutionCommandStatusSchema,
        acceptedAtMs: z
          .number()
          .int()
          .nonnegative()
          .max(Number.MAX_SAFE_INTEGER),
        appliedAtMs: z
          .number()
          .int()
          .nonnegative()
          .max(Number.MAX_SAFE_INTEGER)
          .nullable(),
        reason: z.string().max(160).nullable(),
        targetId: id.nullable(),
        titles: z.array(z.string().max(1000)).max(16),
      }),
    )
    .max(50)
    .optional(),
});
export type PlayoutProjectHistory = z.infer<typeof playoutProjectHistorySchema>;
export const sessionQuerySchema = z.strictObject({ after: id.optional() });
export const memberPageQuerySchema = sessionQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const projectPageQuerySchema = memberPageQuerySchema.extend({
  q: z.string().max(160).optional(),
  outlet: z.enum(["1TV", "2TV"]).optional(),
  cuesheetId: id.optional(),
  assigneeActorId: id.optional(),
  programId: id.optional(),
});
export const convertProjectSchema = z.strictObject({
  expectedRevision: revision,
});
export const projectActionSchema = z.enum([
  "playout.create",
  "playout.edit",
  "playout.convert",
]);
const indexedBlocks = z
  .array(
    z.strictObject({
      index: z.number().int().min(0).max(499),
      block: playoutBlockSchema,
    }),
  )
  .max(500);
export const projectChangeSchema = z.strictObject({
  sequenceId: id,
  before: indexedBlocks,
  after: indexedBlocks,
  timePlan: z
    .strictObject({
      before: playoutSequenceSchema.shape.timePlan,
      after: playoutSequenceSchema.shape.timePlan,
    })
    .optional(),
});
export const projectResultSchema = z.strictObject({
  project: storedPlayoutProjectSchema,
  timelineChange: projectChangeSchema.optional(),
});
export const projectReceiptSchema = z.union([
  z.strictObject({ status: z.literal("unknown") }),
  z.strictObject({
    status: z.literal("committed"),
    action: projectActionSchema,
    key: automationOperationKeySchema,
    result: projectResultSchema,
  }),
]);
export const contextProjectApiSchemas = {
  Session: sessionAccessSchema,
  Members: workspaceMemberDirectorySchema,
  ProjectPage: z.strictObject({
    items: z.array(playoutSummarySchema).max(100),
    nextCursor: id.nullable(),
  }),
  Project: z.strictObject({
    project: playoutProjectSchema,
    conversionRequired: z.boolean(),
    currentSourceRevision: revision.nullable(),
  }),
  History: playoutProjectHistorySchema,
  Create: createPlayoutSchema,
  Edit: playoutEditSchema,
  Convert: convertProjectSchema,
  Result: projectResultSchema,
  Receipt: projectReceiptSchema,
  ApiError: automationApiSchemas.ApiError,
};
export type ContextProjectSchemaName = keyof typeof contextProjectApiSchemas;
export type ContextProjectOperation = {
  operationId: string;
  method: "GET" | "POST";
  path: string;
  summary: string;
  status: 200 | 201;
  response: ContextProjectSchemaName;
  body?: ContextProjectSchemaName;
  query?: z.ZodObject;
  parameters?: Record<string, z.ZodType>;
  idempotencyKey?: boolean;
  authority: string;
  recovery: string;
};
const base = "/workspaces/{workspaceId}/playout-projects";
const read =
  "Current workspace membership and draft.read; discovery is not authorization for subsequent requests.";
const write =
  "Current workspace membership, draft.read and playout.edit. These operations edit preparation data; they do not issue output commands.";
const recovery =
  "Recover the original actor/workspace/action/key receipt from operations/{action}/{key}; unknown may include an in-flight commit. Retry the identical target and body with the original key. A committed receipt is historical, not current state.";
export const contextProjectApiOperations: readonly ContextProjectOperation[] = [
  {
    operationId: "getUserContext",
    method: "GET",
    path: "/session",
    summary: "Discover current actor and workspace access",
    status: 200,
    response: "Session",
    query: sessionQuerySchema,
    authority: "Verified user bearer; no membership is created by login.",
    recovery:
      "Up to 50 memberships per page. Follow nextCursor even if a local MCP allowlist removes every item. Optional verified actor label refreshes the display cache only.",
  },
  {
    operationId: "listWorkspaceMembers",
    method: "GET",
    path: "/workspaces/{workspaceId}/members",
    summary: "Read the workspace display directory",
    status: 200,
    response: "Members",
    query: memberPageQuerySchema,
    authority: read,
    recovery:
      "Only members with draft.read; label falls back to actor ID. This directory neither grants access nor proves assignment eligibility at write time.",
  },
  {
    operationId: "listPlayoutProjects",
    method: "GET",
    path: base,
    summary: "List active preparation projects",
    status: 200,
    response: "ProjectPage",
    query: projectPageQuerySchema,
    authority: read,
    recovery:
      "ID cursor with query/outlet/source/assignee/program filters. Archived projects excluded. No frozen snapshot.",
  },
  {
    operationId: "getPlayoutProject",
    method: "GET",
    path: `${base}/{projectId}`,
    summary: "Inspect a preparation project and source version",
    status: 200,
    response: "Project",
    authority: read,
    recovery:
      "Legacy schemaVersion 1 returns an unsaved schemaVersion 2 proposal with conversionRequired=true. currentSourceRevision is independent of the captured source version. GET never commits conversion or synchronization.",
  },
  {
    operationId: "getPlayoutProjectHistory",
    method: "GET",
    path: `${base}/{projectId}/history`,
    summary: "Read recent project edit history",
    status: 200,
    response: "History",
    authority: read,
    recovery:
      "Most recent 50 project audit rows and 50 execution summaries across project sessions. No completeness guarantee. Edits include revision/sequence/target/field identifiers when recorded; executions distinguish acceptance from applied receipts. Frozen snapshots and credentials are never returned.",
  },
  {
    operationId: "createPlayoutProject",
    method: "POST",
    path: base,
    summary: "Create a project from a pinned cuesheet snapshot",
    status: 201,
    body: "Create",
    response: "Result",
    idempotencyKey: true,
    authority: write,
    recovery,
  },
  {
    operationId: "convertPlayoutProject",
    method: "POST",
    path: `${base}/{projectId}/grid-conversion`,
    summary: "Commit a legacy coordinate conversion",
    status: 200,
    body: "Convert",
    response: "Result",
    idempotencyKey: true,
    authority: write,
    recovery: `${recovery} Explicit expectedRevision required. The original document is backed up; positions are not inferred as seconds.`,
  },
  {
    operationId: "editPlayoutProject",
    method: "POST",
    path: `${base}/{projectId}/commands`,
    summary: "Edit preparation tracks, blocks, fields or sequence settings",
    status: 200,
    body: "Edit",
    response: "Result",
    idempotencyKey: true,
    authority: write,
    recovery: `${recovery} Current project revision and track locks apply. Optional timelineChange describes structural undo data, not a broadcast acknowledgement.`,
  },
];
