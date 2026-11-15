import { z } from "zod";
import {
  playoutOutputAssetSchema,
  playoutOutputBlockSchema,
  playoutOutputProfileSchema,
  playoutOutputSettings,
} from "./playout-output";
import {
  HTML_OUTPUT_RUNTIME_VERSION,
  htmlAssetsMatchManifest,
  isHtmlPlayoutInput,
  playoutInputAssetDescriptors,
  playoutRenderInputSchema,
  validatePlayoutRenderLayer,
} from "./playout-render-input";
import { RUNTIME_VERSION } from "./scene";
import { canonicalJson, graphicReferenceSchema, id, revision } from "./values";

export const outputSyncDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const outputSyncGrantRequestSchema = z.strictObject({
  expectedBindingRevision: revision.min(1),
});
export const outputSyncScopeSchema = z.strictObject({
  workspaceId: id,
  clientId: id,
  bindingRevision: revision.min(1),
  projectId: id,
  sessionId: id,
  profile: playoutOutputProfileSchema,
});
export const outputSyncGrantSchema = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  expiresAtMs: revision.min(1),
  scope: outputSyncScopeSchema,
});
export const outputSyncManifestQuerySchema = z.strictObject({
  bundleId: outputSyncDigestSchema.optional(),
  expectedProjectRevision: z.coerce.number().int().positive().safe().optional(),
});
export const outputSyncAssetQuerySchema = z.strictObject({
  bundleId: outputSyncDigestSchema,
});
export const outputSyncEventsQuerySchema = z.strictObject({
  after: z.string().uuid().optional(),
  waitMs: z.coerce.number().int().min(0).max(25_000).default(25_000),
});
export const outputSyncEventsSchema = z.strictObject({
  cursor: z.string().uuid(),
  changed: z.boolean(),
  scope: outputSyncScopeSchema,
});
export const outputSyncManifestSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    bundleId: outputSyncDigestSchema,
    scope: outputSyncScopeSchema,
    project: graphicReferenceSchema,
    runtimeVersion: z.literal(RUNTIME_VERSION),
    htmlRuntimeVersion: z.literal(HTML_OUTPUT_RUNTIME_VERSION),
    // Metadata capture does not prove runtime dependency closure or readiness.
    dependencyStatus: z.enum(["managed-assets", "runtime-check-required"]),
    sequences: z
      .array(
        z.strictObject({
          id,
          revision: revision.min(1),
          layers: z
            .array(
              z.strictObject({
                block: playoutOutputBlockSchema,
                input: playoutRenderInputSchema,
              }),
            )
            .max(500),
        }),
      )
      .min(1)
      .max(16),
    assets: z.array(playoutOutputAssetSchema).max(4096),
  })
  .superRefine((manifest, ctx) => {
    const fail = () =>
      ctx.addIssue({
        code: "custom",
        message: "동기화 자료의 범위·입력·자산이 일치하지 않습니다.",
      });
    if (manifest.project.id !== manifest.scope.projectId) fail();
    const sequences = new Set<string>(),
      blocks = new Set<string>();
    const expected = new Map<string, unknown>();
    let html = false;
    for (const sequence of manifest.sequences) {
      if (sequences.has(sequence.id)) fail();
      sequences.add(sequence.id);
      const parents = new Set(sequence.layers.map(({ block }) => block.id));
      for (const layer of sequence.layers) {
        if (
          blocks.has(layer.block.id) ||
          layer.block.usage.workspaceId !== manifest.scope.workspaceId ||
          layer.block.usage.id !== layer.block.id ||
          layer.block.usage.parentId !== layer.block.parentBlockId ||
          (layer.block.parentBlockId !== null &&
            !parents.has(layer.block.parentBlockId))
        )
          fail();
        blocks.add(layer.block.id);
        if (
          canonicalJson(layer.input.output) !==
          canonicalJson(playoutOutputSettings(manifest.scope.profile))
        )
          fail();
        try {
          validatePlayoutRenderLayer(layer.block, layer.input, true);
        } catch {
          fail();
        }
        html ||= isHtmlPlayoutInput(layer.input);
        for (const kind of ["image", "font"] as const)
          for (const descriptor of playoutInputAssetDescriptors(
            layer.input,
            kind,
          )) {
            const key = canonicalJson([descriptor.id, descriptor.revision]);
            const value = { kind, descriptor };
            if (
              expected.has(key) &&
              canonicalJson(expected.get(key)) !== canonicalJson(value)
            )
              fail();
            expected.set(key, value);
          }
        if (!htmlAssetsMatchManifest(layer.input, manifest.assets)) fail();
      }
    }
    if (
      blocks.size > 500 ||
      manifest.dependencyStatus !==
        (html ? "runtime-check-required" : "managed-assets")
    )
      fail();
    const actual = new Set<string>();
    for (const asset of manifest.assets) {
      const key = canonicalJson([asset.id, asset.revision]);
      if (
        actual.has(key) ||
        asset.id !== asset.descriptor.id ||
        asset.revision !== asset.descriptor.revision ||
        canonicalJson(expected.get(key)) !==
          canonicalJson({ kind: asset.kind, descriptor: asset.descriptor })
      )
        fail();
      actual.add(key);
    }
    if (expected.size !== actual.size) fail();
  });

export type OutputSyncScope = z.infer<typeof outputSyncScopeSchema>;
export type OutputSyncManifest = z.infer<typeof outputSyncManifestSchema>;
export function outputSyncManifestPayload(
  manifest: OutputSyncManifest,
): string {
  const { bundleId: _, ...payload } = manifest;
  return canonicalJson(payload);
}
