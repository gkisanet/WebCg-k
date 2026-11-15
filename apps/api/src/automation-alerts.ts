import { createHash } from "node:crypto";
import {
  type AlertReference,
  type AlertSnapshot,
  alertSnapshotSchema,
  alertStateSchema,
  automationAlertHistoryQuerySchema,
  automationAlertQuerySchema,
  canonicalJson,
  ingestAlertSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { transaction } from "./db";
import { resourceId } from "./drafts";
import { ApiError } from "./errors";
import { authorize, type WorkspaceScope } from "./workspaces";

const hash = (v: string) => createHash("sha256").update(v).digest("hex");
const identity = (
  s: WorkspaceScope,
  r: Pick<AlertReference, "source" | "eventId">,
) => [s.workspaceId, s.actorId, r.source, r.eventId];
type Head = { latest_version: string; cancelled_version: string | null };
function state(snapshot: AlertSnapshot, head: Head, now: number) {
  const message = snapshot.message;
  return alertStateSchema.parse({
    snapshot,
    latestVersion: Number(head.latest_version),
    cancelledVersion:
      head.cancelled_version === null ? null : Number(head.cancelled_version),
    state:
      head.cancelled_version !== null
        ? "cancelled"
        : message.version !== Number(head.latest_version)
          ? "superseded"
          : Date.parse(message.expiresAt) <= now
            ? "expired"
            : Date.parse(message.effectiveAt) > now
              ? "scheduled"
              : "active",
    serverNowMs: now,
  });
}
export async function readAlert(
  client: PoolClient,
  scope: WorkspaceScope,
  ref: Pick<AlertReference, "source" | "eventId"> & { version?: number },
) {
  // Shared lock is retained through the caller's business commit. An arriving
  // correction/cancel and a preparation effect therefore have a definite order.
  const heads = await client.query<Head>(
    "SELECT latest_version,cancelled_version FROM v2_authoring.automation_alert_heads WHERE workspace_id=$1 AND actor_id=$2 AND source=$3 AND event_id=$4 FOR SHARE",
    identity(scope, ref),
  );
  const head = heads.rows[0];
  if (!head) throw new ApiError(404, "not_found");
  const rows = await client.query<{ document: unknown }>(
    "SELECT document FROM v2_authoring.automation_alert_snapshots WHERE workspace_id=$1 AND actor_id=$2 AND source=$3 AND event_id=$4 AND version=$5",
    [...identity(scope, ref), ref.version ?? Number(head.latest_version)],
  );
  if (!rows.rows[0]) throw new ApiError(404, "not_found");
  return state(
    alertSnapshotSchema.parse(rows.rows[0].document),
    head,
    Date.now(),
  );
}
export async function assertActiveAlert(
  client: PoolClient,
  scope: WorkspaceScope,
  ref: AlertReference,
) {
  const result = await readAlert(client, scope, ref);
  if (result.state !== "active")
    throw new ApiError(409, "automation_alert_inactive");
  return result.snapshot;
}

export class AutomationAlertStore {
  constructor(private pool: Pool) {}
  ingest(scope: WorkspaceScope, value: unknown) {
    const message = ingestAlertSchema.parse(value);
    if (Buffer.byteLength(JSON.stringify(message)) > 256 * 1024)
      throw new ApiError(413, "payload_too_large");
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, [
        "draft.read",
        "cuesheet.edit",
        "playout.edit",
      ]);
      // Lock the source before the event so conflicting message IDs in different
      // events yield a deterministic conflict instead of a unique-constraint 500.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [
          canonicalJson([
            "automation.alert",
            scope.workspaceId,
            scope.actorId,
            message.source,
          ]),
        ],
      );
      const requestHash = hash(canonicalJson(message));
      const previous = await client.query<{
        request_hash: string;
        document: unknown;
      }>(
        "SELECT request_hash,document FROM v2_authoring.automation_alert_snapshots WHERE workspace_id=$1 AND actor_id=$2 AND source=$3 AND (message_id=$4 OR (event_id=$5 AND version=$6))",
        [
          scope.workspaceId,
          scope.actorId,
          message.source,
          message.messageId,
          message.eventId,
          message.version,
        ],
      );
      if (previous.rowCount) {
        if (previous.rows.some((r) => r.request_hash !== requestHash))
          throw new ApiError(409, "idempotency_conflict");
        return readAlert(client, scope, message);
      }
      const event = await client.query<{ mode: string }>(
        "SELECT document->'message'->>'mode' AS mode FROM v2_authoring.automation_alert_snapshots WHERE workspace_id=$1 AND actor_id=$2 AND source=$3 AND event_id=$4 LIMIT 1",
        identity(scope, message),
      );
      if (event.rows[0] && event.rows[0].mode !== message.mode)
        throw new ApiError(409, "identity_conflict");
      await client.query(
        `INSERT INTO v2_authoring.automation_alert_heads(workspace_id,actor_id,source,event_id,latest_version,cancelled_version)
         VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(workspace_id,actor_id,source,event_id)
         DO UPDATE SET latest_version=GREATEST(automation_alert_heads.latest_version,EXCLUDED.latest_version),
         cancelled_version=COALESCE(LEAST(automation_alert_heads.cancelled_version,EXCLUDED.cancelled_version),automation_alert_heads.cancelled_version,EXCLUDED.cancelled_version)`,
        [
          ...identity(scope, message),
          message.version,
          message.kind === "cancel" ? message.version : null,
        ],
      );
      const snapshot = alertSnapshotSchema.parse({
        workspaceId: scope.workspaceId,
        actorId: scope.actorId,
        message,
        rawHash: hash(message.raw),
        inputHash: hash(canonicalJson(message.inputs)),
        requestHash,
        receivedAt: new Date().toISOString(),
      });
      await client.query(
        "INSERT INTO v2_authoring.automation_alert_snapshots(workspace_id,actor_id,source,event_id,version,message_id,request_hash,document) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)",
        [
          ...identity(scope, message),
          message.version,
          message.messageId,
          requestHash,
          JSON.stringify(snapshot),
        ],
      );
      return readAlert(client, scope, message);
    });
  }
  get(
    scope: WorkspaceScope,
    ref: Pick<AlertReference, "source" | "eventId"> & { version?: number },
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      return readAlert(client, scope, ref);
    });
  }
  history(
    scope: WorkspaceScope,
    ref: Pick<AlertReference, "source" | "eventId">,
    before: number | undefined,
    limit: number,
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const current = await readAlert(client, scope, ref);
      const rows = await client.query<{ document: unknown }>(
        "SELECT document FROM v2_authoring.automation_alert_snapshots WHERE workspace_id=$1 AND actor_id=$2 AND source=$3 AND event_id=$4 AND ($5::bigint IS NULL OR version<$5) ORDER BY version DESC LIMIT $6",
        [...identity(scope, ref), before ?? null, limit + 1],
      );
      const items = rows.rows
        .slice(0, limit)
        .map((r) => alertSnapshotSchema.parse(r.document));
      return {
        current,
        items,
        nextBeforeVersion:
          rows.rows.length > limit ? items.at(-1)?.message.version : null,
      };
    });
  }
}
export function registerAutomationAlertRoutes(
  app: FastifyInstance,
  pool: Pool,
) {
  const store = new AutomationAlertStore(pool);
  const base = "/api/v2/workspaces/:workspaceId/automation/alerts";
  const scope = (r: { params: unknown; actorId: string }) => ({
    workspaceId: z.object({ workspaceId: resourceId }).parse(r.params)
      .workspaceId,
    actorId: r.actorId,
  });
  app.post(base, (r) => store.ingest(scope(r), r.body));
  app.get(base, (r) =>
    store.get(scope(r), automationAlertQuerySchema.parse(r.query)),
  );
  app.get(`${base}/history`, (r) => {
    const q = automationAlertHistoryQuerySchema.parse(r.query);
    return store.history(scope(r), q, q.beforeVersion, q.limit);
  });
}
