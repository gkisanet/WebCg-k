import { readFile } from "node:fs/promises";
import { createPool } from "./db";
import { recordExternalPermission } from "./external-permissions";

// Explicit, single-asset administrative decision. No default grant or credential output.
const file = process.argv[2];
const connection = process.env.WEBCG_V2_DATABASE_URL;
if (!file || process.argv.length !== 3 || !connection)
  throw new Error("Provide a decision JSON file and WEBCG_V2_DATABASE_URL");
const decision: unknown = JSON.parse(await readFile(file, "utf8"));
const pool = createPool(connection);
try {
  const result = await recordExternalPermission(pool, decision);
  console.info(
    `External asset permission recorded at revision ${result.revision}`,
  );
} catch {
  throw new Error(
    "Asset permission not recorded; check the decision, current revision and database",
  );
} finally {
  await pool.end();
}
