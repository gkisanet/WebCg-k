import type { PoolClient } from "pg";
/** Allocate delivery IDs under one workspace gate until commit. Feed readers hold
 * its shared side before taking the SQL snapshot; they never acquire resource
 * locks afterwards. This prevents a lower, uncommitted ID falling under a later
 * all-read cutoff. Writers enter only after acquiring their resource locks. */
export async function lockCommunicationDelivery(
  client: PoolClient,
  workspaceId: string,
  shared = false,
) {
  await client.query(
    shared
      ? "SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))"
      : "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
    [`design-task-delivery:${workspaceId}`],
  );
}
