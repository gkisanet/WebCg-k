import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { bootstrapSchema, bootstrapWorkspace } from "./bootstrap-workspace";
import { createPool } from "./db";

// Secrets stay in explicitly supplied server environment, not command arguments or config JSON.
const [file, mode] = process.argv.slice(2);
if (
  !file ||
  !isAbsolute(file) ||
  ![undefined, "--apply"].includes(mode) ||
  process.argv.length > 4
)
  throw new Error("Usage: bootstrap /absolute/path/workspace.json [--apply]");
const input = bootstrapSchema.parse(JSON.parse(await readFile(file, "utf8")));
if (mode !== "--apply") {
  console.info(
    "Preview only. Verify actorId in the dedicated v2 Auth project before --apply.",
  );
  console.info(JSON.stringify(input));
} else {
  const pool = createPool(process.env.WEBCG_V2_DATABASE_URL ?? "");
  try {
    await bootstrapWorkspace(pool, input);
    console.info("New v2 workspace and initial membership created.");
  } catch {
    throw new Error(
      "Bootstrap failed; nothing overwritten. Check v2 target, migration and new workspace ID.",
    );
  } finally {
    await pool.end();
  }
}
