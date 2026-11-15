import { createPool, migrate } from "./db";

const pool = createPool(process.env.WEBCG_V2_DATABASE_URL ?? "");
try {
  await migrate(pool);
  console.info("v2 authoring migration complete");
} finally {
  await pool.end();
}
