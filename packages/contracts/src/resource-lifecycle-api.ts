import { z } from "zod";
import {
  automationApiSchemas,
  automationOperationKeySchema,
} from "./automation-api";
import {
  managedResourceKindSchema,
  RESOURCE_ARCHIVE_RETENTION_DAYS,
  resourceLifecycleRequestSchema,
  resourceLifecycleStatusSchema,
} from "./resource-lifecycle";

const id = z.string().min(1).max(160);
export const resourceLifecycleActionSchema = z.enum([
  "archive",
  "trash",
  "restore",
  "purge",
]);
export const resourceLifecyclePageQuerySchema = z.strictObject({
  after: id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const action = z.enum(
  managedResourceKindSchema.options.flatMap((kind) =>
    resourceLifecycleActionSchema.options.map(
      (value) => `resource.${kind}.${value}` as const,
    ),
  ),
);
export const resourceLifecycleReceiptSchema = z.union([
  z.strictObject({ status: z.literal("unknown") }),
  z
    .strictObject({
      status: z.literal("committed"),
      action,
      key: automationOperationKeySchema,
      result: resourceLifecycleStatusSchema,
    })
    .refine(
      (value) => value.action.startsWith(`resource.${value.result.kind}.`),
      "Lifecycle receipt kind mismatch",
    ),
]);
export const lifecycleApiSchemas = {
  Change: resourceLifecycleRequestSchema,
  Status: resourceLifecycleStatusSchema,
  Page: z.strictObject({
    items: z.array(resourceLifecycleStatusSchema).max(100),
    nextCursor: id.nullable(),
  }),
  Receipt: resourceLifecycleReceiptSchema,
  ApiError: automationApiSchemas.ApiError,
};
export type LifecycleApiSchemaName = keyof typeof lifecycleApiSchemas;
export type LifecycleApiOperation = {
  operationId: string;
  method: "GET" | "POST";
  path: string;
  summary: string;
  status: 200;
  body?: LifecycleApiSchemaName;
  response: LifecycleApiSchemaName;
  query?: z.ZodObject;
  parameters?: Record<string, z.ZodType>;
  idempotencyKey?: boolean;
  authority: string;
  recovery: string;
};
const base = "/workspaces/{workspaceId}/resources/{kind}";
const read =
  "Current kind-specific capabilities and workspace membership. Private sources require ownership, or explicit original workspace sharing for images. Publication output grants do not authorize lifecycle management.";
const retry =
  "Retain the original actor/workspace/kind/action/key/resourceId/body. GET resources/{kind}/operations/{action}/{key} recovers the historical result, including after purge. unknown does not exclude an in-flight commit. Current capabilities are checked again.";
const operations: LifecycleApiOperation[] = [
  {
    operationId: "listArchivedResources",
    method: "GET",
    path: `${base}/trash`,
    summary: "List accessible archived resources",
    status: 200,
    response: "Page",
    query: resourceLifecyclePageQuerySchema,
    authority: read,
    recovery:
      "ID cursor after access filtering. Continue with nextCursor; no frozen snapshot. blockedReason in this list is not recomputed; inspect before a mutation.",
  },
  {
    operationId: "inspectResourceLifecycle",
    method: "GET",
    path: `${base}/{resourceId}/lifecycle`,
    summary: "Inspect current resource and lifecycle revisions",
    status: 200,
    response: "Status",
    authority: read,
    recovery:
      "Use both revision and lifecycleRevision for the next change. blockedReason is an advisory snapshot for archive/purge; the server rechecks under locks. Purged resource returns 404.",
  },
  {
    operationId: "getResourceLifecycleReceipt",
    method: "GET",
    path: `${base}/operations/{action}/{key}`,
    summary: "Recover an actor-owned lifecycle operation",
    status: 200,
    response: "Receipt",
    parameters: {
      action: resourceLifecycleActionSchema,
      key: automationOperationKeySchema,
    },
    authority:
      "Current kind-specific capabilities and workspace membership; only this actor's action/key receipt. Historical source may already be gone.",
    recovery: retry,
  },
  ...resourceLifecycleActionSchema.options.map(
    (action): LifecycleApiOperation => ({
      operationId:
        action === "archive"
          ? "archiveResource"
          : action === "trash"
            ? "trashResource"
            : action === "restore"
              ? "restoreResource"
              : "purgeResource",
      method: "POST",
      path: `${base}/{resourceId}/${action}`,
      summary: `${action} a managed resource`,
      status: 200,
      body: "Change",
      response: "Status",
      idempotencyKey: true,
      authority: read,
      recovery: `${retry} ${action === "archive" ? "Long-term archive hides active lists without scheduling deletion. Fixed references remain usable." : action === "trash" ? `Explicitly schedules deletion after ${RESOURCE_ARCHIVE_RETENTION_DAYS} days. Shared resources require workspace ownership; private originals require ownership.` : action === "restore" ? "Requires archived, non-purged resource; cancels scheduled deletion and restores listing." : "Requires deletion-pending resource and deletion authority. Manual purge may precede the deadline. Tombstone reserves the ID; referenced publications/output may remain."}`,
    }),
  ),
];
export const lifecycleApiOperations: readonly LifecycleApiOperation[] =
  operations.map((op) => ({
    ...op,
    parameters: { kind: managedResourceKindSchema, ...op.parameters },
  }));
