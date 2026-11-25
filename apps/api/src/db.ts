import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool, type PoolClient } from "pg";
import { measureRequestWork, requestWork } from "./request-work";

export function createPool(connectionString: string) {
  if (!connectionString) throw new Error("WEBCG_V2_DATABASE_URL is required");
  const pool = new Pool({
    connectionString,
    max: 8,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
    application_name: "webcg-v2-authoring",
  });
  pool.on("error", () => {
    // pg removes the broken idle connection; do not crash or log credentials/queries.
    console.warn("v2 database idle connection lost");
  });
  return pool;
}

export async function transaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const connection = await measureRequestWork("transactionPool", () =>
    pool.connect(),
  );
  // Only this transaction sees the wrapper; never replace methods on a pooled
  // connection which may later serve another request. Callback queries are
  // passed through unchanged; stores use the promise query API.
  const client = requestWork.getStore()
    ? new Proxy(connection, {
        get(target, property) {
          if (property === "query")
            return (...args: unknown[]) => {
              const invoke = () => Reflect.apply(target.query, target, args);
              return typeof args.at(-1) === "function"
                ? invoke()
                : measureRequestWork("transactionQuery", invoke);
            };
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      })
    : connection;
  let broken = false;
  try {
    // Static simple-query batch: the same transaction-local safeguards are in
    // place before work starts, with one network exchange instead of three.
    await client.query(
      "BEGIN; SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '10s'",
    );
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      broken = true;
    }
    throw error;
  } finally {
    client.release(broken);
  }
}

/** Explicit CLI/test operation; never called by API startup. Additive, no reset. */
export async function migrate(pool: Pool) {
  const files = [
    "001-authoring.sql",
    "002-assets.sql",
    "003-publications.sql",
    "004-cuesheets.sql",
    "005-cuesheet-sections.sql",
    "006-cuesheet-air-date.sql",
    "007-programs.sql",
    "008-program-designs.sql",
    "009-graphic-bundles.sql",
    "010-bundle-drafts.sql",
    "011-private-resources.sql",
    "012-publication-assets.sql",
    "013-graphic-sharing.sql",
    "014-catalog-resources.sql",
    "015-communication.sql",
    // 016 is reserved by the server-connection-prep worktree.
    "017-cuesheet-workflow.sql",
    "018-designer-handoff.sql",
    "019-playout-preparation.sql",
    "020-onboarding.sql",
    "021-playout-grid-backups.sql",
    "022-work-assignees.sql",
    "023-program-draft-bindings.sql",
    "024-image-asset-metadata.sql",
    "025-preserve-published-program-slots.sql",
    "026-graphic-resource-metadata.sql",
    "027-playout-output-preparations.sql",
    "028-rehearsal-qualification.sql",
    "029-playout-execution.sql",
    "030-cuesheet-item-identities.sql",
    "031-html-catalog-publications.sql",
    "032-catalog-shared-snapshots.sql",
    "033-html-cuesheet-items.sql",
    "034-catalog-asset-grants.sql",
    "035-playout-source-notifications.sql",
    "036-communication-notices.sql",
    "037-design-tasks.sql",
    "038-design-task-results.sql",
    "039-program-assignees.sql",
    "040-output-clients.sql",
    "041-resource-lifecycle.sql",
    "042-asset-garbage-collection.sql",
    "043-cuesheet-ai.sql",
    "044-html-validations.sql",
    "045-automation.sql",
    "046-automation-playout.sql",
    "047-automation-alerts.sql",
    "048-automation-alert-withdrawal.sql",
    "049-automation-output-alerts.sql",
    "050-automation-approvals.sql",
    "051-automation-grants.sql",
    "052-automation-output-grants.sql",
    "053-workload-admission.sql",
    "054-operation-result-cache.sql",
    "055-document-transfer-cache.sql",
    "056-operation-read-context.sql",
    "057-operation-result-index.sql",
    "058-operation-result-preparations.sql",
    "059-cuesheet-segment-index.sql",
    "060-playout-output-modes.sql",
    "061-playout-events.sql",
    "062-playout-renderer-stages.sql",
    "063-playout-pending-expiry-index.sql",
    "064-playout-presence.sql",
    "065-ai-settings.sql",
    "066-svg-ai.sql",
    "067-whiteboards.sql",
    "068-whiteboard-live.sql",
    "069-unified-project-output.sql",
    "070-playout-event-topics.sql",
    "071-program-output-links.sql",
    "072-member-management.sql",
    "073-resource-provenance.sql",
    "074-safe-resource-retention.sql",
    "075-workspace-offboarding.sql",
    "076-global-resource-sharing.sql",
    "077-output-sync.sql",
    "078-output-sync-events.sql",
    "079-playout-html-card-states.sql",
  ];
  await transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(20260917, 2001)");
    await client.query("CREATE SCHEMA IF NOT EXISTS v2_authoring");
    await client.query(`CREATE TABLE IF NOT EXISTS v2_authoring.migrations (
      version integer PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    for (const file of files) {
      const version = Number(file.slice(0, 3));
      const sql = await readFile(
        new URL(`../migrations/${file}`, import.meta.url),
        "utf8",
      );
      const checksum = createHash("sha256").update(sql).digest("hex");
      const existing = await client.query<{ checksum: string }>(
        "SELECT checksum FROM v2_authoring.migrations WHERE version = $1",
        [version],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].checksum !== checksum)
          throw new Error(`Migration ${version} checksum mismatch`);
        continue;
      }
      await client.query(sql);
      await client.query(
        "INSERT INTO v2_authoring.migrations(version, checksum) VALUES ($1, $2)",
        [version, checksum],
      );
    }
  });
}
