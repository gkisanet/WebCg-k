import {
  buildCuesheetPlayoutSession,
  type CuesheetPlayoutStatus,
  cuePlayoutQuerySchema,
  cuesheetItemSchema,
  cuesheetPlayoutStatusSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { transaction } from "./db";
import { resourceId } from "./drafts";
import { ApiError } from "./errors";
import {
  checkedObservation,
  observationSelect,
  type StoredObservation,
} from "./playout-monitor";
import { checkedCueRecord } from "./production-integrity";
import type { WorkspaceScope } from "./workspaces";

const PAGE_SIZE = 25;
/** Read-only observation projection. No selection, lease or desired-state inference. */
export class CuesheetPlayoutStore {
  constructor(private readonly pool: Pool) {}
  get(
    scope: WorkspaceScope,
    cuesheetId: string,
    value: unknown,
  ): Promise<CuesheetPlayoutStatus> {
    const query = cuePlayoutQuerySchema.parse(value);
    return transaction(this.pool, async (client) => {
      // Authorization, source rows, frozen observations and renderer authority
      // share one MVCC snapshot. FOR SHARE is prohibited in READ ONLY mode; no
      // execution/member row lock or mutation is needed for this observation.
      await client.query(
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
      );
      const member = (
        await client.query<{ capabilities: string[] }>(
          "SELECT capabilities FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
          [scope.workspaceId, scope.actorId],
        )
      ).rows[0];
      if (!member?.capabilities.includes("draft.read"))
        throw new ApiError(403, "forbidden");
      const head = (
        await client.query<{ document: unknown; revision: number }>(
          "SELECT document,revision::float8 AS revision FROM v2_authoring.cuesheets WHERE workspace_id=$1 AND id=$2",
          [scope.workspaceId, cuesheetId],
        )
      ).rows[0];
      if (!head) throw new ApiError(404, "not_found");
      const sourceItems = await client.query<{
        id: string;
        document: unknown;
      }>(
        "SELECT id,document FROM v2_authoring.cuesheet_items WHERE workspace_id=$1 AND cuesheet_id=$2 ORDER BY position",
        [scope.workspaceId, cuesheetId],
      );
      const items = sourceItems.rows.map((row) =>
        cuesheetItemSchema.parse(row.document),
      );
      checkedCueRecord(
        { cuesheet: head.document, items },
        scope.workspaceId,
        cuesheetId,
        head.revision,
      );
      if (sourceItems.rows.some((row, index) => row.id !== items[index]?.id))
        throw Error("cuesheet_playout_item_integrity");
      const rows = await client.query<StoredObservation>(
        `${observationSelect}
         WHERE s.workspace_id=$1 AND ($3::text IS NULL OR s.id COLLATE "C">$3)
           AND (p.document#>>'{source,cuesheetId}'=$2 OR EXISTS(
             SELECT 1 FROM jsonb_array_elements(COALESCE(s.document#>'{observed,snapshot,layers}','[]'::jsonb)) AS layer(value)
             WHERE (
               layer.value#>>'{block,sourceOrigin,kind}'='cue'
               AND layer.value#>>'{block,sourceOrigin,cuesheetId}'=$2
             ) OR (
               NOT (layer.value->'block' ? 'sourceOrigin')
               AND layer.value#>>'{block,sourceItemId}' IS NOT NULL
               AND layer.value#>>'{block,sourceItemRevision}' IS NOT NULL
               AND layer.value#>>'{block,usage,cuesheetId}'=$2
             )))
         ORDER BY s.id COLLATE "C" LIMIT $4`,
        [scope.workspaceId, cuesheetId, query.after ?? null, PAGE_SIZE + 1],
      );
      const observations = rows.rows
        .map((row) => checkedObservation(row, scope.workspaceId))
        .slice(0, PAGE_SIZE);
      // Query and integrity checks can take time. Credential expiry and the
      // observation TTL use the response clock rather than a pre-query clock.
      const serverNowMs = Number(
        (
          await client.query<{ ms: string }>(
            "SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms",
          )
        ).rows[0]?.ms,
      );
      const sessions = observations.map(
        ({ project, session, pendingCommand, rendererValidUntilMs }) =>
          buildCuesheetPlayoutSession({
            cuesheetId,
            items,
            project,
            session,
            serverNowMs,
            rendererAuthorized:
              Number.isSafeInteger(rendererValidUntilMs) &&
              rendererValidUntilMs > serverNowMs,
            pendingCommand,
          }),
      );
      return cuesheetPlayoutStatusSchema.parse({
        workspaceId: scope.workspaceId,
        cuesheetId,
        cuesheetRevision: Number(head.revision),
        serverNowMs,
        sessions,
        nextCursor:
          rows.rows.length > PAGE_SIZE
            ? (sessions.at(-1)?.identity.sessionId ?? null)
            : null,
      });
    }).catch((error) => {
      if (error instanceof z.ZodError)
        throw Error("cuesheet_playout_integrity");
      throw error;
    });
  }
}

export function registerCuesheetPlayoutRoutes(
  app: FastifyInstance,
  pool: Pool,
) {
  const store = new CuesheetPlayoutStore(pool);
  app.get(
    "/api/v2/workspaces/:workspaceId/cuesheets/:cuesheetId/playout-status",
    (request) => {
      const params = z
        .strictObject({ workspaceId: resourceId, cuesheetId: resourceId })
        .parse(request.params);
      return store.get(
        { workspaceId: params.workspaceId, actorId: request.actorId },
        params.cuesheetId,
        request.query,
      );
    },
  );
  return store;
}
