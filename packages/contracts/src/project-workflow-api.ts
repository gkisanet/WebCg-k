import { z } from "zod";
import {
  automationApiSchemas,
  automationOperationKeySchema,
} from "./automation-api";
import { playoutProjectSchema } from "./playout";
import {
  changeRehearsalQualificationSchema,
  rehearsalOperatorDirectorySchema,
  rehearsalQualificationReceiptSchema,
} from "./playout-qualification";
import {
  playoutSourceApplyRequestSchema,
  playoutSourceReviewResponseSchema,
} from "./playout-source-api";
import { playoutSourceFacetSchema } from "./playout-source-review";
import {
  playoutUrgentAddRequestSchema,
  playoutUrgentPreviewRequestSchema,
  playoutUrgentPreviewResponseSchema,
  playoutUrgentProposalSchema,
  playoutWaitingPlaceRequestSchema,
} from "./playout-urgent";
import type { ProductionApiOperation } from "./production-api";

const id = z.string().min(1).max(160);
export const sourceReviewQuerySchema = z.strictObject({ sequenceId: id });
export const rehearsalOperatorQuerySchema = z.strictObject({
  after: id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const sourceApplyResultSchema = z.strictObject({
  project: playoutProjectSchema,
  accepted: z
    .array(
      z.strictObject({
        blockId: id,
        sourceItemId: id,
        facets: z.array(playoutSourceFacetSchema).max(20_000),
        changedFacets: z.array(playoutSourceFacetSchema).max(20_000),
        deletion: z.enum(["keep", "remove"]).optional(),
      }),
    )
    .max(500),
  changed: z.boolean(),
});
export const urgentAddResultSchema = z.strictObject({
  project: playoutProjectSchema,
  entryId: id,
  proposal: playoutUrgentProposalSchema,
});
export const waitingPlaceResultSchema = urgentAddResultSchema.extend({
  proposal: playoutUrgentProposalSchema.options[0],
});
export const projectWorkflowReceiptSchema = z.union([
  z.strictObject({ status: z.literal("unknown") }),
  ...(
    [
      ["playout.source.apply", sourceApplyResultSchema],
      ["playout.urgent.add", urgentAddResultSchema],
      ["playout.waiting.place", waitingPlaceResultSchema],
      ["membership.rehearsal", rehearsalQualificationReceiptSchema],
    ] as const
  ).map(([action, result]) =>
    z.strictObject({
      status: z.literal("committed"),
      action: z.literal(action),
      key: automationOperationKeySchema,
      result,
    }),
  ),
]);
export const projectWorkflowApiSchemas = {
  Review: playoutSourceReviewResponseSchema,
  Apply: playoutSourceApplyRequestSchema,
  Applied: sourceApplyResultSchema,
  Preview: playoutUrgentPreviewRequestSchema,
  Previewed: playoutUrgentPreviewResponseSchema,
  Add: playoutUrgentAddRequestSchema,
  Added: urgentAddResultSchema,
  Place: playoutWaitingPlaceRequestSchema,
  Placed: waitingPlaceResultSchema,
  Operators: rehearsalOperatorDirectorySchema,
  Qualification: rehearsalQualificationReceiptSchema,
  SetQualification: changeRehearsalQualificationSchema,
  Receipt: projectWorkflowReceiptSchema,
  ApiError: automationApiSchemas.ApiError,
};
export type ProjectWorkflowSchemaName = keyof typeof projectWorkflowApiSchemas;
export type ProjectWorkflowApiOperation = Omit<
  ProductionApiOperation,
  "response" | "body"
> & { response: ProjectWorkflowSchemaName; body?: ProjectWorkflowSchemaName };
const p = "/workspaces/{workspaceId}/playout-projects/{projectId}";
const read = "Current workspace membership and draft.read.";
const edit =
  "Current draft.read + playout.edit; project edits never issue an output command.";
const recover =
  "Recover the original actor/workspace/action/key receipt before replaying the identical target/body. unknown can include in-flight work. Historical success does not reapply old state.";
export const projectWorkflowApiOperations: readonly ProjectWorkflowApiOperation[] =
  [
    {
      operationId: "reviewProjectSource",
      method: "GET",
      path: `${p}/source-review`,
      summary: "Compare pinned project and current source",
      status: 200,
      response: "Review",
      query: sourceReviewQuerySchema,
      authority: read,
      recovery:
        "Repeatable-read review snapshot and opaque review token. Output confirmation is an observation, not permission or a future output guarantee.",
    },
    {
      operationId: "applyProjectSource",
      method: "POST",
      path: `${p}/source-apply`,
      summary: "Apply or acknowledge selected source facets",
      status: 200,
      body: "Apply",
      response: "Applied",
      idempotencyKey: true,
      authority: edit,
      recovery: `${recover} Recheck project/cue revisions and review token, including output basis. Only selected sequence/facets are applied.`,
    },
    {
      operationId: "previewUrgentPlacement",
      method: "POST",
      path: `${p}/urgent-preview`,
      summary: "Review urgent or waiting placement without saving",
      status: 200,
      body: "Preview",
      response: "Previewed",
      authority: read,
      recovery:
        "Refresh preview after source/layout/output state changes. No idempotency key or operation receipt; no write occurs.",
    },
    {
      operationId: "addUrgentMaterial",
      method: "POST",
      path: `${p}/urgent-add`,
      summary: "Add reviewed material to a track or waiting list",
      status: 200,
      body: "Add",
      response: "Added",
      idempotencyKey: true,
      authority: edit,
      recovery: `${recover} Preview reviewToken and expectedRevision are required. Insufficient placement may persist a waiting entry.`,
    },
    {
      operationId: "placeWaitingMaterial",
      method: "POST",
      path: `${p}/waiting-place`,
      summary: "Place an existing waiting entry",
      status: 200,
      body: "Place",
      response: "Placed",
      idempotencyKey: true,
      authority: edit,
      recovery: `${recover} Only a placed proposal can commit; no space is 422 and preserves the waiting entry.`,
    },
    {
      operationId: "listRehearsalOperators",
      method: "GET",
      path: "/workspaces/{workspaceId}/rehearsal-operators",
      summary: "List administrator-visible rehearsal qualifications",
      status: 200,
      response: "Operators",
      query: rehearsalOperatorQuerySchema,
      authority: "Workspace owner and current draft.read.",
      recovery:
        "ID cursor; readable memberships only. Occupation, ownership and project editing do not imply rehearsal qualification.",
    },
    {
      operationId: "setRehearsalQualification",
      method: "PUT",
      path: "/workspaces/{workspaceId}/rehearsal-operators/{actorId}",
      summary: "Grant or revoke web rehearsal qualification",
      status: 200,
      body: "SetQualification",
      response: "Qualification",
      idempotencyKey: true,
      authority:
        "Workspace owner with current draft.read; target must still have readable membership.",
      recovery: `${recover} expectedRevision is authorityRevision, not jobRevision. Replaying an old allow receipt never restores a later revoked qualification.`,
    },
  ];
