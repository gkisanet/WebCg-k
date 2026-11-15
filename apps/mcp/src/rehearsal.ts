import {
  armPlayoutSequenceSchema,
  automationPlayoutActionSchema,
  automationPlayoutOperationSchema,
  automationRunSchema,
  createPlayoutSessionSchema,
  parsePlayoutOutputPreparation,
  playoutExecuteSchema,
  playoutExecutionCommandSchema,
  playoutExecutionHistoryPageSchema,
  playoutExecutionLeaseRequestSchema,
  playoutExecutionSessionSchema,
  preparePlayoutOutputSchema,
  storedPlayoutProjectSchema,
} from "@webcg/contracts";
import { z } from "zod";
import type { WebCgApi } from "./api-client";
import { resourceId } from "./config";
import { McpFailure } from "./errors";

const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const key = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const target = { workspaceId: resourceId, runId: resourceId };
export const rehearsalContextInput = z.strictObject({
  ...target,
  after: z.string().max(180).optional(),
});
export const rehearsalOpenInput = z.strictObject({
  ...target,
  operationKey: key,
  request: createPlayoutSessionSchema.extend({
    kind: z.literal("rehearsal").optional(),
  }),
});
const sessionTarget = { ...target, sessionId: resourceId };
export const rehearsalLeaseInput = z.strictObject({
  ...sessionTarget,
  operationKey: key,
  request: playoutExecutionLeaseRequestSchema,
});
export const rehearsalArmInput = z.strictObject({
  ...sessionTarget,
  operationKey: key,
  request: armPlayoutSequenceSchema,
});
export const rehearsalPrepareInput = z.strictObject({
  ...sessionTarget,
  operationKey: key,
  request: preparePlayoutOutputSchema,
});
export const rehearsalExecuteInput = z.strictObject({
  ...sessionTarget,
  operationKey: key,
  request: playoutExecuteSchema,
});
export const rehearsalResultInput = z.strictObject({
  ...target,
  action: automationPlayoutActionSchema,
  operationKey: key,
});
export const rehearsalHistoryInput = z.strictObject({
  ...sessionTarget,
  limit: counter.min(1).max(25).default(10),
  beforeSequence: counter.min(1).optional(),
  throughSequence: counter.optional(),
});
type Target = z.infer<typeof rehearsalContextInput>;
async function runTarget(
  api: WebCgApi,
  input: Target,
  signal: AbortSignal,
  allowInactive = false,
) {
  const run = automationRunSchema.parse(
    await api.get(
      input.workspaceId,
      ["automation", "runs", input.runId],
      {},
      signal,
    ),
  );
  if (run.id !== input.runId || run.workspaceId !== input.workspaceId)
    throw new McpFailure("invalid_response");
  if (
    run.status !== "prepared" &&
    !(allowInactive && ["superseded", "withdrawn"].includes(run.status))
  )
    throw new McpFailure("automation_not_prepared");
  api.assertRehearsalProject(input.workspaceId, run.projectId);
  return run;
}
function session(
  value: unknown,
  workspaceId: string,
  projectId: string,
  sessionId?: string,
) {
  const s = playoutExecutionSessionSchema.parse(value);
  if (
    s.identity.workspaceId !== workspaceId ||
    s.identity.projectId !== projectId ||
    s.identity.kind !== "rehearsal" ||
    (sessionId !== undefined && s.identity.sessionId !== sessionId)
  )
    throw new McpFailure("invalid_response");
  return s;
}
function sessionSummary(s: z.infer<typeof playoutExecutionSessionSchema>) {
  return {
    identity: s.identity,
    revision: s.revision,
    sequence: s.sequence,
    progress: s.progress,
    lease: s.lease,
    armedSequence: s.armedSequence,
    observedHash: s.observed.hash,
    desiredHash: s.desired.hash,
    confirmedAtMs: s.observed.confirmedAtMs,
    pendingCommandId: s.pendingCommandId,
    reconciliationRequired: s.reconciliationRequired,
    renderer: s.renderer,
  };
}
function commandSummary(value: unknown) {
  const c = playoutExecutionCommandSchema.parse(value);
  return {
    id: c.id,
    sequence: c.sequence,
    actorId: c.actorId,
    controllerId: c.controllerId,
    epoch: c.epoch,
    action: c.action,
    status: c.status,
    acceptedAtMs: c.acceptedAtMs,
    expiresAtMs: c.expiresAtMs,
    appliedAtMs: c.appliedAtMs,
    reason: c.reason,
    snapshotHash: c.snapshotHash,
  };
}
function preparationSummary(
  value: unknown,
  workspaceId: string,
  projectId: string,
) {
  const p = parsePlayoutOutputPreparation(value);
  if (
    p.candidate.workspaceId !== workspaceId ||
    p.candidate.project.id !== projectId
  )
    throw new McpFailure("invalid_response");
  return {
    id: p.id,
    digest: p.digest,
    createdAt: p.createdAt,
    candidate: {
      project: p.candidate.project,
      profile: p.candidate.profile,
      sequence: p.candidate.sequence,
      targetBlockId: p.candidate.targetBlockId,
      positionGu: p.candidate.positionGu,
    },
  };
}
export async function rehearsalContext(
  api: WebCgApi,
  input: Target,
  signal: AbortSignal,
) {
  const run = await runTarget(api, input, signal, true);
  const projectResult = z
    .object({
      project: storedPlayoutProjectSchema,
      conversionRequired: z.boolean(),
    })
    .parse(
      await api.get(
        input.workspaceId,
        ["playout-projects", run.projectId],
        {},
        signal,
      ),
    );
  const p = projectResult.project;
  if (
    p.workspaceId !== input.workspaceId ||
    p.id !== run.projectId ||
    p.source.cuesheetId !== run.cuesheetId ||
    projectResult.conversionRequired
  )
    throw new McpFailure("invalid_response");
  const states = z
    .object({
      sessions: z.array(playoutExecutionSessionSchema).max(2),
      serverNowMs: counter,
    })
    .parse(
      await api.get(
        input.workspaceId,
        ["playout-projects", run.projectId, "sessions"],
        {},
        signal,
      ),
    );
  if (
    states.sessions.some(
      (s) =>
        s.identity.workspaceId !== input.workspaceId ||
        s.identity.projectId !== p.id,
    ) ||
    new Set(states.sessions.map((s) => s.identity.kind)).size !==
      states.sessions.length
  )
    throw new McpFailure("invalid_response");
  const operations = z
    .object({
      items: z.array(automationPlayoutOperationSchema).max(20),
      nextCursor: z.string().nullable(),
    })
    .parse(
      await api.get(
        input.workspaceId,
        ["automation", "runs", run.id, "rehearsal-operations"],
        { after: input.after, limit: 20 },
        signal,
      ),
    );
  if (operations.items.some((o) => o.runId !== run.id || o.projectId !== p.id))
    throw new McpFailure("invalid_response");
  return {
    runId: run.id,
    project: p,
    serverNowMs: states.serverNowMs,
    sessions: states.sessions
      .filter((s) => s.identity.kind === "rehearsal")
      .map((s) => sessionSummary(session(s, input.workspaceId, p.id))),
    operations,
  };
}
export async function rehearsalHistory(
  api: WebCgApi,
  input: z.infer<typeof rehearsalHistoryInput>,
  signal: AbortSignal,
) {
  const run = await runTarget(api, input, signal, true);
  const history = playoutExecutionHistoryPageSchema.parse(
    await api.get(
      input.workspaceId,
      [
        "playout-projects",
        run.projectId,
        "sessions",
        input.sessionId,
        "commands",
      ],
      {
        limit: input.limit,
        beforeSequence: input.beforeSequence,
        throughSequence: input.throughSequence,
      },
      signal,
    ),
  );
  if (
    history.identity.workspaceId !== input.workspaceId ||
    history.identity.projectId !== run.projectId ||
    history.identity.sessionId !== input.sessionId ||
    history.identity.kind !== "rehearsal"
  )
    throw new McpFailure("invalid_response");
  return { ...history, commands: history.commands.map(commandSummary) };
}
export async function rehearsalResult(
  api: WebCgApi,
  input: z.infer<typeof rehearsalResultInput>,
  signal: AbortSignal,
) {
  const run = await runTarget(api, input, signal, true);
  const result = z
    .discriminatedUnion("status", [
      z.object({ status: z.literal("unknown") }),
      z.object({
        status: z.literal("committed"),
        operation: automationPlayoutOperationSchema,
      }),
    ])
    .parse(
      await api.get(
        input.workspaceId,
        [
          "automation",
          "runs",
          run.id,
          "rehearsal-operations",
          input.action,
          input.operationKey,
        ],
        {},
        signal,
      ),
    );
  if (result.status === "unknown") return result;
  const o = result.operation;
  if (
    o.runId !== run.id ||
    o.projectId !== run.projectId ||
    o.action !== input.action ||
    o.key !== input.operationKey
  )
    throw new McpFailure("invalid_response");
  const base = ["playout-projects", run.projectId];
  if (o.commandId && o.sessionId) {
    const reply = z
      .object({
        session: playoutExecutionSessionSchema,
        command: playoutExecutionCommandSchema,
      })
      .parse(
        await api.get(
          input.workspaceId,
          [...base, "sessions", o.sessionId, "commands", o.commandId],
          {},
          signal,
        ),
      );
    if (reply.command.id !== o.commandId)
      throw new McpFailure("invalid_response");
    return {
      ...result,
      session: sessionSummary(
        session(reply.session, input.workspaceId, run.projectId, o.sessionId),
      ),
      command: commandSummary(reply.command),
    };
  }
  if (o.preparationId) {
    const reply = z
      .object({ preparation: z.unknown() })
      .parse(
        await api.get(
          input.workspaceId,
          [...base, "output-preparations", o.preparationId],
          {},
          signal,
        ),
      );
    const p = preparationSummary(
      reply.preparation,
      input.workspaceId,
      run.projectId,
    );
    if (p.id !== o.preparationId) throw new McpFailure("invalid_response");
    return { ...result, preparation: p };
  }
  if (o.sessionId) {
    const reply = z
      .object({ session: playoutExecutionSessionSchema, serverNowMs: counter })
      .parse(
        await api.get(
          input.workspaceId,
          [...base, "sessions", o.sessionId],
          {},
          signal,
        ),
      );
    return {
      ...result,
      session: sessionSummary(
        session(reply.session, input.workspaceId, run.projectId, o.sessionId),
      ),
      serverNowMs: reply.serverNowMs,
    };
  }
  throw new McpFailure("invalid_response");
}
type RehearsalRequests = {
  open: z.infer<typeof rehearsalOpenInput>["request"];
  lease: z.infer<typeof rehearsalLeaseInput>["request"];
  arm: z.infer<typeof rehearsalArmInput>["request"];
  prepare: z.infer<typeof rehearsalPrepareInput>["request"];
  execute: z.infer<typeof rehearsalExecuteInput>["request"];
};
export async function rehearsalWrite<A extends keyof RehearsalRequests>(
  api: WebCgApi,
  input: Target & {
    sessionId?: string;
    operationKey: string;
    request: RehearsalRequests[A];
  },
  signal: AbortSignal,
  action: A,
) {
  const stopping =
    action === "execute" &&
    ["out", "cut"].includes(
      playoutExecuteSchema.parse(input.request).command.kind,
    );
  const run = await runTarget(
    api,
    input,
    signal,
    action === "lease" || stopping,
  );
  if (
    input.request.automationRunId !== undefined &&
    input.request.automationRunId !== run.id
  )
    throw new McpFailure("invalid_request");
  if (input.sessionId) {
    const current = z
      .object({ session: playoutExecutionSessionSchema })
      .parse(
        await api.get(
          input.workspaceId,
          ["playout-projects", run.projectId, "sessions", input.sessionId],
          {},
          signal,
        ),
      );
    session(current.session, input.workspaceId, run.projectId, input.sessionId);
  }
  await api.rehearsal(
    input.workspaceId,
    run.projectId,
    action,
    input.sessionId,
    input.operationKey,
    { ...input.request, automationRunId: run.id },
    signal,
  );
  const actions = {
    open: "playout.session.create",
    lease: "playout.session.lease",
    arm: "playout.session.arm",
    prepare: "playout.rehearsal.prepare",
    execute: "playout.session.execute",
  } as const;
  // Recover through the same durable link used after a lost HTTP response.
  try {
    const result = await rehearsalResult(
      api,
      { ...input, action: actions[action] },
      signal,
    );
    if (result.status !== "committed")
      throw new McpFailure("rehearsal_outcome_unknown");
    return result;
  } catch {
    throw new McpFailure("rehearsal_outcome_unknown");
  }
}
