/** Opt-in real local Auth + isolated fixture DB + private API/Studio/renderer.
 * Keeps the loaded API implementation stable for sequential before/after trials.
 * Never starts, migrates, or issues output commands against the development DB.
 */
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  authoringCapabilities,
  parsePlayoutOutputSnapshot,
} from "@webcg/contracts";
import { createServer } from "vite";
import { ApiMetrics } from "../../apps/api/src/api-metrics";
import { createApi } from "../../apps/api/src/app";
import { supabaseAuthentication } from "../../apps/api/src/auth";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import { registerStudioAssets } from "../../apps/api/src/studio-assets";
import { fixtureDatabaseUrl, fixtureHtmlValidator } from "./api/fixture-db";
import { htmlTransitionFixture } from "./fixtures/html-transitions";
import { PlayoutQueryTrace } from "./playout-query-trace";
import { PlayoutRequestTrace } from "./playout-request-trace";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const label = process.argv[2];
assert(label === "before" || label === "after");
const ports = label === "before" ? [4186, 5197, 5198] : [4188, 5199, 5200];
const [defaultApiPort, rendererPort, studioPort] = ports as [
  number,
  number,
  number,
];
const apiPort = Number(process.env.WEBCG_LATENCY_API_PORT ?? defaultApiPort);
assert(Number.isInteger(apiPort) && apiPort >= 1024 && apiPort <= 65535);
const apiOrigin = `http://127.0.0.1:${apiPort}`;
const built = process.env.WEBCG_LATENCY_BUILT === "1";
const rendererOrigin = built ? apiOrigin : `http://127.0.0.1:${rendererPort}`;
const studioOrigin = built ? apiOrigin : `http://127.0.0.1:${studioPort}`;
const trialRoot =
  process.env.WEBCG_LATENCY_TRIAL_ROOT ?? ".local/v2/playout-preparation";
assert(
  /^\.local\/v2\/[a-z0-9/-]+$/.test(trialRoot) && !trialRoot.includes(".."),
);
const out = `${trialRoot}/${label}`;
const split = process.env.WEBCG_LATENCY_SPLIT === "1";
let controlApiOrigin: string | undefined;
if (process.argv.includes("--stop")) {
  const previous = JSON.parse(await readFile(`${out}/server.json`, "utf8"));
  const args = (await readFile(`/proc/${previous.pid}/cmdline`, "utf8")).split(
    "\0",
  );
  assert(
    args.some((arg) => arg.endsWith("playout-latency-fixture.ts")) &&
      args.includes(previous.label ?? label),
  );
  process.kill(previous.pid, "SIGTERM");
  for (let i = 0; i < 50; i++) {
    try {
      process.kill(previous.pid, 0);
    } catch {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  console.info(JSON.stringify({ stopped: label, pid: previous.pid }));
  process.exit(0);
}
await mkdir(out, { recursive: true, mode: 0o700 });
const secrets = JSON.parse(await readFile(".local/v2/secrets.json", "utf8"));
assert.equal(secrets.marker, "webcg-v2-local-v1");
const encode = (v: unknown) =>
  Buffer.from(JSON.stringify(v)).toString("base64url");
const payload = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role: "anon", exp: Math.floor(Date.now() / 1000) + 7200 })}`;
const anon = `${payload}.${createHmac("sha256", secrets.jwt).update(payload).digest("base64url")}`;
const account = { email: "editor@webcg.local", password: secrets.editor };
const login = await fetch(
  "http://127.0.0.1:56441/auth/v1/token?grant_type=password",
  {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify(account),
    signal: AbortSignal.timeout(10000),
  },
);
assert(
  login.ok,
  "Local fixture account unavailable; no password reset or external fallback",
);
const auth = (await login.json()) as { user: { id: string } };
const queryTrace =
  process.env.WEBCG_LATENCY_QUERY_TRACE === "1"
    ? new PlayoutQueryTrace()
    : undefined;
const rawPool = createPool(fixtureDatabaseUrl());
const pool = queryTrace?.pool(rawPool) ?? rawPool;
await migrate(pool);
const workspace = `execution-team-${randomUUID().replaceAll("-", "")}`;
await bootstrapWorkspace(pool, {
  workspaceId: workspace,
  actorId: auth.user.id,
  jobRole: "designer",
  capabilities: [...authoringCapabilities],
});
await writeFile(
  `${out}/fixture.json`,
  JSON.stringify({ workspace, accounts: { A: account, B: account } }),
  { mode: 0o600 },
);
const metrics =
  process.env.WEBCG_LATENCY_REQUEST_TRACE === "1"
    ? new PlayoutRequestTrace()
    : new ApiMetrics();
const app = createApi({
  serviceRole: split ? "authoring" : "all",
  metrics,
  pool,
  authenticate: supabaseAuthentication(
    "http://127.0.0.1:56441",
    anon,
    fetch,
    true,
  ),
  publicRendererUrl: `${rendererOrigin}/`,
  htmlValidator: fixtureHtmlValidator,
});
queryTrace?.register(app);
if (metrics instanceof PlayoutRequestTrace) metrics.attach(app);
app.get(
  "/latency-metrics",
  { config: { rendererAuth: true, serviceCommon: true } },
  () => metrics.snapshot(),
);
const loadPayload = JSON.stringify(htmlTransitionFixture().snapshot);
app.get(
  "/latency-load",
  { config: { rendererAuth: true, serviceCommon: true } },
  () => {
    const until = performance.now() + 15;
    let validations = 0;
    while (performance.now() < until) {
      parsePlayoutOutputSnapshot(JSON.parse(loadPayload));
      validations++;
    }
    return { validations };
  },
);
if (built)
  await registerStudioAssets(app, {
    studio: fileURLToPath(new URL("../../apps/studio/dist/", import.meta.url)),
    renderer: fileURLToPath(
      new URL("../../apps/renderer/dist/", import.meta.url),
    ),
  });
await app.listen({ host: "127.0.0.1", port: apiPort });
let control: ReturnType<typeof fork> | undefined;
if (split) {
  control = fork(
    fileURLToPath(new URL("./playout-latency-control.ts", import.meta.url)),
    [],
    {
      execArgv: ["--import", "tsx"],
      cwd: fileURLToPath(new URL("../../apps/api/", import.meta.url)),
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: {
        ...process.env,
        WEBCG_LATENCY_CONTROL_PORT: "0",
        WEBCG_LATENCY_AUTH_PUBLIC_KEY: anon,
        WEBCG_LATENCY_RENDERER_ORIGIN: `${rendererOrigin}/`,
      },
    },
  );
  control.stdout?.pipe(process.stdout);
  control.stderr?.pipe(process.stderr);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("control_fixture_start_timeout")),
      20000,
    );
    control?.once("message", (value) => {
      assert(
        value &&
          typeof value === "object" &&
          "ready" in value &&
          value.ready === true,
      );
      assert("origin" in value && typeof value.origin === "string");
      const address = new URL(value.origin);
      assert(
        address.hostname === "127.0.0.1" &&
          address.protocol === "http:" &&
          address.origin === value.origin,
      );
      controlApiOrigin = address.origin;
      clearTimeout(timer);
      resolve();
    });
    control?.once("exit", () => {
      clearTimeout(timer);
      reject(Error("control_fixture_exited"));
    });
  });
}
process.env.WEBCG_V2_API_PROXY = apiOrigin;
if (controlApiOrigin) process.env.WEBCG_V2_PLAYOUT_PROXY = controlApiOrigin;
else delete process.env.WEBCG_V2_PLAYOUT_PROXY;
const renderer = built
  ? undefined
  : await createServer({
      root: "apps/renderer",
      configFile: "apps/renderer/vite.config.ts",
      server: {
        host: "127.0.0.1",
        port: rendererPort,
        strictPort: true,
        watch: null,
      },
      define: {
        "import.meta.env.VITE_WEBCG_V2_PREPARED_WIRE": JSON.stringify(
          process.env.WEBCG_LATENCY_PREPARED_WIRE ?? "0",
        ),
        "import.meta.env.VITE_WEBCG_V2_RENDERER_FAST_PATH": JSON.stringify(
          process.env.WEBCG_LATENCY_RENDERER_FAST_PATH ?? "1",
        ),
        "import.meta.env.VITE_WEBCG_V2_POST_FRAME_REPORTS": JSON.stringify(
          process.env.WEBCG_LATENCY_POST_FRAME_REPORTS ?? "0",
        ),
      },
    });
await renderer?.listen();
const studio = built
  ? undefined
  : await createServer({
      root: "apps/studio",
      configFile: "apps/studio/vite.config.ts",
      server: {
        host: "127.0.0.1",
        port: studioPort,
        strictPort: true,
        watch: null,
      },
    });
await studio?.listen();
await writeFile(
  `${out}/server.json`,
  JSON.stringify({
    pid: process.pid,
    workspace,
    apiOrigin,
    studioOrigin,
    rendererOrigin,
    controlApiOrigin,
    controlPid: control?.pid,
    queryTrace: !!queryTrace,
    requestTrace: metrics instanceof PlayoutRequestTrace,
    label,
  }),
);
console.info(
  JSON.stringify({
    ready: true,
    label,
    workspace,
    apiOrigin,
    studioOrigin,
    rendererOrigin,
    controlApiOrigin,
  }),
);
let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, async () => {
    if (closing) return;
    closing = true;
    control?.kill("SIGTERM");
    await studio?.close();
    await renderer?.close();
    await app.close();
    await pool.end();
  });
