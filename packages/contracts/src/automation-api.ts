import { z } from "zod";
import {
  automationPlayoutActionSchema,
  automationPlayoutOperationSchema,
  automationRecipeSchema,
  automationRunSchema,
  saveAutomationRecipeSchema,
  startAutomationRunSchema,
} from "./automation";
import {
  alertReferenceSchema,
  alertSnapshotSchema,
  alertStateSchema,
  ingestAlertSchema,
} from "./automation-alert";
import { approvalViewSchema, issueApprovalSchema } from "./automation-approval";
import {
  automationGrantViewSchema,
  automationJobSchema,
  issueAutomationGrantSchema,
} from "./automation-grant";
import {
  issueOutputGrantSchema,
  outputGrantSchema,
} from "./automation-output-grant";
import { playoutExecuteSchema } from "./playout-execution";
import { id, revision } from "./values";

export const automationOperationKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,128}$/);
export const automationPageQuerySchema = z.strictObject({
  after: id.optional(),
  limit: z.coerce.number().int().min(1).max(20).default(10),
});
export const automationPolicyPageQuerySchema = z.strictObject({
  after: id.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
const queryRevision = z.coerce
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER);
export const automationRecipeQuerySchema = z.object({
  revision: queryRevision,
});
export const automationResumeSchema = z.strictObject({
  replan: z.boolean().optional(),
});
export const automationRetrySchema = z.strictObject({
  replan: z.boolean().default(false),
});
export const automationAlertQuerySchema = alertReferenceSchema
  .omit({ version: true })
  .extend({ version: queryRevision.optional() });
export const automationAlertHistoryQuerySchema = alertReferenceSchema
  .omit({ version: true })
  .extend({
    beforeVersion: queryRevision.optional(),
    limit: z.coerce.number().int().min(1).max(20).default(10),
  });
const operationCursor = z
  .string()
  .max(180)
  .regex(/^[A-Za-z0-9_-]{8,128}\.playout\.[a-z.]+$/);
export const automationPlayoutPageQuerySchema = z.strictObject({
  after: operationCursor.optional(),
  limit: z.coerce.number().int().min(1).max(25).default(20),
});
export const automationGrantActionSchema = z.enum(["issue", "revoke", "retry"]);
export const automationApprovalActionSchema = z.enum(["issue", "revoke"]);
export const outputGrantViewSchema = z.strictObject({
  grant: outputGrantSchema,
  revokedAt: z.string().datetime().nullable(),
  stoppedAt: z.string().datetime().nullable(),
  error: z.string().nullable(),
});
export const outputOccupancySchema = z.strictObject({
  blockId: id,
  runId: id,
  commandId: id,
  status: z.enum(["reserved", "active", "ended"]),
  startedAtMs: revision,
  expiresAtMs: revision,
});
export const outputGrantStatusSchema = outputGrantViewSchema.extend({
  occupancy: z.array(outputOccupancySchema),
});
export const outputJobSchema = z.strictObject({
  id,
  grantId: id,
  runId: id,
  blockId: id,
  purpose: z.enum(["display", "cleanup"]),
  status: z.enum([
    "queued",
    "working",
    "accepted",
    "applied",
    "blocked",
    "needs_attention",
    "stopped",
  ]),
  attempts: revision,
  commandId: id.nullable(),
  error: z.string().nullable(),
  request: playoutExecuteSchema.nullable(),
  requestHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
});
export const automationPlayoutOperationWireSchema =
  automationPlayoutOperationSchema.extend({ createdAt: z.string().datetime() });
const page = <T extends z.ZodType>(item: T, cursor: z.ZodType = id) =>
  z.strictObject({ items: z.array(item), nextCursor: cursor.nullable() });
const receipt = <T extends z.ZodType>(result: T, action: z.ZodType) =>
  z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("unknown") }),
    z.strictObject({
      status: z.literal("committed"),
      action,
      key: automationOperationKeySchema,
      result,
    }),
  ]);
export const automationApiSchemas = {
  SaveRecipe: saveAutomationRecipeSchema,
  Recipe: automationRecipeSchema,
  RecipePage: page(automationRecipeSchema),
  RecipeReceipt: receipt(
    automationRecipeSchema,
    z.literal("automation.recipe.save"),
  ),
  StartRun: startAutomationRunSchema,
  Run: automationRunSchema,
  RunPage: page(automationRunSchema),
  Resume: automationResumeSchema,
  Retry: automationRetrySchema,
  IngestAlert: ingestAlertSchema,
  AlertState: alertStateSchema,
  AlertHistory: z.strictObject({
    current: alertStateSchema,
    items: z.array(alertSnapshotSchema),
    nextBeforeVersion: revision.min(1).nullable(),
  }),
  IssueApproval: issueApprovalSchema,
  Approval: approvalViewSchema,
  ApprovalPage: page(approvalViewSchema),
  ApprovalReceipt: receipt(
    approvalViewSchema,
    z.enum(["automation.approval.issue", "automation.approval.revoke"]),
  ),
  IssueGrant: issueAutomationGrantSchema,
  Grant: automationGrantViewSchema,
  GrantPage: page(automationGrantViewSchema),
  Job: automationJobSchema,
  JobPage: page(automationJobSchema),
  GrantReceipt: receipt(
    z.union([automationGrantViewSchema, automationJobSchema]),
    z.enum([
      "automation.grant.issue",
      "automation.grant.revoke",
      "automation.grant.retry",
    ]),
  ),
  IssueOutputGrant: issueOutputGrantSchema,
  OutputGrant: outputGrantViewSchema,
  OutputGrantStatus: outputGrantStatusSchema,
  OutputGrantPage: page(outputGrantViewSchema),
  OutputJob: outputJobSchema,
  OutputJobPage: page(outputJobSchema),
  OutputGrantReceipt: receipt(
    z.union([outputGrantViewSchema, outputJobSchema]),
    z.enum([
      "automation.output.issue",
      "automation.output.revoke",
      "automation.output.retry",
    ]),
  ),
  RehearsalOperationPage: page(
    automationPlayoutOperationWireSchema,
    operationCursor,
  ),
  RehearsalReceipt: z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("unknown") }),
    z.strictObject({
      status: z.literal("committed"),
      operation: automationPlayoutOperationWireSchema,
    }),
  ]),
  ApiError: z.strictObject({
    error: z.strictObject({
      code: z.string(),
      currentRevision: revision.optional(),
    }),
  }),
};
export type AutomationApiSchemaName = keyof typeof automationApiSchemas;
export type AutomationApiOperation = {
  operationId: string;
  method: "GET" | "POST";
  path: string;
  summary: string;
  description: string;
  response: AutomationApiSchemaName;
  body?: AutomationApiSchemaName;
  bodyOptional?: boolean;
  query?: z.ZodObject;
  parameters?: Record<string, z.ZodType>;
  idempotencyKey?: boolean;
  authority: string;
  recovery: string;
};
const base = "/workspaces/{workspaceId}/automation";
const read =
  "Current draft.read; actor-owned resources, or current workspace owner for policy/job views.";
const owner =
  "Current workspace owner with draft.read; issuer and execution actor must differ. The subject's current capabilities and policy scope remain required.";
const fixed =
  "Recover by the same ID/key and exact body. A stored receipt records a past commit; GET the resource for its current state. Never replace a key after an uncertain outcome.";
export const automationApiOperations: AutomationApiOperation[] = [];
function add(
  path: string,
  method: AutomationApiOperation["method"],
  operationId: string,
  response: AutomationApiSchemaName,
  summary: string,
  options: Partial<
    Omit<
      AutomationApiOperation,
      "path" | "method" | "operationId" | "response" | "summary"
    >
  > = {},
) {
  automationApiOperations.push({
    path: base + path,
    method,
    operationId,
    response,
    summary,
    description: summary,
    authority: read,
    recovery:
      method === "GET"
        ? "Read again with the same identity; do not infer a missing receipt means the write can never finish."
        : fixed,
    ...options,
  });
}
add(
  "/recipes",
  "POST",
  "saveAutomationRecipe",
  "Recipe",
  "Save an immutable recipe revision",
  {
    body: "SaveRecipe",
    idempotencyKey: true,
    authority:
      "Current draft.read, cuesheet.edit and playout.edit; recipe belongs to the caller.",
  },
);
add(
  "/recipes",
  "GET",
  "listAutomationRecipes",
  "RecipePage",
  "List the caller's latest recipe revisions",
  { query: automationPageQuerySchema },
);
add(
  "/recipes/{id}",
  "GET",
  "getAutomationRecipe",
  "Recipe",
  "Read an exact immutable recipe revision",
  { query: automationRecipeQuerySchema },
);
add(
  "/recipes/operations/{key}",
  "GET",
  "getAutomationRecipeReceipt",
  "RecipeReceipt",
  "Recover the caller's recipe save receipt",
  {
    parameters: { key: automationOperationKeySchema },
    authority:
      "Same actor and current recipe-write capabilities: draft.read, cuesheet.edit, playout.edit.",
  },
);
add(
  "/runs",
  "POST",
  "startAutomationRun",
  "Run",
  "Start or recover a run by its immutable ID and input",
  {
    body: "StartRun",
    authority:
      "Current draft.read, cuesheet.edit and playout.edit. Worker-owned job- IDs are forbidden.",
    description:
      "Run ID is the idempotency identity; Idempotency-Key is not used. Starting records a plan; resume performs the next durable business step. It does not issue output.",
  },
);
add("/runs", "GET", "listAutomationRuns", "RunPage", "List the caller's runs", {
  query: automationPageQuerySchema,
});
add(
  "/runs/{id}",
  "GET",
  "getAutomationRun",
  "Run",
  "Read durable run state and step receipts",
);
add(
  "/runs/{id}/resume",
  "POST",
  "resumeAutomationRun",
  "Run",
  "Resume one business step or explicitly replan a conflict",
  {
    body: "Resume",
    authority:
      "Current draft.read, cuesheet.edit and playout.edit. Public resume cannot execute worker-owned runs.",
    description:
      "An active 90-second attempt is fenced. Replan applies only to eligible uncommitted work; committed steps remain unchanged. Read the run after an uncertain outcome.",
  },
);
add(
  "/alerts",
  "POST",
  "ingestAutomationAlert",
  "AlertState",
  "Store an immutable normalized provider message",
  {
    body: "IngestAlert",
    authority:
      "Current draft.read, cuesheet.edit and playout.edit; actor-owned event ledger.",
    description:
      "Identity is source/messageId and source/eventId/version, not Idempotency-Key. A provider adapter must authenticate and normalize the original message before this endpoint. Late initial messages cannot clear a cancel tombstone.",
  },
);
add(
  "/alerts",
  "GET",
  "getAutomationAlert",
  "AlertState",
  "Read current or exact event version and effective state",
  { query: automationAlertQuerySchema },
);
add(
  "/alerts/history",
  "GET",
  "getAutomationAlertHistory",
  "AlertHistory",
  "Read descending immutable event history",
  { query: automationAlertHistoryQuerySchema },
);
add(
  "/approvals",
  "POST",
  "issueAutomationApproval",
  "Approval",
  "Approve one exact output request",
  {
    body: "IssueApproval",
    idempotencyKey: true,
    authority: owner,
    description:
      "Binds run/input/publication/plan and request hashes to the existing session/controller/epoch. Maximum request lifetime is 30 seconds. CUT is excluded.",
  },
);
add(
  "/approvals",
  "GET",
  "listAutomationApprovals",
  "ApprovalPage",
  "List scoped one-shot approvals",
  { query: automationPolicyPageQuerySchema },
);
add(
  "/approvals/{id}",
  "GET",
  "getAutomationApproval",
  "Approval",
  "Read approval and accepted command ID",
);
add(
  "/approvals/{id}/revoke",
  "POST",
  "revokeAutomationApproval",
  "Approval",
  "Revoke further use of an approval",
  {
    idempotencyKey: true,
    authority: owner,
    description:
      "Blocks new execution/ready; does not erase already authorized late renderer ACKs or issue OUT/CUT.",
  },
);
add(
  "/approvals/operations/{action}/{key}",
  "GET",
  "getAutomationApprovalReceipt",
  "ApprovalReceipt",
  "Read the caller's issue/revoke receipt",
  {
    parameters: {
      action: automationApprovalActionSchema,
      key: automationOperationKeySchema,
    },
  },
);
add(
  "/grants",
  "POST",
  "issueAutomationGrant",
  "Grant",
  "Issue a bounded preparation policy",
  {
    body: "IssueGrant",
    idempotencyKey: true,
    authority: owner,
    description:
      "Preparation only: immutable recipe/round/project/program/source/mode/regions/input rules. Maximum 24-hour duration and one unrevoked policy per round. No output authority.",
  },
);
add(
  "/grants",
  "GET",
  "listAutomationGrants",
  "GrantPage",
  "List scoped preparation grants",
  { query: automationPolicyPageQuerySchema },
);
add(
  "/grants/{id}",
  "GET",
  "getAutomationGrant",
  "Grant",
  "Read current preparation grant revocation",
);
add(
  "/grants/{id}/revoke",
  "POST",
  "revokeAutomationGrant",
  "Grant",
  "Revoke future preparation work",
  { idempotencyKey: true, authority: owner },
);
add(
  "/grants/operations/{action}/{key}",
  "GET",
  "getAutomationGrantReceipt",
  "GrantReceipt",
  "Read the caller's issue/revoke/retry receipt",
  {
    parameters: {
      action: automationGrantActionSchema,
      key: automationOperationKeySchema,
    },
  },
);
add(
  "/jobs",
  "GET",
  "listAutomationJobs",
  "JobPage",
  "List preparation/withdrawal jobs",
  { query: automationPolicyPageQuerySchema },
);
add(
  "/jobs/{id}",
  "GET",
  "getAutomationJob",
  "Job",
  "Read a preparation job and exact run identity",
);
add(
  "/jobs/{id}/retry",
  "POST",
  "retryAutomationJob",
  "Job",
  "Explicitly retry a preparation conflict",
  {
    body: "Retry",
    bodyOptional: true,
    idempotencyKey: true,
    description:
      "Only needs_attention jobs under a current grant may retry. replan:true reviews eligible uncommitted work; it never duplicates committed steps.",
  },
);
add(
  "/output-grants",
  "POST",
  "issueAutomationOutputGrant",
  "OutputGrant",
  "Issue scoped output and bounded cleanup authority",
  {
    body: "IssueOutputGrant",
    idempotencyKey: true,
    authority: owner,
    description:
      "Binds a preparation policy to an existing session/controller/epoch/armed sequence/profile, regions/slot/priority, actions/steps and budgets. No join/takeover/CUT. cleanupUntil is at most 30 seconds after endsAt. OUT is required.",
  },
);
add(
  "/output-grants",
  "GET",
  "listAutomationOutputGrants",
  "OutputGrantPage",
  "List scoped output grants",
  { query: automationPolicyPageQuerySchema },
);
add(
  "/output-grants/{id}",
  "GET",
  "getAutomationOutputGrant",
  "OutputGrantStatus",
  "Read output policy and observed/reserved occupancy",
);
add(
  "/output-grants/{id}/revoke",
  "POST",
  "revokeAutomationOutputGrant",
  "OutputGrant",
  "Stop new display while preserving predeclared cleanup",
  {
    idempotencyKey: true,
    authority: owner,
    description:
      "Already-owned OUT remains bounded by cleanupUntil and current membership/controller. Revoke does not immediately erase pixels or imply applied cleanup.",
  },
);
add(
  "/output-grants/operations/{action}/{key}",
  "GET",
  "getAutomationOutputGrantReceipt",
  "OutputGrantReceipt",
  "Read the caller's output issue/revoke/retry receipt",
  {
    parameters: {
      action: automationGrantActionSchema,
      key: automationOperationKeySchema,
    },
  },
);
add(
  "/output-jobs",
  "GET",
  "listAutomationOutputJobs",
  "OutputJobPage",
  "List display/cleanup jobs",
  { query: automationPolicyPageQuerySchema },
);
add(
  "/output-jobs/{id}",
  "GET",
  "getAutomationOutputJob",
  "OutputJob",
  "Read command identity and durable output state",
);
add(
  "/output-jobs/{id}/retry",
  "POST",
  "retryAutomationOutputJob",
  "OutputJob",
  "Retry only unaccepted output work",
  {
    body: "Retry",
    bodyOptional: true,
    idempotencyKey: true,
    description:
      "Only blocked/needs_attention with commandId:null. replan:false keeps exact keys/request. replan:true explicitly creates a new candidate/request within the same grant. Accepted or applied jobs cannot replay.",
  },
);
add(
  "/runs/{id}/rehearsal-operations",
  "GET",
  "listAutomationRehearsalOperations",
  "RehearsalOperationPage",
  "List run-linked rehearsal operation references",
  {
    query: automationPlayoutPageQuerySchema,
    authority: "Current draft.read; the run belongs to the caller.",
  },
);
add(
  "/runs/{id}/rehearsal-operations/{action}/{key}",
  "GET",
  "getAutomationRehearsalReceipt",
  "RehearsalReceipt",
  "Read a run-linked rehearsal operation receipt",
  {
    parameters: {
      action: automationPlayoutActionSchema,
      key: automationOperationKeySchema,
    },
    authority: "Current draft.read; the run belongs to the caller.",
  },
);
