import { createPool } from "./db";
import { executeResultPreparation } from "./operation-result-preparation-worker";
import { OperationResultPreparations } from "./operation-result-preparations";

const pool = createPool(process.env.WEBCG_V2_DATABASE_URL ?? "");
const store = new OperationResultPreparations(pool);
const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => stop.abort());
try {
  if (
    !(
      await pool.query("SELECT 1 FROM v2_authoring.migrations WHERE version=59")
    ).rowCount
  )
    throw Error("operation_preparation_migration_required");
  do {
    try {
      const row = await store.claim();
      if (row) {
        const finished = await executeResultPreparation(
          store,
          row,
          stop.signal,
        );
        console.info(
          JSON.stringify({
            type: "operation.result.preparation",
            id: row.id,
            finished,
          }),
        );
      }
    } catch {
      console.error(
        "Result preparation worker: attempt deferred; inspect persisted state.",
      );
      if (process.argv.includes("--once")) process.exitCode = 1;
    }
    if (process.argv.includes("--once")) break;
    if (!stop.signal.aborted)
      await new Promise((resolve) => setTimeout(resolve, 250));
  } while (!stop.signal.aborted);
} finally {
  await pool.end();
}
