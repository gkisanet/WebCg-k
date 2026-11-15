/** Separate Node process for the opt-in split-service latency fixture. */
import assert from "node:assert/strict";
import { ApiMetrics } from "../../apps/api/src/api-metrics";
import { createApi } from "../../apps/api/src/app";
import { supabaseAuthentication } from "../../apps/api/src/auth";
import { createPool } from "../../apps/api/src/db";
import { fixtureDatabaseUrl } from "./api/fixture-db";

const port = Number(process.env.WEBCG_LATENCY_CONTROL_PORT);
assert(Number.isInteger(port) && (port === 0 || port >= 1024) && port <= 65535);
const pool = createPool(fixtureDatabaseUrl());
const metrics = new ApiMetrics();
const key = process.env.WEBCG_LATENCY_AUTH_PUBLIC_KEY;
assert(key);
const app = createApi({
  pool,
  metrics,
  serviceRole: "playout",
  authenticate: supabaseAuthentication(
    "http://127.0.0.1:56441",
    key,
    fetch,
    true,
  ),
  publicRendererUrl: process.env.WEBCG_LATENCY_RENDERER_ORIGIN,
});
app.get(
  "/latency-metrics",
  { config: { rendererAuth: true, serviceCommon: true } },
  () => metrics.snapshot(),
);
const origin = await app.listen({ host: "127.0.0.1", port });
process.send?.({ ready: true, origin });
let closing = false;
const close = async () => {
  if (closing) return;
  closing = true;
  await app.close();
  await pool.end();
  if (process.connected) process.disconnect();
};
process.once("SIGTERM", close);
process.once("SIGINT", close);
process.once("disconnect", close);
