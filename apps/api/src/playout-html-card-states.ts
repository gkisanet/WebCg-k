import {
  deletePlayoutHtmlCardStateResponseSchema,
  playoutHtmlCardStatesResponseSchema,
  upsertPlayoutHtmlCardStateRequestSchema,
  upsertPlayoutHtmlCardStateResponseSchema,
} from "@webcg/contracts";
import type { Pool } from "pg";
import { transaction } from "./db";
import { ApiError } from "./errors";
import { assertResourceActive } from "./resource-lifecycle-state";
import { authorize, type WorkspaceScope } from "./workspaces";

/** Project-scoped standby/working state for HTML control cards. */
export class PlayoutHtmlCardStateStore {
  constructor(private readonly pool: Pool) {}

  private async verifyProject(
    client: import("pg").PoolClient,
    scope: WorkspaceScope,
    projectId: string,
    capabilities: Parameters<typeof authorize>[2],
  ) {
    await authorize(client, scope, capabilities);
    const project = await client.query(
      "SELECT id FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
      [scope.workspaceId, projectId],
    );
    if (!project.rowCount) throw new ApiError(404, "not_found");
    await assertResourceActive(client, scope.workspaceId, "project", projectId);
  }

  list(scope: WorkspaceScope, projectId: string) {
    return transaction(this.pool, async (client) => {
      await this.verifyProject(client, scope, projectId, ["draft.read"]);
      const rows = await client.query<{
        block_id: string;
        state: unknown;
        updated_by: string;
        updated_at_ms: number;
      }>(
        `SELECT block_id, state, updated_by, updated_at_ms::float8 AS updated_at_ms
         FROM v2_authoring.playout_html_card_states
         WHERE workspace_id=$1 AND project_id=$2
         ORDER BY block_id LIMIT 500`,
        [scope.workspaceId, projectId],
      );
      return playoutHtmlCardStatesResponseSchema.parse({
        items: rows.rows.map((row) => ({
          blockId: row.block_id,
          state: row.state,
          updatedBy: row.updated_by,
          updatedAtMs: row.updated_at_ms,
        })),
      });
    });
  }

  upsert(
    scope: WorkspaceScope,
    projectId: string,
    blockId: string,
    value: unknown,
  ) {
    const input = upsertPlayoutHtmlCardStateRequestSchema.parse(value);
    return transaction(this.pool, async (client) => {
      await this.verifyProject(client, scope, projectId, [
        "draft.read",
        "playout.rehearse",
      ]);
      const {
        rows: [clock],
      } = await client.query<{ now: number }>(
        "SELECT floor(extract(epoch from clock_timestamp())*1000)::float8 AS now",
      );
      if (!clock) throw new Error("html_card_state_clock_missing");
      const now = clock.now;
      await client.query(
        `INSERT INTO v2_authoring.playout_html_card_states
           (workspace_id, project_id, block_id, state, updated_by, updated_at_ms)
         VALUES($1,$2,$3,$4::jsonb,$5,$6)
         ON CONFLICT(workspace_id,project_id,block_id) DO UPDATE
         SET state=$4::jsonb, updated_by=$5, updated_at_ms=$6`,
        [
          scope.workspaceId,
          projectId,
          blockId,
          JSON.stringify(input.state),
          scope.actorId,
          now,
        ],
      );
      return upsertPlayoutHtmlCardStateResponseSchema.parse({
        item: {
          blockId,
          state: input.state,
          updatedBy: scope.actorId,
          updatedAtMs: now,
        },
      });
    });
  }

  remove(scope: WorkspaceScope, projectId: string, blockId: string) {
    return transaction(this.pool, async (client) => {
      await this.verifyProject(client, scope, projectId, [
        "draft.read",
        "playout.rehearse",
      ]);
      const result = await client.query(
        `DELETE FROM v2_authoring.playout_html_card_states
         WHERE workspace_id=$1 AND project_id=$2 AND block_id=$3`,
        [scope.workspaceId, projectId, blockId],
      );
      return deletePlayoutHtmlCardStateResponseSchema.parse({
        blockId,
        deleted: (result.rowCount ?? 0) > 0,
      });
    });
  }
}
