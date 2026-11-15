import { createHash } from "node:crypto";
import {
  canonicalJson,
  whiteboardPageSchema,
  whiteboardSchema,
  whiteboardWriteSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { WhiteboardLiveStore } from "./whiteboard-live";
import { authorize, type WorkspaceScope } from "./workspaces";

export class WhiteboardStore {
  constructor(private readonly pool: Pool) {}
  list(scope: WorkspaceScope, after?: string) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const rows = (
        await c.query<{ id: string; name: string; revision: string }>(
          `SELECT id,content->>'name' AS name,revision FROM v2_authoring.whiteboards WHERE workspace_id=$1 AND ($2::uuid IS NULL OR id>$2::uuid) ORDER BY id LIMIT 51`,
          [scope.workspaceId, after ?? null],
        )
      ).rows;
      return whiteboardPageSchema.parse({
        items: rows
          .slice(0, 50)
          .map((r) => ({ ...r, revision: Number(r.revision) })),
        nextCursor: rows.length > 50 ? rows[49]?.id : null,
      });
    });
  }
  read(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      const row = (
        await c.query(
          `SELECT revision,content FROM v2_authoring.whiteboards WHERE workspace_id=$1 AND id=$2`,
          [scope.workspaceId, id],
        )
      ).rows[0];
      if (!row) throw new ApiError(404, "not_found");
      return whiteboardSchema.parse({
        id,
        workspaceId: scope.workspaceId,
        revision: Number(row.revision),
        content: row.content,
      });
    });
  }
  write(scope: WorkspaceScope, id: string, key: string, value: unknown) {
    const request = whiteboardWriteSchema.parse(value);
    const hash = createHash("sha256")
      .update(canonicalJson({ id, ...request }))
      .digest("hex");
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read", "draft.edit"]);
      // Serialize retries as well as concurrent first creation of the same UUID.
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        JSON.stringify([scope.workspaceId, "whiteboard", id]),
      ]);
      const identity = [
        scope.workspaceId,
        scope.actorId,
        "whiteboard.write",
        key,
      ];
      const prior = (
        await c.query(
          `SELECT request_hash,result FROM v2_authoring.operations WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4`,
          identity,
        )
      ).rows[0];
      if (prior) {
        if (prior.request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        return whiteboardSchema.parse(prior.result);
      }
      const row = (
        await c.query(
          "SELECT revision FROM v2_authoring.whiteboards WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
          [scope.workspaceId, id],
        )
      ).rows[0];
      const before = Number(row?.revision ?? 0);
      if (before !== request.expectedRevision)
        throw new ApiError(409, "revision_conflict", before);
      const result = whiteboardSchema.parse({
        id,
        workspaceId: scope.workspaceId,
        revision: before + 1,
        content: request.content,
      });
      await c.query(
        `INSERT INTO v2_authoring.whiteboards(workspace_id,id,revision,content) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(workspace_id,id) DO UPDATE SET revision=EXCLUDED.revision,content=EXCLUDED.content,updated_at=now()`,
        [
          scope.workspaceId,
          id,
          result.revision,
          JSON.stringify(result.content),
        ],
      );
      await c.query(
        "UPDATE v2_authoring.whiteboard_live SET content=$3::jsonb,sequence=sequence+1 WHERE workspace_id=$1 AND board_id=$2 AND expires_at<=clock_timestamp()",
        [scope.workspaceId, id, JSON.stringify(result.content)],
      );
      await c.query(
        `INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
        [...identity, hash, JSON.stringify(result)],
      );
      await c.query(
        `INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [...identity, id, before || null, result.revision, ["content"]],
      );
      return result;
    });
  }
}
export function registerWhiteboards(app: FastifyInstance, pool: Pool) {
  const store = new WhiteboardStore(pool),
    base = "/api/v2/workspaces/:workspaceId/whiteboards";
  const params = z.object({ workspaceId: resourceId, id: z.uuid().optional() });
  const scope = (r: { params: unknown; actorId: string }) => ({
    ...params.parse(r.params),
    actorId: r.actorId,
  });
  const live = new WhiteboardLiveStore(pool);
  app.get(`${base}/:id/live`, (r) =>
    live.read(
      scope(r),
      z.object({ id: z.uuid() }).parse(r.params).id,
      z.object({ after: z.string().max(180).optional() }).parse(r.query).after,
    ),
  );
  app.put(`${base}/:id/live`, { bodyLimit: 4 * 1024 * 1024 }, (r) =>
    live.write(scope(r), z.object({ id: z.uuid() }).parse(r.params).id, r.body),
  );
  app.get(base, (r) =>
    store.list(
      scope(r),
      z.object({ after: z.uuid().optional() }).parse(r.query).after,
    ),
  );
  app.get(`${base}/:id`, (r) =>
    store.read(scope(r), z.object({ id: z.uuid() }).parse(r.params).id),
  );
  app.put(`${base}/:id`, { bodyLimit: 4 * 1024 * 1024 }, (r) =>
    store.write(
      scope(r),
      z.object({ id: z.uuid() }).parse(r.params).id,
      operationKey.parse(r.headers["idempotency-key"]),
      r.body,
    ),
  );
}
