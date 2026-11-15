import type { ManagedResourceKind } from "@webcg/contracts";
import type { PoolClient } from "pg";
import { ApiError } from "./errors";

/** Only trusted SQL identifiers/expressions from the stores may be passed here. */
export function activeResourceSql(
  kind: ManagedResourceKind | string,
  workspace: string,
  id: string,
  expression = false,
) {
  return `NOT EXISTS (SELECT 1 FROM v2_authoring.resource_lifecycle deleted_resource
    WHERE deleted_resource.workspace_id=${workspace} AND deleted_resource.kind=${expression ? kind : `'${kind}'`}
      AND deleted_resource.resource_id=${id} AND (deleted_resource.archived_at IS NOT NULL OR deleted_resource.purged_at IS NOT NULL))`;
}
/** Check after acquiring the resource row lock so concurrent writes cannot revive deletion. */
export async function assertResourceActive(
  client: PoolClient,
  workspace: string,
  kind: ManagedResourceKind,
  id: string,
) {
  const result = await client.query(
    "SELECT 1 FROM v2_authoring.resource_lifecycle WHERE workspace_id=$1 AND kind=$2 AND resource_id=$3 AND (archived_at IS NOT NULL OR purged_at IS NOT NULL)",
    [workspace, kind, id],
  );
  if (result.rowCount) throw new ApiError(404, "not_found");
}
