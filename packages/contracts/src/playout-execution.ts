import { z } from "zod";
import {
  playoutLeaseSchema,
  playoutSessionIdentitySchema,
} from "./playout-control";
import { playoutOutputProfileSchema } from "./playout-output";
import { isNativeMotionPlayoutInput } from "./playout-render-input";
import { playoutOutputSnapshotSchema } from "./playout-session-state";
import { motionDuration } from "./static-motion";
import { id, revision } from "./values";
import { whiteboardOutputOperationSchema } from "./whiteboard";

const safeCounter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const playoutMotionSampleSchema = z.strictObject({
  blockId: id,
  step: id,
  timeMs: z.number().finite().nonnegative(),
  playing: z.boolean(),
});
export type PlayoutMotionSample = z.infer<typeof playoutMotionSampleSchema>;
/** A receipt must cover every active motion plane at its fixed execution step.
 * Time is measured by the renderer clock; wall clock/GU never advance a step. */
export function validatePlayoutMotionSamples(
  snapshot: import("./playout-session-state").PlayoutOutputSnapshot,
  value: unknown,
) {
  const samples = z
    .array(playoutMotionSampleSchema)
    .max(16)
    .parse(value ?? []);
  const layers = snapshot.layers.filter((layer) =>
    isNativeMotionPlayoutInput(layer.input),
  );
  if (
    samples.length !== layers.length ||
    new Set(samples.map((s) => s.blockId)).size !== samples.length
  )
    throw Error("playout_motion_receipt_mismatch");
  for (const sample of samples) {
    const input = layers.find(
      (layer) => layer.blockId === sample.blockId,
    )?.input;
    if (
      !input ||
      !isNativeMotionPlayoutInput(input) ||
      input.step !== sample.step
    )
      throw Error("playout_motion_receipt_mismatch");
    const duration = motionDuration(
      input.program.motion.steps.find((step) => step.id === input.step),
    );
    if (
      sample.timeMs > duration ||
      (sample.playing && sample.timeMs >= duration)
    )
      throw Error("playout_motion_receipt_mismatch");
  }
  return samples;
}
export const playoutStateHashSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const playoutExecutionCommandStatusSchema = z.enum([
  "accepted",
  "preparing",
  "applied",
  "failed",
  "unconfirmed",
]);
const positionAction = z.strictObject({
  kind: z.literal("position"),
  preparationId: id,
  digest: playoutStateHashSchema,
});
const outAction = z.strictObject({ kind: z.literal("out"), blockId: id });
const updateAction = z.strictObject({
  kind: z.literal("update"),
  applyHtmlStep: z.literal(true).optional(),
  preparationId: id,
  targetBlockId: id,
  digest: playoutStateHashSchema,
});
const nextAction = z.strictObject({
  kind: z.literal("next"),
  blockId: id,
  expectedStep: id,
  interruptPlaying: z.literal(true).optional(),
});
const takeAction = z.strictObject({
  kind: z.literal("take"),
  preparationId: id,
  targetBlockId: id.optional(),
  digest: playoutStateHashSchema,
  retireBlockIds: z.array(id).max(16).optional(),
  paintOrder: z.array(id).max(16).optional(),
});
export const playoutWarmActionSchema = z.discriminatedUnion("kind", [
  positionAction,
  takeAction,
  outAction,
  updateAction,
  nextAction,
]);
export type PlayoutWarmAction = z.infer<typeof playoutWarmActionSchema>;
export const playoutExecutionActionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("whiteboard"),
    change: whiteboardOutputOperationSchema,
  }),
  positionAction,
  takeAction,
  outAction,
  updateAction,
  z.strictObject({
    kind: z.literal("html-control"),
    blockId: id,
    executionId: id,
    operation: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("control"),
        controlId: id,
        choice: z.string().max(10000).optional(),
      }),
      z.strictObject({ kind: z.literal("step"), step: id }),
      z.strictObject({
        kind: z.literal("field"),
        fieldId: id,
        value: z.union([
          z.string().max(10000),
          z.number().finite(),
          z.boolean(),
        ]),
      }),
    ]),
  }),
  nextAction,
  z.strictObject({
    kind: z.literal("cut"),
    // A rehearsal reset advances its history boundary only after applied.
    resetRehearsal: z.literal(true).optional(),
  }),
]);
export const playoutExecuteSchema = z.strictObject({
  automationRunId: id.optional(),
  controllerId: id,
  epoch: safeCounter,
  expectedProgress: safeCounter,
  expectedObservedHash: playoutStateHashSchema,
  expectedProjectRevision: revision.min(1).optional(),
  expiresAtMs: safeCounter,
  supersedePending: z.literal(true).optional(),
  supersedeCommandId: id.optional(),
  command: playoutExecutionActionSchema,
});
export type PlayoutExecute = z.infer<typeof playoutExecuteSchema>;
export const createPlayoutSessionSchema = z.strictObject({
  automationRunId: id.optional(),
  expectedRevision: revision.min(1),
  profile: playoutOutputProfileSchema,
  kind: z.enum(["rehearsal", "live"]).optional(),
});
export const switchPlayoutModeSchema = z.strictObject({
  controllerId: id,
  epoch: safeCounter.min(1),
  expectedMode: z.enum(["rehearsal", "live"]),
  expectedProgress: safeCounter,
  expectedObservedHash: playoutStateHashSchema,
  kind: z.enum(["rehearsal", "live"]),
});
export const forceStopPlayoutSessionSchema = z.strictObject({
  controllerId: id,
  expectedEpoch: safeCounter,
});
export const playoutExecutionLeaseRequestSchema = z
  .strictObject({
    automationRunId: id.optional(),
    kind: z.enum([
      "join",
      "register",
      "claim",
      "request",
      "cancel-request",
      "renew",
      "release",
      "takeover",
      "transfer",
    ]),
    controllerId: id,
    expectedEpoch: safeCounter.optional(),
    targetControllerId: id.optional(),
  })
  .superRefine((value, context) => {
    if (
      !["join", "register"].includes(value.kind) &&
      value.expectedEpoch === undefined
    )
      context.addIssue({
        code: "custom",
        path: ["expectedEpoch"],
        message: "Current epoch is required.",
      });
    if (
      (value.kind === "transfer") !==
      (value.targetControllerId !== undefined)
    )
      context.addIssue({
        code: "custom",
        path: ["targetControllerId"],
        message: "Only transfer has a target.",
      });
  });
export type PlayoutExecutionLeaseRequest = z.infer<
  typeof playoutExecutionLeaseRequestSchema
>;
/** Renderer preparation diagnostic: a code plus bounded diagnostic text, never a raw exception. */
export const playoutCommandFailureDetailSchema = z.strictObject({
  code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  message: z.string().min(1).max(200).optional(),
});
export type PlayoutCommandFailureDetail = z.infer<
  typeof playoutCommandFailureDetailSchema
>;
export const playoutExecutionCommandSchema = z.strictObject({
  id,
  sequence: safeCounter.min(1),
  actorId: id,
  controllerId: id,
  epoch: safeCounter,
  // Server-derived after verifying the materialized change affects one HTML layer.
  controlScope: z.literal("html").optional(),
  authorityRevision: safeCounter,
  action: playoutExecutionActionSchema,
  status: playoutExecutionCommandStatusSchema,
  acceptedAtMs: safeCounter,
  expiresAtMs: safeCounter,
  snapshotHash: playoutStateHashSchema,
  snapshot: playoutOutputSnapshotSchema,
  rendererBootId: id.nullable(),
  rendererGeneration: safeCounter.nullable(),
  readyAtMs: safeCounter.nullable(),
  applyUntilMs: safeCounter.nullable(),
  // Server receipt of compositor activation; not final application or physical pixels.
  startedAtMs: safeCounter.nullable().optional(),
  appliedAtMs: safeCounter.nullable(),
  failedAtMs: safeCounter.nullable(),
  reason: z.string().max(160).nullable(),
  // Absent on commands stored before renderer diagnostics were recorded.
  detail: playoutCommandFailureDetailSchema.nullable().optional(),
});
export type PlayoutExecutionCommand = z.infer<
  typeof playoutExecutionCommandSchema
>;
export const playoutExecutionSessionSchema = z
  .strictObject({
    identity: playoutSessionIdentitySchema,
    revision: safeCounter.min(1),
    sequence: safeCounter,
    progress: safeCounter,
    // Missing on existing sessions means the first rehearsal (sequence 0).
    rehearsalStartSequence: safeCounter.optional(),
    lease: playoutLeaseSchema,
    // Immediate CUT can race a mode response while ownership stays continuous.
    previousModeEpoch: safeCounter.optional(),
    forcedStop: z.strictObject({ atMs: safeCounter, actorId: id }).optional(),
    controlRequests: z
      .array(
        z.strictObject({
          controllerId: id,
          actorId: id,
          requestedAtMs: safeCounter,
        }),
      )
      .max(100)
      .optional(),
    armedSequence: z.strictObject({
      id,
      revision: revision.min(1),
      projectRevision: revision.min(1),
    }),
    sharedCursor: z
      .strictObject({
        revision: safeCounter.min(1),
        sequenceId: id,
        projectRevision: revision.min(1),
        gu: z.number().int().min(0).max(100_000),
        epoch: safeCounter.min(1),
        updatedAtMs: safeCounter,
      })
      .nullable()
      .optional(),
    desired: z.strictObject({
      hash: playoutStateHashSchema,
      snapshot: playoutOutputSnapshotSchema,
    }),
    observed: z.strictObject({
      motion: z
        .array(playoutMotionSampleSchema.extend({ sampledAtMs: safeCounter }))
        .max(16)
        .optional(),
      hash: playoutStateHashSchema,
      snapshot: playoutOutputSnapshotSchema,
      sequence: safeCounter,
      bootId: id.nullable(),
      confirmedAtMs: safeCounter.nullable(),
    }),
    pendingCommandId: id.nullable(),
    reconciliationRequired: z.boolean(),
    renderer: z
      .strictObject({
        bootId: id,
        generation: safeCounter.min(1),
        lastSeenAtMs: safeCounter,
        restored: z.boolean(),
        nativeMotion: z.boolean().optional(),
        localPrepared: z.literal(true).optional(),
      })
      .nullable(),
    createdAtMs: safeCounter,
  })
  .superRefine((session, context) => {
    if (
      session.previousModeEpoch !== undefined &&
      session.previousModeEpoch >= session.lease.epoch
    )
      context.addIssue({
        code: "custom",
        path: ["previousModeEpoch"],
        message: "The preceding mode epoch must precede the current lease.",
      });
    if (
      session.rehearsalStartSequence !== undefined &&
      (session.identity.kind !== "rehearsal" ||
        session.rehearsalStartSequence > session.progress)
    )
      context.addIssue({
        code: "custom",
        path: ["rehearsalStartSequence"],
        message:
          "Rehearsal history must start at a confirmed rehearsal sequence.",
      });
    try {
      validatePlayoutMotionSamples(
        session.observed.snapshot,
        session.observed.motion?.map(({ blockId, step, timeMs, playing }) => ({
          blockId,
          step,
          timeMs,
          playing,
        })),
      );
    } catch {
      context.addIssue({
        code: "custom",
        path: ["observed", "motion"],
        message: "Confirmed motion positions differ from the observed output.",
      });
    }
    for (const key of ["desired", "observed"] as const) {
      const snapshot = session[key].snapshot;
      if (
        snapshot.workspaceId !== session.identity.workspaceId ||
        snapshot.projectId !== session.identity.projectId ||
        snapshot.profile !== session.identity.profile
      )
        context.addIssue({
          code: "custom",
          path: [key],
          message: "Output snapshot scope differs from its session.",
        });
    }
    if (
      session.progress !== session.observed.sequence ||
      session.progress > session.sequence
    )
      context.addIssue({
        code: "custom",
        path: ["progress"],
        message: "Confirmed progress is an applied command sequence.",
      });
  });
export type PlayoutExecutionSession = z.infer<
  typeof playoutExecutionSessionSchema
>;
export const armPlayoutSequenceSchema = z.strictObject({
  automationRunId: id.optional(),
  controllerId: id,
  epoch: safeCounter.min(1),
  expectedProgress: safeCounter,
  expectedRevision: revision.min(1),
  sequenceId: id,
});
export const sharePlayoutCursorSchema = z.strictObject({
  controllerId: id,
  epoch: safeCounter.min(1),
  expectedCursorRevision: safeCounter,
  expectedRevision: revision.min(1),
  sequenceId: id,
  gu: z.number().int().min(0).max(100_000),
});
export const playoutRendererCredentialSchema = z.strictObject({
  rendererToken: z.string().min(32).max(256),
  expiresAtMs: safeCounter,
  session: playoutExecutionSessionSchema,
});
export type PlayoutRendererCredential = z.infer<
  typeof playoutRendererCredentialSchema
>;
export const playoutRendererReportSchema = z.strictObject({
  bootId: id,
  generation: safeCounter.min(1),
  commandId: id,
  sequence: safeCounter.min(1),
  snapshotHash: playoutStateHashSchema,
});
export const playoutRendererRestoreSchema = z.strictObject({
  kind: z.literal("restore"),
  bootId: id,
  generation: safeCounter.min(1),
  sequence: safeCounter,
  snapshotHash: playoutStateHashSchema,
});
export const playoutRendererReadySchema = playoutRendererReportSchema.extend({
  renewLocalReservation: z.literal(true).optional(),
});
export const playoutRendererAppliedSchema = z.union([
  playoutRendererReportSchema.extend({
    kind: z.literal("command"),
    motion: z.array(playoutMotionSampleSchema).max(16).optional(),
  }),
  playoutRendererRestoreSchema.extend({
    motion: z.array(playoutMotionSampleSchema).max(16).optional(),
  }),
]);
export const playoutRendererFailedSchema = playoutRendererReportSchema.extend({
  reason: z.enum([
    "render_failed",
    "asset_failed",
    "commit_failed",
    "output_invalid",
    "expired",
  ]),
  detail: playoutCommandFailureDetailSchema.optional(),
});
/** Speculative only: never grants permission to display the prepared snapshot. */
export const playoutStageRequestSchema = z.strictObject({
  controllerId: id,
  epoch: safeCounter.min(1),
  selection: safeCounter.min(1),
  expectedProgress: safeCounter,
  expectedObservedHash: playoutStateHashSchema,
  preparationId: id,
  digest: playoutStateHashSchema,
  action: playoutWarmActionSchema.optional(),
});
export const playoutStageReadySchema = z.strictObject({
  bootId: id,
  generation: safeCounter,
  preparationId: id,
  digest: playoutStateHashSchema,
  snapshotHash: playoutStateHashSchema,
  action: playoutWarmActionSchema.optional(),
});
export const playoutApplyPermitSchema = z.strictObject({
  serverNowMs: safeCounter,
  validUntilMs: safeCounter,
});
export const playoutRendererStageSchema = z.strictObject({
  readyAtMs: safeCounter.nullable().optional(),
  preparationId: id,
  digest: playoutStateHashSchema,
  snapshotHash: playoutStateHashSchema,
  snapshot: playoutOutputSnapshotSchema,
  action: playoutWarmActionSchema.optional(),
});
export const playoutRendererSyncSchema = z.strictObject({
  serverNowMs: safeCounter.optional(),
  cursor: z.uuid().optional(),
  waitedMs: safeCounter.optional(),
  credentialExpiresAtMs: safeCounter.optional(),
  stage: playoutRendererStageSchema.nullable().optional(),
  session: playoutExecutionSessionSchema,
  directive: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("idle") }),
    z.strictObject({
      kind: z.literal("restore"),
      sequence: safeCounter,
      snapshotHash: playoutStateHashSchema,
      snapshot: playoutOutputSnapshotSchema,
    }),
    z.strictObject({
      kind: z.literal("command"),
      command: playoutExecutionCommandSchema,
      permit: playoutApplyPermitSchema.optional(),
    }),
  ]),
});
export type PlayoutRendererSync = z.infer<typeof playoutRendererSyncSchema>;
