import { LocalAssetFiles } from "./asset-files";
import { AutomationApprovalWorker } from "./automation-approval-worker";
import { AutomationJobWorker } from "./automation-job-worker";
import { AutomationOutputWorker } from "./automation-output-worker";
import { createPool } from "./db";
import { resourceId } from "./drafts";

const workspaceId = resourceId.parse(
  process.env.WEBCG_V2_AUTOMATION_WORKSPACE ??
    process.env.WEBCG_V2_APPROVAL_WORKSPACE,
);
const pool = createPool(process.env.WEBCG_V2_DATABASE_URL ?? "");
const worker = new AutomationApprovalWorker(pool);
const jobs = new AutomationJobWorker(pool);
const output = process.argv.includes("--output");
const outputs = new AutomationOutputWorker(
  pool,
  process.env.WEBCG_V2_ASSET_ROOT
    ? new LocalAssetFiles(process.env.WEBCG_V2_ASSET_ROOT)
    : undefined,
);
const preparation = process.argv.includes("--preparation");
let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    closing = true;
  });
try {
  if (output && preparation)
    throw new Error("automation_worker_select_one_mode");
  const migration = await pool.query(
    "SELECT 1 FROM v2_authoring.migrations WHERE version=52",
  );
  if (!migration.rowCount)
    throw new Error("automation_worker_migration_required");
  do {
    try {
      const result = output
        ? await outputs.tick(workspaceId)
        : preparation
          ? await jobs.tick(workspaceId)
          : await worker.tick(workspaceId);
      if (result)
        console.info(
          JSON.stringify({
            ...("grant" in result
              ? { approvalId: result.grant.id }
              : { jobId: result.id }),
            status: result.status,
            ...("commandId" in result
              ? { commandId: result.commandId }
              : { runId: result.runId }),
          }),
        );
    } catch {
      console.error(
        "Automation worker: attempt deferred; inspect persisted task state.",
      );
      if (process.argv.includes("--once")) process.exitCode = 1;
    }
    if (process.argv.includes("--once")) break;
    if (!closing) await new Promise((resolve) => setTimeout(resolve, 250));
  } while (!closing);
} finally {
  await pool.end();
}
