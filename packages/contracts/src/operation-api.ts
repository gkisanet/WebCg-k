import { z } from "zod";
import { assetReceiptSchema } from "./asset-api";
import { nativeAuthoringReceiptSchema } from "./authoring-api";
import {
  automationApiSchemas,
  automationOperationKeySchema,
} from "./automation-api";
import { catalogReceiptSchema } from "./catalog-api";
import { communicationReceiptSchemas } from "./communication-api";
import { projectReceiptSchema } from "./context-project-api";
import { cueWorkflowReceiptSchema } from "./cue-workflow-api";
import { designLibraryReceiptSchema } from "./design-library-api";
import { onboardingOperationSchema } from "./onboarding-api";
import { playoutSessionApiSchemas } from "./playout-session-api";
import { productionReceiptSchema } from "./production-api";
import { projectWorkflowReceiptSchema } from "./project-workflow-api";
import { memberManagementOperationSchema } from "./workspace-members";

const unknownReceipt = z.strictObject({ status: z.literal("unknown") });
/** Reuse existing wire variants, narrowing enums to the requested action. */
function selectReceipt(schema: z.ZodType, action: string): z.ZodType {
  if (!(schema instanceof z.ZodUnion))
    throw Error("operation_receipt_union_required");
  const candidates = schema.options.filter(
    (option) =>
      option instanceof z.ZodObject &&
      option.shape.action?.safeParse(action).success,
  );
  if (candidates.length !== 1)
    throw Error(`operation_receipt_variant:${action}`);
  const variant = candidates[0];
  if (!(variant instanceof z.ZodObject))
    throw Error("operation_receipt_object_required");
  return z.union([
    unknownReceipt,
    variant.extend({ action: z.literal(action) }),
  ]);
}
const untagged = (result: z.ZodType) =>
  z.union([
    unknownReceipt,
    z.strictObject({ status: z.literal("committed"), result }),
  ]);
const preparation = (action: string) =>
  z.union([
    unknownReceipt,
    z.strictObject({
      status: z.literal("committed"),
      action: z.literal(action),
      key: automationOperationKeySchema,
      result: playoutSessionApiSchemas.Preparation,
    }),
  ]);
type Definition = {
  schema: z.ZodType;
  guide: string;
  authority: string;
  tagged: boolean;
};
export const workspaceOperationDefinitions = {
  "membership.manage": {
    schema: memberManagementOperationSchema,
    guide: "onboarding-api.md",
    authority:
      "Current workspace owner and membership; own request only. Historical result does not restore membership or authority.",
    tagged: false,
  },
  "draft.create": {
    schema: selectReceipt(nativeAuthoringReceiptSchema, "draft.create"),
    guide: "authoring-api.md",
    authority:
      "Current draft.edit; committed result rechecks source visibility, including archived drafts.",
    tagged: true,
  },
  "draft.save": {
    schema: selectReceipt(nativeAuthoringReceiptSchema, "draft.save"),
    guide: "authoring-api.md",
    authority:
      "Current draft.edit; committed result rechecks source visibility, including archived drafts.",
    tagged: true,
  },
  "draft.archive": {
    schema: selectReceipt(nativeAuthoringReceiptSchema, "draft.archive"),
    guide: "authoring-api.md",
    authority:
      "Current draft.edit; committed result rechecks source visibility, including archived drafts.",
    tagged: true,
  },
  "publication.create": {
    schema: selectReceipt(nativeAuthoringReceiptSchema, "publication.create"),
    guide: "authoring-api.md",
    authority:
      "Current draft.read + graphic.publish, accessible source and conditional asset.use.",
    tagged: true,
  },
  "publication.copy": {
    schema: selectReceipt(nativeAuthoringReceiptSchema, "publication.copy"),
    guide: "authoring-api.md",
    authority:
      "Current draft.read + draft.edit + asset.use; copied draft visibility is rechecked.",
    tagged: true,
  },
  "graphic.share.update": {
    schema: selectReceipt(nativeAuthoringReceiptSchema, "graphic.share.update"),
    guide: "authoring-api.md",
    authority:
      "Current draft.read + graphic.share; returns historical share state, not a new source authorization.",
    tagged: true,
  },
  "graphic.resource.metadata": {
    schema: selectReceipt(
      nativeAuthoringReceiptSchema,
      "graphic.resource.metadata",
    ),
    guide: "authoring-api.md",
    authority:
      "Current draft.read + draft.edit; original draft visibility/ownership is rechecked.",
    tagged: true,
  },
  "asset.image.upload": {
    schema: selectReceipt(assetReceiptSchema, "asset.image.upload"),
    guide: "asset-api.md",
    authority:
      "Current asset.use + asset.upload; original asset access is rechecked.",
    tagged: true,
  },
  "asset.font.register": {
    schema: selectReceipt(assetReceiptSchema, "asset.font.register"),
    guide: "asset-api.md",
    authority:
      "Current asset.use + font.register; original asset access is rechecked.",
    tagged: true,
  },
  "asset.font.upload": {
    schema: selectReceipt(assetReceiptSchema, "asset.font.upload"),
    guide: "asset-api.md",
    authority:
      "Current asset.use + font.register + asset.upload; original asset access is rechecked.",
    tagged: true,
  },
  "asset.image.derivative": {
    schema: selectReceipt(assetReceiptSchema, "asset.image.derivative"),
    guide: "asset-api.md",
    authority:
      "Current asset.use + asset.upload; original source/derived asset access is rechecked.",
    tagged: true,
  },
  "asset.image.metadata": {
    schema: selectReceipt(assetReceiptSchema, "asset.image.metadata"),
    guide: "asset-api.md",
    authority:
      "Current asset.use + asset.upload; original image visibility/ownership is rechecked.",
    tagged: true,
  },
  "program.create": {
    schema: selectReceipt(productionReceiptSchema, "program.create"),
    guide: "production-api.md",
    authority:
      "Current draft.read + draft.edit; stored target/revision is checked against audit.",
    tagged: true,
  },
  "program.save": {
    schema: selectReceipt(productionReceiptSchema, "program.save"),
    guide: "production-api.md",
    authority:
      "Current draft.read + draft.edit; stored target/revision is checked against audit.",
    tagged: true,
  },
  "cuesheet.create": {
    schema: selectReceipt(productionReceiptSchema, "cuesheet.create"),
    guide: "production-api.md",
    authority:
      "Current draft.read + cuesheet.edit; stored cue identity/revision is checked against audit.",
    tagged: true,
  },
  "cuesheet.save": {
    schema: selectReceipt(productionReceiptSchema, "cuesheet.save"),
    guide: "production-api.md",
    authority:
      "Current draft.read + cuesheet.edit; stored cue identity/revision is checked against audit.",
    tagged: true,
  },
  "cuesheet.items.save": {
    schema: selectReceipt(productionReceiptSchema, "cuesheet.items.save"),
    guide: "production-api.md",
    authority:
      "Current draft.read + cuesheet.edit; stored cue identity/revision is checked against audit.",
    tagged: true,
  },
  "cuesheet.duplicate": {
    schema: selectReceipt(productionReceiptSchema, "cuesheet.duplicate"),
    guide: "production-api.md",
    authority:
      "Current draft.read + cuesheet.edit; stored cue identity/revision is checked against audit.",
    tagged: true,
  },
  "cuesheet.basic-info": {
    schema: selectReceipt(productionReceiptSchema, "cuesheet.basic-info"),
    guide: "production-api.md",
    authority:
      "Current draft.read + cuesheet.edit; stored cue identity/revision is checked against audit.",
    tagged: true,
  },
  "cuesheet.append": {
    schema: selectReceipt(productionReceiptSchema, "cuesheet.append"),
    guide: "production-api.md",
    authority:
      "Current draft.read + cuesheet.edit; stored cue identity/revision is checked against audit.",
    tagged: true,
  },
  "cuesheet.event.apply": {
    schema: selectReceipt(productionReceiptSchema, "cuesheet.event.apply"),
    guide: "production-api.md",
    authority:
      "Current draft.read + cuesheet.edit; stored cue identity/revision is checked against audit.",
    tagged: true,
  },
  "catalog.create": {
    schema: selectReceipt(catalogReceiptSchema, "catalog.create"),
    guide: "catalog-api.md",
    authority:
      "Current draft.read plus draft.edit (graphic.publish for HTML publication); source access and asset.use for dependencies.",
    tagged: true,
  },
  "catalog.save": {
    schema: selectReceipt(catalogReceiptSchema, "catalog.save"),
    guide: "catalog-api.md",
    authority:
      "Current draft.read plus draft.edit (graphic.publish for HTML publication); source access and asset.use for dependencies.",
    tagged: true,
  },
  "catalog.share": {
    schema: selectReceipt(catalogReceiptSchema, "catalog.share"),
    guide: "catalog-api.md",
    authority:
      "Current draft.read plus draft.edit (graphic.publish for HTML publication); source access and asset.use for dependencies.",
    tagged: true,
  },
  "catalog.html.publish": {
    schema: selectReceipt(catalogReceiptSchema, "catalog.html.publish"),
    guide: "catalog-api.md",
    authority:
      "Current draft.read plus draft.edit (graphic.publish for HTML publication); source access and asset.use for dependencies.",
    tagged: true,
  },
  "communication.write": {
    schema: untagged(communicationReceiptSchemas["communication.write"]),
    guide: "communication-api.md",
    authority: "Current draft.read and original thread/target visibility.",
    tagged: false,
  },
  "communication.notice.write": {
    schema: untagged(communicationReceiptSchemas["communication.notice.write"]),
    guide: "communication-api.md",
    authority:
      "Current draft.read and notice manager authority; original notice must exist.",
    tagged: false,
  },
  "design.task.write": {
    schema: untagged(communicationReceiptSchemas["design.task.write"]),
    guide: "communication-api.md",
    authority: "Current draft.read and original task/target visibility.",
    tagged: false,
  },
  "cuesheet.workflow": {
    schema: selectReceipt(cueWorkflowReceiptSchema, "cuesheet.workflow"),
    guide: "cue-workflow-api.md",
    authority:
      "Current draft.read + cuesheet.edit; receipt does not repeat a workflow change.",
    tagged: true,
  },
  "cuesheet.handoff": {
    schema: selectReceipt(cueWorkflowReceiptSchema, "cuesheet.handoff"),
    guide: "cue-workflow-api.md",
    authority:
      "Current draft.read + cuesheet.edit; receipt does not repeat a workflow change.",
    tagged: true,
  },
  "program.design.create": {
    schema: selectReceipt(designLibraryReceiptSchema, "program.design.create"),
    guide: "design-library-api.md",
    authority:
      "Current draft.read + draft.edit; stored target/revision is checked against audit.",
    tagged: true,
  },
  "program.design.save": {
    schema: selectReceipt(designLibraryReceiptSchema, "program.design.save"),
    guide: "design-library-api.md",
    authority:
      "Current draft.read + draft.edit; stored target/revision is checked against audit.",
    tagged: true,
  },
  "program.design.publish": {
    schema: selectReceipt(designLibraryReceiptSchema, "program.design.publish"),
    guide: "design-library-api.md",
    authority:
      "Current draft.read + graphic.publish; stored target/revision is checked against audit.",
    tagged: true,
  },
  "program.design.default": {
    schema: selectReceipt(designLibraryReceiptSchema, "program.design.default"),
    guide: "design-library-api.md",
    authority:
      "Current draft.read + draft.edit; stored target/revision is checked against audit.",
    tagged: true,
  },
  "cuesheet.design.apply": {
    schema: selectReceipt(designLibraryReceiptSchema, "cuesheet.design.apply"),
    guide: "design-library-api.md",
    authority: "Current draft.read + cuesheet.edit.",
    tagged: true,
  },
  "bundle.publish": {
    schema: selectReceipt(designLibraryReceiptSchema, "bundle.publish"),
    guide: "design-library-api.md",
    authority:
      "Current draft.read + graphic.publish; stored target/revision is checked against audit.",
    tagged: true,
  },
  "bundle.draft.open": {
    schema: selectReceipt(designLibraryReceiptSchema, "bundle.draft.open"),
    guide: "design-library-api.md",
    authority:
      "Current draft.read + draft.edit; stored target/revision is checked against audit.",
    tagged: true,
  },
  "bundle.draft.save": {
    schema: selectReceipt(designLibraryReceiptSchema, "bundle.draft.save"),
    guide: "design-library-api.md",
    authority:
      "Current draft.read + draft.edit; stored target/revision is checked against audit.",
    tagged: true,
  },
  "bundle.release.publish": {
    schema: selectReceipt(designLibraryReceiptSchema, "bundle.release.publish"),
    guide: "design-library-api.md",
    authority:
      "Current draft.read + graphic.publish; stored target/revision is checked against audit.",
    tagged: true,
  },
  "playout.source.apply": {
    schema: selectReceipt(projectWorkflowReceiptSchema, "playout.source.apply"),
    guide: "project-workflow-api.md",
    authority:
      "Current draft.read + playout.edit; stored target/revision is checked against audit.",
    tagged: true,
  },
  "playout.urgent.add": {
    schema: selectReceipt(projectWorkflowReceiptSchema, "playout.urgent.add"),
    guide: "project-workflow-api.md",
    authority:
      "Current draft.read + playout.edit; stored target/revision is checked against audit.",
    tagged: true,
  },
  "playout.waiting.place": {
    schema: selectReceipt(
      projectWorkflowReceiptSchema,
      "playout.waiting.place",
    ),
    guide: "project-workflow-api.md",
    authority:
      "Current draft.read + playout.edit; stored target/revision is checked against audit.",
    tagged: true,
  },
  "membership.rehearsal": {
    schema: selectReceipt(projectWorkflowReceiptSchema, "membership.rehearsal"),
    guide: "project-workflow-api.md",
    authority:
      "Current workspace owner membership and readable target member; unknown additionally requires draft.read.",
    tagged: true,
  },
  "playout.create": {
    schema: selectReceipt(projectReceiptSchema, "playout.create"),
    guide: "context-project-api.md",
    authority: "Current draft.read + playout.edit.",
    tagged: true,
  },
  "playout.edit": {
    schema: selectReceipt(projectReceiptSchema, "playout.edit"),
    guide: "context-project-api.md",
    authority: "Current draft.read + playout.edit.",
    tagged: true,
  },
  "playout.convert": {
    schema: selectReceipt(projectReceiptSchema, "playout.convert"),
    guide: "context-project-api.md",
    authority: "Current draft.read + playout.edit.",
    tagged: true,
  },
  "workspace.create": {
    schema: selectReceipt(onboardingOperationSchema, "workspace.create"),
    guide: "onboarding-api.md",
    authority:
      "Current workspace membership, including unknown results. Actor/key is global for onboarding.",
    tagged: true,
  },
  "workspace.join": {
    schema: selectReceipt(onboardingOperationSchema, "workspace.join"),
    guide: "onboarding-api.md",
    authority:
      "Current workspace membership, including unknown results. Actor/key is global for onboarding.",
    tagged: true,
  },
  "workspace.invite": {
    schema: selectReceipt(onboardingOperationSchema, "workspace.invite"),
    guide: "onboarding-api.md",
    authority:
      "Current workspace owner membership, including unknown results. Actor/key is global for onboarding.",
    tagged: true,
  },
  "workspace.invite-revoke": {
    schema: selectReceipt(onboardingOperationSchema, "workspace.invite-revoke"),
    guide: "onboarding-api.md",
    authority:
      "Current workspace owner membership, including unknown results. Actor/key is global for onboarding.",
    tagged: true,
  },
  "membership.job": {
    schema: selectReceipt(onboardingOperationSchema, "membership.job"),
    guide: "onboarding-api.md",
    authority:
      "Current workspace membership, including unknown results. Actor/key is global for onboarding.",
    tagged: true,
  },
  "playout.output.prepare": {
    schema: preparation("playout.output.prepare"),
    guide: "playout-session-api.md",
    authority:
      "Current draft.read + playout.edit + asset.use; stored preparation/audit integrity is checked.",
    tagged: true,
  },
  "playout.rehearsal.prepare": {
    schema: preparation("playout.rehearsal.prepare"),
    guide: "playout-session-api.md",
    authority:
      "Current draft.read + playout.rehearse + asset.use; stored preparation/audit integrity is checked.",
    tagged: true,
  },
} satisfies Record<string, Definition>;
export type WorkspaceOperationAction =
  keyof typeof workspaceOperationDefinitions;
export const workspaceOperationActions = Object.keys(
  workspaceOperationDefinitions,
) as [WorkspaceOperationAction, ...WorkspaceOperationAction[]];
export const workspaceOperationActionSchema = z.enum(workspaceOperationActions);
export const OPERATION_RESULT_CHUNK_BYTES = 4 * 1024 * 1024;
const transferIdentity = {
  workspaceId: z.string().min(1).max(160),
  action: workspaceOperationActionSchema,
  key: automationOperationKeySchema,
};
const transferDigest = z.string().regex(/^[0-9a-f]{64}$/);
const transferSize = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const operationResultManifestSchema = z.union([
  z.strictObject({ ...transferIdentity, status: z.literal("unknown") }),
  z.strictObject({
    ...transferIdentity,
    status: z.literal("committed"),
    encoding: z.literal("canonical-json-utf8"),
    sha256: transferDigest,
    byteLength: transferSize,
    chunkBytes: z.literal(OPERATION_RESULT_CHUNK_BYTES),
  }),
]);
export const operationResultChunkQuerySchema = z.strictObject({
  sha256: transferDigest,
  offset: z.coerce
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER)
    .default(0),
});
export const operationResultChunkSchema = z.strictObject({
  ...transferIdentity,
  status: z.literal("committed"),
  encoding: z.literal("base64"),
  sha256: transferDigest,
  byteLength: transferSize,
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  nextOffset: transferSize.nullable(),
  data: z
    .string()
    .min(4)
    .max(Math.ceil(OPERATION_RESULT_CHUNK_BYTES / 3) * 4)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
export const operationPreparationActionSchema = z.enum([
  "cuesheet.create",
  "cuesheet.save",
  "cuesheet.items.save",
  "cuesheet.duplicate",
  "cuesheet.basic-info",
  "cuesheet.append",
  "cuesheet.event.apply",
  "cuesheet.design.apply",
]);
export const operationPreparationIdSchema = z.uuid();
export const operationPreparationSchema = z.strictObject({
  ...transferIdentity,
  action: operationPreparationActionSchema,
  id: operationPreparationIdSchema,
  status: z.enum([
    "queued",
    "working",
    "ready",
    "failed",
    "cancelled",
    "stale",
    "expired",
  ]),
  attempts: z.number().int().min(0).max(3),
  validatedItems: z.number().int().min(0).max(500),
  expiresAt: z.iso.datetime(),
  manifest: operationResultManifestSchema.nullable(),
  error: z
    .enum([
      "integrity",
      "unsupported_size",
      "forbidden",
      "source_missing",
      "timeout",
      "unavailable",
      "attempts_exhausted",
    ])
    .nullable(),
});
export type OperationPreparation = z.infer<typeof operationPreparationSchema>;
export const workspaceOperationApiSchemas = {
  ApiError: automationApiSchemas.ApiError,
  ResultManifest: operationResultManifestSchema,
  ResultChunk: operationResultChunkSchema,
  Preparation: operationPreparationSchema,
  Receipt: z.union(
    Object.values(workspaceOperationDefinitions).map((entry) => entry.schema),
  ),
};
export const workspaceOperationApiOperations = [
  {
    operationId: "getWorkspaceOperation",
    method: "GET" as const,
    path: "/workspaces/{workspaceId}/operations/{action}/{key}",
    status: 200 as const,
    bodyLimit: 2 * 1024 * 1024,
  },
  {
    operationId: "getWorkspaceOperationResultManifest",
    method: "GET" as const,
    path: "/workspaces/{workspaceId}/operations/{action}/{key}/result",
    status: 200 as const,
    bodyLimit: 2 * 1024 * 1024,
  },
  {
    operationId: "getWorkspaceOperationResultChunk",
    method: "GET" as const,
    path: "/workspaces/{workspaceId}/operations/{action}/{key}/result/chunks",
    status: 200 as const,
    bodyLimit: 2 * 1024 * 1024,
  },
  ...(
    [
      ["startOperationResultPreparation", "POST", "", 202],
      ["getOperationResultPreparation", "GET", "", 200],
      ["cancelOperationResultPreparation", "POST", "/cancel", 200],
    ] as const
  ).map(([operationId, method, suffix, status]) => ({
    operationId,
    method,
    path: `/workspaces/{workspaceId}/operations/{action}/{key}/result/preparations/{id}${suffix}`,
    status,
    bodyLimit: 2048,
  })),
];
/** Does not normalize/strip fields. Most historical results carry action/key; three communication results do not. */
export function matchesWorkspaceOperation(
  value: unknown,
  action: WorkspaceOperationAction,
  key: string,
) {
  const definition = workspaceOperationDefinitions[action];
  if (!definition.schema.safeParse(value).success) return false;
  if (
    value &&
    typeof value === "object" &&
    "status" in value &&
    value.status === "committed" &&
    definition.tagged
  )
    return (
      "action" in value &&
      value.action === action &&
      "key" in value &&
      value.key === key
    );
  return true;
}
