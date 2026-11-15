import { createHash } from "node:crypto";
import {
  canonicalJson,
  whiteboardContentSchema,
  whiteboardLiveSchema,
  whiteboardLiveWriteSchema,
} from "@webcg/contracts";
import type { Pool, PoolClient } from "pg";
import { transaction } from "./db";
import { ApiError } from "./errors";
import { authorize, type WorkspaceScope } from "./workspaces";

const ttlMs = 12000;
type Row = {
  actor_id: string;
  editor_id: string;
  generation: string;
  sequence: string;
  content: unknown;
  request_hash: string;
  expires_at: Date;
};
export class WhiteboardLiveStore {
  constructor(private readonly pool: Pool) {}
  private async readIn(
    c: PoolClient,
    scope: WorkspaceScope,
    id: string,
    after?: string,
  ) {
    const stored = (
      await c.query(
        "SELECT revision,content FROM v2_authoring.whiteboards WHERE workspace_id=$1 AND id=$2",
        [scope.workspaceId, id],
      )
    ).rows[0];
    if (!stored) throw new ApiError(404, "not_found");
    const row = (
      await c.query<Row>(
        "SELECT * FROM v2_authoring.whiteboard_live WHERE workspace_id=$1 AND board_id=$2",
        [scope.workspaceId, id],
      )
    ).rows[0];
    const now = Number(
      (
        await c.query(
          "SELECT extract(epoch from clock_timestamp())*1000 AS now",
        )
      ).rows[0].now,
    );
    const expiresAtMs = row ? new Date(row.expires_at).getTime() : 0,
      active = !!row && expiresAtMs > now;
    const version = row
      ? `${row.generation}:${row.sequence}:${stored.revision}:${active ? 1 : 0}`
      : `stored:${stored.revision}`;
    return whiteboardLiveSchema.parse({
      id,
      workspaceId: scope.workspaceId,
      version,
      storedRevision: Number(stored.revision),
      active,
      writer: row ? { actorId: row.actor_id, editorId: row.editor_id } : null,
      generation: row?.generation ?? null,
      sequence: Number(row?.sequence ?? 0),
      expiresAtMs,
      ...(after === version ? {} : { content: row?.content ?? stored.content }),
    });
  }
  read(scope: WorkspaceScope, id: string, after?: string) {
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read"]);
      return this.readIn(c, scope, id, after);
    });
  }
  write(scope: WorkspaceScope, id: string, value: unknown) {
    const request = whiteboardLiveWriteSchema.parse(value);
    return transaction(this.pool, async (c) => {
      await authorize(c, scope, ["draft.read", "draft.edit"]);
      // Serialize with document saves and other claims, including first creation.
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        JSON.stringify([scope.workspaceId, "whiteboard", id]),
      ]);
      const stored = (
        await c.query(
          "SELECT revision FROM v2_authoring.whiteboards WHERE workspace_id=$1 AND id=$2 FOR SHARE",
          [scope.workspaceId, id],
        )
      ).rows[0];
      if (!stored) throw new ApiError(404, "not_found");
      const row = (
        await c.query<Row>(
          "SELECT * FROM v2_authoring.whiteboard_live WHERE workspace_id=$1 AND board_id=$2 FOR UPDATE",
          [scope.workspaceId, id],
        )
      ).rows[0];
      const now = Number(
        (
          await c.query(
            "SELECT extract(epoch from clock_timestamp())*1000 AS now",
          )
        ).rows[0].now,
      );
      const active = !!row && new Date(row.expires_at).getTime() > now;
      const same =
        !!row &&
        row.actor_id === scope.actorId &&
        row.editor_id === request.editorId &&
        row.generation === request.generation;
      const hash = createHash("sha256")
        .update(canonicalJson(request))
        .digest("hex");
      if (request.kind === "claim") {
        if (row?.generation === request.generation) {
          if (
            !same ||
            !active ||
            row.sequence !== "1" ||
            row.request_hash !== hash
          )
            throw new ApiError(409, "whiteboard_editor_changed");
          return this.readIn(c, scope, id);
        }
        if (
          active &&
          !(
            row?.actor_id === scope.actorId &&
            row.editor_id === request.editorId &&
            row.generation === request.replaceGeneration
          )
        )
          throw new ApiError(409, "whiteboard_editor_busy");
        if (Number(stored.revision) !== request.expectedRevision)
          throw new ApiError(409, "revision_conflict", Number(stored.revision));
        await c.query(
          `INSERT INTO v2_authoring.whiteboard_live(workspace_id,board_id,actor_id,editor_id,generation,sequence,content,request_hash,expires_at) VALUES($1,$2,$3,$4,$5,1,$6::jsonb,$7,to_timestamp($8/1000.0)) ON CONFLICT(workspace_id,board_id) DO UPDATE SET actor_id=EXCLUDED.actor_id,editor_id=EXCLUDED.editor_id,generation=EXCLUDED.generation,sequence=1,content=EXCLUDED.content,request_hash=EXCLUDED.request_hash,expires_at=EXCLUDED.expires_at`,
          [
            scope.workspaceId,
            id,
            scope.actorId,
            request.editorId,
            request.generation,
            JSON.stringify(request.content),
            hash,
            now + ttlMs,
          ],
        );
      } else {
        if (!same || !active)
          throw new ApiError(409, "whiteboard_editor_changed");
        if (request.kind === "release") {
          await c.query(
            "UPDATE v2_authoring.whiteboard_live SET expires_at=to_timestamp($3/1000.0) WHERE workspace_id=$1 AND board_id=$2",
            [scope.workspaceId, id, now],
          );
        } else {
          let content = row.content,
            sequence = Number(row.sequence),
            requestHash = row.request_hash;
          if (request.patch) {
            if (request.sequence === sequence && row.request_hash === hash)
              return this.readIn(c, scope, id);
            if (request.sequence !== sequence + 1)
              throw new ApiError(409, "whiteboard_editor_changed");
            const current = whiteboardContentSchema.parse(content);
            if (request.patch.keep > current.strokes.length)
              throw new ApiError(400, "invalid_request");
            content = whiteboardContentSchema.parse({
              ...current,
              name: request.patch.name,
              strokes: [
                ...current.strokes.slice(0, request.patch.keep),
                ...request.patch.strokes,
              ],
            });
            sequence = request.sequence;
            requestHash = hash;
          } else if (request.sequence !== sequence)
            throw new ApiError(409, "whiteboard_editor_changed");
          await c.query(
            "UPDATE v2_authoring.whiteboard_live SET sequence=$3,content=$4::jsonb,request_hash=$5,expires_at=to_timestamp($6/1000.0) WHERE workspace_id=$1 AND board_id=$2",
            [
              scope.workspaceId,
              id,
              sequence,
              JSON.stringify(content),
              requestHash,
              now + ttlMs,
            ],
          );
        }
      }
      return this.readIn(c, scope, id);
    });
  }
}
