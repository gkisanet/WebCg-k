import { z } from "zod";
import type { PlayoutProject } from "./playout";
import { playoutSessionIdentitySchema } from "./playout-control";
import {
  type PlayoutExecutionCommand,
  type PlayoutExecutionSession,
  playoutExecutionCommandSchema,
  playoutMotionSampleSchema,
  playoutStateHashSchema,
  validatePlayoutMotionSamples,
} from "./playout-execution";
import {
  PLAYOUT_OBSERVATION_TTL_MS,
  playoutObservationConfirmation,
  playoutObservationConfirmationSchema,
} from "./playout-observation";
import { playoutOutputSnapshotSchema } from "./playout-session-state";
import { id, revision } from "./values";

const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const outlet = z.enum(["1TV", "2TV"]);

/** Metadata for choosing a watch target. No rendering input, lease or credentials. */
export const playoutMonitorSummarySchema = z
  .strictObject({
    identity: playoutSessionIdentitySchema,
    sessionRevision: revision.min(1),
    project: z.strictObject({
      id,
      title: z.string().min(1).max(160),
      outlet,
      programId: id.nullable(),
      airDate: z.string().nullable(),
      sourceCuesheetId: id,
    }),
    progress: counter,
    issuedSequence: counter,
    confirmation: playoutObservationConfirmationSchema,
    observed: z.strictObject({
      hash: playoutStateHashSchema,
      sequence: counter,
      bootId: id.nullable(),
      layerCount: counter.max(16),
    }),
    pending: z
      .strictObject({
        id,
        sequence: counter.min(1),
        status: playoutExecutionCommandSchema.shape.status,
        kind: z.enum(["take", "next", "out", "cut", "update", "position"]),
        acceptedAtMs: counter,
        startedAtMs: counter.nullable().optional(),
      })
      .nullable(),
  })
  .superRefine((summary, context) => {
    if (
      summary.project.id !== summary.identity.projectId ||
      summary.progress !== summary.observed.sequence ||
      summary.progress > summary.issuedSequence ||
      (summary.pending && summary.pending.sequence !== summary.issuedSequence)
    )
      context.addIssue({
        code: "custom",
        message: "감시 프로젝트와 확인된 진행 위치를 대조하세요.",
      });
    const { state, reason, lastConfirmedAtMs } = summary.confirmation;
    if (
      (state === "confirmed" &&
        (reason !== null ||
          lastConfirmedAtMs === null ||
          summary.observed.bootId === null)) ||
      (state !== "confirmed" && reason === null)
    )
      context.addIssue({
        code: "custom",
        path: ["confirmation"],
        message: "감시 확인 상태와 근거가 다릅니다.",
      });
  });
export type PlayoutMonitorSummary = z.infer<typeof playoutMonitorSummarySchema>;

function checkFreshness(
  summary: PlayoutMonitorSummary,
  now: number,
  context: z.RefinementCtx,
) {
  const confirmedAt = summary.confirmation.lastConfirmedAtMs;
  if (
    summary.confirmation.state === "confirmed" &&
    (confirmedAt === null ||
      confirmedAt > now ||
      now - confirmedAt > PLAYOUT_OBSERVATION_TTL_MS)
  )
    context.addIssue({
      code: "custom",
      message: "응답 시각에 현재 출력을 확인할 수 없습니다.",
    });
}

export const playoutMonitorPageSchema = z
  .strictObject({
    workspaceId: id,
    outlet,
    serverNowMs: counter,
    items: z.array(playoutMonitorSummarySchema).max(25),
    nextCursor: id.nullable(),
  })
  .superRefine((page, context) => {
    const sessions = new Set<string>();
    for (const summary of page.items) {
      if (
        summary.identity.workspaceId !== page.workspaceId ||
        summary.project.outlet !== page.outlet ||
        sessions.has(summary.identity.sessionId)
      )
        context.addIssue({
          code: "custom",
          path: ["items"],
          message: "감시 대상의 공간·매체·세션을 확인하세요.",
        });
      sessions.add(summary.identity.sessionId);
      checkFreshness(summary, page.serverNowMs, context);
    }
    if (
      page.nextCursor !== null &&
      (page.items.length !== 25 ||
        page.nextCursor !== page.items.at(-1)?.identity.sessionId)
    )
      context.addIssue({
        code: "custom",
        path: ["nextCursor"],
        message: "감시 목록의 다음 조회 위치가 다릅니다.",
      });
  });
export type PlayoutMonitorPage = z.infer<typeof playoutMonitorPageSchema>;

/** Frozen observed pixels' inputs, for an authorized private reconstruction only.
 * Hash validation and asset manifest bytes are checked by trusted consumers.
 * This response is neither a command nor a program-composition acknowledgement. */
export const playoutMonitorDetailSchema = z
  .strictObject({
    workspaceId: id,
    serverNowMs: counter,
    observation: playoutMonitorSummarySchema,
    snapshot: playoutOutputSnapshotSchema,
    motion: z.array(playoutMotionSampleSchema).max(16).optional(),
  })
  .superRefine((detail, context) => {
    const { identity, observed } = detail.observation;
    if (
      identity.workspaceId !== detail.workspaceId ||
      detail.snapshot.workspaceId !== detail.workspaceId ||
      detail.snapshot.projectId !== identity.projectId ||
      detail.snapshot.profile !== identity.profile ||
      detail.snapshot.layers.length !== observed.layerCount
    )
      context.addIssue({
        code: "custom",
        path: ["snapshot"],
        message: "감시 입력은 선택한 세션의 고정 관측 상태여야 합니다.",
      });
    checkFreshness(detail.observation, detail.serverNowMs, context);
    try {
      validatePlayoutMotionSamples(detail.snapshot, detail.motion);
    } catch {
      context.addIssue({
        code: "custom",
        path: ["motion"],
        message: "관측 모션 재생 위치가 고정 입력과 다릅니다.",
      });
    }
  });
export type PlayoutMonitorDetail = z.infer<typeof playoutMonitorDetailSchema>;

/** The caller parses full project/session/command schemas, then validates stored
 * hashes, physical DB scope and renderer authority before sampling server time.
 * Latest project metadata labels a target; it never replaces frozen output. */
export function buildPlayoutMonitorSummary({
  project,
  session,
  pendingCommand,
  serverNowMs,
  rendererAuthorized,
}: {
  project: PlayoutProject;
  session: PlayoutExecutionSession;
  pendingCommand: PlayoutExecutionCommand | null;
  serverNowMs: number;
  rendererAuthorized: boolean;
}): PlayoutMonitorSummary {
  if (
    project.workspaceId !== session.identity.workspaceId ||
    project.id !== session.identity.projectId
  )
    throw new Error("playout_monitor_identity_mismatch");
  if (
    session.pendingCommandId !== (pendingCommand?.id ?? null) ||
    (pendingCommand &&
      (pendingCommand.sequence !== session.sequence ||
        pendingCommand.snapshot.workspaceId !== session.identity.workspaceId ||
        pendingCommand.snapshot.projectId !== session.identity.projectId ||
        pendingCommand.snapshot.profile !== session.identity.profile))
  )
    throw new Error("playout_monitor_pending_mismatch");
  return playoutMonitorSummarySchema.parse({
    identity: session.identity,
    sessionRevision: session.revision,
    project: {
      id: project.id,
      title: project.title,
      outlet: project.outlet,
      programId: project.programId,
      airDate: project.airDate,
      sourceCuesheetId: project.source.cuesheetId,
    },
    progress: session.progress,
    issuedSequence: session.sequence,
    confirmation: playoutObservationConfirmation(
      session,
      serverNowMs,
      rendererAuthorized,
    ),
    observed: {
      hash: session.observed.hash,
      sequence: session.observed.sequence,
      bootId: session.observed.bootId,
      layerCount: session.observed.snapshot.layers.length,
    },
    pending: pendingCommand
      ? {
          id: pendingCommand.id,
          sequence: pendingCommand.sequence,
          status: pendingCommand.status,
          kind: pendingCommand.action.kind,
          acceptedAtMs: pendingCommand.acceptedAtMs,
          ...(pendingCommand.startedAtMs != null
            ? { startedAtMs: pendingCommand.startedAtMs }
            : {}),
        }
      : null,
  });
}
