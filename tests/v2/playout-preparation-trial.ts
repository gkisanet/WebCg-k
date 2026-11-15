/** Start playout-latency-fixture before editing, then after editing. Run sequential ABBA. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
process.chdir(root);
const trialRoot =
  process.env.WEBCG_LATENCY_TRIAL_ROOT ?? ".local/v2/playout-preparation";
assert(
  /^\.local\/v2\/[a-z0-9/-]+$/.test(trialRoot) && !trialRoot.includes(".."),
);
const trials: unknown[] = [];
const results: Record<string, Record<string, unknown>[]> = {
  before: [],
  after: [],
};
for (const label of ["before", "after", "after", "before"]) {
  const directory = `${trialRoot}/${label}`;
  const server = JSON.parse(await readFile(`${directory}/server.json`, "utf8"));
  const env = {
    ...process.env,
    WEBCG_LATENCY_API_ORIGIN: server.apiOrigin,
    WEBCG_LATENCY_CONTROL_API_ORIGIN:
      server.controlApiOrigin ?? server.apiOrigin,
    WEBCG_LATENCY_STUDIO_ORIGIN: server.studioOrigin,
    WEBCG_LATENCY_RENDERER_ORIGIN: server.rendererOrigin,
    WEBCG_LATENCY_FIXTURE: `${directory}/fixture.json`,
    WEBCG_LATENCY_INDEPENDENT_RENDERER: "1",
    WEBCG_LATENCY_AUTH_SESSION: "1",
    WEBCG_LATENCY_ALLOW_LOCAL_MISMATCH:
      process.env.WEBCG_LATENCY_ALLOW_LOCAL_MISMATCH ?? "0",
    WEBCG_LATENCY_SAMPLES: "24",
    WEBCG_LATENCY_WARMUP: "6",
  };
  await fetch(`${server.apiOrigin}/latency-metrics`).then((response) => {
    assert(response.ok);
    return response.json();
  });
  if (server.controlApiOrigin)
    await fetch(`${server.controlApiOrigin}/latency-metrics`).then(
      (response) => {
        assert(response.ok);
        return response.json();
      },
    );
  if (server.queryTrace)
    await fetch(`${server.apiOrigin}/latency-query-metrics`).then((r) => {
      assert(r.ok);
      return r.json();
    });
  const loadAbort = new AbortController();
  let loadRequests = 0;
  let loadError = false;
  const loadTask =
    process.env.WEBCG_LATENCY_LOAD === "1"
      ? (async () => {
          while (!loadAbort.signal.aborted) {
            try {
              const response = await fetch(`${server.apiOrigin}/latency-load`, {
                signal: loadAbort.signal,
              });
              if (!response.ok) {
                loadError = true;
                break;
              }
              await response.json();
              loadRequests++;
            } catch {
              if (!loadAbort.signal.aborted) loadError = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        })()
      : Promise.resolve();
  const child = spawn(
    process.execPath,
    ["--import", "tsx", `${root}tests/v2/local-playout-latency.check.ts`],
    { cwd: `${root}apps/api`, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  child.stdout.on("data", (data) => {
    output += data;
  });
  child.stderr.on("data", (data) => {
    output += data;
  });
  const status = await new Promise((resolve) => child.on("exit", resolve));
  loadAbort.abort();
  await loadTask;
  const log = `${trialRoot}/trial-${trials.length + 1}-${label}.log`;
  const credentials = JSON.parse(
    await readFile(`${directory}/fixture.json`, "utf8"),
  );
  for (const account of Object.values(credentials.accounts) as {
    password: string;
  }[])
    output = output.replaceAll(account.password, "[redacted]");
  output = output.replace(/bootstrap=[A-Za-z0-9_-]+/g, "bootstrap=[redacted]");
  await writeFile(log, output, { mode: 0o600 });
  assert.equal(status, 0, `Trial failed; inspect ${log}`);
  assert(!loadError, "Authoring load failed");
  const match = /"evidenceDirectory":"([^"]+)"/.exec(output);
  assert(match?.[1]);
  const result = JSON.parse(await readFile(`${match[1]}/result.json`, "utf8"));
  if (label === "after")
    assert(
      result.samples.every(
        (sample: { readyRequests: number }) => sample.readyRequests === 0,
      ),
      "Prepared TAKE issued an extra ready request",
    );
  results[label]?.push(...result.samples);
  const metrics = await fetch(`${server.apiOrigin}/latency-metrics`).then(
    (response) => {
      assert(response.ok);
      return response.json();
    },
  );
  const controlMetrics = server.controlApiOrigin
    ? await fetch(`${server.controlApiOrigin}/latency-metrics`).then(
        (response) => {
          assert(response.ok);
          return response.json();
        },
      )
    : undefined;
  const queryMetrics = server.queryTrace
    ? await fetch(`${server.apiOrigin}/latency-query-metrics`).then((r) => {
        assert(r.ok);
        return r.json();
      })
    : undefined;
  const entry = {
    queryMetrics,
    label,
    evidence: match[1],
    summary: result.summary,
    metrics,
    controlMetrics,
    loadRequests,
  };
  trials.push(entry);
  console.info(
    JSON.stringify({
      label,
      evidence: match[1],
      summary: result.summary,
      loadRequests,
    }),
  );
  await writeFile(`${trialRoot}/trials.json`, JSON.stringify(trials, null, 2));
}
const summary = Object.fromEntries(
  Object.entries(results).map(([label, samples]) => [
    label,
    Object.fromEntries(
      [
        "inputToFirstStyleFrameMs",
        "commandRoundTripMs",
        "inputToLocalPgmMs",
        "inputToTransitionCompleteMs",
        "readyRequests",
      ].map((key) => {
        const values = samples.map((s) => Number(s[key])).sort((a, b) => a - b);
        return [
          key,
          {
            n: values.length,
            p50:
              ((values[values.length / 2 - 1] ?? 0) +
                (values[values.length / 2] ?? 0)) /
              2,
            p95: values[Math.ceil(values.length * 0.95) - 1],
            max: values.at(-1),
          },
        ];
      }),
    ),
  ]),
);
await writeFile(
  `${trialRoot}/comparison.json`,
  JSON.stringify(summary, null, 2),
);
console.info(JSON.stringify({ comparison: summary }));
