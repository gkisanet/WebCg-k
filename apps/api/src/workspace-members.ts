import {
  type JobRole,
  memberPageQuerySchema,
  workspaceMemberDirectorySchema,
} from "@webcg/contracts";
import type { Pool } from "pg";
import { transaction } from "./db";
import { authorize, type WorkspaceScope } from "./workspaces";

/** A display-only directory of currently readable workspace memberships. */
export function workspaceMembers(
  pool: Pool,
  scope: WorkspaceScope,
  value: unknown,
) {
  const query = memberPageQuerySchema.parse(value);
  return transaction(pool, async (client) => {
    await authorize(client, scope, ["draft.read"]);
    const result = await client.query<{
      actor_id: string;
      actor_label: string | null;
      job_role: JobRole;
    }>(
      `SELECT actor_id,actor_label,job_role FROM v2_authoring.memberships
       WHERE workspace_id=$1 AND ($2::text IS NULL OR actor_id COLLATE "C">$2)
       AND 'draft.read'=ANY(capabilities)
       ORDER BY actor_id COLLATE "C" LIMIT $3`,
      [scope.workspaceId, query.after ?? null, query.limit + 1],
    );
    const items = result.rows.slice(0, query.limit).map((row) => ({
      actorId: row.actor_id,
      label: row.actor_label ?? row.actor_id,
      jobRole: row.job_role,
    }));
    const parsed = workspaceMemberDirectorySchema.safeParse({
      items,
      nextCursor:
        result.rows.length > query.limit
          ? (items.at(-1)?.actorId ?? null)
          : null,
    });
    if (!parsed.success) throw Error("member_directory_integrity");
    return parsed.data;
  });
}
