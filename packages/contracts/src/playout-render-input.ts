import { z } from "zod";
import { isCuesheetHtml } from "./authoring";
import { htmlDocumentSchema } from "./catalog-resources";
import { htmlRequiredImages } from "./html-assets";
import {
  type HtmlGraphicPublication,
  htmlValueSchema,
  resolveHtmlCuesheetDocument,
  resolveHtmlCuesheetUsage,
} from "./html-cuesheet";
import {
  materializeNativeMotionUsage,
  nativeMotionRenderInputSchema,
} from "./native-motion";
import type { PlayoutBlock } from "./playout";
import { inputKey, RUNTIME_VERSION, renderInputSchema } from "./scene";
import { canonicalJson, graphicReferenceSchema, id } from "./values";

export const HTML_OUTPUT_RUNTIME_VERSION = 1;
export const htmlPlayoutInputSchema = z.strictObject({
  kind: z.literal("html"),
  runtimeVersion: z.literal(HTML_OUTPUT_RUNTIME_VERSION),
  ref: graphicReferenceSchema,
  document: htmlDocumentSchema,
  data: z.record(id, htmlValueSchema),
  step: id,
  output: renderInputSchema.shape.output,
});
export type HtmlPlayoutInput = z.infer<typeof htmlPlayoutInputSchema>;
/** Fixed session material, separate from the private preview clock. The step is
 * execution state; the block's motionStep remains its editorial starting value. */
export const nativeMotionPlayoutInputSchema = renderInputSchema
  .safeExtend({
    kind: z.literal("native-motion"),
    version: z.literal(1),
    runtimeVersion: z.literal(RUNTIME_VERSION),
    timeMs: z.literal(0),
    workspaceId: id,
    publication: nativeMotionRenderInputSchema.shape.publication,
    usage: nativeMotionRenderInputSchema.shape.usage,
    program: nativeMotionRenderInputSchema.shape.program,
    step: id,
  })
  .superRefine((input, context) => {
    const result = nativeMotionRenderInputSchema.safeParse(
      nativeMotionPreparationInput(input),
    );
    if (!result.success)
      for (const issue of result.error.issues)
        context.addIssue({ code: "custom", message: issue.message });
  });
export type NativeMotionPlayoutInput = z.infer<
  typeof nativeMotionPlayoutInputSchema
>;

/** Explicit conversion for the motion runtime; never pass tagged session
 * material to a static renderer and silently discard its program. */
export function nativeMotionPreparationInput(input: NativeMotionPlayoutInput) {
  const {
    kind,
    version,
    workspaceId,
    publication,
    usage,
    program,
    step,
    ...scene
  } = input;
  return {
    kind,
    version,
    workspaceId,
    publication,
    usage,
    program,
    startStepId: step,
    input: scene,
  };
}

export const playoutRenderInputSchema = z.union([
  renderInputSchema,
  htmlPlayoutInputSchema,
  nativeMotionPlayoutInputSchema,
]);
export type PlayoutRenderInput = z.infer<typeof playoutRenderInputSchema>;
export function isHtmlPlayoutInput(
  input: PlayoutRenderInput,
): input is HtmlPlayoutInput {
  return "kind" in input && input.kind === "html";
}
export function playoutRenderInputKey(input: PlayoutRenderInput) {
  return isHtmlPlayoutInput(input) || isNativeMotionPlayoutInput(input)
    ? canonicalJson(input)
    : inputKey(input);
}
export function isNativeMotionPlayoutInput(
  input: PlayoutRenderInput,
): input is NativeMotionPlayoutInput {
  return "kind" in input && input.kind === "native-motion";
}

export function materializeNativeMotionPlayoutInput(value: unknown) {
  const { input } = materializeNativeMotionUsage(value);
  return nativeMotionPlayoutInputSchema.parse({
    ...input.input,
    kind: input.kind,
    version: input.version,
    workspaceId: input.workspaceId,
    publication: input.publication,
    usage: input.usage,
    program: input.program,
    step: input.startStepId,
  });
}
export function playoutExecutionInstanceId(block: Pick<PlayoutBlock, "usage">) {
  return isCuesheetHtml(block.usage) ? block.usage.id : block.usage.instance.id;
}

/** The authorized preparation service provides the exact immutable publication. */
export function materializeHtmlPlayoutInput(
  publication: HtmlGraphicPublication,
  block: PlayoutBlock,
  output: HtmlPlayoutInput["output"],
): HtmlPlayoutInput {
  if (!isCuesheetHtml(block.usage)) throw new Error("html_usage_required");
  const resolved = resolveHtmlCuesheetUsage(publication, block.usage);
  return htmlPlayoutInputSchema.parse({
    kind: "html",
    runtimeVersion: HTML_OUTPUT_RUNTIME_VERSION,
    ref: block.usage.ref,
    document: resolved.document,
    data: resolved.values,
    step: resolved.step,
    output,
  });
}

/** NEXT changes execution step, never the editorial/project starting step. */
export function validatePlayoutRenderLayer(
  block: Pick<PlayoutBlock, "usage" | "steps" | "transitions">,
  input: PlayoutRenderInput,
  initial = false,
): void {
  for (const side of ["in", "out"] as const)
    if (
      block.transitions?.[side].kind === "builtin" &&
      (!isHtmlPlayoutInput(input) || !input.document.playoutMotion?.[side])
    )
      throw new Error("html_builtin_transition_unsupported");
  if (isCuesheetHtml(block.usage)) {
    if (!isHtmlPlayoutInput(input)) throw new Error("html_input_required");
    const usage = block.usage;
    if (
      canonicalJson(usage.ref) !== canonicalJson(input.ref) ||
      !input.document.steps.some((step) => step.id === input.step) ||
      (initial && usage.htmlStep !== input.step) ||
      canonicalJson(block.steps) !==
        canonicalJson(
          input.document.steps.map((step) => ({
            id: step.id,
            label: step.label || step.id,
          })),
        )
    )
      throw new Error("html_output_identity");
    // Only executable values enter the input. This validates defaults, IDs and
    // types using the same pinned document resolver as editorial/project input.
    const resolved = resolveHtmlCuesheetDocument(input.document, usage);
    if (canonicalJson(resolved.values) !== canonicalJson(input.data))
      throw new Error("html_output_values");
  } else if (isNativeMotionPlayoutInput(input)) {
    const usage = block.usage;
    if (
      input.workspaceId !== usage.workspaceId ||
      canonicalJson(input.publication) !==
        canonicalJson(usage.instance.definitionRef) ||
      canonicalJson(input.usage) !==
        canonicalJson({
          cuesheetId: usage.cuesheetId,
          id: usage.id,
          revision: usage.revision,
          instance: {
            id: usage.instance.id,
            revision: usage.instance.revision,
          },
        }) ||
      canonicalJson(input.data) !== canonicalJson(usage.data) ||
      block.steps.length ||
      (initial &&
        input.step !== (usage.motionStep ?? input.program.motion.steps[0]?.id))
    )
      throw new Error("native_motion_output_identity");
  } else if (
    isHtmlPlayoutInput(input) ||
    input.runtimeVersion !== RUNTIME_VERSION ||
    block.steps.length ||
    canonicalJson(input.data) !== canonicalJson(block.usage.data)
  )
    throw new Error("native_output_values");
}

/** Exact retained catalogs, shared by candidate and recovery manifest validation. */
export function playoutInputAssetDescriptors(
  input: PlayoutRenderInput,
  kind: "font" | "image",
) {
  if (isHtmlPlayoutInput(input))
    return kind === "font"
      ? (input.document.fonts ?? []).map((binding) => binding.font)
      : htmlRequiredImages(input.document, input.data).map(
          (image) => image.asset,
        );
  return kind === "font" ? input.document.fonts : input.document.assets;
}

export function htmlAssetsMatchManifest(
  input: PlayoutRenderInput,
  assets: readonly {
    kind: string;
    id: string;
    revision: number;
    sha256: string;
    byteLength: number;
  }[],
) {
  return (
    !isHtmlPlayoutInput(input) ||
    [
      ...(input.document.fonts ?? []).map((binding) => ({
        ...binding,
        kind: "font",
        descriptor: binding.font,
      })),
      ...htmlRequiredImages(input.document, input.data).map((image) => ({
        ...image,
        kind: "image",
        descriptor: image.asset,
      })),
    ].every((binding) =>
      assets.some(
        (asset) =>
          asset.kind === binding.kind &&
          asset.id === binding.descriptor.id &&
          asset.revision === binding.descriptor.revision &&
          asset.sha256 === binding.sha256 &&
          asset.byteLength === binding.byteLength,
      ),
    )
  );
}
