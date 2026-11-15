import type { CuesheetItem } from "@webcg/contracts";
import type { PoolClient } from "pg";
import { ApiError } from "./errors";

/** The caller holds the cue-head write lock and has assigned ordinary item
 * revisions. Restoring a deleted ID or changing an existing item must advance
 * its permanent token. Unchanged items preserve their existing token. The item-row
 * trigger records the resulting maximum only if the whole write commits. */
export async function monotonicCuesheetItemRevisions(
  client: PoolClient,
  workspaceId: string,
  cuesheetId: string,
  current: readonly CuesheetItem[],
  proposed: CuesheetItem[],
  currentCueRevision: number,
): Promise<CuesheetItem[]> {
  for (const item of [...current, ...proposed])
    if (item.workspaceId !== workspaceId || item.cuesheetId !== cuesheetId)
      throw new Error("cuesheet_item_identity_scope_mismatch");
  const currentById = new Map(current.map((item) => [item.id, item]));
  const changedIds = proposed
    .filter((item) => currentById.get(item.id)?.revision !== item.revision)
    .map((item) => item.id)
    .sort();
  if (!changedIds.length) return proposed;
  const result = await client.query<{
    item_id: string;
    last_revision: string;
  }>(
    `SELECT item_id,last_revision FROM v2_authoring.cuesheet_item_identities
     WHERE workspace_id=$1 AND cuesheet_id=$2 AND item_id=ANY($3::text[])
     ORDER BY item_id FOR UPDATE`,
    [workspaceId, cuesheetId, changedIds],
  );
  const revisions = new Map(
    result.rows.map((row) => [row.item_id, Number(row.last_revision)]),
  );
  return proposed.map((item) => {
    const stored = revisions.get(item.id);
    const currentRevision = currentById.get(item.id)?.revision;
    if (stored === undefined || currentRevision === item.revision) return item;
    const previous = Math.max(currentRevision ?? 0, stored);
    if (
      !Number.isSafeInteger(previous) ||
      previous < 1 ||
      previous >= Number.MAX_SAFE_INTEGER
    )
      throw new ApiError(409, "revision_conflict", currentCueRevision);
    return { ...item, revision: previous + 1 };
  });
}
