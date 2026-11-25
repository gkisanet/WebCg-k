import { z } from "zod";
import {
  automationApiSchemas,
  automationOperationKeySchema,
} from "./automation-api";
import {
  armPlayoutSequenceSchema,
  createPlayoutSessionSchema,
  forceStopPlayoutSessionSchema,
  playoutExecuteSchema,
  playoutExecutionCommandSchema,
  playoutExecutionLeaseRequestSchema,
  playoutExecutionSessionSchema,
  playoutRendererAppliedSchema,
  playoutRendererCredentialSchema,
  playoutRendererFailedSchema,
  playoutRendererReadySchema,
  playoutRendererReportSchema,
  playoutStageReadySchema,
  playoutStageRequestSchema,
  sharePlayoutCursorSchema,
  switchPlayoutModeSchema,
} from "./playout-execution";
import {
  playoutExecutionHistoryPageSchema,
  playoutExecutionHistoryQuerySchema,
} from "./playout-history";
import {
  deletePlayoutHtmlCardStateResponseSchema,
  playoutHtmlCardStatesResponseSchema,
  upsertPlayoutHtmlCardStateRequestSchema,
  upsertPlayoutHtmlCardStateResponseSchema,
} from "./playout-html-card-states";
import {
  playoutOutputPreparationSchema,
  preparePlayoutOutputSchema,
} from "./playout-output";
import { playoutRendererWireSchema } from "./playout-renderer-wire";
import {
  programOutputBindingSchema,
  programOutputConnectionSchema,
  programOutputConnectSchema,
  programOutputLinkSchema,
  programOutputProfileSchema,
} from "./program-output";
import { id } from "./values";

const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const playoutRendererTokenSchema = z.string().min(32).max(256);
export const playoutBootstrapRequestSchema = z.strictObject({
  controllerId: id,
  epoch: counter.min(1),
});
export const playoutRedeemRequestSchema = z.strictObject({
  bootstrapToken: playoutRendererTokenSchema,
  bootId: id,
  nativeMotion: z.boolean().optional(),
  localPrepared: z.literal(true).optional(),
  nextRendererToken: playoutRendererTokenSchema.optional(),
});
export const playoutRebootRequestSchema = z.strictObject({
  bootId: id,
  nativeMotion: z.boolean().optional(),
  nextRendererToken: playoutRendererTokenSchema.optional(),
});
export const playoutInvalidRequestSchema = z.strictObject({
  bootId: id,
  generation: counter.min(1),
  nextRendererToken: playoutRendererTokenSchema.optional(),
});
export const playoutSessionOperationActionSchema = z.enum([
  "playout.session.create",
  "playout.session.lease",
  "playout.session.mode",
  "playout.session.force-stop",
  "playout.session.arm",
  "playout.session.cursor",
  "playout.session.execute",
]);
const session = playoutExecutionSessionSchema;
const command = playoutExecutionCommandSchema;
const sessionResult = z.strictObject({ session });
const commandResult = z.strictObject({ session, command });
export const playoutEventsQuerySchema = z.strictObject({
  after: z.uuid().optional(),
  waitMs: z.coerce.number().int().min(100).max(5000).optional(),
});
export const playoutStudioEventsQuerySchema = playoutEventsQuerySchema.extend({
  topics: z.literal("v1").optional(),
});
export const playoutRendererSyncQuerySchema = playoutEventsQuerySchema
  .extend({
    wire: z.literal("prepared-v1").optional(),
    known: z
      .string()
      .regex(/^[a-f0-9]{64}(,[a-f0-9]{64}){0,2}$/)
      .optional(),
  })
  .refine(
    (query) => !query.known || query.wire === "prepared-v1",
    "Snapshot references require wire negotiation.",
  );
export const playoutEventsSchema = z.strictObject({
  cursor: z.uuid(),
  topics: z
    .strictObject({
      execution: z.uuid(),
      observation: z.uuid(),
      controllers: z.uuid(),
    })
    .optional(),
});
export type PlayoutEventsReceipt = z.infer<typeof playoutEventsSchema>;
export const playoutSessionReceiptSchema = z.union([
  z.strictObject({ status: z.literal("unknown") }),
  z.strictObject({
    status: z.literal("committed"),
    action: z.enum([
      "playout.session.create",
      "playout.session.lease",
      "playout.session.mode",
      "playout.session.force-stop",
      "playout.session.arm",
      "playout.session.cursor",
    ]),
    key: automationOperationKeySchema,
    result: z.strictObject({ sessionId: id }),
  }),
  z.strictObject({
    status: z.literal("committed"),
    action: z.literal("playout.session.execute"),
    key: automationOperationKeySchema,
    result: z.strictObject({ commandId: id }),
  }),
]);
export const playoutPresenceRequestSchema = z.strictObject({
  controllerId: id,
  present: z.boolean(),
});
export const playoutPresenceSchema = z.strictObject({
  serverNowMs: counter,
  participants: z
    .array(
      z.strictObject({
        controllerId: id,
        actorId: id,
        label: z.string(),
        qualified: z.boolean(),
        lastSeenAtMs: counter,
        role: z.enum(["main", "backup", "viewer"]),
      }),
    )
    .max(100),
});
export type PlayoutPresence = z.infer<typeof playoutPresenceSchema>;

export const playoutSessionApiSchemas = {
  ProgramOutputLink: programOutputLinkSchema,
  ProgramOutputRequest: z.strictObject({ profile: programOutputProfileSchema }),
  ProgramOutputConnect: programOutputConnectSchema,
  ProgramOutputBinding: programOutputBindingSchema,
  ProgramOutputStatus: z.strictObject({
    connections: z.array(programOutputConnectionSchema),
  }),
  ProgramOutputRevoked: z.strictObject({ revoked: z.literal(true) }),
  PresenceRequest: playoutPresenceRequestSchema,
  Presence: playoutPresenceSchema,
  PlayoutHtmlCardStatesResponse: playoutHtmlCardStatesResponseSchema,
  UpsertPlayoutHtmlCardStateRequest: upsertPlayoutHtmlCardStateRequestSchema,
  UpsertPlayoutHtmlCardStateResponse: upsertPlayoutHtmlCardStateResponseSchema,
  DeletePlayoutHtmlCardStateResponse: deletePlayoutHtmlCardStateResponseSchema,
  Events: playoutEventsSchema,
  CreateSession: createPlayoutSessionSchema,
  Lease: playoutExecutionLeaseRequestSchema,
  Mode: switchPlayoutModeSchema,
  ForceStop: forceStopPlayoutSessionSchema,
  Arm: armPlayoutSequenceSchema,
  Cursor: sharePlayoutCursorSchema,
  Execute: playoutExecuteSchema,
  BootstrapRequest: playoutBootstrapRequestSchema,
  Redeem: playoutRedeemRequestSchema,
  Reboot: playoutRebootRequestSchema,
  Invalid: playoutInvalidRequestSchema,
  Report: playoutRendererReportSchema,
  ReadyRequest: playoutRendererReadySchema,
  Applied: playoutRendererAppliedSchema,
  Failed: playoutRendererFailedSchema,
  Prepare: preparePlayoutOutputSchema,
  Preparation: z.strictObject({ preparation: playoutOutputPreparationSchema }),
  Session: sessionResult.extend({ serverNowMs: counter }),
  Sessions: z.strictObject({
    sessions: z.array(session),
    serverNowMs: counter,
  }),
  Controllers: z.strictObject({
    controllers: z
      .array(
        z.strictObject({
          controllerId: id,
          actorId: id,
          label: z.string(),
          qualified: z.boolean(),
          lastSeenAtMs: counter,
          role: z.enum(["main", "backup"]),
        }),
      )
      .max(100),
  }),
  Command: commandResult,
  History: playoutExecutionHistoryPageSchema,
  Bootstrap: z.strictObject({
    bootstrapToken: playoutRendererTokenSchema,
    expiresAtMs: counter,
  }),
  Credential: playoutRendererCredentialSchema,
  Stage: playoutStageRequestSchema,
  StageReady: playoutStageReadySchema,
  Staged: z.strictObject({ staged: z.boolean() }),
  Started: z.strictObject({ startedAtMs: counter.nullable() }),
  Sync: playoutRendererWireSchema,
  Ready: commandResult.extend({ validUntilMs: counter, serverNowMs: counter }),
  AppliedResult: z.union([sessionResult, commandResult]),
  Receipt: playoutSessionReceiptSchema,
  ApiError: automationApiSchemas.ApiError,
};
export type PlayoutSessionApiSchemaName = keyof typeof playoutSessionApiSchemas;
export type PlayoutSessionApiOperation = {
  operationId: string;
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  summary: string;
  response?: PlayoutSessionApiSchemaName;
  status: 200 | 201 | 202;
  body?: PlayoutSessionApiSchemaName;
  query?: z.ZodObject;
  parameters?: Record<string, z.ZodType>;
  idempotencyKey?: boolean;
  auth: "user" | "renderer" | "bootstrap";
  authority: string;
  recovery: string;
};
const project = "/workspaces/{workspaceId}/playout-projects/{projectId}";
const base = `${project}/sessions`;
const current = `${base}/{sessionId}`;
const renderer = "/playout-renderer";
const read =
  "Current workspace draft.read. Resource IDs are scoped to workspace/project/session.";
const control =
  "Current draft.read and effective playout.rehearse (designer/operator job or an explicit grant). Store checks controller ownership and current authority. Timeline commands require the owned unexpired lease. A server-validated single-HTML-layer change is independent of that lease and still checks the observed state and target instance.";
const retry =
  "Persist action, key and exact request. Query actor-scoped receipt after uncertainty; replay with the same key/body. Returned session/command is current state, not the original receipt. Never infer applied from 202 or committed.";
const observe =
  "Read current state again; do not infer every earlier command applied from progress.";
const rendererAuthority =
  "Session-scoped renderer credential, current issuer authority, boot/generation and optional output-client binding. User JWT is not a renderer credential.";
const ops: PlayoutSessionApiOperation[] = [
  {
    operationId: "programOutputLink",
    method: "POST",
    path: `${project}/program-output`,
    summary: "Get a persistent project output URL credential",
    body: "ProgramOutputRequest",
    response: "ProgramOutputLink",
    status: 200,
    auth: "user",
    authority: control,
    recovery:
      "The same project/profile returns the same display-only key until explicitly revoked.",
  },
  {
    operationId: "programOutputStatus",
    method: "GET",
    path: `${project}/program-output`,
    summary: "Read independent output browser receipts",
    response: "ProgramOutputStatus",
    status: 200,
    auth: "user",
    authority: read,
    recovery:
      "Read current per-browser observations; no output key is returned.",
  },
  {
    operationId: "programOutputRevoke",
    method: "DELETE",
    path: `${project}/program-output`,
    summary: "Revoke a project output URL",
    query: z.strictObject({ profile: programOutputProfileSchema }),
    response: "ProgramOutputRevoked",
    status: 200,
    auth: "user",
    authority: control,
    recovery:
      "Repeated revocation is harmless. Subsequent link issuance creates a new key.",
  },
  {
    operationId: "programOutputConnect",
    method: "POST",
    path: "/program-output/connect",
    summary: "Attach an independent output browser without user login",
    body: "ProgramOutputConnect",
    response: "ProgramOutputBinding",
    status: 200,
    auth: "renderer",
    authority: "Display-only project/profile key; no operator authority.",
    recovery:
      "Retain the full URL. Reconnect to the current execution session or wait transparently when stopped. Opening another browser preserves existing credentials.",
  },
  {
    operationId: "updatePlayoutPresence",
    method: "POST",
    path: `${project}/presence`,
    summary: "Refresh or leave project presence, including viewers",
    body: "PresenceRequest",
    response: "Presence",
    status: 200,
    auth: "user",
    authority:
      "Current draft.read. Window ID is bound to the authenticated actor. Registration never acquires output control.",
    recovery:
      "Repeat every ten seconds while connected; entries expire after 35 seconds. Idempotent current presence, not a command receipt.",
  },
  {
    operationId: "listPlayoutHtmlCardStates",
    method: "GET",
    path: `${project}/html-card-states`,
    summary: "Read saved standby states for HTML control cards in a project",
    response: "PlayoutHtmlCardStatesResponse",
    status: 200,
    auth: "user",
    authority: read,
    recovery:
      "Idempotent read of current project-scoped HTML standby JSONB states.",
  },
  {
    operationId: "upsertPlayoutHtmlCardState",
    method: "PUT",
    path: `${project}/html-card-states/{blockId}`,
    summary: "Save standby input and step state for an HTML control card",
    body: "UpsertPlayoutHtmlCardStateRequest",
    response: "UpsertPlayoutHtmlCardStateResponse",
    status: 200,
    auth: "user",
    authority:
      "Current draft.read and effective playout.rehearse. Updates standby JSONB without changing project revision.",
    recovery:
      "Idempotent PUT of latest standby state for this block; does not mutate on-air session or project source.",
  },
  {
    operationId: "deletePlayoutHtmlCardState",
    method: "DELETE",
    path: `${project}/html-card-states/{blockId}`,
    summary: "Reset saved standby state for an HTML control card",
    response: "DeletePlayoutHtmlCardStateResponse",
    status: 200,
    auth: "user",
    authority:
      "Current draft.read and effective playout.rehearse. Removes standby JSONB without changing project revision.",
    recovery:
      "Idempotent DELETE; repeated calls return deleted: false without failing.",
  },
  {
    operationId: "watchPlayout",
    method: "GET",
    path: "/workspaces/{workspaceId}/playout-events",
    summary: "Wait for output changes; optional opaque topic cursors",
    query: playoutStudioEventsQuerySchema,
    response: "Events",
    status: 200,
    auth: "user",
    authority: read,
    recovery:
      "Immediately reconnect with returned cursor. A changed cursor requires an authenticated state read; it is not an applied receipt. Retain periodic freshness checks.",
  },
  {
    operationId: "watchRenderer",
    method: "GET",
    path: `${renderer}/events`,
    summary: "Wait for a change to this renderer's output session",
    query: playoutEventsQuerySchema,
    response: "Events",
    status: 200,
    auth: "renderer",
    authority: rendererAuthority,
    recovery:
      "Immediately reconnect with returned cursor. Sync on change, timeout or reconnection. Notifications do not grant execution authority.",
  },
  {
    operationId: "createSession",
    method: "POST",
    path: base,
    summary:
      "Create or rejoin the project's single web output (kind selects the initial mode)",
    body: "CreateSession",
    response: "Session",
    status: 201,
    idempotencyKey: true,
    auth: "user",
    authority: control,
    recovery: retry,
  },
  {
    operationId: "listSessions",
    method: "GET",
    path: base,
    summary: "List project sessions",
    response: "Sessions",
    status: 200,
    auth: "user",
    authority: read,
    recovery: observe,
  },
  {
    operationId: "getSession",
    method: "GET",
    path: current,
    summary: "Read desired and observed output state",
    response: "Session",
    status: 200,
    auth: "user",
    authority: read,
    recovery: observe,
  },
  {
    operationId: "listControllers",
    method: "GET",
    path: `${current}/controllers`,
    summary: "Read up to 100 controllers and current roles",
    response: "Controllers",
    status: 200,
    auth: "user",
    authority: read,
    recovery: observe,
  },
  ...(
    [
      ["lease", "Lease"],
      ["mode", "Mode"],
      ["force-stop", "ForceStop"],
      ["arm", "Arm"],
      ["cursor", "Cursor"],
    ] as const
  ).map(([action, body]) => ({
    operationId:
      action === "force-stop" ? "forceStopSession" : `${action}Session`,
    method: "POST" as const,
    path: `${current}/${action}`,
    summary: `Change session ${action}`,
    body,
    response: "Session" as const,
    status: 200 as const,
    idempotencyKey: true,
    auth: "user" as const,
    authority: control,
    recovery: retry,
  })),
  {
    operationId: "executeCommand",
    method: "POST",
    path: `${current}/commands`,
    summary: "Accept an output command into the durable ledger",
    body: "Execute",
    response: "Command",
    status: 202,
    idempotencyKey: true,
    auth: "user",
    authority: control,
    recovery: retry,
  },
  {
    operationId: "listCommands",
    method: "GET",
    path: `${current}/commands`,
    summary: "Read descending command history with a high-water boundary",
    query: playoutExecutionHistoryQuerySchema,
    response: "History",
    status: 200,
    auth: "user",
    authority: read,
    recovery: observe,
  },
  {
    operationId: "getCommand",
    method: "GET",
    path: `${current}/commands/{commandId}`,
    summary: "Read the command's current application status",
    response: "Command",
    status: 200,
    auth: "user",
    authority: read,
    recovery: observe,
  },
  {
    operationId: "bootstrapRenderer",
    method: "POST",
    path: `${current}/renderer-bootstrap`,
    summary: "Issue a one-use renderer bootstrap valid for 60 seconds",
    body: "BootstrapRequest",
    response: "Bootstrap",
    status: 200,
    auth: "user",
    authority: control,
    recovery:
      "No idempotency key. If the secret is lost, issue a fresh bootstrap under current controller authority. Never log or persist bootstrap tokens in receipts.",
  },
  {
    operationId: "reportRendererStageReady",
    method: "POST",
    path: "/playout-renderer/stage-ready",
    summary: "Confirm hidden preparation without authorizing execution",
    body: "StageReady",
    response: "Staged",
    status: 200,
    auth: "renderer",
    authority: "Current renderer binding and valid selected stage",
    recovery:
      "Retry while the same stage remains current. Readiness alone never authorizes output.",
  },
  {
    operationId: "stageSessionOutput",
    method: "POST",
    path: `${current}/stage`,
    summary: "Prewarm a position candidate without displaying it",
    body: "Stage",
    response: "Staged",
    status: 200,
    auth: "user",
    authority: control,
    recovery:
      "Speculative only. Monotonic selection within the lease epoch rejects late arrivals. TAKE still validates current authority and candidate.",
  },
  {
    operationId: "prepareSessionOutput",
    method: "POST",
    path: `${current}/output-preparations`,
    summary: "Freeze a rehearsal output candidate",
    body: "Prepare",
    response: "Preparation",
    status: 201,
    idempotencyKey: true,
    auth: "user",
    authority: `${control} Also asset.use; preparation does not display output.`,
    recovery:
      "GET workspace operations/playout.rehearsal.prepare/{key}; replay exact request/key after uncertainty. Preparation digest is immutable.",
  },
  {
    operationId: "prepareOutput",
    method: "POST",
    path: `${project}/output-preparations`,
    summary: "Freeze an authoring output candidate",
    body: "Prepare",
    response: "Preparation",
    status: 201,
    idempotencyKey: true,
    auth: "user",
    authority: "Current draft.read, playout.edit and asset.use.",
    recovery:
      "GET workspace operations/playout.output.prepare/{key}; replay exact request/key after uncertainty.",
  },
  {
    operationId: "getPreparation",
    method: "GET",
    path: `${project}/output-preparations/{preparationId}`,
    summary: "Read a fixed output candidate and asset manifest",
    response: "Preparation",
    status: 200,
    auth: "user",
    authority: "Current draft.read and asset.use; matching workspace/project.",
    recovery: observe,
  },
  {
    operationId: "getSessionReceipt",
    method: "GET",
    path: "/workspaces/{workspaceId}/playout-session-operations/{action}/{key}",
    summary: "Recover the caller's committed session or command identity",
    parameters: {
      action: playoutSessionOperationActionSchema,
      key: automationOperationKeySchema,
    },
    response: "Receipt",
    status: 200,
    auth: "user",
    authority: control,
    recovery:
      "unknown is not proof of failure: an in-flight transaction can still commit. Preserve the same key/body. committed contains identity only; read the current session/command separately.",
  },
  {
    operationId: "redeemRenderer",
    method: "POST",
    path: `${renderer}/redeem`,
    summary: "Consume bootstrap and bind a renderer generation",
    body: "Redeem",
    response: "Credential",
    status: 200,
    auth: "bootstrap",
    authority:
      "One-use bootstrap secret in JSON, current issuer authority and controller lease; no user bearer required.",
    recovery:
      "A consumed token cannot be replayed. Supply a fresh random nextRendererToken before binding; after a lost response, authenticate it with sync and read credentialExpiresAtMs. Without a candidate, obtain a fresh operator bootstrap.",
  },
  {
    operationId: "rebootRenderer",
    method: "POST",
    path: `${renderer}/reboot`,
    summary: "Rotate renderer credential and generation after reboot",
    body: "Reboot",
    response: "Credential",
    status: 200,
    auth: "renderer",
    authority: rendererAuthority,
    recovery:
      "The old credential becomes invalid. Recover a lost response by syncing with the supplied nextRendererToken; without it obtain a fresh operator bootstrap. Restore observed state before accepting commands.",
  },
  {
    operationId: "syncRenderer",
    method: "GET",
    query: playoutRendererSyncQuerySchema,
    path: `${renderer}/sync`,
    summary: "Heartbeat and receive idle, restore or command directive",
    response: "Sync",
    status: 200,
    auth: "renderer",
    authority: rendererAuthority,
    recovery:
      "Poll again; GET updates liveness and may expire commands. Restore observed snapshot, never desired output, after reconnect.",
  },
  {
    operationId: "readyRenderer",
    method: "POST",
    path: `${renderer}/ready`,
    summary: "Recheck execution authority before renderer commit",
    body: "ReadyRequest",
    response: "Ready",
    status: 200,
    auth: "renderer",
    authority: rendererAuthority,
    recovery:
      "Commit only within validUntilMs using serverNowMs; expiry/conflict requires sync and reconciliation, not a new command identity.",
  },
  {
    operationId: "appliedRenderer",
    method: "POST",
    path: `${renderer}/applied`,
    summary: "Record actual command application or observed-state restoration",
    body: "Applied",
    response: "AppliedResult",
    status: 200,
    auth: "renderer",
    authority: rendererAuthority,
    recovery:
      "Retry the same report after uncertainty. Late matching application receipts remain evidence; they do not authorize a fresh commit. Motion receipts cover every active native motion layer.",
  },
  {
    operationId: "startedRenderer",
    method: "POST",
    path: `${renderer}/started`,
    summary: "Report compositor activation before transition completion",
    body: "Report",
    response: "Started",
    status: 200,
    auth: "renderer",
    authority: rendererAuthority,
    recovery:
      "Repeat the same receipt; this never advances progress or observed output and never grants execution permission. Applied remains required after transition completion.",
  },
  {
    operationId: "failedRenderer",
    method: "POST",
    path: `${renderer}/failed`,
    summary: "Record bounded renderer failure diagnostics",
    body: "Failed",
    response: "Command",
    status: 200,
    auth: "renderer",
    authority: rendererAuthority,
    recovery:
      "Retry the same report; sync and inspect current command/session before proceeding.",
  },
  {
    operationId: "invalidRenderer",
    method: "POST",
    path: `${renderer}/invalid`,
    summary: "Invalidate the canvas and rotate credential/generation",
    body: "Invalid",
    response: "Credential",
    status: 200,
    auth: "renderer",
    authority: rendererAuthority,
    recovery:
      "Replace credential and restore observed output. Recover a lost response using the supplied nextRendererToken and sync; without it request operator bootstrap. Old ACKs cannot confirm the invalid canvas.",
  },
  {
    operationId: "getRendererAsset",
    method: "GET",
    path: `${renderer}/assets/{assetId}/{revision}`,
    parameters: {
      revision: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    },
    summary: "Read verified bytes from the observed or pending asset manifest",
    status: 200,
    auth: "renderer",
    authority: rendererAuthority,
    recovery:
      "Binary font/woff2 or application/octet-stream with nosniff and Content-Length. Authority and manifest are checked before and after verification; verify received length/hash. Retry an interrupted transfer from the same URL only with a current credential and current manifest; no Range/resume contract.",
  },
];
export const playoutSessionApiOperations: readonly PlayoutSessionApiOperation[] =
  ops;
