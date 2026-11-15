/** Interleaved central acceptance versus pre-authorized local trigger, same build.
 * Run serially: sharing the CPU/fixture DB with tests invalidates this probe. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const baseline = root;
const smoke = process.argv.includes("--smoke");
const batchSize = smoke ? 2 : 50;
const order = ["before", "after", "after", "before"] as const;
const out = join(
  root,
  `.local/v2/local-trigger-comparison/${new Date().toISOString().replaceAll(":", "-")}${smoke ? "-smoke" : ""}`,
);
await mkdir(out, { recursive: true });

async function fingerprint(checkout: string) {
  const files: Record<string, string> = {};
  async function walk(folder: string) {
    for (const entry of await readdir(join(checkout, folder), {
      withFileTypes: true,
    })) {
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile())
        files[path] = createHash("sha256")
          .update(await readFile(join(checkout, path)))
          .digest("hex");
    }
  }
  for (const folder of [
    "apps/api/src",
    "apps/output-client/src",
    "apps/renderer/src",
    "apps/renderer/dist",
    "apps/studio/src",
    "packages/contracts/src",
    "packages/scene/src",
    "tests/v2/fixtures/assets",
  ])
    await walk(folder);
  for (const path of [
    "tests/v2/local-output-latency.check.ts",
    "tests/v2/local-trigger-comparison.check.ts",
    "tests/v2/fixtures/local-output-system.ts",
    "tests/v2/playout-latency-probe.ts",
    "tests/v2/playout-request-trace.ts",
    "tests/v2/fixtures/html-transitions.ts",
    "tests/v2/api/asset-fixtures.ts",
    "tests/v2/api/fixture-db.ts",
  ])
    files[path] = createHash("sha256")
      .update(await readFile(join(checkout, path)))
      .digest("hex");
  return files;
}
const code = {
  before: await fingerprint(baseline),
  after: await fingerprint(root),
};
await writeFile(
  join(out, "source-fingerprints.json"),
  JSON.stringify(code, null, 2),
);
const differences = Object.keys(code.after).filter(
  (path) => code.before[path] !== code.after[path],
);
assert.deepEqual(differences, []);
console.info(
  JSON.stringify({
    out,
    order,
    samplesPerArm: batchSize,
    productDifferences: differences,
  }),
);

type Sample = Record<string, number | string>;
type Result = {
  node: string;
  browser: string;
  samples: Sample[];
  errors: string[];
  final: { pending: null; layers: number; lease: null };
  [key: string]: unknown;
};
const arms: {
  index: number;
  variant: "before" | "after";
  result: Result;
  rawSha256: string;
}[] = [];
for (const [index, variant] of order.entries()) {
  const checkout = variant === "before" ? baseline : root;
  const log = await new Promise<string>((done, fail) => {
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        "../../tests/v2/local-output-latency.check.ts",
        "--recheck",
        "--local-only",
        `--batch-size=${batchSize}`,
        ...(variant === "after" ? ["--local-trigger"] : []),
      ],
      {
        cwd: join(checkout, "apps/api"),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
      for (const line of String(chunk).trim().split("\n")) {
        if (line.includes('"completed"'))
          console.info(JSON.stringify({ arm: index, variant, progress: line }));
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", fail);
    child.on("close", (code) => {
      void writeFile(
        join(out, `${index}-${variant}.log`),
        stdout + stderr,
      ).then(() => {
        if (code === 0) done(stdout);
        else fail(Error(`comparison arm ${index} exited ${code}: ${stderr}`));
      }, fail);
    });
  });
  const last = JSON.parse(log.trim().split("\n").at(-1) ?? "{}");
  const path = resolve(checkout, last.out, "result.json");
  assert(path.startsWith(`${checkout}/.local/v2/local-output-latency/`));
  const raw = await readFile(path);
  const result = JSON.parse(raw.toString()) as Result;
  assert.equal(result.samples.length, batchSize);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.final, { pending: null, layers: 0, lease: null });
  for (const sample of result.samples) {
    assert.equal(sample.mode, "local");
    assert.equal(sample.rendererAssetRequests, 0);
    assert.equal(sample.centralFileReads, 0);
  }
  if (arms[0]) {
    assert.equal(result.node, arms[0].result.node);
    assert.equal(result.browser, arms[0].result.browser);
  }
  arms.push({
    index,
    variant,
    result,
    rawSha256: createHash("sha256").update(raw).digest("hex"),
  });
  await writeFile(
    join(out, "progress.json"),
    JSON.stringify({ order, arms }, null, 2),
  );
  console.info(
    JSON.stringify({
      arm: index,
      variant,
      done: true,
      samples: result.samples.length,
      summary: result.summary,
    }),
  );
}
const metrics = [
  "requestToFirstFrameMs",
  "requestToCompletionMs",
  "requestToStartedMs",
  "commandResponseMs",
  "uncertaintyMs",
  "armMs",
  "stageMs",
];
const summary = Object.fromEntries(
  (["before", "after"] as const).map((variant) => {
    const samples = arms
      .filter((arm) => arm.variant === variant)
      .flatMap((arm) => arm.result.samples);
    return [
      variant,
      Object.fromEntries(
        metrics.map((metric) => {
          const values = samples
            .map((row) => Number(row[metric]))
            .sort((a, b) => a - b);
          return [
            metric,
            {
              n: values.length,
              ...Object.fromEntries(
                (
                  [
                    ["p50", 0.5],
                    ["p95", 0.95],
                    ["p99", 0.99],
                    ["max", 1],
                  ] as const
                ).map(([name, q]) => [
                  name,
                  values[Math.ceil(values.length * q) - 1],
                ]),
              ),
            },
          ];
        }),
      ),
    ];
  }),
);
assert.deepEqual(await fingerprint(baseline), code.before);
assert.deepEqual(await fingerprint(root), code.after);
const result = {
  scope:
    "Same final build and local asset path; before=central acceptance after trigger, after=pre-authorized local trigger. Arm and stage times reported separately. Fixture auth and isolated DB, real HTTP/Chromium; request-to-visible-layer rAF, not Studio keypress or physical pixels",
  smoke,
  order,
  batchSize,
  code,
  summary,
  arms,
  final: {
    allArmsExited: 0,
    pending: null,
    layers: 0,
    lease: null,
    browserErrors: 0,
    warmAssetRequests: 0,
  },
};
await writeFile(join(out, "result.json"), JSON.stringify(result, null, 2));
console.info(JSON.stringify({ out, summary, final: result.final }));
