import { z } from "zod";
import { graphicPublicationSchema, graphicUsageSchema } from "./authoring";
import { materializeGraphicUsage } from "./authoring-render";
import { MotionPlayback } from "./motion-playback";
import { MAX_SCENE_NODES, renderInputSchema, walkElements } from "./scene";
import { staticGraphicMotionSchema } from "./static-editor";
import { canonicalJson, graphicReferenceSchema, id, revision } from "./values";

/** Executable motion is separate from the editor document and any local clock. */
export const nativeMotionProgramSchema = z
  .strictObject({
    version: z.literal(1),
    elements: z
      .array(z.strictObject({ id, hidden: z.boolean() }))
      .max(MAX_SCENE_NODES),
    motion: staticGraphicMotionSchema.refine(
      (motion) => motion.steps.length > 0,
      "네이티브 모션에는 실행할 단계가 필요합니다.",
    ),
  })
  .superRefine((program, context) => {
    try {
      new MotionPlayback("validate-native-motion", program);
    } catch (error) {
      context.addIssue({
        code: "custom",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
export type NativeMotionProgram = z.infer<typeof nativeMotionProgramSchema>;

/** A tagged preparation input, deliberately not yet an accepted session input.
 * Older/static-only consumers must reject it instead of outputting a still. */
export const nativeMotionRenderInputSchema = z
  .strictObject({
    kind: z.literal("native-motion"),
    version: z.literal(1),
    workspaceId: id,
    publication: graphicReferenceSchema,
    usage: z.strictObject({
      cuesheetId: id,
      id,
      revision,
      instance: graphicReferenceSchema,
    }),
    input: renderInputSchema,
    program: nativeMotionProgramSchema,
    startStepId: id,
  })
  .superRefine((value, context) => {
    const leaves = new Set(
      [...walkElements(value.input.document.elements)]
        .filter(({ node }) => node.type !== "group")
        .map(({ node }) => node.id),
    );
    if (
      leaves.size !== value.program.elements.length ||
      value.program.elements.some((node) => !leaves.has(node.id))
    )
      context.addIssue({
        code: "custom",
        path: ["program", "elements"],
        message: "모션 대상과 고정 입력의 요소가 다릅니다.",
      });
    if (!value.program.motion.steps.some((s) => s.id === value.startStepId))
      context.addIssue({
        code: "custom",
        path: ["startStepId"],
        message: "고정 모션 게시본에 시작 단계가 없습니다.",
      });
  });
export type NativeMotionRenderInput = z.infer<
  typeof nativeMotionRenderInputSchema
>;
export const nativeMotionInputKey = (value: unknown) =>
  canonicalJson(nativeMotionRenderInputSchema.parse(value));

/** Exact authorized publication + per-use text/photos/corrections. Does not
 * publish a draft, authorize assets, or enable motion session commands. */
export function materializeNativeMotionUsage(
  value: unknown,
  startStepId?: string,
) {
  const materialized = materializeGraphicUsage(value);
  const { publication, usage } = z
    .object({
      publication: graphicPublicationSchema,
      usage: graphicUsageSchema,
    })
    .parse(value);
  const source = publication.definition.editorSource?.document;
  if (!source?.motion?.steps.length)
    throw Error("native_motion_publication_required");
  const program = nativeMotionProgramSchema.parse({
    version: 1,
    elements: source.elements.map(({ id, hidden }) => ({ id, hidden })),
    motion: source.motion,
  });
  const input = nativeMotionRenderInputSchema.parse({
    kind: "native-motion",
    version: 1,
    workspaceId: publication.workspaceId,
    publication: {
      id: publication.definition.id,
      revision: publication.definition.revision,
    },
    usage: {
      cuesheetId: materialized.provenance.cuesheetId,
      id: materialized.provenance.usageId,
      revision: materialized.provenance.usageRevision,
      instance: {
        id: materialized.provenance.instanceId,
        revision: materialized.provenance.instanceRevision,
      },
    },
    input: materialized.input,
    program,
    startStepId: startStepId ?? usage.motionStep ?? program.motion.steps[0]?.id,
  });
  return { ...materialized, input, inputKey: nativeMotionInputKey(input) };
}
