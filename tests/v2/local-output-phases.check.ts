/** Analyze --diagnose output without issuing any API requests.
 * Node/Chromium monotonic clocks are calibrated per page. SQL timings are
 * accumulated query waits, not database CPU time or disjoint pipeline phases. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { PlayoutRequestTrace } from "./playout-request-trace";

type Sample = {
  mode: "central" | "local";
  group: number;
  index: number;
  sequence: number;
  requestAt: number;
  clockOffsetMs: number;
  requestToFirstFrameMs: number;
  requestToStartedMs: number;
  uncertaintyMs: number;
  browserSyncs: {
    sequence: number;
    headersAt: number;
    parsedAt: number;
    responseBytes: number;
  }[];
};
const path = process.argv[2];
assert(path, "provide a local-output-latency --diagnose result.json path");
const raw = await readFile(path);
const source = JSON.parse(raw.toString()) as {
  diagnose: boolean;
  node: string;
  browser: string;
  samples: Sample[];
  requestTrace: ReturnType<PlayoutRequestTrace["trace"]>;
};
assert.equal(source.diagnose, true);
assert.equal(source.requestTrace.dropped, 0);
const samples = source.samples.map((sample) => {
  const matching = source.requestTrace.requests.filter(
    (row) => row.commandSequence === sample.sequence,
  );
  const commands = matching.filter(
    (row) => row.method === "POST" && row.route.endsWith("/commands"),
  );
  assert.equal(commands.length, 1);
  const command = commands[0];
  assert(command?.headers && command.work);
  const browser = sample.browserSyncs.find(
    (row) => row.sequence === sample.sequence,
  );
  assert(browser);
  const browserParsedAt = browser.parsedAt + sample.clockOffsetMs;
  const sync = matching
    .filter(
      (row) =>
        row.method === "GET" &&
        row.route.endsWith("/playout-renderer/sync") &&
        row.headers &&
        row.headers.monotonic <= browserParsedAt + sample.uncertaintyMs,
    )
    .sort(
      (a, b) => (b.headers?.monotonic ?? 0) - (a.headers?.monotonic ?? 0),
    )[0];
  assert(sync?.headers && sync.work);
  const phases = {
    requestToCommandHeadersMs: command.headers.monotonic - sample.requestAt,
    commandHeadersToSyncHeadersMs:
      sync.headers.monotonic - command.headers.monotonic,
    syncHeadersToBrowserJsonMs: browserParsedAt - sync.headers.monotonic,
    browserJsonToStartedMs:
      sample.requestAt + sample.requestToStartedMs - browserParsedAt,
    startedToFirstFrameMs:
      sample.requestToFirstFrameMs - sample.requestToStartedMs,
  };
  assert(
    Math.abs(
      Object.values(phases).reduce((sum, value) => sum + value, 0) -
        sample.requestToFirstFrameMs,
    ) < 0.000001,
  );
  assert.equal(sync.responseBytes, browser.responseBytes);
  return {
    sample,
    command,
    sync,
    phases,
    costs: {
      commandQueryMs: command.work.transactionQuery.durationMs,
      commandQueryCount: command.work.transactionQuery.count,
      syncQueryMs: sync.work.transactionQuery.durationMs,
      syncQueryCount: sync.work.transactionQuery.count,
      syncResponseBytes: sync.responseBytes,
    },
  };
});
const percentile = (values: number[], q: number) => {
  assert(values.length);
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.ceil(ordered.length * q) - 1];
};
const summary = Object.fromEntries(
  (["central", "local"] as const).map((mode) => {
    const rows = samples.filter((row) => row.sample.mode === mode);
    assert(rows[0]);
    const metrics = rows.map((row) => ({ ...row.phases, ...row.costs }));
    return [
      mode,
      Object.fromEntries(
        Object.keys(metrics[0] ?? {}).map((name) => {
          const values = metrics.map((row) => {
            const value = Reflect.get(row, name);
            assert(typeof value === "number" && Number.isFinite(value));
            return value;
          });
          return [
            name,
            {
              n: values.length,
              p50: percentile(values, 0.5),
              p95: percentile(values, 0.95),
              max: percentile(values, 1),
            },
          ];
        }),
      ),
    ];
  }),
);
const output = join(dirname(path), "phase-analysis.json");
await writeFile(
  output,
  JSON.stringify(
    {
      source: path,
      sourceSha256: createHash("sha256").update(raw).digest("hex"),
      node: source.node,
      browser: source.browser,
      quantile: "nearest-rank",
      note: "Diagnostic samples include trace overhead. SQL costs overlap phases; phase p50 values do not add to total p50. Do not use separate diagnostic runs to claim a causal latency improvement.",
      summary,
      samples,
    },
    null,
    2,
  ),
);
console.info(JSON.stringify({ output, summary }));
