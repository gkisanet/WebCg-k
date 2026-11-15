import { fileURLToPath } from "node:url";
import { apiServiceRole } from "../../../packages/contracts/src/playout-routing";
import { createAiGateway } from "./ai-gateway";
import { loadAiEncryptionKey } from "./ai-secrets";
import { AiSettingsService } from "./ai-settings";
import { ApiMetrics, apiMetricsReporter } from "./api-metrics";
import { createApi } from "./app";
import { LocalAssetFiles } from "./asset-files";
import { supabaseAuthentication } from "./auth";
import { createPool } from "./db";
import { chromiumHtmlValidator } from "./html-validation-renderer";
import { PlayoutSessionStore } from "./playout-sessions";
import { RegisteredFonts } from "./registered-fonts";
import { ResourceLifecycle } from "./resource-lifecycle";
import { registerStudioAssets } from "./studio-assets";
import { ThumbnailCache } from "./thumbnail-cache";
import { chromiumThumbnailRenderer } from "./thumbnail-renderer";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required; no v1 or test fallback`);
  return value;
}
const authenticate = supabaseAuthentication(
  required("WEBCG_V2_AUTH_URL"),
  required("WEBCG_V2_AUTH_PUBLIC_KEY"),
  undefined,
  process.env.WEBCG_V2_ALLOW_LOCAL_AUTH === "1",
);
const pool = createPool(required("WEBCG_V2_DATABASE_URL"));
const serviceRole = apiServiceRole(process.env.WEBCG_V2_API_ROLE);
if (process.env.WEBCG_V2_SERVE_STUDIO === "1" && serviceRole !== "all")
  throw new Error(
    "Built Studio requires the all API role; split roles need an external proxy",
  );
const port = Number(process.env.WEBCG_V2_API_PORT ?? "4280");
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("Invalid API port");
const studioOrigin =
  process.env.WEBCG_V2_SERVE_STUDIO === "1"
    ? `http://127.0.0.1:${port}`
    : "http://127.0.0.1:5278";
const assetFiles = new LocalAssetFiles(required("WEBCG_V2_ASSET_ROOT"));
const registeredFonts = process.env.WEBCG_V2_FONT_CATALOG
  ? await RegisteredFonts.fromFile(process.env.WEBCG_V2_FONT_CATALOG)
  : new RegisteredFonts();
const metrics = new ApiMetrics();
const metricsReporter = apiMetricsReporter(metrics, process.stderr);
let metricsTimer: ReturnType<typeof setInterval> | undefined;
let outputRecoveryComplete = false;
const app = createApi({
  serviceRole,
  isReady: () => outputRecoveryComplete,
  metrics,
  htmlValidator:
    process.env.WEBCG_V2_HTML_VALIDATOR_URL ||
    process.env.WEBCG_V2_ALLOW_LOCAL_AUTH === "1"
      ? chromiumHtmlValidator(
          process.env.WEBCG_V2_HTML_VALIDATOR_URL ??
            `${studioOrigin}/html-validation.html`,
        )
      : undefined,
  thumbnailRenderer:
    process.env.WEBCG_V2_THUMBNAIL_RENDERER_URL ||
    process.env.WEBCG_V2_ALLOW_LOCAL_AUTH === "1"
      ? chromiumThumbnailRenderer(
          process.env.WEBCG_V2_THUMBNAIL_RENDERER_URL ??
            `${studioOrigin}/thumbnail-capture.html`,
        )
      : undefined,
  thumbnailCache: new ThumbnailCache(
    process.env.WEBCG_V2_THUMBNAIL_ROOT ??
      `${required("WEBCG_V2_ASSET_ROOT")}-thumbnails`,
  ),
  aiSettings: new AiSettingsService(
    pool,
    {
      ...process.env,
      WEBCG_HTML_AI_DISABLED:
        process.env.WEBCG_V2_CUE_AI_ENABLED === "1" ? "0" : "1",
    },
    await loadAiEncryptionKey(
      process.env.WEBCG_V2_AI_KEY_FILE ??
        `${required("WEBCG_V2_ASSET_ROOT")}-ai-master.key`,
    ),
  ),
  cueAi: createAiGateway({
    ...process.env,
    WEBCG_HTML_AI_DISABLED:
      process.env.WEBCG_V2_CUE_AI_ENABLED === "1" ? "0" : "1",
  }),
  pool,
  authenticate,
  assetFiles,
  registeredFonts,
  publicRendererUrl: process.env.WEBCG_V2_PUBLIC_RENDERER_URL,
});
if (process.env.WEBCG_V2_SERVE_STUDIO === "1")
  await registerStudioAssets(app, {
    studio: fileURLToPath(new URL("../../studio/dist/", import.meta.url)),
    renderer: fileURLToPath(new URL("../../renderer/dist/", import.meta.url)),
  });
const lifecycle = new ResourceLifecycle(pool, assetFiles);
let maintenance: ReturnType<typeof setTimeout> | undefined;
let maintenanceTask: Promise<unknown> | undefined;
let closing = false;
const scheduleMaintenance = () => {
  maintenance = setTimeout(() => {
    maintenanceTask = lifecycle
      .sweep()
      .then((result) => {
        if (result.failed)
          console.error(
            `Archive maintenance: ${result.failed} item(s) deferred for retry`,
          );
      })
      .catch(() =>
        console.error("Archive maintenance failed; retrying on next interval"),
      )
      .finally(() => {
        if (!closing) scheduleMaintenance();
      });
  }, 60000);
  maintenance.unref();
};
// A command is only expired by renderer sync otherwise; a closed output window
// would leave it pending and lock every PGM control.
const playoutSessions = new PlayoutSessionStore(pool);
let commandExpiry: ReturnType<typeof setTimeout> | undefined;
let commandExpiryTask: Promise<unknown> | undefined;
let commandExpiryFailing = false;
const scheduleCommandExpiry = () => {
  commandExpiry = setTimeout(() => {
    commandExpiryTask = playoutSessions
      .expireLapsedCommands()
      .then((result) => result.failed === 0)
      .catch(() => false)
      .then((healthy) => {
        if (!healthy && !commandExpiryFailing)
          console.error("Playout command expiry failed; retrying");
        commandExpiryFailing = !healthy;
      })
      .finally(() => {
        if (!closing) scheduleCommandExpiry();
      });
  }, 2000);
  commandExpiry.unref();
};
app.addHook("onClose", async () => {
  closing = true;
  clearInterval(metricsTimer);
  metricsReporter.flush();
  metricsReporter.close();
  clearTimeout(maintenance);
  clearTimeout(commandExpiry);
  await maintenanceTask;
  await commandExpiryTask;
  await pool.end();
});
try {
  const migration = await pool.query(
    "SELECT version FROM v2_authoring.migrations WHERE version = 69",
  );
  if (migration.rowCount !== 1) throw new Error("v2 migration missing");
  // Bind the port first: a failed duplicate launch must never stop the running
  // process's outputs. Requests get 503 until the durable recovery commits.
  await app.listen({ host: "127.0.0.1", port });
  const recovery =
    serviceRole === "authoring"
      ? { quarantined: 0, stopped: 0 }
      : await playoutSessions.stopOutputsAfterRestart();
  if (recovery.quarantined)
    console.error(
      `API restart: ${recovery.quarantined} invalid stored output session(s) quarantined; snapshots retained`,
    );
  if (recovery.stopped)
    console.info(
      `API restart: ${recovery.stopped} output stop(s) pending renderer acknowledgement`,
    );
  outputRecoveryComplete = true;
  metricsTimer = setInterval(() => metricsReporter.flush(), 15000);
  metricsTimer.unref();
  if (serviceRole !== "playout") scheduleMaintenance();
  if (serviceRole !== "authoring") scheduleCommandExpiry();
  console.info(`v2 ${serviceRole} API listening on 127.0.0.1:${port}`);
} catch {
  await app.close();
  throw new Error(
    "v2 API startup failed; check its database migration and listener configuration",
  );
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    void app.close();
  });
