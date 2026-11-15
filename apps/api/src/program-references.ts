import type { PoolClient } from "pg";
import { ApiError } from "./errors";
import { assertResourceActive } from "./resource-lifecycle-state";

/** Legacy IDs may remain unchanged, but every new link belongs to this workspace. */
export async function validateProgramLinks(
  client: PoolClient,
  workspaceId: string,
  ids: string[],
  previous: string[] = [],
) {
  const additions = ids.filter((id) => !previous.includes(id));
  if (!additions.length) return;
  const found = await client.query<{ id: string }>(
    "SELECT id FROM v2_authoring.programs WHERE workspace_id = $1 AND id = ANY($2::text[]) FOR SHARE",
    [workspaceId, additions],
  );
  if (new Set(found.rows.map((row) => row.id)).size !== new Set(additions).size)
    throw new ApiError(400, "invalid_request");
  for (const id of additions)
    await assertResourceActive(client, workspaceId, "program", id);
}
