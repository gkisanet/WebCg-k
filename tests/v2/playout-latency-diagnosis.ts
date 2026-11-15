/** Sequential idle/load runs against one explicitly started, traced, disposable fixture. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
process.chdir(root);
const trialRoot =
  process.env.WEBCG_LATENCY_TRIAL_ROOT ??
  ".local/v2/latency-followup/diagnosis";
assert(
  /^\.local\/v2\/[a-z0-9/-]+$/.test(trialRoot) && !trialRoot.includes(".."),
);
const directory = `${trialRoot}/before`;
const server = JSON.parse(await readFile(`${directory}/server.json`, "utf8"));
assert(
  server.requestTrace &&
    server.apiOrigin === "http://127.0.0.1:4186" &&
    !server.controlApiOrigin,
);
const credentials = JSON.parse(
  await readFile(`${directory}/fixture.json`, "utf8"),
);
const phases = (process.env.WEBCG_LATENCY_DIAG_PHASES ?? "idle,load").split(
  ",",
);
assert(phases.length <= 2 && phases.every((p) => p === "idle" || p === "load"));
for (const phase of phases) {
  const env = {
    ...process.env,
    WEBCG_LATENCY_API_ORIGIN: server.apiOrigin,
    WEBCG_LATENCY_CONTROL_API_ORIGIN: server.apiOrigin,
    WEBCG_LATENCY_STUDIO_ORIGIN: server.studioOrigin,
    WEBCG_LATENCY_RENDERER_ORIGIN: server.rendererOrigin,
    WEBCG_LATENCY_FIXTURE: `${directory}/fixture.json`,
    WEBCG_LATENCY_INDEPENDENT_RENDERER: "1",
    WEBCG_LATENCY_AUTH_SESSION: "1",
    WEBCG_LATENCY_REQUEST_TRACE: "1",
    WEBCG_LATENCY_SAMPLES: process.env.WEBCG_LATENCY_SAMPLES ?? "100",
    WEBCG_LATENCY_WARMUP: "6",
  };
  await fetch(`${server.apiOrigin}/latency-metrics`).then((r) => {
    assert(r.ok);
    return r.json();
  });
  const abort = new AbortController();
  let loadRequests = 0;
  let loadFailed = false;
  const load =
    phase === "load"
      ? (async () => {
          while (!abort.signal.aborted) {
            try {
              const response = await fetch(`${server.apiOrigin}/latency-load`, {
                signal: abort.signal,
              });
              assert(response.ok);
              await response.json();
              loadRequests++;
            } catch {
              if (!abort.signal.aborted) loadFailed = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        })()
      : Promise.resolve();
  const child = spawn(
    process.execPath,
    ["--import", "tsx", `${root}tests/v2/local-playout-latency.check.ts`],
    {
      cwd: `${root}apps/api`,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let log = "";
  child.stdout.on("data", (chunk) => {
    log += chunk;
  });
  child.stderr.on("data", (chunk) => {
    log += chunk;
  });
  const status = await new Promise((resolve) => child.on("exit", resolve));
  abort.abort();
  await load;
  for (const { password } of Object.values(credentials.accounts) as {
    password: string;
  }[])
    log = log.replaceAll(password, "[redacted]");
  log = log.replace(/bootstrap=[A-Za-z0-9_-]+/g, "bootstrap=[redacted]");
  await writeFile(`${trialRoot}/${phase}.log`, log, { mode: 0o600 });
  assert.equal(status, 0, `Failed ${phase}; inspect private log`);
  assert(!loadFailed);
  const evidence = /"evidenceDirectory":"([^"]+)"/.exec(log)?.[1];
  assert(evidence);
  const result = JSON.parse(await readFile(`${evidence}/result.json`, "utf8"));
  assert(
    result.samples.every(
      (s: { readyRequests: number }) => s.readyRequests === 0,
    ),
  );
  const metrics = await fetch(`${server.apiOrigin}/latency-metrics`).then(
    (r) => {
      assert(r.ok);
      return r.json();
    },
  );
  const entry = {
    phase,
    evidence,
    loadRequests,
    summary: result.monotonicSummary,
    clocks: result.clocks,
    metrics,
  };
  await writeFile(`${trialRoot}/${phase}.json`, JSON.stringify(entry, null, 2));
  console.info(
    JSON.stringify({ phase, evidence, loadRequests, summary: entry.summary }),
  );
}
