/** Run after integration tests: the real server also starts its fixture maintenance timers. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPool, migrate } from "../../apps/api/src/db";
import { fixtureDatabaseUrl } from "./api/fixture-db";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const pool = createPool(fixtureDatabaseUrl());
try {
  await migrate(pool);
} finally {
  await pool.end();
}
const reservation = createServer();
await new Promise<void>((resolve) =>
  reservation.listen(0, "127.0.0.1", resolve),
);
const address = reservation.address();
assert(address && typeof address !== "string");
await new Promise<void>((resolve, reject) =>
  reservation.close((error) => (error ? reject(error) : resolve())),
);
const root = await mkdtemp(join(tmpdir(), "webcg-api-metrics-"));
const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
  cwd: resolve("apps/api"),
  env: {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    WEBCG_V2_DATABASE_URL: fixtureDatabaseUrl(),
    WEBCG_V2_ASSET_ROOT: root,
    WEBCG_V2_THUMBNAIL_ROOT: join(root, "thumbnails"),
    WEBCG_V2_API_PORT: String(address.port),
    WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
    // Anonymous requests never contact Auth; no real user or provider credentials are needed.
    WEBCG_V2_AUTH_URL: "http://127.0.0.1:56441",
    WEBCG_V2_AUTH_PUBLIC_KEY: "fixture-unused-public-key",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "",
  diagnostic = "",
  exited = false;
child.stdout.on("data", (chunk: Buffer) => {
  output = (output + chunk.toString()).slice(-1024 * 1024);
});
child.stderr.on("data", (chunk: Buffer) => {
  diagnostic = (diagnostic + chunk.toString()).slice(-2 * 1024 * 1024);
});
const exit = new Promise<number | null>((resolve) => {
  child.once("error", () => {
    exited = true;
    resolve(null);
  });
  child.once("close", (code) => {
    exited = true;
    resolve(code);
  });
});
const samples = () =>
  diagnostic.split("\n").flatMap((line) => {
    try {
      const value = JSON.parse(line);
      return value.type === "webcg.api.metrics" ? [value] : [];
    } catch {
      return [];
    }
  });
async function until(check: () => boolean, timeout: number) {
  const deadline = Date.now() + timeout;
  while (!check()) {
    assert(
      !exited,
      `Fixture server stopped: ${diagnostic.replaceAll(fixtureDatabaseUrl(), "<fixture-db>")}`,
    );
    assert(Date.now() < deadline, "Fixture server observation deadline");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
try {
  await until(() => output.includes("API listening"), 30000);
  const response = await fetch(
    `http://127.0.0.1:${address.port}/api/v2/session?private=secret-query`,
  );
  assert.equal(response.status, 401);
  await response.arrayBuffer();
  await until(() => samples().some((sample) => sample.series.length), 20000);
  const sample = samples().find((value) => value.series.length);
  assert.equal(sample.active, 0);
  assert.equal(sample.series.length, 1);
  assert.equal(sample.series[0].statusBuckets[0], 1);
  assert.deepEqual(
    [
      sample.series[0].route,
      sample.series[0].method,
      sample.series[0].statusClass,
      sample.series[0].count,
    ],
    ["/api/v2/session", "GET", 4, 1],
  );
  assert(!JSON.stringify(samples()).includes("secret-query"));
  const beforeClose = samples().length;
  child.kill("SIGTERM");
  const forced = setTimeout(() => child.kill("SIGKILL"), 10000);
  try {
    assert.equal(await exit, 0);
  } finally {
    clearTimeout(forced);
  }
  assert(samples().length > beforeClose);
  const directory = resolve(".local/v2/api-metrics");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "acceptance.json"),
    `${JSON.stringify({ checks: ["real server entrypoint", "15 second aggregate timer", "anonymous 401 counted without query", "shutdown flush and exit zero"], samples: samples().length, maximumLineBytes: Math.max(...samples().map((value) => Buffer.byteLength(JSON.stringify(value)))), retainedCredentials: false }, null, 2)}\n`,
  );
  console.info("API metrics entrypoint: 4 checks passed.");
} finally {
  if (!exited) child.kill("SIGKILL");
  await exit;
  await rm(root, { recursive: true, force: true });
}
