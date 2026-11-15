import { randomBytes, randomUUID } from "node:crypto";
import { programOutputProfileSchema } from "@webcg/contracts";
import type { Pool, PoolClient } from "pg";
import { sha256 } from "./asset-files";
import { transaction } from "./db";
import { ApiError } from "./errors";
import {
  activeResourceSql,
  assertResourceActive,
} from "./resource-lifecycle-state";
import { authorize, type WorkspaceScope } from "./workspaces";

export type ProgramOutputLink = {
  id: string;
  workspace_id: string;
  project_id: string;
  profile: "hd" | "uhd";
  access_key: string;
  revoked: boolean;
};
export async function checkProgramOutputLink(client: PoolClient, id: string) {
  const link = (
    await client.query<ProgramOutputLink & { resource_active: boolean }>(
      `SELECT l.*,${activeResourceSql("project", "l.workspace_id", "l.project_id")} AS resource_active
       FROM v2_authoring.program_output_links l WHERE l.id=$1 FOR SHARE OF l`,
      [id],
    )
  ).rows[0];
  if (!link || link.revoked) throw new ApiError(401, "unauthenticated");
  if (!link.resource_active) throw new ApiError(404, "not_found");
  return link;
}

export class ProgramOutputLinks {
  constructor(private readonly pool: Pool) {}
  async get(scope: WorkspaceScope, projectId: string, value: unknown) {
    const profile = programOutputProfileSchema.parse(value);
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "playout.rehearse"]);
      await assertResourceActive(
        client,
        scope.workspaceId,
        "project",
        projectId,
      );
      const exists = await client.query(
        "SELECT 1 FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
        [scope.workspaceId, projectId],
      );
      if (!exists.rowCount) throw new ApiError(404, "not_found");
      const key = randomBytes(32).toString("base64url");
      const link = (
        await client.query<ProgramOutputLink>(
          `INSERT INTO v2_authoring.program_output_links(id,workspace_id,project_id,profile,access_key,key_hash)
         VALUES($1,$2,$3,$4,$5,$6)
         ON CONFLICT(workspace_id,project_id,profile) DO UPDATE
         SET access_key=CASE WHEN program_output_links.revoked THEN EXCLUDED.access_key ELSE program_output_links.access_key END,
             key_hash=CASE WHEN program_output_links.revoked THEN EXCLUDED.key_hash ELSE program_output_links.key_hash END,revoked=false
         RETURNING *`,
          [
            randomUUID(),
            scope.workspaceId,
            projectId,
            profile,
            key,
            sha256(Buffer.from(key)),
          ],
        )
      ).rows[0];
      if (!link) throw Error("program_output_link_missing");
      const rows = await client.query<{
        id: string;
        last_seen_at_ms: string;
        applied_sequence: string | null;
        applied_hash: string | null;
      }>(
        `SELECT connection_id::text AS id,last_seen_at_ms,applied_sequence,applied_hash
         FROM v2_authoring.playout_renderer_credentials WHERE program_link_id=$1 AND NOT revoked
         AND last_seen_at_ms > floor(extract(epoch FROM clock_timestamp())*1000)-15000
         ORDER BY last_seen_at_ms DESC LIMIT 32`,
        [link.id],
      );
      return {
        workspaceId: scope.workspaceId,
        projectId,
        profile,
        key: link.access_key,
        connections: rows.rows.map((r) => ({
          id: r.id,
          lastSeenAtMs: Number(r.last_seen_at_ms),
          sequence:
            r.applied_sequence === null ? null : Number(r.applied_sequence),
          hash: r.applied_hash,
        })),
      };
    });
  }
  async status(scope: WorkspaceScope, projectId: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      await assertResourceActive(
        client,
        scope.workspaceId,
        "project",
        projectId,
      );
      const rows = await client.query<{
        id: string;
        last_seen_at_ms: string;
        applied_sequence: string | null;
        applied_hash: string | null;
      }>(
        `SELECT rc.connection_id::text AS id,rc.last_seen_at_ms,rc.applied_sequence,rc.applied_hash
         FROM v2_authoring.playout_renderer_credentials rc
         JOIN v2_authoring.program_output_links l ON l.id=rc.program_link_id
         JOIN v2_authoring.playout_sessions s ON s.workspace_id=rc.workspace_id AND s.id=rc.session_id
         WHERE l.workspace_id=$1 AND l.project_id=$2 AND NOT l.revoked AND NOT rc.revoked AND NOT s.retired
         AND rc.last_seen_at_ms > floor(extract(epoch FROM clock_timestamp())*1000)-15000
         ORDER BY rc.last_seen_at_ms DESC LIMIT 32`,
        [scope.workspaceId, projectId],
      );
      return {
        connections: rows.rows.map((r) => ({
          id: r.id,
          lastSeenAtMs: Number(r.last_seen_at_ms),
          sequence:
            r.applied_sequence === null ? null : Number(r.applied_sequence),
          hash: r.applied_hash,
        })),
      };
    });
  }
  async revoke(scope: WorkspaceScope, projectId: string, value: unknown) {
    const profile = programOutputProfileSchema.parse(value);
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "playout.rehearse"]);
      const links = await client.query<{ id: string }>(
        "UPDATE v2_authoring.program_output_links SET revoked=true WHERE workspace_id=$1 AND project_id=$2 AND profile=$3 RETURNING id",
        [scope.workspaceId, projectId, profile],
      );
      for (const link of links.rows)
        await client.query(
          "UPDATE v2_authoring.playout_renderer_credentials SET revoked=true WHERE program_link_id=$1",
          [link.id],
        );
      return { revoked: true };
    });
  }
}
