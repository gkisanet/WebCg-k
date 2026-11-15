import { z } from "zod";
import {
  type GraphicPublication,
  graphicPublicationSchema,
  graphicUsageSchema,
  validateGraphicUsage,
} from "./authoring";
import { resolveGraphicInstanceDocument } from "./graphics";
import {
  findElement,
  type ImageSource,
  inputKey,
  MAX_SCENE_NODES,
  parseRenderInput,
  type RenderInput,
  renderInputSchema,
  type SceneDocument,
} from "./scene";
import { sceneDocumentStructureSchema } from "./scene-v3";
import { textFormattingSchema } from "./text-runs";
import { canonicalJson, id, revision } from "./values";

export const graphicDataAssetsSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    workspaceId: id,
    assets: sceneDocumentStructureSchema.shape.assets,
    assetFamilies: sceneDocumentStructureSchema.shape.assetFamilies,
  })
  .superRefine((manifest, context) => {
    for (const key of ["assets", "assetFamilies"] as const)
      if (
        new Set(manifest[key].map((asset) => asset.id)).size !==
        manifest[key].length
      )
        context.addIssue({
          code: "custom",
          path: [key],
          message: "데이터 자산 ID 중복",
        });
  });
export type GraphicDataAssets = z.infer<typeof graphicDataAssetsSchema>;

const settings = {
  output: renderInputSchema.shape.output,
  runtimeVersion: renderInputSchema.shape.runtimeVersion,
  timeMs: renderInputSchema.shape.timeMs,
};
const usageRequest = z.strictObject({
  schemaVersion: z.literal(1),
  publication: graphicPublicationSchema,
  usage: graphicUsageSchema,
  dataAssets: graphicDataAssetsSchema,
  ...settings,
});
export const graphicTrialSchema = z.strictObject({
  schemaVersion: z.literal(1),
  workspaceId: id,
  graphicId: id,
  revision,
  data: graphicUsageSchema.shape.data,
  formatting: z
    .array(z.strictObject({ nodeId: id, formatting: textFormattingSchema }))
    .max(MAX_SCENE_NODES)
    .refine(
      (rows) => new Set(rows.map((row) => row.nodeId)).size === rows.length,
      "시험 서식 대상 중복",
    ),
});
export type GraphicTrial = z.infer<typeof graphicTrialSchema>;
const trialRequest = z.strictObject({
  schemaVersion: z.literal(1),
  publication: graphicPublicationSchema,
  trial: graphicTrialSchema,
  dataAssets: graphicDataAssetsSchema,
  ...settings,
});

function withDataAssets(
  document: SceneDocument,
  values: RenderInput["data"]["values"],
  manifest: GraphicDataAssets,
) {
  // Only direct data dependencies enter the derived scene, never a fabricated definition revision.
  const take = <T extends { id: string; revision: number }>(
    base: T[],
    extra: T[],
    ref: { id: string; revision: number },
  ): T => {
    const existing = base.find((asset) => asset.id === ref.id);
    const incoming = extra.find((asset) => asset.id === ref.id);
    if (
      existing &&
      incoming &&
      canonicalJson(existing) !== canonicalJson(incoming)
    )
      throw new Error("asset_catalog_conflict");
    const selected = existing ?? incoming;
    if (!selected || selected.revision !== ref.revision)
      throw new Error("data_asset_missing_or_conflicting_revision");
    if (!existing) base.push(selected);
    return selected;
  };
  const use = (source: ImageSource) => {
    if (source.type === "asset")
      take(document.assets, manifest.assets, source.asset);
    else {
      const family = take(
        document.assetFamilies,
        manifest.assetFamilies,
        source.family,
      );
      for (const variant of family.variants)
        take(document.assets, manifest.assets, variant.asset);
    }
  };
  for (const value of Object.values(values))
    if (typeof value !== "string") use(value);
  return document;
}

function requireComplete(
  publication: GraphicPublication,
  data: RenderInput["data"],
) {
  for (const field of publication.definition.base.fields) {
    if (!field.required) continue;
    if (!Object.hasOwn(data.values, field.id))
      throw new Error(`field_required: ${field.id}`);
    const value = data.values[field.id];
    if (typeof value === "string" && !value.trim())
      throw new Error(`field_required: ${field.id}`);
  }
}

/** Resolves already-authorized manifests. Matching workspace IDs are NOT authorization. */
export function materializeGraphicUsage(value: unknown) {
  const request = usageRequest.parse(value);
  const { publication, usage } = validateGraphicUsage(
    request.publication,
    request.usage,
  );
  if (request.dataAssets.workspaceId !== usage.workspaceId)
    throw new Error("workspace_mismatch");
  requireComplete(publication, usage.data);
  const document = withDataAssets(
    resolveGraphicInstanceDocument(
      publication.definition,
      usage.instance,
      usage.data.values,
    ),
    usage.data.values,
    request.dataAssets,
  );
  const input = parseRenderInput({
    document,
    data: usage.data,
    output: request.output,
    runtimeVersion: request.runtimeVersion,
    timeMs: request.timeMs,
  });
  return {
    input,
    inputKey: inputKey(input),
    authoringKey: canonicalJson(request),
    provenance: {
      workspaceId: usage.workspaceId,
      cuesheetId: usage.cuesheetId,
      usageId: usage.id,
      usageRevision: usage.revision,
      definitionRef: { ...usage.instance.definitionRef },
      instanceId: usage.instance.id,
      instanceRevision: usage.instance.revision,
      dataRevision: usage.data.revision,
    },
  };
}

/** Trial formatting never enters the publication or the on-air usage descriptor. */
export function materializeGraphicTrial(value: unknown) {
  const request = trialRequest.parse(value);
  const { publication, trial } = request;
  if (
    trial.workspaceId !== publication.workspaceId ||
    trial.graphicId !== publication.definition.id
  )
    throw new Error("trial_target_mismatch");
  const usage = {
    schemaVersion: 1,
    workspaceId: trial.workspaceId,
    cuesheetId: "trial",
    id: "trial",
    revision: trial.revision,
    title: "시험 입력",
    parentId: null,
    instance: {
      id: "trial",
      revision: trial.revision,
      definitionRef: {
        id: publication.definition.id,
        revision: publication.definition.revision,
      },
      variantId: null,
      overrides: {},
    },
    data: trial.data,
  };
  const materialized = materializeGraphicUsage({
    schemaVersion: 1,
    publication,
    usage,
    dataAssets: request.dataAssets,
    output: request.output,
    runtimeVersion: request.runtimeVersion,
    timeMs: request.timeMs,
  });
  for (const row of trial.formatting) {
    const node = findElement(materialized.input.document.elements, row.nodeId);
    if (node?.type !== "text" || node.fieldId === null)
      throw new Error("trial_formatting_target_invalid");
    node.textFormatting = row.formatting;
  }
  const input = parseRenderInput(materialized.input);
  return { input, inputKey: inputKey(input), trialKey: canonicalJson(request) };
}
