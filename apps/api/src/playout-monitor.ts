import {
  buildPlayoutMonitorSummary,
  monitorDetailQuerySchema,
  monitorQuerySchema,
  type PlayoutMonitorDetail,
  type PlayoutMonitorPage,
  playoutExecutionCommandSchema,
  playoutExecutionSessionSchema,
  playoutMonitorPageSchema,
  playoutOutputSnapshotKey,
  playoutProjectSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { sha256 } from "./asset-files";
import { transaction } from "./db";
import { resourceId } from "./drafts";
import { ApiError } from "./errors";
import { playoutEligibilitySql } from "./playout-eligibility";
import { activeResourceSql } from "./resource-lifecycle-state";
import type { WorkspaceScope } from "./workspaces";

const PAGE_SIZE = 25;
export type StoredObservation = {
  project: unknown;
  session: unknown;
  pending: unknown | null;
  workspace_id: string;
  session_id: string;
  session_project_id: string;
  session_profile: string;
  project_workspace_id: string;
  project_id: string;
  project_revision: string | number;
  pending_id: string | null;
  pending_sequence: string | number | null;
  renderer_valid_until_ms: string | number | null;
};

// These reads inspect credentials without consuming them, updating liveness,
// acquiring a lease, or taking locks that could delay an execution command.
export const observationSelect = `SELECT p.document AS project,s.document AS session,c.document AS pending,
  s.workspace_id,s.id AS session_id,s.project_id AS session_project_id,s.profile AS session_profile,
  p.workspace_id AS project_workspace_id,p.id AS project_id,p.revision AS project_revision,
  c.id AS pending_id,c.sequence AS pending_sequence,
  (SELECT MAX(LEAST(rc.expires_at_ms,COALESCE((SELECT (oc.document->>'expiresAtMs')::bigint
      FROM v2_authoring.output_clients oc WHERE oc.workspace_id=rc.workspace_id AND oc.id=rc.output_client_id),rc.expires_at_ms))) FROM v2_authoring.playout_renderer_credentials rc
    JOIN v2_authoring.memberships rm ON rm.workspace_id=rc.workspace_id AND rm.actor_id=rc.issuer_actor_id
    WHERE rc.workspace_id=s.workspace_id AND rc.session_id=s.id
      AND rc.boot_id=s.document#>>'{renderer,bootId}'
      AND rc.generation=(s.document#>>'{renderer,generation}')::bigint
      AND NOT rc.revoked
      AND rm.authority_revision=rc.authority_revision
      AND ${playoutEligibilitySql("rm")}
      AND (rc.output_client_id IS NULL OR (rm.capabilities @> ARRAY['asset.use']::text[] AND EXISTS (
        SELECT 1 FROM v2_authoring.output_clients oc WHERE oc.workspace_id=rc.workspace_id AND oc.id=rc.output_client_id
        AND oc.owner_actor_id=rc.issuer_actor_id AND oc.authority_revision=rc.authority_revision
        AND oc.session_id=rc.session_id AND oc.document->>'revoked'='false'
        AND oc.document#>>'{binding,outlet}'=p.document->>'outlet'
        AND (oc.document->'outlets') ? (p.document->>'outlet')
        AND (oc.document->>'revision')::bigint=rc.output_client_revision)))) AS renderer_valid_until_ms
  FROM (SELECT * FROM v2_authoring.playout_sessions WHERE NOT retired) s
  JOIN v2_authoring.playout_preparations p ON p.workspace_id=s.workspace_id AND p.id=s.project_id
    AND ${activeResourceSql("project", "p.workspace_id", "p.id")}
  LEFT JOIN v2_authoring.playout_execution_commands c
    ON c.workspace_id=s.workspace_id AND c.session_id=s.id AND c.id=s.document->>'pendingCommandId'`;

/** Malformed persisted data is an integrity failure, never a bad query (400). */
function stored<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error("playout_monitor_integrity");
  return result.data;
}

export function checkedObservation(
  row: StoredObservation,
  workspaceId: string,
) {
  const project = stored(playoutProjectSchema, row.project);
  const session = stored(playoutExecutionSessionSchema, row.session);
  if (
    row.workspace_id !== workspaceId ||
    row.project_workspace_id !== workspaceId ||
    project.workspaceId !== workspaceId ||
    session.identity.workspaceId !== workspaceId ||
    project.id !== row.project_id ||
    project.revision !== Number(row.project_revision) ||
    session.identity.projectId !== row.session_project_id ||
    session.identity.projectId !== project.id ||
    session.identity.sessionId !== row.session_id ||
    session.identity.profile !== row.session_profile ||
    session.observed.hash !==
      sha256(
        Buffer.from(playoutOutputSnapshotKey(session.observed.snapshot)),
      ) ||
    session.desired.hash !==
      sha256(Buffer.from(playoutOutputSnapshotKey(session.desired.snapshot)))
  )
    throw new Error("playout_monitor_observation_integrity");

  const pendingCommand =
    row.pending === null
      ? null
      : stored(playoutExecutionCommandSchema, row.pending);
  if (
    session.pendingCommandId !== row.pending_id ||
    session.pendingCommandId !== (pendingCommand?.id ?? null) ||
    (pendingCommand &&
      (pendingCommand.sequence !== Number(row.pending_sequence) ||
        pendingCommand.sequence !== session.sequence ||
        pendingCommand.sequence <= session.progress ||
        !["accepted", "preparing", "unconfirmed"].includes(
          pendingCommand.status,
        ) ||
        pendingCommand.snapshot.workspaceId !== workspaceId ||
        pendingCommand.snapshot.projectId !== project.id ||
        pendingCommand.snapshot.profile !== session.identity.profile ||
        pendingCommand.snapshotHash !==
          sha256(
            Buffer.from(playoutOutputSnapshotKey(pendingCommand.snapshot)),
          ) ||
        pendingCommand.snapshotHash !== session.desired.hash))
  )
    throw new Error("playout_monitor_command_integrity");
  return {
    project,
    session,
    pendingCommand,
    rendererValidUntilMs: Number(row.renderer_valid_until_ms),
  };
}

/** Shared read-only observation validation for source review. The caller owns
 * its transaction and authorization; this never renews or mutates execution. */
export async function readPlayoutProjectObservation(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
) {
  const result = await client.query<StoredObservation>(
    `${observationSelect} WHERE s.workspace_id=$1 AND s.project_id=$2 ORDER BY s.document#>>'{identity,kind}' ASC LIMIT 1`,
    [workspaceId, projectId],
  );
  if (result.rows.length > 1) throw new Error("playout_monitor_integrity");
  return result.rows[0]
    ? checkedObservation(result.rows[0], workspaceId)
    : null;
}

async function serverNow(client: PoolClient) {
  const result = await client.query<{ ms: string }>(
    "SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms",
  );
  const nowMs = Number(result.rows[0]?.ms);
  if (!Number.isSafeInteger(nowMs) || nowMs < 0)
    throw new Error("playout_monitor_clock_integrity");
  return nowMs;
}

function summary(
  observation: ReturnType<typeof checkedObservation>,
  serverNowMs: number,
) {
  const { rendererValidUntilMs, ...input } = observation;
  return buildPlayoutMonitorSummary({
    ...input,
    serverNowMs,
    rendererAuthorized:
      Number.isSafeInteger(rendererValidUntilMs) &&
      rendererValidUntilMs > serverNowMs,
  });
}

/** GET-only observations, independent of the controller and its execution target. */
export class PlayoutMonitorStore {
  constructor(private readonly pool: Pool) {}

  private read<T>(
    scope: WorkspaceScope,
    withAssets: boolean,
    work: (client: PoolClient) => Promise<T>,
  ) {
    return transaction(this.pool, async (client) => {
      await client.query(
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
      );
      const member = (
        await client.query<{ capabilities: string[] }>(
          "SELECT capabilities FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
          [scope.workspaceId, scope.actorId],
        )
      ).rows[0];
      if (
        !member?.capabilities.includes("draft.read") ||
        (withAssets && !member.capabilities.includes("asset.use"))
      )
        throw new ApiError(403, "forbidden");
      try {
        return await work(client);
      } catch (error) {
        // Request schemas are parsed before this read. A contract failure here
        // concerns persisted output or its projection, so it must fail as 503.
        if (error instanceof z.ZodError)
          throw new Error("playout_monitor_projection_integrity");
        throw error;
      }
    });
  }

  list(scope: WorkspaceScope, value: unknown): Promise<PlayoutMonitorPage> {
    const query = monitorQuerySchema.parse(value);
    return this.read(scope, false, async (client) => {
      const rows = await client.query<StoredObservation>(
        `${observationSelect}
         WHERE s.workspace_id=$1 AND p.document->>'outlet'=$2
           AND ($3::text IS NULL OR s.id COLLATE "C">$3)
         ORDER BY s.id COLLATE "C" LIMIT $4`,
        [scope.workspaceId, query.outlet, query.after ?? null, PAGE_SIZE + 1],
      );
      // Even the look-ahead row is validated before emitting its cursor signal.
      const observations = rows.rows.map((row) => {
        const observation = checkedObservation(row, scope.workspaceId);
        if (observation.project.outlet !== query.outlet)
          throw new Error("playout_monitor_outlet_integrity");
        return observation;
      });
      // TTL/credential expiry use the response clock after all reads and parsing.
      const serverNowMs = await serverNow(client);
      const items = observations
        .slice(0, PAGE_SIZE)
        .map((observation) => summary(observation, serverNowMs));
      return stored(playoutMonitorPageSchema, {
        workspaceId: scope.workspaceId,
        outlet: query.outlet,
        serverNowMs,
        items,
        nextCursor:
          observations.length > PAGE_SIZE
            ? (items.at(-1)?.identity.sessionId ?? null)
            : null,
      });
    });
  }

  get(scope: WorkspaceScope, sessionId: string): Promise<PlayoutMonitorDetail> {
    return this.read(scope, true, async (client) => {
      const rows = await client.query<StoredObservation>(
        `${observationSelect} WHERE s.workspace_id=$1 AND s.id=$2`,
        [scope.workspaceId, sessionId],
      );
      if (!rows.rows[0]) throw new ApiError(404, "not_found");
      const observation = checkedObservation(rows.rows[0], scope.workspaceId);
      if (observation.session.identity.sessionId !== sessionId)
        throw new Error("playout_monitor_session_integrity");
      const serverNowMs = await serverNow(client);
      // checkedObservation has already parsed the full snapshot and validated
      // its hash/scope. Avoid reparsing potentially large frozen inputs after
      // sampling the final response clock; only metadata is projected here.
      const detail: PlayoutMonitorDetail = {
        workspaceId: scope.workspaceId,
        serverNowMs,
        observation: summary(observation, serverNowMs),
        snapshot: observation.session.observed.snapshot,
        ...(observation.session.observed.motion
          ? {
              motion: observation.session.observed.motion.map(
                ({ sampledAtMs: _sampledAtMs, ...sample }) => sample,
              ),
            }
          : {}),
      };
      return detail;
    });
  }
}

export function registerPlayoutMonitorRoutes(app: FastifyInstance, pool: Pool) {
  const store = new PlayoutMonitorStore(pool);
  const base = "/api/v2/workspaces/:workspaceId/playout-observations";
  app.get(base, (request) => {
    const { workspaceId } = z
      .strictObject({ workspaceId: resourceId })
      .parse(request.params);
    return store.list({ workspaceId, actorId: request.actorId }, request.query);
  });
  app.get(`${base}/:sessionId`, (request) => {
    const { workspaceId, sessionId } = z
      .strictObject({ workspaceId: resourceId, sessionId: resourceId })
      .parse(request.params);
    monitorDetailQuerySchema.parse(request.query);
    return store.get({ workspaceId, actorId: request.actorId }, sessionId);
  });
  return store;
}
