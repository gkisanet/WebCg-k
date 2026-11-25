import { randomBytes, randomUUID } from "node:crypto";
import {
  armPlayoutSequenceSchema,
  assertPlayoutLease,
  canonicalJson,
  claimPlayoutLease,
  controlHtmlPlayoutSnapshot,
  createPlayoutLease,
  createPlayoutOutputSnapshot,
  createPlayoutSessionSchema,
  cutPlayoutOutputSnapshot,
  editWhiteboardOutput,
  encodePreparedRendererSync,
  forceStopPlayoutSessionSchema,
  isCuesheetHtml,
  isHtmlPlayoutInput,
  isIndependentHtmlPlayoutChange,
  isNativeMotionPlayoutInput,
  joinPlayoutLease,
  motionDuration,
  nextPlayoutOutputSnapshot,
  type OutputClient,
  outPlayoutOutputSnapshot,
  outputClientLaunchSchema,
  type PlayoutExecutionCommand,
  type PlayoutExecutionSession,
  type PlayoutOutputSnapshot,
  type PlayoutRendererSync,
  type PlayoutWarmAction,
  parsePlayoutOutputPreparation,
  playoutBlocksAtPosition,
  playoutBootstrapRequestSchema,
  playoutEventsQuerySchema,
  playoutExecuteSchema,
  playoutExecutionCommandSchema,
  playoutExecutionHistoryPageSchema,
  playoutExecutionHistoryQuerySchema,
  playoutExecutionLeaseRequestSchema,
  playoutExecutionSessionSchema,
  playoutInvalidRequestSchema,
  playoutOutputBlock,
  playoutOutputPreparationPayload,
  playoutOutputSnapshotKey,
  playoutOutputSnapshotKeyFromParsed,
  playoutProjectSchema,
  playoutRebootRequestSchema,
  playoutRedeemRequestSchema,
  playoutRendererAppliedSchema,
  playoutRendererFailedSchema,
  playoutRendererReadySchema,
  playoutRendererReportSchema,
  playoutRendererStageSchema,
  playoutRendererSyncQuerySchema,
  playoutRendererTokenSchema,
  playoutSessionOperationActionSchema,
  playoutSessionReceiptSchema,
  playoutStageReadySchema,
  playoutStageRequestSchema,
  playoutStudioEventsQuerySchema,
  positionPlayoutOutputSnapshot,
  programOutputConnectSchema,
  programOutputLinkSchema,
  releasePlayoutLease,
  renewPlayoutLease,
  sharePlayoutCursorSchema,
  switchPlayoutModeSchema,
  takeOverPlayoutLease,
  takePlayoutOutputSnapshot,
  transferPlayoutLease,
  updatePlayoutOutputSnapshot,
  validatePlayoutMotionSamples,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { sendAssetDownload } from "./asset-download";
import { type AssetFiles, sha256 } from "./asset-files";
import { checkedAssetStream } from "./asset-integrity";
import {
  type ApprovalAttempt,
  approvalCommandValid,
  assertApprovalExecution,
  consumeApproval,
} from "./automation-approval-guard";
import {
  checkOutputAlerts,
  commandAlertLayers,
} from "./automation-output-alerts";
import {
  assertOutputControl,
  guardOutputCommand,
  type OutputAttempt,
  outputCommandValid,
  recordOutputCommand,
  stopOutputGrants,
  syncOutputOccupancy,
} from "./automation-output-guard";
import {
  type AutomationPlayoutContext,
  assertAutomationPlayout,
  recordAutomationPlayout,
} from "./automation-playout";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { withHttpAbort } from "./http-abort";
import { checkedJsonPage, storedPageWindow } from "./json-page-budget";
import { ManagementOperations } from "./management-operations";
import {
  authorizeOutputClientReference,
  checkedOutputClient,
  type OutputClientRow,
} from "./output-client-authority";
import {
  effectiveCapabilitiesSql,
  playoutEligibilitySql,
} from "./playout-eligibility";
import { PlayoutEvents } from "./playout-events";
import { PlayoutHtmlCardStateStore } from "./playout-html-card-states";
import type { PlayoutOutputPreparationStore } from "./playout-output-preparations";
import { PreparedPositionCache } from "./playout-position-cache";
import {
  PLAYOUT_PRESENCE_TTL_MS,
  PlayoutPresenceStore,
} from "./playout-presence";
import {
  checkProgramOutputLink,
  ProgramOutputLinks,
} from "./program-output-links";
import {
  activeResourceSql,
  assertResourceActive,
} from "./resource-lifecycle-state";
import {
  authorize,
  currentWorkspaceAuthority,
  type WorkspaceScope,
} from "./workspaces";

const LEASE_TTL_MS = 15_000;
const OBSERVATION_TTL_MS = 10_000;
const BOOTSTRAP_TTL_MS = 60_000;
const RENDERER_TTL_MS = 8 * 60 * 60 * 1000;
const CONNECTION_HEARTBEAT_MS = 1000;
// Subscription scope grants no execution rights. Full snapshot integrity is
// checked under the session lock by /sync after the wait, and by every report.
const rendererEventBindingSchema = z.object({
  identity: playoutExecutionSessionSchema.shape.identity,
  renderer: playoutExecutionSessionSchema.shape.renderer,
});
const MAX_COMMAND_TTL_MS = 30_000;
const secret = () => randomBytes(32).toString("base64url");
const secretHash = (value: string) => sha256(Buffer.from(value));
const tokenSchema = playoutRendererTokenSchema;
const hashSnapshot = (snapshot: unknown) =>
  sha256(Buffer.from(playoutOutputSnapshotKey(snapshot)));
const hashParsedSnapshot = (snapshot: PlayoutOutputSnapshot) =>
  sha256(Buffer.from(playoutOutputSnapshotKeyFromParsed(snapshot)));
const next = (counter: number) => {
  if (counter >= Number.MAX_SAFE_INTEGER)
    throw new ApiError(409, "revision_conflict", counter);
  return counter + 1;
};
type Credential = {
  program_link_id: string | null;
  connection_id: string | null;
  applied_sequence: string | number | null;
  applied_hash: string | null;
  last_seen_at_ms: string | number | null;
  token_hash: string;
  workspace_id: string;
  session_id: string;
  issuer_actor_id: string;
  authority_revision: string | number;
  expires_at_ms: string | number;
  boot_id: string;
  generation: string | number;
  revoked: boolean;
  output_client_id: string | null;
  output_client_revision: string | number | null;
};
type Bootstrap = Omit<Credential, "boot_id" | "generation" | "revoked"> & {
  consumed: boolean;
  controller_id: string;
  lease_epoch: string | number;
  expected_renderer_generation: string | number | null;
};
type Controller = { actor_id: string; authority_revision: string | number };
type Change<T> = {
  result: T;
  beforeRevision: number | null;
  afterRevision: number;
  sections: string[];
};
class RendererSnapshotChanged extends Error {}

/** One project output with a durable ledger. No live device binding is granted here. */
export class PlayoutSessionStore {
  private readonly positions = new PreparedPositionCache();
  constructor(
    private readonly pool: Pool,
    private readonly files?: AssetFiles,
  ) {}

  private async qualified(
    client: PoolClient,
    workspaceId: string,
    actors: string[],
    observationalActors: Set<string> = new Set(),
  ) {
    const revisions = new Map<string, number>();
    const members = new Map<
      string,
      Awaited<ReturnType<typeof currentWorkspaceAuthority>>
    >();
    for (const actorId of [...new Set(actors)].sort()) {
      const member = await currentWorkspaceAuthority(client, {
        workspaceId,
        actorId,
      });
      if (
        (!member?.capabilities.includes("draft.read") ||
          !member?.capabilities.includes("playout.rehearse")) &&
        !observationalActors.has(actorId)
      )
        throw new ApiError(403, "forbidden");
      revisions.set(actorId, member ? Number(member.authority_revision) : -1);
      members.set(actorId, member);
    }
    return { revisions, members };
  }
  /** A stream has one execution epoch, while every browser has its own receipt.
   * Joining/reloading a browser does not replace other browsers or replay NEXT. */
  async connectProgramOutput(key: string, value: unknown) {
    const request = programOutputConnectSchema.parse(value);
    return transaction(this.pool, async (client) => {
      const probe = (
        await client.query<{ id: string }>(
          "SELECT id FROM v2_authoring.program_output_links WHERE key_hash=$1",
          [secretHash(tokenSchema.parse(key))],
        )
      ).rows[0];
      if (!probe) throw new ApiError(401, "unauthenticated");
      const link = await checkProgramOutputLink(client, probe.id);
      if (
        link.project_id !== request.projectId ||
        link.profile !== request.profile ||
        link.access_key !== key
      )
        throw new ApiError(401, "unauthenticated");
      const row = (
        await client.query<{ id: string }>(
          "SELECT id FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND project_id=$2 AND NOT retired FOR UPDATE",
          [link.workspace_id, link.project_id],
        )
      ).rows[0];
      if (!row) return { credential: null };
      const session = await this.readSession(
        client,
        link.workspace_id,
        row.id,
        false,
        link.project_id,
        true,
      );
      if (session.forcedStop) return { credential: null };
      if (session.identity.profile !== link.profile)
        throw new ApiError(409, "output_binding_mismatch");
      const now = await this.now(client);
      if (!session.renderer) {
        session.renderer = {
          bootId: randomUUID(),
          generation: 1,
          lastSeenAtMs: now,
          restored: false,
          nativeMotion: true,
        };
        await this.saveSession(client, session);
      }
      if (!session.renderer.nativeMotion) {
        session.renderer.nativeMotion = true;
        await this.saveSession(client, session);
      }
      const binding = session.renderer;
      // Repeating a lost connect response returns the same browser credential.
      const token = secretHash(
        `${key}:${row.id}:${request.connectionId}:${binding.bootId}:${binding.generation}`,
      );
      const expiresAtMs = now + RENDERER_TTL_MS;
      await client.query(
        `INSERT INTO v2_authoring.playout_renderer_credentials(token_hash,workspace_id,session_id,issuer_actor_id,authority_revision,boot_id,generation,expires_at_ms,program_link_id,connection_id,last_seen_at_ms)
         VALUES($1,$2,$3,'program-output',0,$4,$5,$6,$7,$8,$9)
         ON CONFLICT(token_hash) DO UPDATE SET expires_at_ms=EXCLUDED.expires_at_ms,last_seen_at_ms=EXCLUDED.last_seen_at_ms,applied_sequence=NULL,applied_hash=NULL`,
        [
          secretHash(token),
          link.workspace_id,
          row.id,
          binding.bootId,
          binding.generation,
          expiresAtMs,
          link.id,
          request.connectionId,
          now,
        ],
      );
      return { credential: { rendererToken: token, expiresAtMs, session } };
    });
  }
  private async now(client: PoolClient) {
    const row = await client.query<{ ms: string }>(
      "SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms",
    );
    return Number(row.rows[0]?.ms);
  }
  private checkedSession(value: unknown): PlayoutExecutionSession {
    const session = playoutExecutionSessionSchema.parse(value);
    if (
      session.desired.hash !== hashParsedSnapshot(session.desired.snapshot) ||
      session.observed.hash !== hashParsedSnapshot(session.observed.snapshot)
    )
      throw new Error("playout_session_integrity");
    return session;
  }
  private async readSession(
    client: PoolClient,
    workspaceId: string,
    sessionId: string,
    lock = false,
    projectId?: string,
    verifyPhysical = false,
    allowRetired = false,
  ) {
    const row = await client.query<{
      document: unknown;
      workspace_id?: string;
      id?: string;
      project_id?: string;
      profile?: string;
    }>(
      `SELECT document${verifyPhysical ? ",workspace_id,id,project_id,profile" : ""} FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2 ${lock && !allowRetired ? "AND NOT retired" : ""} ${lock ? "FOR UPDATE" : ""}`,
      [workspaceId, sessionId],
    );
    if (!row.rows[0]) throw new ApiError(404, "not_found");
    const session = this.checkedSession(row.rows[0].document);
    await assertResourceActive(
      client,
      workspaceId,
      "project",
      session.identity.projectId,
    );
    if (
      verifyPhysical &&
      (session.identity.workspaceId !== row.rows[0].workspace_id ||
        session.identity.sessionId !== row.rows[0].id ||
        session.identity.projectId !== row.rows[0].project_id ||
        session.identity.profile !== row.rows[0].profile)
    )
      throw new Error("playout_session_integrity");
    if (
      session.identity.workspaceId !== workspaceId ||
      session.identity.sessionId !== sessionId ||
      (projectId && session.identity.projectId !== projectId)
    )
      throw new ApiError(404, "not_found");
    return session;
  }
  private sessionDocument(session: PlayoutExecutionSession) {
    session.revision = next(session.revision);
    this.checkedSession(session);
    const serialized = JSON.stringify(session);
    if (Buffer.byteLength(serialized) > 16_000_000)
      throw new ApiError(413, "payload_too_large");
    return serialized;
  }
  private async saveSession(
    client: PoolClient,
    session: PlayoutExecutionSession,
  ) {
    const serialized = this.sessionDocument(session);
    await client.query(
      "UPDATE v2_authoring.playout_sessions SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
      [session.identity.workspaceId, session.identity.sessionId, serialized],
    );
  }
  /** renderer() has validated and locked this document. This path changes only
   * liveness/revision; keep its immutable snapshots in PostgreSQL instead of
   * parsing, hashing and sending both complete snapshots back on every sync.
   */
  private async saveRendererHeartbeat(
    client: PoolClient,
    session: PlayoutExecutionSession,
  ) {
    session.revision = next(session.revision);
    await client.query(
      `UPDATE v2_authoring.playout_sessions SET document=
       jsonb_set(jsonb_set(document,'{revision}',to_jsonb($3::bigint)),
         '{renderer,lastSeenAtMs}',to_jsonb($4::bigint))
       WHERE workspace_id=$1 AND id=$2`,
      [
        session.identity.workspaceId,
        session.identity.sessionId,
        session.revision,
        session.renderer?.lastSeenAtMs,
      ],
    );
  }
  private async readCommand(
    client: PoolClient,
    session: PlayoutExecutionSession,
    id: string,
  ) {
    const row = await client.query<{ document: unknown }>(
      "SELECT document FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1 AND session_id=$2 AND id=$3",
      [session.identity.workspaceId, session.identity.sessionId, id],
    );
    if (!row.rows[0]) throw new ApiError(404, "not_found");
    const command = playoutExecutionCommandSchema.parse(row.rows[0].document);
    if (
      command.id !== id ||
      command.snapshotHash !== hashParsedSnapshot(command.snapshot) ||
      command.snapshot.workspaceId !== session.identity.workspaceId ||
      command.snapshot.projectId !== session.identity.projectId ||
      command.snapshot.profile !== session.identity.profile
    )
      throw new Error("playout_command_integrity");
    return command;
  }
  private async saveCommand(
    client: PoolClient,
    session: PlayoutExecutionSession,
    command: PlayoutExecutionCommand,
  ) {
    playoutExecutionCommandSchema.parse(command);
    await client.query(
      "UPDATE v2_authoring.playout_execution_commands SET document=$4::jsonb WHERE workspace_id=$1 AND session_id=$2 AND id=$3",
      [
        session.identity.workspaceId,
        session.identity.sessionId,
        command.id,
        JSON.stringify(command),
      ],
    );
  }
  private async cancelPending(
    client: PoolClient,
    session: PlayoutExecutionSession,
    reason: string,
  ) {
    if (!session.pendingCommandId) return;
    const pending = await this.readCommand(
      client,
      session,
      session.pendingCommandId,
    );
    pending.status = "unconfirmed";
    pending.reason = reason;
    await this.saveCommand(client, session, pending);
    // Same-boot commit may have happened before an ACK was lost. Retain that
    // candidate as reconciliation evidence, without permitting another commit.
    if (
      reason !== "superseded_by_cut" &&
      reason !== "renderer_restarted" &&
      reason !== "output_invalid" &&
      pending.readyAtMs !== null &&
      pending.rendererBootId === session.renderer?.bootId &&
      pending.rendererGeneration === session.renderer.generation
    ) {
      session.reconciliationRequired = true;
      if (session.renderer) session.renderer.restored = false;
      return;
    }
    session.pendingCommandId = null;
    session.desired = {
      hash: session.observed.hash,
      snapshot: structuredClone(session.observed.snapshot),
    };
    session.reconciliationRequired = true;
    if (session.renderer) session.renderer.restored = false;
  }
  private async controller(
    client: PoolClient,
    session: PlayoutExecutionSession,
    actorId: string,
    controllerId: string,
    authorityRevision: number,
    create = false,
    readClock = false,
  ) {
    const row = await client.query<Controller & { now_ms?: string }>(
      `SELECT actor_id,authority_revision${readClock ? ",floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS now_ms" : ""} FROM v2_authoring.playout_controllers WHERE workspace_id=$1 AND session_id=$2 AND id=$3`,
      [session.identity.workspaceId, session.identity.sessionId, controllerId],
    );
    if (!row.rows[0] && create) {
      await client.query(
        "INSERT INTO v2_authoring.playout_controllers(workspace_id,session_id,id,actor_id,authority_revision) VALUES($1,$2,$3,$4,$5)",
        [
          session.identity.workspaceId,
          session.identity.sessionId,
          controllerId,
          actorId,
          authorityRevision,
        ],
      );
      return 0;
    }
    if (
      !row.rows[0] ||
      row.rows[0].actor_id !== actorId ||
      Number(row.rows[0].authority_revision) !== authorityRevision
    )
      throw new ApiError(403, "forbidden");
    return readClock ? Number(row.rows[0].now_ms) : 0;
  }
  private leaseGuard(
    session: PlayoutExecutionSession,
    actorId: string,
    controllerId: string,
    epoch: number,
    nowMs: number,
  ) {
    try {
      assertPlayoutLease(session.lease, {
        holder: { actorId, controllerId },
        expectedEpoch: epoch,
        nowMs,
      });
    } catch (error) {
      this.leaseError(error);
    }
  }
  private leaseError(error: unknown): never {
    const code = error instanceof Error ? error.message : "";
    if (code === "playout_lease_expired")
      throw new ApiError(409, "playout_lease_expired");
    if (code === "playout_lease_busy")
      throw new ApiError(409, "playout_lease_busy");
    throw new ApiError(409, "playout_lease_fenced");
  }
  private async write<T>(
    scope: WorkspaceScope,
    action: string,
    key: string,
    targetId: string,
    payload: unknown,
    change: (
      client: PoolClient,
      authorityRevision: number,
      revisions: Map<string, number>,
    ) => Promise<Change<T>>,
    members: string[] = [],
  ) {
    const hash = secretHash(canonicalJson({ targetId, payload }));
    const identity = [scope.workspaceId, scope.actorId, action, key];
    return transaction(this.pool, async (client) => {
      const { revisions } = await this.qualified(client, scope.workspaceId, [
        scope.actorId,
        ...members,
      ]);
      const runId = z
        .object({ automationRunId: resourceId.optional() })
        .parse(payload).automationRunId;
      let automation: AutomationPlayoutContext | undefined;
      if (runId) {
        automation =
          action === "playout.session.create"
            ? { runId, projectId: targetId }
            : {
                runId,
                projectId: (
                  await this.readSession(client, scope.workspaceId, targetId)
                ).identity.projectId,
                sessionId: targetId,
              };
        const stopping =
          action === "playout.session.execute" &&
          ["out", "cut"].includes(
            playoutExecuteSchema.parse(payload).command.kind,
          );
        await assertAutomationPlayout(
          client,
          scope,
          automation,
          action === "playout.session.lease" || stopping,
        );
      }
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [canonicalJson(identity)],
      );
      const prior = await client.query<{ request_hash: string; result: T }>(
        "SELECT request_hash,result FROM v2_authoring.operations WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4",
        identity,
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        return prior.rows[0].result;
      }
      const changed = await change(
        client,
        revisions.get(scope.actorId) ?? 0,
        revisions,
      );
      if (!automation) {
        // Receipt and audit remain in this transaction and commit together.
        // The CTE dependency preserves the audit foreign key with one exchange.
        await client.query(
          `WITH receipt AS (
            INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result)
            VALUES($1,$2,$3,$4,$5,$6::jsonb) RETURNING workspace_id,actor_id,action,key
          ) INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections)
            SELECT workspace_id,actor_id,action,key,$7,$8,$9,$10 FROM receipt`,
          [
            ...identity,
            hash,
            JSON.stringify(changed.result),
            targetId,
            changed.beforeRevision,
            changed.afterRevision,
            changed.sections,
          ],
        );
        return changed.result;
      }
      await client.query(
        "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
        [...identity, hash, JSON.stringify(changed.result)],
      );
      if (automation)
        await recordAutomationPlayout(
          client,
          scope,
          automation,
          action,
          key,
          hash,
          changed.result,
        );
      await client.query(
        "INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [
          ...identity,
          targetId,
          changed.beforeRevision,
          changed.afterRevision,
          changed.sections,
        ],
      );
      return changed.result;
    });
  }
  async operation(scope: WorkspaceScope, action: string, key: string) {
    const receipt = await new ManagementOperations(this.pool, [
      "draft.read",
      "playout.rehearse",
    ]).operation(
      scope,
      playoutSessionOperationActionSchema.parse(action),
      operationKey.parse(key),
    );
    const checked = playoutSessionReceiptSchema.safeParse(receipt);
    if (!checked.success) throw Error("playout_session_receipt_integrity");
    return checked.data;
  }
  async create(
    scope: WorkspaceScope,
    projectId: string,
    key: string,
    value: unknown,
  ) {
    const request = createPlayoutSessionSchema.parse(value);
    const kind = request.kind ?? "rehearsal";
    if (request.automationRunId && kind !== "rehearsal")
      throw new ApiError(403, "forbidden");
    const result = await this.write(
      scope,
      "playout.session.create",
      key,
      projectId,
      request,
      async (client) => {
        // A project advisory lock serializes the initial session before a row exists.
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [canonicalJson(["playout-session", scope.workspaceId, projectId])],
        );
        await assertResourceActive(
          client,
          scope.workspaceId,
          "project",
          projectId,
        );
        const existing = await client.query<{ id: string; document: unknown }>(
          "SELECT id,document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND project_id=$2 AND NOT retired ORDER BY id FOR UPDATE",
          [scope.workspaceId, projectId],
        );
        const current = existing.rows[0];
        if (current) {
          const session = await this.readSession(
            client,
            scope.workspaceId,
            current.id,
            false,
            projectId,
          );
          if (session.identity.profile !== request.profile)
            throw new ApiError(409, "playout_session_busy");
          if (request.automationRunId && session.identity.kind !== "rehearsal")
            throw new ApiError(409, "playout_session_busy");
          return {
            result: { sessionId: session.identity.sessionId },
            beforeRevision: session.revision,
            afterRevision: session.revision,
            sections: ["session.join-existing"],
          };
        }
        const row = await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2 FOR SHARE",
          [scope.workspaceId, projectId],
        );
        if (!row.rows[0]) throw new ApiError(404, "not_found");
        const project = playoutProjectSchema.parse(row.rows[0].document);
        if (project.revision !== request.expectedRevision)
          throw new ApiError(409, "revision_conflict", project.revision);
        const sequence = project.sequences[0];
        if (!sequence) throw new ApiError(422, "timeline_invalid");
        const now = await this.now(client);
        const snapshot = createPlayoutOutputSnapshot({
          workspaceId: scope.workspaceId,
          projectId,
          profile: request.profile,
        });
        const hash = hashSnapshot(snapshot);
        const session: PlayoutExecutionSession = {
          identity: {
            workspaceId: scope.workspaceId,
            projectId,
            sessionId: randomUUID(),
            runId: randomUUID(),
            outputId: randomUUID(),
            profile: request.profile,
            kind,
            bindingRevision: 1,
          },
          revision: 1,
          sequence: 0,
          progress: 0,
          lease: createPlayoutLease(),
          controlRequests: [],
          armedSequence: {
            id: sequence.id,
            revision: sequence.revision,
            projectRevision: project.revision,
          },
          desired: { hash, snapshot },
          observed: {
            hash,
            snapshot: structuredClone(snapshot),
            sequence: 0,
            bootId: null,
            confirmedAtMs: null,
          },
          pendingCommandId: null,
          reconciliationRequired: false,
          renderer: null,
          createdAtMs: now,
        };
        this.checkedSession(session);
        await client.query(
          "INSERT INTO v2_authoring.playout_sessions(workspace_id,project_id,id,profile,document) VALUES($1,$2,$3,$4,$5::jsonb)",
          [
            scope.workspaceId,
            projectId,
            session.identity.sessionId,
            request.profile,
            JSON.stringify(session),
          ],
        );
        return {
          result: { sessionId: session.identity.sessionId },
          beforeRevision: null,
          afterRevision: 1,
          sections: ["session.create"],
        };
      },
    );
    return this.get(scope, projectId, result.sessionId);
  }
  get(scope: WorkspaceScope, projectId: string, sessionId: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      return {
        session: await this.readSession(
          client,
          scope.workspaceId,
          sessionId,
          false,
          projectId,
        ),
        serverNowMs: await this.now(client),
      };
    });
  }
  list(scope: WorkspaceScope, projectId: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const rows = await client.query<{ document: unknown }>(
        "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND project_id=$2 AND NOT retired",
        [scope.workspaceId, projectId],
      );
      return {
        sessions: rows.rows.map((row) => this.checkedSession(row.document)),
        serverNowMs: await this.now(client),
      };
    });
  }
  controllers(scope: WorkspaceScope, projectId: string, sessionId: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const session = await this.readSession(
        client,
        scope.workspaceId,
        sessionId,
        false,
        projectId,
      );
      const nowMs = await this.now(client);
      const rows = await client.query<{
        id: string;
        actor_id: string;
        actor_label: string | null;
        capabilities: string[];
        authority_revision: string | number;
        controller_revision: string | number;
        last_seen_at_ms: string | number;
      }>(
        `SELECT c.id,c.actor_id,m.actor_label,${effectiveCapabilitiesSql("m")} AS capabilities,m.authority_revision,c.authority_revision AS controller_revision,c.last_seen_at_ms
         FROM v2_authoring.playout_controllers c JOIN v2_authoring.memberships m ON m.workspace_id=c.workspace_id AND m.actor_id=c.actor_id
         WHERE c.workspace_id=$1 AND c.session_id=$2 ORDER BY c.id LIMIT 100`,
        [scope.workspaceId, sessionId],
      );
      return {
        controllers: rows.rows.map((row) => ({
          controllerId: row.id,
          actorId: row.actor_id,
          label: row.actor_label || row.actor_id,
          qualified:
            row.capabilities.includes("draft.read") &&
            row.capabilities.includes("playout.rehearse") &&
            Number(row.authority_revision) === Number(row.controller_revision),
          lastSeenAtMs: Number(row.last_seen_at_ms),
          role:
            session.lease.holder?.controllerId === row.id &&
            session.lease.holder.actorId === row.actor_id &&
            (session.lease.expiresAtMs ?? 0) > nowMs &&
            Number(row.authority_revision) ===
              Number(row.controller_revision) &&
            row.capabilities.includes("playout.rehearse")
              ? "main"
              : "backup",
        })),
      };
    });
  }
  async lease(
    scope: WorkspaceScope,
    projectId: string,
    sessionId: string,
    key: string,
    value: unknown,
    outputGrantId?: string,
  ) {
    if (!outputGrantId && key.startsWith("output-control-"))
      throw new ApiError(403, "forbidden");
    const request = playoutExecutionLeaseRequestSchema.parse(value);
    const target = request.targetControllerId
      ? (
          await this.pool.query<Controller>(
            "SELECT actor_id,authority_revision FROM v2_authoring.playout_controllers WHERE workspace_id=$1 AND session_id=$2 AND id=$3",
            [scope.workspaceId, sessionId, request.targetControllerId],
          )
        ).rows[0]
      : undefined;
    if (request.targetControllerId && !target)
      throw new ApiError(422, "assignee_unavailable");
    await this.write(
      scope,
      "playout.session.lease",
      key,
      sessionId,
      request,
      async (client, authorityRevision, revisions) => {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [canonicalJson(["playout-session", scope.workspaceId, projectId])],
        );
        const projectSessions = await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND project_id=$2 AND NOT retired ORDER BY id FOR UPDATE",
          [scope.workspaceId, projectId],
        );
        const siblings = projectSessions.rows
          .map((row) => this.checkedSession(row.document))
          .filter((s) => s.identity.sessionId !== sessionId);
        const session = await this.readSession(
          client,
          scope.workspaceId,
          sessionId,
          true,
          projectId,
        );
        const deadline = outputGrantId
          ? await assertOutputControl(
              client,
              scope,
              session,
              outputGrantId,
              request,
            )
          : null;
        const before = session.revision;
        await this.controller(
          client,
          session,
          scope.actorId,
          request.controllerId,
          authorityRevision,
          ["join", "register", "claim", "request"].includes(request.kind),
        );
        const nowMs = await this.now(client);
        await client.query(
          "UPDATE v2_authoring.playout_controllers SET last_seen_at_ms=$4 WHERE workspace_id=$1 AND session_id=$2 AND id=$3",
          [scope.workspaceId, sessionId, request.controllerId, nowMs],
        );
        const assertion = {
          holder: {
            actorId: scope.actorId,
            controllerId: request.controllerId,
          },
          expectedEpoch: request.expectedEpoch ?? 0,
          nowMs,
          ttlMs: LEASE_TTL_MS,
        };
        const oldEpoch = session.lease.epoch;
        try {
          if (
            ["register", "request", "cancel-request"].includes(request.kind)
          ) {
            if (
              request.kind !== "register" &&
              request.expectedEpoch !== session.lease.epoch
            )
              throw new ApiError(409, "playout_lease_fenced");
            const requests = (session.controlRequests ?? []).filter(
              (r) =>
                r.controllerId !== request.controllerId &&
                nowMs - r.requestedAtMs < 60_000,
            );
            if (request.kind === "request") {
              if (
                !session.lease.holder ||
                (session.lease.expiresAtMs ?? 0) <= nowMs
              )
                throw new ApiError(409, "playout_lease_expired");
              requests.push({
                controllerId: request.controllerId,
                actorId: scope.actorId,
                requestedAtMs: nowMs,
              });
            } else if (request.kind === "register") {
              requests.push(
                ...(session.controlRequests ?? []).filter(
                  (r) =>
                    r.controllerId === request.controllerId &&
                    nowMs - r.requestedAtMs < 60_000,
                ),
              );
            }
            session.controlRequests = requests.slice(-100);
          } else if (request.kind === "claim")
            session.lease = claimPlayoutLease(session.lease, assertion);
          else if (request.kind === "join")
            session.lease = joinPlayoutLease(session.lease, {
              holder: assertion.holder,
              nowMs,
              ttlMs: LEASE_TTL_MS,
            }).lease;
          else if (request.kind === "renew")
            session.lease = renewPlayoutLease(session.lease, assertion);
          else if (request.kind === "release")
            session.lease = releasePlayoutLease(session.lease, {
              holder: assertion.holder,
              expectedEpoch: assertion.expectedEpoch,
              nowMs,
            });
          else if (request.kind === "takeover")
            session.lease = takeOverPlayoutLease(session.lease, assertion);
          else {
            if (!target || !request.targetControllerId)
              throw new ApiError(422, "assignee_unavailable");
            await this.controller(
              client,
              session,
              target.actor_id,
              request.targetControllerId,
              revisions.get(target.actor_id) ?? -1,
            );
            const targetPresence = await client.query<{
              last_seen_at_ms: string | number;
            }>(
              `SELECT c.last_seen_at_ms FROM v2_authoring.playout_controllers c JOIN v2_authoring.playout_sessions s
               ON s.workspace_id=c.workspace_id AND s.id=c.session_id
               WHERE s.workspace_id=$1 AND s.project_id=$2 AND c.id=$3 AND c.actor_id=$4
               ORDER BY c.last_seen_at_ms DESC LIMIT 1 FOR SHARE OF c`,
              [
                scope.workspaceId,
                projectId,
                request.targetControllerId,
                target.actor_id,
              ],
            );
            if (
              Number(targetPresence.rows[0]?.last_seen_at_ms ?? 0) <=
              nowMs - PLAYOUT_PRESENCE_TTL_MS
            )
              throw new ApiError(422, "assignee_unavailable");
            session.lease = transferPlayoutLease(session.lease, {
              ...assertion,
              target: {
                actorId: target.actor_id,
                controllerId: request.targetControllerId,
              },
            });
          }
        } catch (error) {
          if (error instanceof ApiError) throw error;
          this.leaseError(error);
        }
        if (deadline !== null && session.lease.expiresAtMs !== null)
          session.lease.expiresAtMs = Math.min(
            session.lease.expiresAtMs,
            deadline,
          );
        if (oldEpoch !== session.lease.epoch)
          await stopOutputGrants(
            client,
            scope.workspaceId,
            sessionId,
            "manual_lease_changed",
          );
        if (oldEpoch !== session.lease.epoch && session.pendingCommandId) {
          const pending = await this.readCommand(
            client,
            session,
            session.pendingCommandId,
          );
          if (pending.action.kind !== "cut" && pending.controlScope !== "html")
            await this.cancelPending(client, session, "lease_changed");
        }
        if (oldEpoch !== session.lease.epoch) session.controlRequests = [];
        for (const sibling of siblings) {
          await this.controller(
            client,
            sibling,
            scope.actorId,
            request.controllerId,
            authorityRevision,
            ["join", "register", "claim", "request"].includes(request.kind),
          );
          if (oldEpoch !== session.lease.epoch) {
            await stopOutputGrants(
              client,
              scope.workspaceId,
              sibling.identity.sessionId,
              "manual_lease_changed",
            );
            if (sibling.pendingCommandId) {
              const pending = await this.readCommand(
                client,
                sibling,
                sibling.pendingCommandId,
              );
              if (
                pending.action.kind !== "cut" &&
                pending.controlScope !== "html"
              )
                await this.cancelPending(client, sibling, "lease_changed");
            }
          }
          sibling.lease = structuredClone(session.lease);
          sibling.controlRequests = structuredClone(
            session.controlRequests ?? [],
          );
          await this.saveSession(client, sibling);
        }
        if (session.lease.epoch !== oldEpoch) delete session.previousModeEpoch;
        await this.saveSession(client, session);
        return {
          result: { sessionId },
          beforeRevision: before,
          afterRevision: session.revision,
          sections: [`lease.${request.kind}`],
        };
      },
      target ? [target.actor_id] : [],
    );
    return this.get(scope, projectId, sessionId);
  }
  async forceStop(
    scope: WorkspaceScope,
    projectId: string,
    sessionId: string,
    key: string,
    value: unknown,
  ) {
    const request = forceStopPlayoutSessionSchema.parse(value);
    await this.write(
      scope,
      "playout.session.force-stop",
      key,
      sessionId,
      request,
      async (client, authorityRevision) => {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [canonicalJson(["playout-session", scope.workspaceId, projectId])],
        );
        const active = await client.query<{ id: string }>(
          "SELECT id FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND project_id=$2 AND NOT retired ORDER BY id FOR UPDATE",
          [scope.workspaceId, projectId],
        );
        // An old tab/receipt must never terminate a newly started session.
        if (active.rows.some((row) => row.id !== sessionId))
          throw new ApiError(409, "playout_lease_fenced");
        const session = await this.readSession(
          client,
          scope.workspaceId,
          sessionId,
          true,
          projectId,
          false,
          true,
        );
        const before = session.revision;
        if (session.forcedStop)
          return {
            result: { sessionId },
            beforeRevision: before,
            afterRevision: before,
            sections: ["session.already-stopped"],
          };
        if (
          !active.rows.length ||
          (session.lease.epoch !== request.expectedEpoch &&
            !(
              session.previousModeEpoch === request.expectedEpoch &&
              session.lease.holder?.actorId === scope.actorId &&
              session.lease.holder.controllerId === request.controllerId
            ))
        )
          throw new ApiError(409, "playout_lease_fenced");
        await this.controller(
          client,
          session,
          scope.actorId,
          request.controllerId,
          authorityRevision,
          true,
        );
        const now = await this.now(client);
        if (session.pendingCommandId) {
          const pending = await this.readCommand(
            client,
            session,
            session.pendingCommandId,
          );
          pending.status = "unconfirmed";
          pending.reason = "force_stopped";
          pending.applyUntilMs = null;
          await this.saveCommand(client, session, pending);
        }
        session.forcedStop = { atMs: now, actorId: scope.actorId };
        session.lease = {
          ...createPlayoutLease(),
          claimed: true,
          epoch: next(session.lease.epoch),
        };
        session.controlRequests = [];
        session.sharedCursor = null;
        delete session.previousModeEpoch;
        session.pendingCommandId = null;
        session.reconciliationRequired = false;
        const blank = cutPlayoutOutputSnapshot(session.desired.snapshot);
        session.desired = { snapshot: blank, hash: hashSnapshot(blank) };
        // Preserve the last actual observation; this is administrative termination,
        // never a fabricated renderer acknowledgement of transparent pixels.
        await this.saveSession(client, session);
        const sessions = await client.query<{ id: string }>(
          "SELECT id FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND project_id=$2 ORDER BY id FOR UPDATE",
          [scope.workspaceId, projectId],
        );
        for (const row of sessions.rows) {
          await stopOutputGrants(
            client,
            scope.workspaceId,
            row.id,
            "force_stopped",
          );
          await client.query(
            "UPDATE v2_authoring.playout_renderer_credentials SET revoked=true WHERE workspace_id=$1 AND session_id=$2",
            [scope.workspaceId, row.id],
          );
          await client.query(
            "UPDATE v2_authoring.playout_renderer_bootstraps SET consumed=true WHERE workspace_id=$1 AND session_id=$2 AND NOT consumed",
            [scope.workspaceId, row.id],
          );
          await client.query(
            "DELETE FROM v2_authoring.playout_renderer_stages WHERE workspace_id=$1 AND session_id=$2",
            [scope.workspaceId, row.id],
          );
        }
        await client.query(
          "UPDATE v2_authoring.playout_sessions SET retired=true WHERE workspace_id=$1 AND project_id=$2",
          [scope.workspaceId, projectId],
        );
        return {
          result: { sessionId },
          beforeRevision: before,
          afterRevision: session.revision,
          sections: ["session.force-stop", "renderer.revoke", "project.retire"],
        };
      },
    );
    return this.get(scope, projectId, sessionId);
  }
  async switchMode(
    scope: WorkspaceScope,
    projectId: string,
    sessionId: string,
    key: string,
    value: unknown,
  ) {
    const request = switchPlayoutModeSchema.parse(value);
    await this.write(
      scope,
      "playout.session.mode",
      key,
      sessionId,
      request,
      async (client, authorityRevision) => {
        const session = await this.readSession(
          client,
          scope.workspaceId,
          sessionId,
          true,
          projectId,
        );
        await this.controller(
          client,
          session,
          scope.actorId,
          request.controllerId,
          authorityRevision,
        );
        this.leaseGuard(
          session,
          scope.actorId,
          request.controllerId,
          request.epoch,
          await this.now(client),
        );
        if (
          session.pendingCommandId ||
          session.reconciliationRequired ||
          session.identity.kind !== request.expectedMode ||
          session.progress !== request.expectedProgress ||
          session.observed.hash !== request.expectedObservedHash
        )
          throw new ApiError(409, "playout_progress_conflict");
        const before = session.revision;
        if (session.identity.kind !== request.kind) {
          await stopOutputGrants(
            client,
            scope.workspaceId,
            sessionId,
            "manual_mode_changed",
          );
          session.identity.kind = request.kind;
          // Fence delayed controls/preparations from the previous mode, keeping
          // the same renderer, output and committed graphic instances.
          session.previousModeEpoch = session.lease.epoch;
          session.lease.epoch = next(session.lease.epoch);
          if (request.kind === "rehearsal")
            session.rehearsalStartSequence = session.progress;
          else delete session.rehearsalStartSequence;
          await this.saveSession(client, session);
        }
        return {
          result: { sessionId },
          beforeRevision: before,
          afterRevision: session.revision,
          sections: ["output.mode"],
        };
      },
    );
    return this.get(scope, projectId, sessionId);
  }
  async shareCursor(
    scope: WorkspaceScope,
    projectId: string,
    sessionId: string,
    key: string,
    value: unknown,
  ) {
    const request = sharePlayoutCursorSchema.parse(value);
    await this.write(
      scope,
      "playout.session.cursor",
      key,
      sessionId,
      request,
      async (client, authorityRevision) => {
        const session = await this.readSession(
          client,
          scope.workspaceId,
          sessionId,
          true,
          projectId,
        );
        await this.controller(
          client,
          session,
          scope.actorId,
          request.controllerId,
          authorityRevision,
        );
        const now = await this.now(client);
        this.leaseGuard(
          session,
          scope.actorId,
          request.controllerId,
          request.epoch,
          now,
        );
        if (
          (session.sharedCursor?.revision ?? 0) !==
          request.expectedCursorRevision
        )
          throw new ApiError(409, "revision_conflict");
        const row = await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2 FOR SHARE",
          [scope.workspaceId, projectId],
        );
        if (!row.rows[0]) throw new ApiError(404, "not_found");
        const project = playoutProjectSchema.parse(row.rows[0].document);
        if (project.revision !== request.expectedRevision)
          throw new ApiError(409, "revision_conflict", project.revision);
        if (!project.sequences.some((item) => item.id === request.sequenceId))
          throw new ApiError(422, "timeline_invalid");
        const before = session.revision;
        session.sharedCursor = {
          revision: next(session.sharedCursor?.revision ?? 0),
          sequenceId: request.sequenceId,
          projectRevision: project.revision,
          gu: request.gu,
          epoch: request.epoch,
          updatedAtMs: now,
        };
        await this.saveSession(client, session);
        return {
          result: { sessionId },
          beforeRevision: before,
          afterRevision: session.revision,
          sections: ["execution.cursor.share"],
        };
      },
    );
    return this.get(scope, projectId, sessionId);
  }
  async arm(
    scope: WorkspaceScope,
    projectId: string,
    sessionId: string,
    key: string,
    value: unknown,
  ) {
    const request = armPlayoutSequenceSchema.parse(value);
    await this.write(
      scope,
      "playout.session.arm",
      key,
      sessionId,
      request,
      async (client, authorityRevision) => {
        const session = await this.readSession(
          client,
          scope.workspaceId,
          sessionId,
          true,
          projectId,
        );
        const before = session.revision;
        await this.controller(
          client,
          session,
          scope.actorId,
          request.controllerId,
          authorityRevision,
        );
        this.leaseGuard(
          session,
          scope.actorId,
          request.controllerId,
          request.epoch,
          await this.now(client),
        );
        if (session.progress !== request.expectedProgress)
          throw new ApiError(409, "playout_progress_conflict");
        if (session.pendingCommandId)
          throw new ApiError(409, "playout_session_busy");
        const row = await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2 FOR SHARE",
          [scope.workspaceId, projectId],
        );
        if (!row.rows[0]) throw new ApiError(404, "not_found");
        const project = playoutProjectSchema.parse(row.rows[0].document);
        if (project.revision !== request.expectedRevision)
          throw new ApiError(409, "revision_conflict", project.revision);
        const sequence = project.sequences.find(
          (item) => item.id === request.sequenceId,
        );
        if (!sequence) throw new ApiError(422, "timeline_invalid");
        session.armedSequence = {
          id: sequence.id,
          revision: sequence.revision,
          projectRevision: project.revision,
        };
        await stopOutputGrants(
          client,
          scope.workspaceId,
          sessionId,
          "manual_sequence_changed",
        );
        await this.saveSession(client, session);
        return {
          result: { sessionId },
          beforeRevision: before,
          afterRevision: session.revision,
          sections: ["execution.sequence.arm"],
        };
      },
    );
    return this.get(scope, projectId, sessionId);
  }
  private async positionSnapshot(
    client: PoolClient,
    session: PlayoutExecutionSession,
    action: { preparationId: string; digest: string },
    baseSnapshot = session.observed.snapshot,
  ) {
    const projectId = session.identity.projectId;
    const baseHash = hashSnapshot(baseSnapshot);
    const row = await client.query<{
      project_document: unknown;
      preparation_document: unknown | null;
    }>(
      `SELECT p.document AS project_document,o.document AS preparation_document
       FROM v2_authoring.playout_preparations p
       LEFT JOIN v2_authoring.playout_output_preparations o
         ON o.workspace_id=p.workspace_id AND o.project_id=p.id AND o.id=$3
       WHERE p.workspace_id=$1 AND p.id=$2 FOR SHARE OF p`,
      [session.identity.workspaceId, projectId, action.preparationId],
    );
    const current = row.rows[0];
    if (!current?.preparation_document) throw new ApiError(404, "not_found");
    return this.positions.resolve(
      [
        session.identity.workspaceId,
        projectId,
        session.identity.profile,
        session.identity.sessionId,
        session.sequence + 1,
        baseHash,
        !!session.renderer?.nativeMotion,
        action.preparationId,
        action.digest,
        current.project_document,
        current.preparation_document,
      ],
      () => {
        const project = playoutProjectSchema.parse(current.project_document);
        const preparation = parsePlayoutOutputPreparation(
          current.preparation_document,
        );
        const candidate = preparation.candidate;
        const sequence = project.sequences.find(
          (item) => item.id === candidate.sequence.id,
        );
        if (
          preparation.digest !==
          sha256(Buffer.from(playoutOutputPreparationPayload(preparation)))
        )
          throw new Error("output_preparation_integrity");
        if (
          candidate.positionGu === undefined ||
          !sequence ||
          candidate.workspaceId !== session.identity.workspaceId ||
          candidate.project.id !== projectId ||
          action.digest !== preparation.digest ||
          candidate.profile !== session.identity.profile ||
          project.revision !== candidate.project.revision ||
          sequence.revision !== candidate.sequence.revision ||
          canonicalJson(
            playoutBlocksAtPosition(sequence, candidate.positionGu).map(
              playoutOutputBlock,
            ),
          ) !== canonicalJson(candidate.layers.map((layer) => layer.block))
        )
          throw new ApiError(409, "playout_preparation_changed");
        if (
          !session.renderer?.nativeMotion &&
          candidate.layers.some((layer) =>
            isNativeMotionPlayoutInput(layer.input),
          )
        )
          throw new ApiError(422, "native_motion_execution_unsupported");
        try {
          return positionPlayoutOutputSnapshot(baseSnapshot, preparation, {
            sessionId: session.identity.sessionId,
            sequence: session.sequence + 1,
          });
        } catch {
          throw new ApiError(422, "timeline_invalid");
        }
      },
    );
  }
  /** Reserve deterministic HTML activation IDs so speculative staging and TAKE agree. */
  private assignTakeExecutionIds(
    session: PlayoutExecutionSession,
    baseSnapshot: PlayoutOutputSnapshot,
    snapshot: PlayoutOutputSnapshot,
    action: Extract<PlayoutExecutionCommand["action"], { kind: "take" }>,
  ) {
    const activationSequence = next(session.sequence);
    for (const [index, layer] of snapshot.layers.entries()) {
      if (!isHtmlPlayoutInput(layer.input)) continue;
      const previous = baseSnapshot.layers.find(
        (item) => item.blockId === layer.blockId,
      );
      if (
        !previous?.executionId ||
        action.targetBlockId === layer.blockId ||
        previous.preparationId !== layer.preparationId
      )
        layer.executionId = `${session.identity.sessionId}:${activationSequence}:${index}`;
      else layer.executionId = previous.executionId;
    }
  }
  /** Same current project/preparation validation for warming and execution. */
  private async preparedSnapshot(
    client: PoolClient,
    session: PlayoutExecutionSession,
    command: Extract<
      PlayoutExecutionCommand["action"],
      { kind: "take" | "update" }
    >,
    baseSnapshot = session.observed.snapshot,
  ) {
    const projectId = session.identity.projectId;
    let snapshot = baseSnapshot;
    let action = command;
    const row = await client.query<{ document: unknown }>(
      "SELECT document FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2 FOR SHARE",
      [session.identity.workspaceId, projectId],
    );
    if (!row.rows[0]) throw new ApiError(404, "not_found");
    const project = playoutProjectSchema.parse(row.rows[0].document);
    const prepRow = await client.query<{ document: unknown }>(
      "SELECT document FROM v2_authoring.playout_output_preparations WHERE workspace_id=$1 AND project_id=$2 AND id=$3",
      [session.identity.workspaceId, projectId, command.preparationId],
    );
    if (!prepRow.rows[0]) throw new ApiError(404, "not_found");
    const preparation = parsePlayoutOutputPreparation(prepRow.rows[0].document);
    // Only a host advertising the native motion lifecycle may execute
    // motion candidates, including a motion ancestor.
    if (
      !session.renderer?.nativeMotion &&
      preparation.candidate.layers.some((layer) =>
        isNativeMotionPlayoutInput(layer.input),
      )
    )
      throw new ApiError(422, "native_motion_execution_unsupported");
    if (
      preparation.digest !==
      sha256(Buffer.from(playoutOutputPreparationPayload(preparation)))
    )
      throw new Error("output_preparation_integrity");
    const sequence = project.sequences.find(
      (item) => item.id === preparation.candidate.sequence.id,
    );
    const block = sequence?.blocks.find(
      (item) => item.id === preparation.candidate.targetBlockId,
    );
    const preparedBlock = preparation.candidate.layers.find(
      (item) => item.block.id === preparation.candidate.targetBlockId,
    )?.block;
    const expectedBlock = block ? playoutOutputBlock(block) : null;
    // HTML PVW may freeze personal values/step. Every structural field,
    // pinned publication, project/sequence revision and digest still match.
    if (
      expectedBlock &&
      preparedBlock &&
      isCuesheetHtml(expectedBlock.usage) &&
      isCuesheetHtml(preparedBlock.usage)
    ) {
      expectedBlock.usage.htmlInputs = preparedBlock.usage.htmlInputs;
      expectedBlock.usage.htmlStep = preparedBlock.usage.htmlStep;
    }
    if (
      preparation.candidate.positionGu !== undefined ||
      preparation.candidate.targetBlockId === null ||
      (command.targetBlockId !== undefined &&
        command.targetBlockId !== preparation.candidate.targetBlockId) ||
      command.digest !== preparation.digest ||
      preparation.candidate.profile !== session.identity.profile ||
      project.revision !== preparation.candidate.project.revision ||
      sequence?.revision !== preparation.candidate.sequence.revision ||
      (command.kind === "take" &&
        block?.schedulingMode !== "manual" &&
        session.armedSequence.id !== sequence?.id) ||
      !block ||
      canonicalJson(expectedBlock) !== canonicalJson(preparedBlock)
    )
      throw new ApiError(409, "playout_preparation_changed");
    action = {
      ...command,
      targetBlockId: preparation.candidate.targetBlockId,
    };
    try {
      snapshot =
        command.kind === "update"
          ? updatePlayoutOutputSnapshot(baseSnapshot, preparation, {
              applyHtmlStep: command.applyHtmlStep,
            })
          : takePlayoutOutputSnapshot(baseSnapshot, preparation, {
              retireBlockIds: command.retireBlockIds,
              paintOrder: command.paintOrder,
            });
    } catch {
      throw new ApiError(422, "timeline_invalid");
    }
    if (action.kind === "take")
      this.assignTakeExecutionIds(session, baseSnapshot, snapshot, action);
    return { snapshot, action };
  }
  private async warmSnapshot(
    client: PoolClient,
    session: PlayoutExecutionSession,
    action: PlayoutWarmAction,
  ) {
    if (action.kind === "position")
      return this.positionSnapshot(client, session, action);
    if (action.kind === "take" || action.kind === "update")
      return (await this.preparedSnapshot(client, session, action)).snapshot;
    try {
      return action.kind === "next"
        ? nextPlayoutOutputSnapshot(
            session.observed.snapshot,
            action.blockId,
            action.expectedStep,
          )
        : outPlayoutOutputSnapshot(session.observed.snapshot, action.blockId);
    } catch {
      throw new ApiError(409, "playout_progress_conflict");
    }
  }
  async stage(
    scope: WorkspaceScope,
    projectId: string,
    sessionId: string,
    value: unknown,
  ) {
    const request = playoutStageRequestSchema.parse(value);
    return transaction(this.pool, async (client) => {
      const { revisions } = await this.qualified(client, scope.workspaceId, [
        scope.actorId,
      ]);
      const authorityRevision = revisions.get(scope.actorId);
      if (authorityRevision === undefined) throw new ApiError(403, "forbidden");
      const session = await this.readSession(
        client,
        scope.workspaceId,
        sessionId,
        true,
        projectId,
      );
      await this.controller(
        client,
        session,
        scope.actorId,
        request.controllerId,
        authorityRevision,
      );
      this.leaseGuard(
        session,
        scope.actorId,
        request.controllerId,
        request.epoch,
        await this.now(client),
      );
      if (
        session.pendingCommandId ||
        session.reconciliationRequired ||
        !session.renderer?.restored
      )
        throw new ApiError(409, "playout_session_busy");
      if (
        request.expectedProgress !== session.progress ||
        request.expectedObservedHash !== session.observed.hash
      )
        throw new ApiError(409, "playout_progress_conflict");
      const previous = await client.query<{
        document: { epoch: number; selection: number };
      }>(
        "SELECT document FROM v2_authoring.playout_renderer_stages WHERE workspace_id=$1 AND session_id=$2",
        [scope.workspaceId, sessionId],
      );
      const old = previous.rows[0]?.document;
      // A cancelled HTTP request can still commit. Selection order, not arrival
      // order, decides which speculative candidate the renderer receives.
      if (old?.epoch === request.epoch && old.selection >= request.selection)
        return { staged: false };
      const action: PlayoutWarmAction = request.action ?? {
        kind: "position",
        preparationId: request.preparationId,
        digest: request.digest,
      };
      if (
        (action.kind === "position" ||
          action.kind === "take" ||
          action.kind === "update") &&
        (action.preparationId !== request.preparationId ||
          action.digest !== request.digest)
      )
        throw new ApiError(409, "playout_preparation_changed");
      const snapshot = await this.warmSnapshot(client, session, action);
      const document = {
        ...request,
        actorId: scope.actorId,
        authorityRevision,
        bootId: session.renderer.bootId,
        generation: session.renderer.generation,
        stage: {
          ...(request.action ? { action } : {}),
          preparationId: request.preparationId,
          digest: request.digest,
          snapshotHash: hashSnapshot(snapshot),
          snapshot,
        },
      };
      await client.query(
        "INSERT INTO v2_authoring.playout_renderer_stages(workspace_id,session_id,document) VALUES($1,$2,$3::jsonb) ON CONFLICT(workspace_id,session_id) DO UPDATE SET document=EXCLUDED.document",
        [scope.workspaceId, sessionId, JSON.stringify(document)],
      );
      return { staged: true };
    });
  }
  private async rendererStage(
    client: PoolClient,
    session: PlayoutExecutionSession,
    acceptedCommand?: PlayoutExecutionCommand,
    candidate?: Pick<PlayoutExecutionCommand, "snapshotHash" | "action">,
  ) {
    return (
      (
        await this.readRendererStage(
          client,
          session,
          acceptedCommand,
          candidate,
        )
      )?.stage ?? null
    );
  }
  private async readRendererStage(
    client: PoolClient,
    session: PlayoutExecutionSession,
    acceptedCommand?: PlayoutExecutionCommand,
    candidate?: Pick<PlayoutExecutionCommand, "snapshotHash" | "action">,
  ) {
    if (
      (session.pendingCommandId && !acceptedCommand) ||
      session.reconciliationRequired ||
      !session.renderer?.restored
    )
      return null;
    const row = await client.query<{ document: unknown; now_ms: string }>(
      `WITH current_stage AS MATERIALIZED (
       SELECT s.document FROM v2_authoring.playout_renderer_stages s
       JOIN v2_authoring.memberships m ON m.workspace_id=s.workspace_id AND m.actor_id=s.document->>'actorId'
       JOIN v2_authoring.playout_controllers c ON c.workspace_id=s.workspace_id AND c.session_id=s.session_id AND c.id=s.document->>'controllerId'
       WHERE s.workspace_id=$1 AND s.session_id=$2
       AND ${playoutEligibilitySql("m")}
       AND m.authority_revision=(s.document->>'authorityRevision')::bigint
       AND c.authority_revision=m.authority_revision AND c.actor_id=m.actor_id)
       SELECT document,floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS now_ms
       FROM current_stage`,
      [session.identity.workspaceId, session.identity.sessionId],
    );
    if (!row.rows[0]) return null;
    // The session/member locks precede this query. Sample the DB clock after
    // the stage/authority read in the same exchange; keep it with this result.
    const checkedAtMs = Number(row.rows[0].now_ms);
    const value = playoutStageRequestSchema
      .extend({
        actorId: resourceId,
        authorityRevision: z.number(),
        bootId: resourceId,
        generation: z.number(),
        stage: playoutRendererStageSchema,
      })
      .parse(row.rows[0].document);
    if (
      value.epoch !== session.lease.epoch ||
      value.actorId !== session.lease.holder?.actorId ||
      value.controllerId !== session.lease.holder?.controllerId ||
      (session.lease.expiresAtMs ?? 0) <= checkedAtMs ||
      value.expectedProgress !== session.progress ||
      value.expectedObservedHash !== session.observed.hash ||
      value.bootId !== session.renderer.bootId ||
      value.generation !== session.renderer.generation
    )
      return null;
    if (candidate) {
      // execute already constructed and validated this exact candidate under
      // the session lock; keep the authority/epoch/boot checks above.
      if (
        value.stage.snapshotHash !== candidate.snapshotHash ||
        canonicalJson(
          value.stage.action ?? {
            kind: "position",
            preparationId: value.stage.preparationId,
            digest: value.stage.digest,
          },
        ) !== canonicalJson(candidate.action)
      )
        return null;
      return { stage: value.stage, checkedAtMs };
    }
    if (acceptedCommand) {
      // The accepted command already contains the validated immutable snapshot.
      // Match the exact prepared frame instead of rebuilding it from the now
      // editable project. Current execution authority is checked by pendingValid.
      if (
        session.pendingCommandId !== acceptedCommand.id ||
        value.stage.snapshotHash !== acceptedCommand.snapshotHash ||
        canonicalJson(
          value.stage.action ?? {
            kind: "position",
            preparationId: value.stage.preparationId,
            digest: value.stage.digest,
          },
        ) !== canonicalJson(acceptedCommand.action)
      )
        return null;
      return { stage: value.stage, checkedAtMs };
    }
    // Revalidate project revision and candidate inputs before exposing it or
    // its assets. No speculative preparation is an execution authorization.
    try {
      const snapshot = await this.warmSnapshot(
        client,
        session,
        value.action ?? {
          kind: "position",
          preparationId: value.preparationId,
          digest: value.digest,
        },
      );
      if (hashSnapshot(snapshot) !== value.stage.snapshotHash) return null;
    } catch (error) {
      if (error instanceof ApiError && [404, 409, 422].includes(error.status))
        return null;
      throw error;
    }
    return { stage: value.stage, checkedAtMs };
  }
  async stageReady(token: string, value: unknown) {
    const report = playoutStageReadySchema.parse(value);
    return this.renderer(token, async (client, session) => {
      this.reportIdentity(session, report);
      const stage = await this.rendererStage(client, session);
      if (
        !stage ||
        stage.preparationId !== report.preparationId ||
        stage.digest !== report.digest ||
        stage.snapshotHash !== report.snapshotHash ||
        canonicalJson(
          stage.action ?? {
            kind: "position",
            preparationId: stage.preparationId,
            digest: stage.digest,
          },
        ) !==
          canonicalJson(
            report.action ?? {
              kind: "position",
              preparationId: report.preparationId,
              digest: report.digest,
            },
          )
      )
        throw new ApiError(409, "playout_preparation_changed");
      if (stage.readyAtMs == null)
        await client.query(
          "UPDATE v2_authoring.playout_renderer_stages SET document=jsonb_set(document,'{stage,readyAtMs}',to_jsonb($3::bigint)) WHERE workspace_id=$1 AND session_id=$2",
          [
            session.identity.workspaceId,
            session.identity.sessionId,
            await this.now(client),
          ],
        );
      return { staged: true };
    });
  }
  private async issuePermit(
    client: PoolClient,
    session: PlayoutExecutionSession,
    command: PlayoutExecutionCommand,
    now: number,
  ) {
    if (!session.renderer) throw new ApiError(409, "playout_renderer_fenced");
    command.rendererBootId = session.renderer.bootId;
    command.rendererGeneration = session.renderer.generation;
    command.readyAtMs = now;
    command.applyUntilMs =
      command.action.kind === "cut"
        ? now + MAX_COMMAND_TTL_MS
        : command.controlScope === "html"
          ? command.expiresAtMs
          : Math.min(command.expiresAtMs, session.lease.expiresAtMs ?? now);
    command.status = "preparing";
    await this.saveCommand(client, session, command);
    return { serverNowMs: now, validUntilMs: command.applyUntilMs };
  }
  async execute(
    scope: WorkspaceScope,
    projectId: string,
    sessionId: string,
    key: string,
    value: unknown,
    approval?: ApprovalAttempt,
    output?: OutputAttempt,
  ) {
    if (!output && key.startsWith("output-job-"))
      throw new ApiError(403, "forbidden");
    if (!approval && key.startsWith("approval-"))
      throw new ApiError(403, "forbidden");
    const request = playoutExecuteSchema.parse(value);
    if (request.supersedeCommandId && !request.supersedePending)
      throw new ApiError(400, "invalid_request");
    let accepted:
      | { session: PlayoutExecutionSession; command: PlayoutExecutionCommand }
      | undefined;
    const result = await this.write(
      scope,
      "playout.session.execute",
      key,
      sessionId,
      request,
      async (client, authorityRevision) => {
        const session = await this.readSession(
          client,
          scope.workspaceId,
          sessionId,
          true,
          projectId,
        );
        if (approval)
          await assertApprovalExecution(
            client,
            scope,
            projectId,
            sessionId,
            key,
            request,
            approval,
          );
        const before = session.revision;
        // Sample database time only after the session row lock is held. The
        // controller read has no row lock wait; do not use transaction/start time.
        const nowMs = await this.controller(
          client,
          session,
          scope.actorId,
          request.controllerId,
          authorityRevision,
          false,
          true,
        );
        const cutAcrossMode =
          request.command.kind === "cut" &&
          session.previousModeEpoch === request.epoch;
        const timelineOnly =
          ["position", "whiteboard", "cut"].includes(request.command.kind) ||
          !!output ||
          !!approval ||
          !!request.automationRunId;
        if (timelineOnly)
          this.leaseGuard(
            session,
            scope.actorId,
            request.controllerId,
            cutAcrossMode ? session.lease.epoch : request.epoch,
            nowMs,
          );
        if (
          request.expiresAtMs <= nowMs ||
          request.expiresAtMs > nowMs + MAX_COMMAND_TTL_MS
        )
          throw new ApiError(409, "playout_command_expired");
        const isCut = request.command.kind === "cut";
        if (
          request.command.kind === "cut" &&
          request.command.resetRehearsal &&
          session.identity.kind !== "rehearsal"
        )
          throw new ApiError(400, "invalid_request");
        if (!isCut && request.expectedProjectRevision !== undefined) {
          const row = await client.query<{ document: unknown }>(
            "SELECT document FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2 FOR SHARE",
            [scope.workspaceId, projectId],
          );
          if (!row.rows[0]) throw new ApiError(404, "not_found");
          const project = playoutProjectSchema.parse(row.rows[0].document);
          if (project.revision !== request.expectedProjectRevision)
            throw new ApiError(409, "revision_conflict", project.revision);
        }
        // CUT explicitly stops this session's whole output. A stale progress
        // view must not block it while this exact qualified main still holds
        // the lease. Option 3 interactive interrupts may supersede a pending
        // non-CUT command only when the causal basis matches.
        if (
          !isCut &&
          request.supersedePending &&
          (output || approval || request.automationRunId)
        )
          throw new ApiError(400, "invalid_request");
        if (!isCut && session.reconciliationRequired)
          throw new ApiError(409, "playout_reconciliation_required");
        if (
          !isCut &&
          (!session.renderer?.restored ||
            nowMs - (session.observed.confirmedAtMs ?? 0) > OBSERVATION_TTL_MS)
        )
          throw new ApiError(409, "playout_renderer_not_ready");
        let baseSnapshot = session.observed.snapshot;
        let supersededPending: PlayoutExecutionCommand | null = null;
        if (!isCut) {
          if (request.supersedePending) {
            if (session.pendingCommandId) {
              const pending = await this.readCommand(
                client,
                session,
                session.pendingCommandId,
              );
              if (
                pending.action.kind === "cut" ||
                pending.status === "unconfirmed"
              )
                throw new ApiError(409, "playout_session_busy");
              if (
                request.expectedProgress !== session.progress ||
                request.expectedObservedHash !== session.observed.hash ||
                (request.supersedeCommandId !== undefined &&
                  request.supersedeCommandId !== pending.id)
              )
                throw new ApiError(409, "playout_progress_conflict");
              supersededPending = pending;
              baseSnapshot = session.desired.snapshot;
            } else if (
              request.expectedProgress === session.progress &&
              request.expectedObservedHash === session.observed.hash
            ) {
              baseSnapshot = session.observed.snapshot;
            } else if (request.supersedeCommandId) {
              const prior = await client.query<{ document: unknown }>(
                "SELECT document FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1 AND session_id=$2 AND id=$3",
                [scope.workspaceId, sessionId, request.supersedeCommandId],
              );
              const priorCommand = prior.rows[0]
                ? playoutExecutionCommandSchema.parse(prior.rows[0].document)
                : null;
              if (
                priorCommand?.status !== "applied" ||
                priorCommand.sequence !== session.progress ||
                priorCommand.snapshotHash !== session.observed.hash ||
                request.expectedProgress >= session.progress
              )
                throw new ApiError(409, "playout_progress_conflict");
              baseSnapshot = session.observed.snapshot;
            } else {
              throw new ApiError(409, "playout_progress_conflict");
            }
          } else {
            if (
              request.expectedProgress !== session.progress ||
              request.expectedObservedHash !== session.observed.hash
            )
              throw new ApiError(409, "playout_progress_conflict");
            if (session.pendingCommandId)
              throw new ApiError(409, "playout_session_busy");
          }
        }
        let snapshot = baseSnapshot;
        if (
          !isCut &&
          !session.renderer?.nativeMotion &&
          snapshot.layers.some((layer) =>
            isNativeMotionPlayoutInput(layer.input),
          )
        )
          throw new ApiError(422, "native_motion_execution_unsupported");
        let action = request.command;
        if (request.command.kind === "position") {
          snapshot = await this.positionSnapshot(
            client,
            session,
            request.command,
            baseSnapshot,
          );
        } else if (
          request.command.kind === "take" ||
          request.command.kind === "update"
        ) {
          ({ snapshot, action } = await this.preparedSnapshot(
            client,
            session,
            request.command,
            baseSnapshot,
          ));
        } else if (request.command.kind === "whiteboard") {
          try {
            const next = editWhiteboardOutput(
              snapshot.whiteboard,
              request.command.change,
              randomUUID(),
            );
            snapshot = { ...snapshot };
            if (next) snapshot.whiteboard = next;
            else delete snapshot.whiteboard;
          } catch {
            throw new ApiError(409, "playout_progress_conflict");
          }
        } else if (request.command.kind === "html-control") {
          try {
            snapshot = controlHtmlPlayoutSnapshot(
              snapshot,
              request.command,
              nowMs,
            );
          } catch (cause) {
            throw new ApiError(
              409,
              cause instanceof Error &&
                cause.message === "playout_html_target_changed"
                ? "playout_progress_conflict"
                : "timeline_invalid",
            );
          }
        } else if (request.command.kind === "next") {
          const nextBlockId = request.command.blockId;
          const activeMotion = baseSnapshot.layers.find(
            (layer) => layer.blockId === nextBlockId,
          );
          if (
            activeMotion &&
            isNativeMotionPlayoutInput(activeMotion.input) &&
            !request.command.interruptPlaying
          ) {
            const sample = session.observed.motion?.find(
              (sample) => sample.blockId === activeMotion.blockId,
            );
            const motionInput = activeMotion.input;
            const duration = motionDuration(
              motionInput.program.motion.steps.find(
                (step) => step.id === motionInput.step,
              ),
            );
            if (!sample || sample.playing || sample.timeMs < duration)
              throw new ApiError(409, "playout_session_busy");
          }
          try {
            snapshot = nextPlayoutOutputSnapshot(
              snapshot,
              request.command.blockId,
              request.command.expectedStep,
            );
          } catch (cause) {
            throw new ApiError(
              cause instanceof Error &&
                cause.message === "playout_next_step_conflict"
                ? 409
                : 422,
              cause instanceof Error &&
                cause.message === "playout_next_step_conflict"
                ? "playout_progress_conflict"
                : "timeline_invalid",
            );
          }
        } else if (request.command.kind === "out") {
          try {
            snapshot = outPlayoutOutputSnapshot(
              snapshot,
              request.command.blockId,
            );
          } catch {
            throw new ApiError(422, "timeline_invalid");
          }
        } else {
          await this.cancelPending(client, session, "superseded_by_cut");
          snapshot = cutPlayoutOutputSnapshot(snapshot);
        }
        if (
          !isCut &&
          request.command.kind !== "whiteboard" &&
          baseSnapshot.whiteboard
        )
          snapshot = {
            ...snapshot,
            whiteboard: baseSnapshot.whiteboard,
          };
        const independentHtml =
          !output &&
          !approval &&
          !request.automationRunId &&
          isIndependentHtmlPlayoutChange(baseSnapshot, snapshot, action);
        if (
          (!independentHtml ||
            (supersededPending !== null &&
              supersededPending.controlScope !== "html")) &&
          !timelineOnly
        )
          this.leaseGuard(
            session,
            scope.actorId,
            request.controllerId,
            cutAcrossMode ? session.lease.epoch : request.epoch,
            nowMs,
          );
        const outputAuthority = output
          ? await guardOutputCommand(
              client,
              scope,
              session,
              key,
              request,
              snapshot,
              output,
            )
          : null;
        if (
          outputAuthority &&
          outputAuthority.expiresAtMs <= (await this.now(client))
        )
          throw new ApiError(409, "automation_output_inactive");
        if (!output && !independentHtml)
          await stopOutputGrants(
            client,
            scope.workspaceId,
            sessionId,
            "manual_output_command",
          );
        const alertExpiresAtMs = await checkOutputAlerts(
          client,
          scope.workspaceId,
          commandAlertLayers(action, snapshot, baseSnapshot),
        );
        if (supersededPending) {
          supersededPending.status = "unconfirmed";
          supersededPending.reason = "superseded_by_command";
          await this.saveCommand(client, session, supersededPending);
        }
        const snapshotHash = hashSnapshot(snapshot);
        if (
          session.renderer?.localPrepared &&
          !isCut &&
          !["whiteboard", "html-control"].includes(action.kind)
        ) {
          if (action.kind === "take")
            throw new ApiError(409, "playout_local_action_unsupported");
          const prepared = await this.rendererStage(
            client,
            session,
            undefined,
            { snapshotHash, action },
          );
          if (prepared?.readyAtMs == null)
            throw new ApiError(409, "playout_local_not_prepared");
        }
        const command: PlayoutExecutionCommand = {
          id: randomUUID(),
          sequence: next(session.sequence),
          actorId: scope.actorId,
          controllerId: request.controllerId,
          epoch: cutAcrossMode ? session.lease.epoch : request.epoch,
          authorityRevision,
          ...(independentHtml ? { controlScope: "html" as const } : {}),
          action,
          status: "accepted",
          acceptedAtMs: nowMs,
          expiresAtMs: Math.min(
            request.expiresAtMs,
            alertExpiresAtMs,
            outputAuthority?.expiresAtMs ?? Number.POSITIVE_INFINITY,
          ),
          snapshotHash,
          snapshot,
          rendererBootId: null,
          rendererGeneration: null,
          readyAtMs: null,
          applyUntilMs: null,
          appliedAtMs: null,
          failedAtMs: null,
          reason: null,
        };
        playoutExecutionCommandSchema.parse(command);
        const commandRow = [
          scope.workspaceId,
          sessionId,
          command.id,
          command.sequence,
          JSON.stringify(command),
        ];
        // Output jobs/approvals retain their existing linkage/consumption order.
        if (output || approval)
          await client.query(
            "INSERT INTO v2_authoring.playout_execution_commands(workspace_id,session_id,id,sequence,document) VALUES($1,$2,$3,$4,$5::jsonb)",
            commandRow,
          );
        if (output && outputAuthority)
          await recordOutputCommand(
            client,
            scope,
            output,
            outputAuthority,
            command.id,
            snapshot,
          );
        if (approval)
          await consumeApproval(
            client,
            scope.workspaceId,
            approval,
            command.id,
          );
        session.sequence = command.sequence;
        session.pendingCommandId = command.id;
        session.desired = {
          hash: command.snapshotHash,
          snapshot: structuredClone(snapshot),
        };
        if (output || approval) await this.saveSession(client, session);
        else {
          const serialized = this.sessionDocument(session);
          // Dependency makes the immutable ledger row exist before desired state
          // points to it. Receipt/audit and COMMIT still follow in write().
          await client.query(
            `WITH accepted AS (
            INSERT INTO v2_authoring.playout_execution_commands(workspace_id,session_id,id,sequence,document)
            VALUES($1,$2,$3,$4,$5::jsonb) RETURNING workspace_id,session_id
          ) UPDATE v2_authoring.playout_sessions s SET document=$6::jsonb
            FROM accepted a WHERE s.workspace_id=a.workspace_id AND s.id=a.session_id`,
            [...commandRow, serialized],
          );
        }
        accepted = { session, command };
        return {
          result: { commandId: command.id },
          beforeRevision: before,
          afterRevision: session.revision,
          sections: [`execution.${request.command.kind}.accepted`],
        };
      },
    );
    // write() resolves only after COMMIT, including the receipt and audit. The
    // accepted snapshot already passed this transaction's authority/integrity
    // checks; rereading it competes with the renderer woken by that commit.
    // A retried key skips the callback and must still read the current ledger.
    return (
      accepted ?? this.command(scope, projectId, sessionId, result.commandId)
    );
  }
  command(
    scope: WorkspaceScope,
    projectId: string,
    sessionId: string,
    commandId: string,
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const session = await this.readSession(
        client,
        scope.workspaceId,
        sessionId,
        false,
        projectId,
      );
      return {
        session,
        command: await this.readCommand(client, session, commandId),
      };
    });
  }
  history(
    scope: WorkspaceScope,
    projectId: string,
    sessionId: string,
    value: unknown,
  ) {
    // Parse caller input outside persisted-record validation. Stored corruption
    // is unavailable data, never an invalid request made by the reader.
    const query = playoutExecutionHistoryQuerySchema.parse(value);
    return transaction(this.pool, async (client) => {
      await client.query(
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
      );
      const membership = (
        await client.query<{ capabilities: string[] }>(
          "SELECT capabilities FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
          [scope.workspaceId, scope.actorId],
        )
      ).rows[0];
      if (!membership?.capabilities.includes("draft.read"))
        throw new ApiError(403, "forbidden");
      try {
        const session = await this.readSession(
          client,
          scope.workspaceId,
          sessionId,
          false,
          projectId,
          true,
        );
        const throughSequence = query.throughSequence ?? session.sequence;
        if (throughSequence > session.sequence)
          throw new ApiError(400, "invalid_request");
        // Read scalar sizes before loading snapshots; limit by bytes as well as row count.
        const sizes = await client.query<{ id: string; bytes: number }>(
          `SELECT id,octet_length(document::text) AS bytes FROM v2_authoring.playout_execution_commands
           WHERE workspace_id=$1 AND session_id=$2 AND sequence<=$3
             AND ($4::bigint IS NULL OR sequence<$4)
           ORDER BY sequence DESC LIMIT $5`,
          [
            scope.workspaceId,
            sessionId,
            throughSequence,
            query.beforeSequence ?? null,
            query.limit + 1,
          ],
        );
        const window = storedPageWindow(sizes.rows, query.limit);
        const rows = await client.query<{
          id: string;
          sequence: string | number;
          document: unknown;
        }>(
          `SELECT id,sequence,document FROM v2_authoring.playout_execution_commands
           WHERE workspace_id=$1 AND session_id=$2 AND sequence<=$3
             AND ($4::bigint IS NULL OR sequence<$4) AND id=ANY($6::text[])
           ORDER BY sequence DESC LIMIT $5`,
          [
            scope.workspaceId,
            sessionId,
            throughSequence,
            query.beforeSequence ?? null,
            query.limit + 1,
            window.selected.map((row) => row.id),
          ],
        );
        if (rows.rows.length !== window.selected.length)
          throw Error("playout_history_integrity");
        let previousSequence: number | undefined;
        // Validate the look-ahead row as well: corrupt data must not become a
        // plausible pagination signal or a partly successful history response.
        const checked = rows.rows.map((row) => {
          const command = playoutExecutionCommandSchema.parse(row.document);
          if (
            command.id !== row.id ||
            command.sequence !== Number(row.sequence) ||
            command.sequence > throughSequence ||
            (query.beforeSequence !== undefined &&
              command.sequence >= query.beforeSequence) ||
            (previousSequence !== undefined &&
              command.sequence >= previousSequence) ||
            (command.status === "applied" &&
              (command.appliedAtMs === null ||
                command.sequence > session.progress)) ||
            command.snapshot.workspaceId !== scope.workspaceId ||
            command.snapshot.projectId !== projectId ||
            command.snapshot.profile !== session.identity.profile ||
            command.snapshotHash !== hashSnapshot(command.snapshot)
          )
            throw new Error("playout_history_integrity");
          previousSequence = command.sequence;
          return command;
        });
        const commands = checked.slice(0, window.count);
        return checkedJsonPage(
          playoutExecutionHistoryPageSchema.parse({
            identity: session.identity,
            sessionRevision: session.revision,
            latestCommandSequence: session.sequence,
            lastConfirmedCommandSequence: session.progress,
            serverNowMs: await this.now(client),
            throughSequence,
            commands,
            nextBeforeSequence: window.hasMore
              ? (commands.at(-1)?.sequence ?? null)
              : null,
          }),
        );
      } catch (error) {
        if (error instanceof z.ZodError)
          throw new Error("playout_history_integrity");
        throw error;
      }
    });
  }
  bootstrap(
    scope: WorkspaceScope,
    projectId: string,
    sessionId: string,
    value: unknown,
  ) {
    const request = playoutBootstrapRequestSchema.parse(value);
    return transaction(this.pool, async (client) => {
      const { revisions } = await this.qualified(client, scope.workspaceId, [
        scope.actorId,
      ]);
      const session = await this.readSession(
        client,
        scope.workspaceId,
        sessionId,
        true,
        projectId,
      );
      await this.controller(
        client,
        session,
        scope.actorId,
        request.controllerId,
        revisions.get(scope.actorId) ?? -1,
      );
      const now = await this.now(client);
      this.leaseGuard(
        session,
        scope.actorId,
        request.controllerId,
        request.epoch,
        now,
      );
      const bootstrapToken = secret();
      const expiresAtMs = now + BOOTSTRAP_TTL_MS;
      // A retry issues a fresh one-use link and invalidates every unconsumed old
      // link. Neither the database nor operation receipts store the raw token.
      await client.query(
        "UPDATE v2_authoring.playout_renderer_bootstraps SET consumed=true WHERE workspace_id=$1 AND session_id=$2 AND consumed=false",
        [scope.workspaceId, sessionId],
      );
      await client.query(
        "INSERT INTO v2_authoring.playout_renderer_bootstraps(token_hash,workspace_id,session_id,issuer_actor_id,authority_revision,controller_id,lease_epoch,expires_at_ms) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [
          secretHash(bootstrapToken),
          scope.workspaceId,
          sessionId,
          scope.actorId,
          revisions.get(scope.actorId),
          request.controllerId,
          request.epoch,
          expiresAtMs,
        ],
      );
      return { bootstrapToken, expiresAtMs };
    });
  }
  bootstrapOutputClient(record: OutputClient, value: unknown) {
    const request = outputClientLaunchSchema.parse(value);
    if (request.expectedRevision !== record.revision)
      throw new ApiError(409, "revision_conflict", record.revision);
    return transaction(this.pool, async (client) => {
      const { revisions: authority } = await this.qualified(
        client,
        record.workspaceId,
        [record.ownerActorId],
      );
      const grant = await authorizeOutputClientReference(client, {
        workspaceId: record.workspaceId,
        clientId: record.id,
        revision: request.expectedRevision,
        actorId: record.ownerActorId,
      });
      const binding = grant.client.binding;
      if (!binding) throw new ApiError(409, "output_client_unbound");
      const session = await this.readSession(
        client,
        record.workspaceId,
        binding.sessionId,
        true,
        binding.projectId,
      );
      if (session.identity.profile !== binding.profile)
        throw new ApiError(422, "output_binding_mismatch");
      const project = (
        await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
          [record.workspaceId, binding.projectId],
        )
      ).rows[0];
      if (
        !project ||
        playoutProjectSchema.parse(project.document).outlet !== binding.outlet
      )
        throw new ApiError(422, "output_binding_mismatch");
      if (
        (session.renderer?.generation ?? 0) !==
        request.expectedRendererGeneration
      )
        throw new ApiError(409, "playout_renderer_fenced");
      const now = await this.now(client);
      const bootstrapToken = secret();
      const expiresAtMs = now + BOOTSTRAP_TTL_MS;
      await client.query(
        "UPDATE v2_authoring.playout_renderer_bootstraps SET consumed=true WHERE workspace_id=$1 AND session_id=$2 AND consumed=false",
        [record.workspaceId, binding.sessionId],
      );
      await client.query(
        "INSERT INTO v2_authoring.playout_renderer_bootstraps(token_hash,workspace_id,session_id,issuer_actor_id,authority_revision,controller_id,lease_epoch,expires_at_ms,output_client_id,output_client_revision,expected_renderer_generation) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
        [
          secretHash(bootstrapToken),
          record.workspaceId,
          binding.sessionId,
          record.ownerActorId,
          authority.get(record.ownerActorId),
          "output-client",
          1,
          expiresAtMs,
          record.id,
          record.revision,
          request.expectedRendererGeneration,
        ],
      );
      return { bootstrapToken, expiresAtMs, kind: session.identity.kind };
    });
  }
  async redeem(value: unknown) {
    const request = playoutRedeemRequestSchema.parse(value);
    const tokenHash = secretHash(request.bootstrapToken);
    const probe = (
      await this.pool.query<Bootstrap>(
        "SELECT * FROM v2_authoring.playout_renderer_bootstraps WHERE token_hash=$1",
        [tokenHash],
      )
    ).rows[0];
    if (!probe) throw new ApiError(401, "unauthenticated");
    return transaction(this.pool, async (client) => {
      const { revisions } = await this.qualified(client, probe.workspace_id, [
        probe.issuer_actor_id,
      ]);
      if (probe.output_client_id)
        await authorizeOutputClientReference(client, {
          workspaceId: probe.workspace_id,
          clientId: probe.output_client_id,
          revision: Number(probe.output_client_revision),
          actorId: probe.issuer_actor_id,
          sessionId: probe.session_id,
        });
      const session = await this.readSession(
        client,
        probe.workspace_id,
        probe.session_id,
        true,
      );
      const bootstrap = (
        await client.query<Bootstrap>(
          "SELECT * FROM v2_authoring.playout_renderer_bootstraps WHERE token_hash=$1 FOR UPDATE",
          [tokenHash],
        )
      ).rows[0];
      const now = await this.now(client);
      if (
        !bootstrap ||
        bootstrap.consumed ||
        Number(bootstrap.expires_at_ms) <= now ||
        revisions.get(bootstrap.issuer_actor_id) !==
          Number(bootstrap.authority_revision)
      )
        throw new ApiError(401, "unauthenticated");
      if (bootstrap.output_client_id) {
        if (
          (session.renderer?.generation ?? 0) !==
          Number(bootstrap.expected_renderer_generation)
        )
          throw new ApiError(409, "playout_renderer_fenced");
      } else {
        await this.controller(
          client,
          session,
          bootstrap.issuer_actor_id,
          bootstrap.controller_id,
          Number(bootstrap.authority_revision),
        );
        this.leaseGuard(
          session,
          bootstrap.issuer_actor_id,
          bootstrap.controller_id,
          Number(bootstrap.lease_epoch),
          now,
        );
      }
      if (request.localPrepared && !bootstrap.output_client_id)
        throw new ApiError(403, "forbidden");
      await client.query(
        "UPDATE v2_authoring.playout_renderer_bootstraps SET consumed=true WHERE token_hash=$1",
        [tokenHash],
      );
      return this.bindRenderer(
        client,
        session,
        bootstrap.issuer_actor_id,
        Number(bootstrap.authority_revision),
        request.bootId,
        now,
        bootstrap.output_client_id
          ? {
              id: bootstrap.output_client_id,
              revision: Number(bootstrap.output_client_revision),
            }
          : undefined,
        request.nativeMotion ?? false,
        request.nextRendererToken,
        request.localPrepared ?? false,
      );
    });
  }
  private async bindRenderer(
    client: PoolClient,
    session: PlayoutExecutionSession,
    actorId: string,
    authorityRevision: number,
    bootId: string,
    nowMs: number,
    outputClient?: { id: string; revision: number },
    nativeMotion = session.renderer?.nativeMotion ?? false,
    nextRendererToken?: string,
    localPrepared = session.renderer?.localPrepared ?? false,
  ) {
    const rendererToken = nextRendererToken ?? secret();
    if (
      (
        await client.query(
          "SELECT 1 FROM v2_authoring.playout_renderer_credentials WHERE token_hash=$1",
          [secretHash(rendererToken)],
        )
      ).rowCount
    )
      throw new ApiError(409, "revision_conflict");
    if (session.pendingCommandId) {
      const pending = await this.readCommand(
        client,
        session,
        session.pendingCommandId,
      );
      if (pending.action.kind !== "cut")
        await this.cancelPending(client, session, "renderer_restarted");
    }
    const generation = next(session.renderer?.generation ?? 0);
    const expiresAtMs = nowMs + RENDERER_TTL_MS;
    await client.query(
      "UPDATE v2_authoring.playout_renderer_credentials SET revoked=true WHERE workspace_id=$1 AND session_id=$2",
      [session.identity.workspaceId, session.identity.sessionId],
    );
    await client.query(
      "INSERT INTO v2_authoring.playout_renderer_credentials(token_hash,workspace_id,session_id,issuer_actor_id,authority_revision,boot_id,generation,expires_at_ms,output_client_id,output_client_revision) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
      [
        secretHash(rendererToken),
        session.identity.workspaceId,
        session.identity.sessionId,
        actorId,
        authorityRevision,
        bootId,
        generation,
        expiresAtMs,
        outputClient?.id ?? null,
        outputClient?.revision ?? null,
      ],
    );
    session.renderer = {
      bootId,
      generation,
      lastSeenAtMs: nowMs,
      restored: false,
      ...(nativeMotion ? { nativeMotion: true } : {}),
      ...(localPrepared ? { localPrepared: true as const } : {}),
    };
    await this.saveSession(client, session);
    return { rendererToken, expiresAtMs, session };
  }
  private async renderer<T>(
    tokenValue: string,
    run: (
      client: PoolClient,
      session: PlayoutExecutionSession,
      credential: Credential,
      nowMs: number,
      pending: PlayoutExecutionCommand | undefined,
    ) => Promise<T>,
    commandHolder?: string,
    retry = 0,
  ): Promise<T> {
    const hash = secretHash(tokenSchema.parse(tokenValue));
    const probe = (
      await this.pool.query<Credential & { pending_actor_id: string | null }>(
        `SELECT rc.*, CASE WHEN ec.document#>>'{action,kind}'<>'cut'
           THEN ec.document->>'actorId' END AS pending_actor_id
         FROM v2_authoring.playout_renderer_credentials rc
         LEFT JOIN v2_authoring.playout_sessions s
           ON s.workspace_id=rc.workspace_id AND s.id=rc.session_id
         LEFT JOIN v2_authoring.playout_execution_commands ec
           ON ec.workspace_id=s.workspace_id AND ec.session_id=s.id
           AND ec.id=s.document->>'pendingCommandId'
         WHERE rc.token_hash=$1`,
        [hash],
      )
    ).rows[0];
    // Revocation is monotonic. Reject before parsing the stored snapshot so a
    // quarantined legacy session can still fence its renderer instead of 503.
    if (!probe || probe.revoked) throw new ApiError(401, "unauthenticated");
    // One preflight snapshot supplies only lock participants. Credential,
    // membership and pending actor are still rechecked under transaction locks.
    const currentHolder = probe.pending_actor_id;
    const observers = [commandHolder, currentHolder].filter(
      (actor): actor is string => !!actor && actor !== probe.issuer_actor_id,
    );
    return transaction(this.pool, async (client) => {
      const { revisions, members } = await this.qualified(
        client,
        probe.workspace_id,
        [
          ...(probe.program_link_id ? [] : [probe.issuer_actor_id]),
          ...observers,
        ],
        new Set(observers),
      );
      const programLink = probe.program_link_id
        ? await checkProgramOutputLink(client, probe.program_link_id)
        : null;
      if (probe.output_client_id)
        await authorizeOutputClientReference(
          client,
          {
            workspaceId: probe.workspace_id,
            clientId: probe.output_client_id,
            revision: Number(probe.output_client_revision),
            actorId: probe.issuer_actor_id,
            sessionId: probe.session_id,
          },
          {
            transaction: client,
            workspaceId: probe.workspace_id,
            actorId: probe.issuer_actor_id,
            member: members.get(probe.issuer_actor_id) ?? null,
          },
        );
      const session = await this.readSession(
        client,
        probe.workspace_id,
        probe.session_id,
        true,
        undefined,
        true,
        true,
      );
      if (
        programLink &&
        (programLink.workspace_id !== session.identity.workspaceId ||
          programLink.project_id !== session.identity.projectId ||
          programLink.profile !== session.identity.profile)
      )
        throw new ApiError(401, "unauthenticated");
      const credential = (
        await client.query<Credential & { now_ms: string }>(
          // Evaluate the clock after any credential lock wait, as the previous
          // separate clock query did. A SELECT target on FOR SHARE can be early.
          `WITH locked AS MATERIALIZED (
             SELECT * FROM v2_authoring.playout_renderer_credentials WHERE token_hash=$1 FOR SHARE
           ) SELECT *, floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS now_ms FROM locked`,
          [hash],
        )
      ).rows[0];
      const nowMs = Number(credential?.now_ms);
      if (
        !credential ||
        credential.revoked ||
        Number(credential.expires_at_ms) <= nowMs ||
        (!credential.program_link_id &&
          revisions.get(credential.issuer_actor_id) !==
            Number(credential.authority_revision))
      )
        throw new ApiError(401, "unauthenticated");
      if (
        session.renderer?.bootId !== credential.boot_id ||
        session.renderer?.generation !== Number(credential.generation)
      )
        throw new ApiError(409, "playout_renderer_fenced");
      session.renderer.lastSeenAtMs = nowMs;
      // Authenticate first; continuous output must not expire after eight hours.
      // Keep the binding/token stable so renewal cannot cancel or replay a TAKE.
      const renewCredential =
        Number(credential.expires_at_ms) < nowMs + RENDERER_TTL_MS - 60_000;
      const recordConnection =
        !!credential.program_link_id &&
        (credential.last_seen_at_ms === null ||
          nowMs - Number(credential.last_seen_at_ms) >=
            CONNECTION_HEARTBEAT_MS);
      if (renewCredential || recordConnection) {
        const expiresAtMs = renewCredential
          ? nowMs + RENDERER_TTL_MS
          : Number(credential.expires_at_ms);
        await client.query(
          `UPDATE v2_authoring.playout_renderer_credentials SET expires_at_ms=$2,
           last_seen_at_ms=CASE WHEN program_link_id IS NOT NULL THEN $3 ELSE last_seen_at_ms END
           WHERE token_hash=$1`,
          [hash, expiresAtMs, nowMs],
        );
        credential.expires_at_ms = expiresAtMs;
      }
      const pending = session.pendingCommandId
        ? await this.readCommand(client, session, session.pendingCommandId)
        : undefined;
      if (
        pending &&
        pending.action.kind !== "cut" &&
        !revisions.has(pending.actorId)
      )
        throw new RendererSnapshotChanged();
      return run(client, session, credential, nowMs, pending);
    }).catch((error: unknown) => {
      // A newly accepted command between the preflight and session lock is an
      // ordinary snapshot race, not revocation of this renderer's authority.
      if (error instanceof RendererSnapshotChanged) {
        if (retry < 3)
          return this.renderer(tokenValue, run, commandHolder, retry + 1);
        throw new Error("renderer_snapshot_retry_required");
      }
      throw error;
    });
  }
  async reboot(token: string, value: unknown) {
    const request = playoutRebootRequestSchema.parse(value);
    const holder = await this.pendingActor(token);
    return this.renderer(
      token,
      (client, session, credential, now) =>
        credential.program_link_id
          ? Promise.reject(new ApiError(409, "playout_renderer_fenced"))
          : this.bindRenderer(
              client,
              session,
              credential.issuer_actor_id,
              Number(credential.authority_revision),
              request.bootId,
              now,
              credential.output_client_id
                ? {
                    id: credential.output_client_id,
                    revision: Number(credential.output_client_revision),
                  }
                : undefined,
              request.nativeMotion ?? false,
              request.nextRendererToken,
            ),
      holder,
    );
  }
  private async pendingActor(token: string, commandId?: string) {
    const credential = (
      await this.pool.query<Credential>(
        "SELECT * FROM v2_authoring.playout_renderer_credentials WHERE token_hash=$1",
        [secretHash(tokenSchema.parse(token))],
      )
    ).rows[0];
    if (!credential) throw new ApiError(401, "unauthenticated");
    const command = (
      await this.pool.query<{ document: PlayoutExecutionCommand }>(
        `SELECT c.document FROM v2_authoring.playout_execution_commands c JOIN v2_authoring.playout_sessions s ON s.workspace_id=c.workspace_id AND s.id=c.session_id
      WHERE c.workspace_id=$1 AND c.session_id=$2 AND c.id=COALESCE($3,s.document->>'pendingCommandId')`,
        [credential.workspace_id, credential.session_id, commandId ?? null],
      )
    ).rows[0]?.document;
    return command?.action.kind === "cut" ? undefined : command?.actorId;
  }
  private async pendingValid(
    client: PoolClient,
    session: PlayoutExecutionSession,
    command: PlayoutExecutionCommand,
    nowMs: number,
  ) {
    if (command.action.kind === "cut") {
      if (!(await outputCommandValid(client, session, command.id)))
        return false;
      return approvalCommandValid(
        client,
        session.identity.workspaceId,
        session.identity.sessionId,
        command.id,
        nowMs,
      );
    }
    const controller = (
      await client.query<
        Controller & {
          capabilities: string[];
          member_authority_revision: string | number;
          has_output_job: boolean;
          has_approval: boolean;
        }
      >(
        `SELECT c.actor_id,c.authority_revision,${effectiveCapabilitiesSql("m")} AS capabilities,
           m.authority_revision AS member_authority_revision,
           EXISTS(SELECT 1 FROM v2_authoring.automation_output_jobs j
             JOIN v2_authoring.automation_output_grants g ON g.workspace_id=j.workspace_id AND g.id=j.grant_id
             WHERE j.workspace_id=c.workspace_id AND g.session_id=c.session_id AND j.command_id=$4) AS has_output_job,
           EXISTS(SELECT 1 FROM v2_authoring.automation_approvals a
             WHERE a.workspace_id=c.workspace_id AND a.session_id=c.session_id AND a.command_id=$4) AS has_approval
         FROM v2_authoring.playout_controllers c
         JOIN v2_authoring.memberships m
           ON m.workspace_id=c.workspace_id AND m.actor_id=c.actor_id
         WHERE c.workspace_id=$1 AND c.session_id=$2 AND c.id=$3`,
        [
          session.identity.workspaceId,
          session.identity.sessionId,
          command.controllerId,
          command.id,
        ],
      )
    ).rows[0];
    // Automation links are attached atomically with command acceptance. Only
    // linked commands need the additional current-grant locks/validation.
    if (
      controller?.has_output_job &&
      !(await outputCommandValid(client, session, command.id))
    )
      return false;
    if (
      controller?.has_approval &&
      !(await approvalCommandValid(
        client,
        session.identity.workspaceId,
        session.identity.sessionId,
        command.id,
        nowMs,
      ))
    )
      return false;
    if (
      !controller ||
      controller.actor_id !== command.actorId ||
      Number(controller.authority_revision) !== command.authorityRevision ||
      !controller.capabilities.includes("playout.rehearse") ||
      !controller.capabilities.includes("draft.read") ||
      Number(controller.member_authority_revision) !==
        command.authorityRevision ||
      command.expiresAtMs <= nowMs ||
      (command.controlScope !== "html" &&
        (session.lease.epoch !== command.epoch ||
          session.lease.holder?.actorId !== command.actorId ||
          session.lease.holder.controllerId !== command.controllerId ||
          (session.lease.expiresAtMs ?? 0) <= nowMs))
    )
      return false;
    try {
      await checkOutputAlerts(
        client,
        session.identity.workspaceId,
        commandAlertLayers(
          command.action,
          command.snapshot,
          session.observed.snapshot,
        ),
      );
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === "automation_alert_inactive" ||
          error.code === "automation_alert_update_required")
      )
        return false;
      throw error;
    }
    return true;
  }
  /** A new API process is an execution boundary. Persist CUT before accepting
   * controls; never turn a last known frame into a fresh broadcast implicitly.
   * Observed pixels remain unchanged until the renderer acknowledges the CUT. */
  async stopOutputsAfterRestart(workspaceId?: string) {
    return transaction(this.pool, async (client) => {
      const rows = await client.query<{
        workspace_id: string;
        id: string;
        document: unknown;
      }>(
        "SELECT workspace_id,id,document FROM v2_authoring.playout_sessions WHERE ($1::text IS NULL OR workspace_id=$1) ORDER BY workspace_id,id FOR UPDATE",
        [workspaceId ?? null],
      );
      let stopped = 0;
      let quarantined = 0;
      for (const row of rows.rows) {
        let session: PlayoutExecutionSession;
        let pending: PlayoutExecutionCommand | null = null;
        try {
          session = this.checkedSession(row.document);
          if (
            session.identity.workspaceId !== row.workspace_id ||
            session.identity.sessionId !== row.id
          )
            throw new Error("playout_session_integrity");
          // Check referenced commands before changing leases or grants. A
          // damaged command must quarantine only its output, just like a
          // damaged session, rather than preventing the API from starting.
          if (!session.forcedStop && session.pendingCommandId)
            pending = await this.readCommand(
              client,
              session,
              session.pendingCommandId,
            );
        } catch (error) {
          if (
            !(error instanceof z.ZodError) &&
            !(
              error instanceof Error &&
              (error.message === "playout_session_integrity" ||
                error.message === "playout_command_integrity")
            ) &&
            !(error instanceof ApiError && error.code === "not_found")
          )
            throw error;
          // Retain the exact historical document; it cannot authorize a new
          // restore or prevent unrelated workspaces from starting the API.
          await client.query(
            "UPDATE v2_authoring.playout_sessions SET retired=true WHERE workspace_id=$1 AND id=$2",
            [row.workspace_id, row.id],
          );
          await client.query(
            "UPDATE v2_authoring.playout_renderer_credentials SET revoked=true WHERE workspace_id=$1 AND session_id=$2",
            [row.workspace_id, row.id],
          );
          await client.query(
            "UPDATE v2_authoring.playout_renderer_bootstraps SET consumed=true WHERE workspace_id=$1 AND session_id=$2",
            [row.workspace_id, row.id],
          );
          await client.query(
            "DELETE FROM v2_authoring.playout_renderer_stages WHERE workspace_id=$1 AND session_id=$2",
            [row.workspace_id, row.id],
          );
          await stopOutputGrants(
            client,
            row.workspace_id,
            row.id,
            "invalid_stored_output",
          );
          quarantined++;
          continue;
        }
        const workspaceId = session.identity.workspaceId;
        if (session.forcedStop) continue;
        const sessionId = session.identity.sessionId;
        const now = await this.now(client);
        session.lease = {
          ...createPlayoutLease(),
          claimed: true,
          epoch: next(session.lease.epoch),
        };
        session.controlRequests = [];
        delete session.previousModeEpoch;
        await stopOutputGrants(client, workspaceId, sessionId, "api_restarted");
        await client.query(
          "UPDATE v2_authoring.playout_renderer_bootstraps SET consumed=true WHERE workspace_id=$1 AND session_id=$2 AND NOT consumed",
          [workspaceId, sessionId],
        );
        await client.query(
          "DELETE FROM v2_authoring.playout_renderer_stages WHERE workspace_id=$1 AND session_id=$2",
          [workspaceId, sessionId],
        );
        if (
          pending?.action.kind === "cut" &&
          pending.status !== "unconfirmed"
        ) {
          // A stop intent outlives leases, expiry and repeated API restarts.
          await this.saveSession(client, session);
          continue;
        }
        const hasOutput =
          session.observed.snapshot.layers.length > 0 ||
          !!session.observed.snapshot.whiteboard;
        if (pending || hasOutput) {
          await this.cancelPending(client, session, "superseded_by_cut");
          const snapshot = cutPlayoutOutputSnapshot(session.observed.snapshot);
          const command: PlayoutExecutionCommand = {
            id: randomUUID(),
            sequence: next(session.sequence),
            actorId: "system-api",
            controllerId: "api-restart",
            epoch: session.lease.epoch,
            authorityRevision: 0,
            action: { kind: "cut" },
            status: "accepted",
            acceptedAtMs: now,
            expiresAtMs: now + 30_000,
            snapshotHash: hashSnapshot(snapshot),
            snapshot,
            rendererBootId: null,
            rendererGeneration: null,
            readyAtMs: null,
            applyUntilMs: null,
            appliedAtMs: null,
            failedAtMs: null,
            reason: "api_restarted",
          };
          playoutExecutionCommandSchema.parse(command);
          await client.query(
            "INSERT INTO v2_authoring.playout_execution_commands(workspace_id,session_id,id,sequence,document) VALUES($1,$2,$3,$4,$5::jsonb)",
            [
              workspaceId,
              sessionId,
              command.id,
              command.sequence,
              JSON.stringify(command),
            ],
          );
          session.sequence = command.sequence;
          session.pendingCommandId = command.id;
          session.desired = { hash: command.snapshotHash, snapshot };
          session.reconciliationRequired = true;
          if (session.renderer) session.renderer.restored = false;
          stopped++;
        }
        await this.saveSession(client, session);
      }
      return { stopped, quarantined };
    });
  }
  /** Lapsed commands must not stay pending just because no renderer is left to
   * sync them. Applies the `/sync` validity rule; a CUT keeps its stop intent. */
  async expireLapsedCommands() {
    const candidates = await this.pool.query<{
      workspace_id: string;
      id: string;
    }>(
      `SELECT s.workspace_id,s.id FROM v2_authoring.playout_sessions s
       JOIN v2_authoring.playout_execution_commands c
         ON c.workspace_id=s.workspace_id AND c.session_id=s.id AND c.id=s.document->>'pendingCommandId'
       WHERE NOT s.retired AND c.document#>>'{action,kind}'<>'cut'
         AND c.document->>'status' IN ('accepted','preparing')
         AND LEAST((c.document->>'expiresAtMs')::bigint,
           CASE WHEN c.document->>'controlScope'='html' THEN (c.document->>'expiresAtMs')::bigint
           ELSE COALESCE((s.document#>>'{lease,expiresAtMs}')::bigint,0) END)
           <= floor(extract(epoch FROM clock_timestamp())*1000)`,
    );
    let expired = 0;
    let failed = 0;
    for (const row of candidates.rows) {
      try {
        const cancelled = await transaction(this.pool, async (client) => {
          const session = await this.readSession(
            client,
            row.workspace_id,
            row.id,
            true,
          );
          if (!session.pendingCommandId) return false;
          const command = await this.readCommand(
            client,
            session,
            session.pendingCommandId,
          );
          if (
            command.action.kind === "cut" ||
            command.status === "unconfirmed" ||
            (await this.pendingValid(
              client,
              session,
              command,
              await this.now(client),
            ))
          )
            return false;
          await this.cancelPending(client, session, "expired_or_fenced");
          await this.saveSession(client, session);
          return true;
        });
        if (cancelled) expired++;
      } catch {
        failed++;
      }
    }
    return { expired, failed };
  }
  async sync(token: string): Promise<PlayoutRendererSync> {
    return this.renderer(
      token,
      async (client, session, credential, now, pending) => {
        let directive: PlayoutRendererSync["directive"];
        let changedSession = false;
        if (pending) {
          // renderer() validated this command under the same session row lock.
          const command = pending;
          if (command.status === "unconfirmed")
            directive = { kind: "command", command };
          else if (!(await this.pendingValid(client, session, command, now))) {
            await this.cancelPending(client, session, "expired_or_fenced");
            changedSession = true;
            directive = session.pendingCommandId
              ? {
                  kind: "command",
                  command: await this.readCommand(
                    client,
                    session,
                    session.pendingCommandId,
                  ),
                }
              : {
                  kind: "restore",
                  sequence: session.progress,
                  snapshotHash: session.observed.hash,
                  snapshot: session.observed.snapshot,
                };
          } else {
            let needsSave = false;
            if (command.status === "accepted") {
              command.status = "preparing";
              needsSave = true;
            }
            directive = { kind: "command", command };
            if (command.action.kind === "cut") {
              if (command.readyAtMs === null) {
                directive.permit = await this.issuePermit(
                  client,
                  session,
                  command,
                  now,
                );
                needsSave = false; // issuePermit persisted the complete change.
              } else if (
                command.rendererBootId === session.renderer?.bootId &&
                command.rendererGeneration === session.renderer?.generation &&
                (command.applyUntilMs ?? 0) > now
              ) {
                directive.permit = {
                  serverNowMs: now,
                  validUntilMs: command.applyUntilMs ?? now,
                };
              }
            } else if (
              ["position", "take", "next", "out", "update"].includes(
                command.action.kind,
              )
            ) {
              const checked = await this.readRendererStage(
                client,
                session,
                command,
              );
              const stage = checked?.stage;
              if (
                checked &&
                stage?.readyAtMs != null &&
                stage.snapshotHash === command.snapshotHash
              ) {
                if (command.readyAtMs === null) {
                  directive.permit = await this.issuePermit(
                    client,
                    session,
                    command,
                    checked.checkedAtMs,
                  );
                  needsSave = false; // issuePermit persisted the complete change.
                } else if (
                  command.rendererBootId === session.renderer?.bootId &&
                  command.rendererGeneration === session.renderer?.generation &&
                  (command.applyUntilMs ?? 0) > now
                )
                  directive.permit = {
                    serverNowMs: now,
                    validUntilMs: command.applyUntilMs ?? now,
                  };
              }
            }
            if (needsSave) await this.saveCommand(client, session, command);
          }
        } else if (
          !session.renderer?.restored ||
          session.reconciliationRequired ||
          (credential.program_link_id &&
            (Number(credential.applied_sequence ?? -1) !== session.progress ||
              credential.applied_hash !== session.observed.hash))
        )
          directive = {
            kind: "restore",
            sequence: session.progress,
            snapshotHash: session.observed.hash,
            snapshot: session.observed.snapshot,
          };
        else directive = { kind: "idle" };
        if (changedSession) await this.saveSession(client, session);
        else await this.saveRendererHeartbeat(client, session);
        return {
          session,
          directive,
          serverNowMs: now,
          credentialExpiresAtMs: Number(credential.expires_at_ms),
          stage: await this.rendererStage(client, session),
        };
      },
    );
  }
  /** Authenticate event subscriptions without advancing liveness or execution. */
  async eventScope(token: string) {
    // A subscription cannot authorize execution. Read its current authority in
    // one MVCC snapshot without locking the session that TAKE needs to update.
    // /sync still runs renderer() after the wait; /events checks this again.
    const row = (
      await this.pool.query<
        Credential & {
          session_document: unknown;
          capabilities: string[] | null;
          member_revision: string | number | null;
          output_client_row: OutputClientRow | null;
          project_outlet: string | null;
          resource_active: boolean;
          session_project_id: string;
          session_profile: string;
          output_link_id: string | null;
          output_link_revoked: boolean | null;
          output_link_workspace: string | null;
          output_link_project: string | null;
          output_link_profile: string | null;
          now_ms: string | number;
        }
      >(
        `SELECT rc.*,CASE WHEN rc.program_link_id IS NULL THEN s.document
          ELSE jsonb_build_object('identity',s.document->'identity','renderer',s.document->'renderer') END AS session_document,
        s.project_id AS session_project_id,s.profile AS session_profile,
        l.id AS output_link_id,l.revoked AS output_link_revoked,l.workspace_id AS output_link_workspace,
        l.project_id AS output_link_project,l.profile AS output_link_profile,
        ${effectiveCapabilitiesSql("m")} AS capabilities,
        m.authority_revision AS member_revision,to_jsonb(oc) AS output_client_row,
        p.document->>'outlet' AS project_outlet,
        ${activeResourceSql("project", "s.workspace_id", "s.document#>>'{identity,projectId}'")} AS resource_active,
        floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS now_ms
       FROM v2_authoring.playout_renderer_credentials rc
       LEFT JOIN v2_authoring.playout_sessions s ON s.workspace_id=rc.workspace_id AND s.id=rc.session_id
       LEFT JOIN v2_authoring.program_output_links l ON l.id=rc.program_link_id
       LEFT JOIN v2_authoring.memberships m ON m.workspace_id=rc.workspace_id AND m.actor_id=rc.issuer_actor_id
       LEFT JOIN v2_authoring.output_clients oc ON oc.workspace_id=rc.workspace_id AND oc.id=rc.output_client_id
       LEFT JOIN v2_authoring.playout_preparations p ON p.workspace_id=rc.workspace_id AND p.id=oc.document#>>'{binding,projectId}'
       WHERE rc.token_hash=$1`,
        [secretHash(tokenSchema.parse(token))],
      )
    ).rows[0];
    if (!row) throw new ApiError(401, "unauthenticated");
    const program = row.program_link_id !== null;
    if (
      program &&
      (!row.output_link_id ||
        row.output_link_revoked ||
        row.output_link_workspace !== row.workspace_id ||
        row.output_link_project !== row.session_project_id ||
        row.output_link_profile !== row.session_profile)
    )
      throw new ApiError(401, "unauthenticated");
    if (
      !program &&
      (!row.capabilities?.includes("draft.read") ||
        !row.capabilities?.includes("playout.rehearse"))
    )
      throw new ApiError(403, "forbidden");
    const now = Number(row.now_ms);
    if (
      row.revoked ||
      Number(row.expires_at_ms) <= now ||
      (!program &&
        Number(row.member_revision) !== Number(row.authority_revision))
    )
      throw new ApiError(401, "unauthenticated");
    if (!row.session_document || !row.resource_active)
      throw new ApiError(404, "not_found");
    const session = program
      ? rendererEventBindingSchema.parse(row.session_document)
      : this.checkedSession(row.session_document);
    if (
      session.identity.workspaceId !== row.workspace_id ||
      session.identity.sessionId !== row.session_id ||
      (program &&
        (session.identity.projectId !== row.session_project_id ||
          session.identity.profile !== row.session_profile))
    )
      throw new ApiError(404, "not_found");
    if (
      session.renderer?.bootId !== row.boot_id ||
      session.renderer?.generation !== Number(row.generation)
    )
      throw new ApiError(409, "playout_renderer_fenced");
    if (row.output_client_id) {
      if (!row.capabilities?.includes("asset.use"))
        throw new ApiError(403, "forbidden");
      const source = row.output_client_row;
      if (!source) throw new ApiError(401, "unauthenticated");
      const output = checkedOutputClient(source);
      if (
        source.owner_actor_id !== row.issuer_actor_id ||
        Number(source.authority_revision) !== Number(row.member_revision) ||
        output.revoked ||
        output.expiresAtMs <= now ||
        output.revision !== Number(row.output_client_revision) ||
        output.binding?.sessionId !== row.session_id ||
        output.binding.outlet !== row.project_outlet ||
        !output.outlets.includes(output.binding.outlet)
      )
        throw new ApiError(401, "unauthenticated");
    }
    return { workspaceId: row.workspace_id, sessionId: row.session_id };
  }
  private reportIdentity(
    session: PlayoutExecutionSession,
    value: { bootId: string; generation: number },
  ) {
    if (
      session.renderer?.bootId !== value.bootId ||
      session.renderer.generation !== value.generation
    )
      throw new ApiError(409, "playout_renderer_fenced");
  }
  private reportCommand(
    session: PlayoutExecutionSession,
    command: PlayoutExecutionCommand,
    report: z.infer<typeof playoutRendererReportSchema>,
  ) {
    this.reportIdentity(session, report);
    if (
      command.sequence !== report.sequence ||
      command.snapshotHash !== report.snapshotHash
    )
      throw new ApiError(409, "playout_progress_conflict");
  }
  async ready(token: string, value: unknown) {
    const report = playoutRendererReadySchema.parse(value);
    const holder = await this.pendingActor(token, report.commandId);
    return this.renderer(
      token,
      async (client, session, _credential, now) => {
        const command = await this.readCommand(
          client,
          session,
          report.commandId,
        );
        this.reportCommand(session, command, report);
        if (
          session.pendingCommandId !== command.id ||
          command.status === "unconfirmed" ||
          !(await this.pendingValid(client, session, command, now))
        )
          throw new ApiError(409, "playout_command_expired");
        if (report.renewLocalReservation) {
          if (
            !session.renderer?.localPrepared ||
            session.identity.kind !== "rehearsal" ||
            command.action.kind !== "position" ||
            command.startedAtMs != null ||
            command.status !== "preparing"
          )
            throw new ApiError(409, "playout_command_expired");
          // Recheck current material and operator authority before extending the
          // exact reservation. The operator lease remains the upper bound.
          await this.positionSnapshot(client, session, command.action);
          const staged = await this.readRendererStage(client, session, command);
          if (
            !staged?.stage ||
            staged.stage.snapshotHash !== command.snapshotHash
          )
            throw new ApiError(409, "playout_preparation_changed");
          // Lock waits must not extend a reservation whose original authority
          // expired while checking the current project or stage.
          now = await this.now(client);
          if (!(await this.pendingValid(client, session, command, now)))
            throw new ApiError(409, "playout_command_expired");
          command.expiresAtMs = Math.min(
            now + 15000,
            session.lease.expiresAtMs ?? now,
          );
        }
        const permit = await this.issuePermit(client, session, command, now);
        await this.saveRendererHeartbeat(client, session);
        return {
          session,
          command,
          ...permit,
        };
      },
      holder,
    );
  }
  async started(token: string, value: unknown) {
    const report = playoutRendererReportSchema.parse(value);
    const holder = await this.pendingActor(token, report.commandId);
    return this.renderer(
      token,
      async (client, session, _credential, now) => {
        const command = await this.readCommand(
          client,
          session,
          report.commandId,
        );
        this.reportCommand(session, command, report);
        if (
          command.rendererBootId !== report.bootId ||
          command.rendererGeneration !== report.generation ||
          command.readyAtMs === null ||
          command.applyUntilMs === null
        )
          throw new ApiError(409, "playout_renderer_fenced");
        // Late/repeated start receipts cannot overwrite the final observation.
        if (command.startedAtMs != null || command.status === "applied")
          return { startedAtMs: command.startedAtMs ?? null };
        if (
          session.pendingCommandId !== command.id ||
          command.status !== "preparing" ||
          command.applyUntilMs <= now ||
          !(await this.pendingValid(client, session, command, now))
        )
          throw new ApiError(409, "playout_command_expired");
        command.startedAtMs = now;
        await this.saveCommand(client, session, command);
        // No progress, observed snapshot, restoration or occupancy update here.
        return { startedAtMs: command.startedAtMs };
      },
      holder,
    );
  }
  async applied(token: string, value: unknown) {
    const report = playoutRendererAppliedSchema.parse(value);
    const holder = await this.pendingActor(
      token,
      report.kind === "command" ? report.commandId : undefined,
    );
    return this.renderer(
      token,
      async (client, session, _credential, now) => {
        this.reportIdentity(session, report);
        // Record the physical browser separately from the logical stream receipt.
        // The enclosing transaction rolls this back if validation below fails.
        if (_credential.program_link_id)
          await client.query(
            "UPDATE v2_authoring.playout_renderer_credentials SET applied_sequence=$2,applied_hash=$3 WHERE token_hash=$1",
            [_credential.token_hash, report.sequence, report.snapshotHash],
          );
        if (report.kind === "restore") {
          if (
            report.sequence !== session.progress ||
            report.snapshotHash !== session.observed.hash
          )
            throw new ApiError(409, "playout_progress_conflict");
          if (session.pendingCommandId) {
            const pending = await this.readCommand(
              client,
              session,
              session.pendingCommandId,
            );
            if (
              session.identity.kind === "rehearsal" &&
              session.renderer?.localPrepared &&
              pending.status === "preparing" &&
              pending.startedAtMs == null &&
              pending.rendererBootId === report.bootId &&
              pending.rendererGeneration === report.generation
            ) {
              // A long-lived local reservation still shows the previous output.
              // Acknowledge its heartbeat without completing/cancelling TAKE or
              // changing the desired snapshot, progress, or pending command.
              session.observed.confirmedAtMs = now;
              this.motionReceipt(
                session,
                session.observed.snapshot,
                report.motion,
                now,
              );
              await this.saveSession(client, session);
              return { session };
            }
            if (
              pending.status !== "unconfirmed" ||
              pending.rendererBootId !== report.bootId ||
              pending.rendererGeneration !== report.generation
            )
              throw new ApiError(409, "playout_progress_conflict");
            pending.status = "failed";
            pending.failedAtMs = now;
            pending.reason = "not_applied";
            await this.saveCommand(client, session, pending);
            session.pendingCommandId = null;
            session.desired = {
              hash: session.observed.hash,
              snapshot: structuredClone(session.observed.snapshot),
            };
          }
          session.observed.bootId = report.bootId;
          this.motionReceipt(
            session,
            session.observed.snapshot,
            report.motion,
            now,
          );
          session.observed.confirmedAtMs = now;
          if (session.renderer) session.renderer.restored = true;
          session.reconciliationRequired = false;
          await syncOutputOccupancy(client, session);
          await this.saveSession(client, session);
          return { session };
        }
        const command = await this.readCommand(
          client,
          session,
          report.commandId,
        );
        this.reportCommand(session, command, report);
        if (
          command.rendererBootId !== report.bootId ||
          command.rendererGeneration !== report.generation
        )
          throw new ApiError(409, "playout_renderer_fenced");
        if (command.status === "applied") {
          if (
            session.progress === command.sequence &&
            session.observed.hash === command.snapshotHash
          ) {
            session.observed.confirmedAtMs = now;
            this.motionReceipt(
              session,
              session.observed.snapshot,
              report.motion,
              now,
            );
            await syncOutputOccupancy(client, session);
            await this.saveSession(client, session);
          }
          return { session, command };
        }
        // This receipt observes an already committed authorized frame. Its arrival
        // may be later than the ready permit; the permit never authorizes a new replay.
        if (
          session.pendingCommandId !== command.id ||
          command.rendererBootId !== report.bootId ||
          command.rendererGeneration !== report.generation ||
          command.readyAtMs === null ||
          command.applyUntilMs === null ||
          (command.action.kind !== "cut" &&
            command.controlScope !== "html" &&
            command.status !== "unconfirmed" &&
            session.lease.epoch !== command.epoch)
        )
          throw new ApiError(409, "playout_renderer_fenced");
        command.status = "applied";
        command.appliedAtMs = now;
        command.reason = null;
        session.progress = command.sequence;
        if (
          session.identity.kind === "rehearsal" &&
          command.action.kind === "cut" &&
          command.action.resetRehearsal
        )
          session.rehearsalStartSequence = command.sequence;
        const previousMotion = session.observed.motion;
        session.observed = {
          hash: command.snapshotHash,
          snapshot: structuredClone(command.snapshot),
          sequence: command.sequence,
          bootId: report.bootId,
          confirmedAtMs: now,
        };
        this.motionReceipt(
          session,
          command.snapshot,
          report.motion,
          now,
          previousMotion,
          command.action.kind === "take"
            ? command.action.targetBlockId
            : undefined,
        );
        session.desired = {
          hash: command.snapshotHash,
          snapshot: structuredClone(command.snapshot),
        };
        session.pendingCommandId = null;
        session.reconciliationRequired = false;
        if (session.renderer) session.renderer.restored = true;
        await this.saveCommand(client, session, command);
        await syncOutputOccupancy(client, session);
        await this.saveSession(client, session);
        return { session, command };
      },
      holder,
    );
  }
  private motionReceipt(
    session: PlayoutExecutionSession,
    snapshot: PlayoutExecutionSession["observed"]["snapshot"],
    value: unknown,
    now: number,
    previous = session.observed.motion,
    resetBlockId?: string,
  ) {
    try {
      const samples = validatePlayoutMotionSamples(snapshot, value);
      for (const sample of samples) {
        const old = previous?.find(
          (old) => old.blockId === sample.blockId && old.step === sample.step,
        );
        if (
          old &&
          sample.blockId !== resetBlockId &&
          sample.timeMs < old.timeMs
        )
          throw Error("motion_receipt_rewind");
      }
      if (samples.length)
        session.observed.motion = samples.map((sample) => ({
          ...sample,
          sampledAtMs: now,
        }));
      else delete session.observed.motion;
    } catch {
      throw new ApiError(422, "playout_output_integrity");
    }
  }
  async failed(token: string, value: unknown) {
    const report = playoutRendererFailedSchema.parse(value);
    const holder = await this.pendingActor(token, report.commandId);
    return this.renderer(
      token,
      async (client, session, _credential, now) => {
        const command = await this.readCommand(
          client,
          session,
          report.commandId,
        );
        this.reportCommand(session, command, report);
        if (command.status === "failed") return { session, command };
        if (session.pendingCommandId !== command.id)
          throw new ApiError(409, "playout_renderer_fenced");
        if (_credential.program_link_id) {
          await client.query(
            "UPDATE v2_authoring.playout_renderer_credentials SET applied_sequence=NULL,applied_hash=NULL WHERE token_hash=$1",
            [_credential.token_hash],
          );
          const other = await client.query(
            `SELECT 1 FROM v2_authoring.playout_renderer_credentials WHERE workspace_id=$1 AND session_id=$2
             AND token_hash<>$3 AND program_link_id IS NOT NULL AND NOT revoked AND applied_sequence IS NOT NULL
             AND boot_id=$4 AND generation=$5 AND last_seen_at_ms>$6 LIMIT 1`,
            [
              session.identity.workspaceId,
              session.identity.sessionId,
              _credential.token_hash,
              report.bootId,
              report.generation,
              now - 5000,
            ],
          );
          // A failing extra browser cannot cancel a healthy output's command.
          if (other.rowCount) return { session, command };
        }
        command.status = "failed";
        command.failedAtMs = now;
        command.reason = report.reason;
        if (report.detail) command.detail = report.detail;
        session.pendingCommandId = null;
        session.desired = {
          hash: session.observed.hash,
          snapshot: structuredClone(session.observed.snapshot),
        };
        if (
          report.reason === "commit_failed" ||
          report.reason === "output_invalid" ||
          command.sequence > session.observed.sequence + 1
        ) {
          session.reconciliationRequired = true;
          if (session.renderer) session.renderer.restored = false;
        }
        await this.saveCommand(client, session, command);
        await this.saveSession(client, session);
        return { session, command };
      },
      holder,
    );
  }
  async asset(
    token: string,
    assetId: string,
    assetRevision: number,
    signal?: AbortSignal,
  ) {
    const holder = await this.pendingActor(token);
    const captured = await this.renderer(
      token,
      (client, session) =>
        this.manifestAsset(client, session, assetId, assetRevision),
      holder,
    );
    if (!this.files) throw new ApiError(503, "asset_unavailable");
    // File I/O and byte hashing must never hold the execution row or membership
    // locks: CUT and credential/qualification revocation take priority over a
    // slow download. Both short transactions validate current scoped authority.
    const stream = await checkedAssetStream(this.files, captured, signal);
    try {
      signal?.throwIfAborted();
      const currentHolder = await this.pendingActor(token);
      return await this.renderer(
        token,
        async (client, session) => {
          const current = await this.manifestAsset(
            client,
            session,
            assetId,
            assetRevision,
          );
          if (canonicalJson(current) !== canonicalJson(captured))
            throw new ApiError(404, "not_found");
          // The read is authorized at this final check; this response grants no
          // command/commit authority, and late rendering remains generation-fenced.
          signal?.throwIfAborted();
          return {
            stream,
            byteLength: captured.byteLength,
            mimeType:
              current.kind === "font"
                ? "font/woff2"
                : "application/octet-stream",
          };
        },
        currentHolder,
      );
    } catch (error) {
      stream.destroy();
      throw error;
    }
  }
  private async manifestAsset(
    client: PoolClient,
    session: PlayoutExecutionSession,
    assetId: string,
    assetRevision: number,
  ) {
    const stage = await this.rendererStage(client, session);
    const assets = [
      ...session.observed.snapshot.assets,
      ...(stage?.snapshot.assets ?? []),
    ];
    if (session.pendingCommandId)
      assets.push(
        ...(await this.readCommand(client, session, session.pendingCommandId))
          .snapshot.assets,
      );
    const asset = assets.find(
      (item) => item.id === assetId && item.revision === assetRevision,
    );
    if (!asset) throw new ApiError(404, "not_found");
    return asset;
  }
  async invalid(token: string, value: unknown) {
    const report = playoutInvalidRequestSchema.parse(value);
    const holder = await this.pendingActor(token);
    return this.renderer(
      token,
      async (client, session, credential, now) => {
        if (credential.program_link_id)
          throw new ApiError(409, "playout_renderer_fenced");
        this.reportIdentity(session, report);
        if (session.pendingCommandId) {
          const pending = await this.readCommand(
            client,
            session,
            session.pendingCommandId,
          );
          if (pending.action.kind !== "cut")
            await this.cancelPending(client, session, "output_invalid");
        }
        session.reconciliationRequired = true;
        session.observed.confirmedAtMs = null;
        if (session.renderer) session.renderer.restored = false;
        // Rotate even when the process boot ID remains unchanged. An old
        // heartbeat/commit ACK arriving after the invalidation must not make a
        // destroyed canvas appear confirmed again.
        return this.bindRenderer(
          client,
          session,
          credential.issuer_actor_id,
          Number(credential.authority_revision),
          report.bootId,
          now,
          credential.output_client_id
            ? {
                id: credential.output_client_id,
                revision: Number(credential.output_client_revision),
              }
            : undefined,
          session.renderer?.nativeMotion ?? false,
          report.nextRendererToken,
        );
      },
      holder,
    );
  }
}

export function registerPlayoutSessionRoutes(
  app: FastifyInstance,
  pool: Pool,
  files?: AssetFiles,
  preparations?: PlayoutOutputPreparationStore,
) {
  const store = new PlayoutSessionStore(pool, files);
  const events = new PlayoutEvents(pool);
  app.addHook("onClose", () => events.close());
  app.get(
    "/api/v2/workspaces/:workspaceId/playout-events",
    async (request, reply) => {
      const { workspaceId } = z
        .strictObject({ workspaceId: resourceId })
        .parse(request.params);
      const { after, waitMs, topics } = playoutStudioEventsQuerySchema.parse(
        request.query,
      );
      const scope = { workspaceId, actorId: request.actorId };
      const check = () =>
        transaction(pool, (client) => authorize(client, scope, ["draft.read"]));
      await check();
      return withHttpAbort(reply, async (signal) => {
        const result = await events.wait(
          { workspaceId, ...(topics ? { audience: "studio" as const } : {}) },
          after,
          signal,
          `${workspaceId}:${request.actorId}`,
          waitMs,
        );
        await check();
        return result;
      });
    },
  );
  app.get(
    "/api/v2/workspaces/:workspaceId/playout-session-operations/:action/:key",
    (request) => {
      const p = z
        .strictObject({
          workspaceId: resourceId,
          action: playoutSessionOperationActionSchema,
          key: operationKey,
        })
        .parse(request.params);
      return store.operation(
        { workspaceId: p.workspaceId, actorId: request.actorId },
        p.action,
        p.key,
      );
    },
  );
  const base =
    "/api/v2/workspaces/:workspaceId/playout-projects/:projectId/sessions";
  const projectParams = z.strictObject({
    workspaceId: resourceId,
    projectId: resourceId,
  });
  const sessionParams = projectParams.extend({ sessionId: resourceId });
  const scopeOf = (
    request: { actorId: string; actorLabel: string },
    workspaceId: string,
  ): WorkspaceScope => ({
    workspaceId,
    actorId: request.actorId,
    actorLabel: request.actorLabel,
  });
  const keyOf = (request: { headers: { [key: string]: unknown } }) =>
    operationKey.parse(request.headers["idempotency-key"]);
  const presence = new PlayoutPresenceStore(pool);
  const htmlCardStates = new PlayoutHtmlCardStateStore(pool);
  const programLinks = new ProgramOutputLinks(pool);
  const programPath =
    "/api/v2/workspaces/:workspaceId/playout-projects/:projectId/program-output";
  app.get(programPath, async (request) => {
    const p = projectParams.parse(request.params);
    return programLinks.status(scopeOf(request, p.workspaceId), p.projectId);
  });
  app.post(programPath, async (request) => {
    const p = projectParams.parse(request.params);
    const body = z
      .strictObject({ profile: z.enum(["hd", "uhd"]) })
      .parse(request.body);
    return programOutputLinkSchema.parse(
      await programLinks.get(
        scopeOf(request, p.workspaceId),
        p.projectId,
        body.profile,
      ),
    );
  });
  app.delete(programPath, async (request) => {
    const p = projectParams.parse(request.params);
    const query = z
      .strictObject({ profile: z.enum(["hd", "uhd"]) })
      .parse(request.query);
    return programLinks.revoke(
      scopeOf(request, p.workspaceId),
      p.projectId,
      query.profile,
    );
  });
  app.post(
    "/api/v2/program-output/connect",
    { config: { rendererAuth: true } },
    async (request) => {
      const authorization = request.headers.authorization;
      if (!authorization?.startsWith("Bearer "))
        throw new ApiError(401, "unauthenticated");
      return store.connectProgramOutput(authorization.slice(7), request.body);
    },
  );
  app.post(
    "/api/v2/workspaces/:workspaceId/playout-projects/:projectId/presence",
    async (request) => {
      const p = projectParams.parse(request.params);
      return presence.update(
        scopeOf(request, p.workspaceId),
        p.projectId,
        request.body,
      );
    },
  );
  const htmlCardStatesPath =
    "/api/v2/workspaces/:workspaceId/playout-projects/:projectId/html-card-states";
  app.get(htmlCardStatesPath, async (request) => {
    const p = projectParams.parse(request.params);
    return htmlCardStates.list(scopeOf(request, p.workspaceId), p.projectId);
  });
  app.put(`${htmlCardStatesPath}/:blockId`, async (request) => {
    const p = projectParams
      .extend({ blockId: resourceId })
      .parse(request.params);
    return htmlCardStates.upsert(
      scopeOf(request, p.workspaceId),
      p.projectId,
      p.blockId,
      request.body,
    );
  });
  app.delete(`${htmlCardStatesPath}/:blockId`, async (request) => {
    const p = projectParams
      .extend({ blockId: resourceId })
      .parse(request.params);
    return htmlCardStates.remove(
      scopeOf(request, p.workspaceId),
      p.projectId,
      p.blockId,
    );
  });
  app.post(base, async (request, reply) => {
    const params = projectParams.parse(request.params);
    const result = await store.create(
      scopeOf(request, params.workspaceId),
      params.projectId,
      keyOf(request),
      request.body,
    );
    return reply.code(201).send(result);
  });
  app.get(base, async (request) => {
    const p = projectParams.parse(request.params);
    return store.list(scopeOf(request, p.workspaceId), p.projectId);
  });
  app.get(`${base}/:sessionId`, async (request) => {
    const p = sessionParams.parse(request.params);
    return store.get(scopeOf(request, p.workspaceId), p.projectId, p.sessionId);
  });
  app.get(`${base}/:sessionId/controllers`, async (request) => {
    const p = sessionParams.parse(request.params);
    return store.controllers(
      scopeOf(request, p.workspaceId),
      p.projectId,
      p.sessionId,
    );
  });
  app.post(`${base}/:sessionId/lease`, async (request) => {
    const p = sessionParams.parse(request.params);
    return store.lease(
      scopeOf(request, p.workspaceId),
      p.projectId,
      p.sessionId,
      keyOf(request),
      request.body,
    );
  });
  app.post(`${base}/:sessionId/mode`, async (request) => {
    const p = sessionParams.parse(request.params);
    return store.switchMode(
      scopeOf(request, p.workspaceId),
      p.projectId,
      p.sessionId,
      keyOf(request),
      request.body,
    );
  });
  app.post(`${base}/:sessionId/force-stop`, async (request) => {
    const p = sessionParams.parse(request.params);
    return store.forceStop(
      scopeOf(request, p.workspaceId),
      p.projectId,
      p.sessionId,
      keyOf(request),
      request.body,
    );
  });
  app.post(`${base}/:sessionId/arm`, async (request) => {
    const p = sessionParams.parse(request.params);
    return store.arm(
      scopeOf(request, p.workspaceId),
      p.projectId,
      p.sessionId,
      keyOf(request),
      request.body,
    );
  });
  app.post(`${base}/:sessionId/cursor`, async (request) => {
    const p = sessionParams.parse(request.params);
    return store.shareCursor(
      scopeOf(request, p.workspaceId),
      p.projectId,
      p.sessionId,
      keyOf(request),
      request.body,
    );
  });
  app.post(`${base}/:sessionId/commands`, async (request, reply) => {
    const p = sessionParams.parse(request.params);
    return reply
      .code(202)
      .send(
        await store.execute(
          scopeOf(request, p.workspaceId),
          p.projectId,
          p.sessionId,
          keyOf(request),
          request.body,
        ),
      );
  });
  app.get(`${base}/:sessionId/commands`, async (request) => {
    const p = sessionParams.parse(request.params);
    return store.history(
      scopeOf(request, p.workspaceId),
      p.projectId,
      p.sessionId,
      request.query,
    );
  });
  app.get(`${base}/:sessionId/commands/:commandId`, async (request) => {
    const p = sessionParams
      .extend({ commandId: resourceId })
      .parse(request.params);
    return store.command(
      scopeOf(request, p.workspaceId),
      p.projectId,
      p.sessionId,
      p.commandId,
    );
  });
  app.post(`${base}/:sessionId/renderer-bootstrap`, async (request) => {
    const p = sessionParams.parse(request.params);
    return store.bootstrap(
      scopeOf(request, p.workspaceId),
      p.projectId,
      p.sessionId,
      request.body,
    );
  });
  app.post(`${base}/:sessionId/stage`, async (request) => {
    const p = sessionParams.parse(request.params);
    return store.stage(
      scopeOf(request, p.workspaceId),
      p.projectId,
      p.sessionId,
      request.body,
    );
  });
  if (preparations) {
    app.post(
      `${base}/:sessionId/output-preparations`,
      async (request, reply) => {
        const p = sessionParams.parse(request.params);
        const scope = scopeOf(request, p.workspaceId);
        const result = await withHttpAbort(reply, async (signal) => {
          await store.get(scope, p.projectId, p.sessionId);
          return preparations.prepare(
            scope,
            p.projectId,
            keyOf(request),
            request.body,
            signal,
          );
        });
        return reply.code(201).send(result);
      },
    );
  }
  const rendererBase = "/api/v2/playout-renderer";
  const rendererOptions = { config: { rendererAuth: true } };
  const rendererToken = (request: { headers: { authorization?: string } }) => {
    const value = request.headers.authorization;
    if (!value || !/^Bearer [^\s]+$/.test(value))
      throw new ApiError(401, "unauthenticated");
    const token = tokenSchema.safeParse(value.slice(7));
    if (!token.success) throw new ApiError(401, "unauthenticated");
    return token.data;
  };
  app.post(`${rendererBase}/redeem`, rendererOptions, (request) =>
    store.redeem(request.body),
  );
  app.post(`${rendererBase}/reboot`, rendererOptions, (request) =>
    store.reboot(rendererToken(request), request.body),
  );
  app.get(`${rendererBase}/sync`, rendererOptions, async (request, reply) => {
    const token = rendererToken(request);
    const { after, waitMs, wire, known } = playoutRendererSyncQuerySchema.parse(
      request.query,
    );
    const encode = (value: PlayoutRendererSync) =>
      wire === "prepared-v1"
        ? encodePreparedRendererSync(value, known?.split(",") ?? [])
        : value;
    if (waitMs === undefined && after === undefined)
      return encode(await store.sync(token));
    const scope = await store.eventScope(token);
    return withHttpAbort(reply, async (signal) => {
      // Capture the cursor before reading. A change during the read is seen by
      // the next wait, including a command accepted in this HTTP response gap.
      const waitingAt = performance.now();
      const change = await events.wait(
        { ...scope, audience: "renderer" },
        after,
        signal,
        `renderer:${scope.sessionId}`,
        waitMs,
      );
      const waitedMs = Math.floor(performance.now() - waitingAt);
      return encode({
        ...(await store.sync(token)),
        cursor: change.cursor,
        waitedMs,
      });
    });
  });
  app.get(`${rendererBase}/events`, rendererOptions, async (request, reply) => {
    const token = rendererToken(request);
    const { after, waitMs } = playoutEventsQuerySchema.parse(request.query);
    const scope = await store.eventScope(token);
    return withHttpAbort(reply, async (signal) => {
      const result = await events.wait(
        { ...scope, audience: "renderer" },
        after,
        signal,
        `renderer:${scope.sessionId}`,
        waitMs,
      );
      await store.eventScope(token);
      return result;
    });
  });
  app.post(`${rendererBase}/stage-ready`, rendererOptions, (request) =>
    store.stageReady(rendererToken(request), request.body),
  );
  app.post(`${rendererBase}/ready`, rendererOptions, (request) =>
    store.ready(rendererToken(request), request.body),
  );
  app.post(`${rendererBase}/applied`, rendererOptions, (request) =>
    store.applied(rendererToken(request), request.body),
  );
  app.post(`${rendererBase}/started`, rendererOptions, (request) =>
    store.started(rendererToken(request), request.body),
  );
  app.post(`${rendererBase}/failed`, rendererOptions, (request) =>
    store.failed(rendererToken(request), request.body),
  );
  app.post(`${rendererBase}/invalid`, rendererOptions, (request) =>
    store.invalid(rendererToken(request), request.body),
  );
  app.get(
    `${rendererBase}/assets/:assetId/:revision`,
    rendererOptions,
    async (request, reply) => {
      const p = z
        .strictObject({
          assetId: resourceId,
          revision: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
        })
        .parse(request.params);
      return sendAssetDownload(reply, (signal) =>
        store.asset(rendererToken(request), p.assetId, p.revision, signal),
      );
    },
  );
  return store;
}
