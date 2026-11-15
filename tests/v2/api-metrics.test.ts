import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, it } from "vitest";
import { ApiMetrics, apiMetricsReporter } from "../../apps/api/src/api-metrics";
import { createApi } from "../../apps/api/src/app";
import { createPool } from "../../apps/api/src/db";
import { ApiError } from "../../apps/api/src/errors";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
function fixture() {
  const metrics = new ApiMetrics();
  const pool = createPool("postgresql://unused:unused@127.0.0.1:1/unused");
  const app = createApi({
    pool,
    metrics,
    authenticate: async (token) =>
      token === "secret-token" ? { id: "secret-actor" } : null,
  });
  cleanup.push(
    () => pool.end(),
    () => app.close(),
  );
  return { app, metrics };
}
const headers = { authorization: "Bearer secret-token" };
it("aggregates real HTTP JSON/binary/stream responses without tokens, paths, parameters, bodies or error text", async () => {
  const { app, metrics } = fixture();
  app.get("/metrics-fixture/:id", () => ({
    manuscript: "secret-manuscript 가",
  }));
  app.get("/metrics-binary", (_request, reply) =>
    reply.type("application/octet-stream").send(Buffer.alloc(4096)),
  );
  app.get("/metrics-stream", (_request, reply) => {
    const stream = new PassThrough();
    stream.end("secret-stream");
    return reply.send(stream);
  });
  app.get("/metrics-failure", () => {
    throw Error("secret-database-password");
  });
  app.get("/metrics-busy", () => {
    throw new ApiError(429, "cue_ai_busy");
  });
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  for (const [path, status] of [
    ["/metrics-fixture/secret-id?key=secret-query", 200],
    ["/metrics-binary", 200],
    ["/metrics-stream", 200],
    ["/metrics-failure", 503],
    ["/metrics-busy", 429],
  ] as const) {
    const response = await fetch(origin + path, { headers });
    expect(response.status).toBe(status);
    await response.arrayBuffer();
  }
  const denied = await fetch(`${origin}/metrics-fixture/private-id`);
  expect(denied.status).toBe(401);
  await denied.arrayBuffer();
  for (let i = 0; i < 20; i++) {
    const missing = await fetch(
      `${origin}/secret-unmatched-${i}?token=secret`,
      { headers },
    );
    await missing.arrayBuffer();
    expect(missing.status).toBe(404);
  }
  const snapshot = metrics.snapshot();
  expect(snapshot.active).toBe(0);
  expect(
    snapshot.series.find((row) => row.route === "/metrics-busy")
      ?.statusBuckets[4],
  ).toBe(1);
  expect(
    snapshot.series.find((row) => row.route === "/metrics-failure")
      ?.statusBuckets[5],
  ).toBe(1);
  expect(snapshot.series.reduce((sum, row) => sum + row.count, 0)).toBe(26);
  expect(snapshot.series.find((row) => row.route === "UNMATCHED")?.count).toBe(
    20,
  );
  expect(
    snapshot.series.find(
      (row) => row.route === "/metrics-fixture/:id" && row.statusClass === 2,
    )?.serializedBytesSum,
  ).toBe(
    Buffer.byteLength(JSON.stringify({ manuscript: "secret-manuscript 가" })),
  );
  expect(
    snapshot.series.find((row) => row.route === "/metrics-binary")
      ?.serializedBytesSum,
  ).toBe(4096);
  expect(
    snapshot.series.find((row) => row.route === "/metrics-stream")?.unknownSize,
  ).toBe(1);
  expect(JSON.stringify(snapshot)).not.toContain("secret");
  expect(metrics.snapshot().series).toEqual([]);
});
it("counts a real disconnect once and keeps in-flight work visible across intervals", async () => {
  const { app, metrics } = fixture();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = () => {};
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  app.get("/metrics-wait", async () => {
    started();
    await gate;
    return { done: true };
  });
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const controller = new AbortController();
  const response = fetch(`${origin}/metrics-wait`, {
    headers,
    signal: controller.signal,
  }).catch(() => null);
  try {
    await ready;
    expect(metrics.snapshot().active).toBe(1);
    expect(metrics.snapshot().active).toBe(1);
    controller.abort();
    await response;
    const completed: ReturnType<ApiMetrics["snapshot"]>["series"] = [];
    await expect
      .poll(() => {
        const snapshot = metrics.snapshot();
        completed.push(...snapshot.series);
        return snapshot.active;
      })
      .toBe(0);
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: "aborted",
      count: 1,
      statusClass: 0,
    });
  } finally {
    release();
  }
  // Direct duplicate finish covers late onResponse after socket close without a second decrement.
  const observation = metrics.begin("GET", "/metrics-wait");
  metrics.finish(observation, 0, "aborted");
  metrics.finish(observation, 200, "completed");
  const snapshot = metrics.snapshot();
  expect(snapshot.active).toBe(0);
  expect(snapshot.series).toHaveLength(1);
  expect(snapshot.series[0]).toMatchObject({ outcome: "aborted", count: 1 });
});
it("caps route/series cardinality and includes every request in an overflow aggregate", () => {
  const metrics = new ApiMetrics();
  for (let i = 0; i < 10000; i++) {
    metrics.register("GET", `/route-${i}`);
    for (const status of [200, 400, 503]) {
      const observation = metrics.begin("GET", `/route-${i}`);
      metrics.finish(observation, status, "completed");
    }
  }
  const snapshot = metrics.snapshot();
  expect(snapshot.series.length).toBeLessThanOrEqual(524);
  expect(snapshot.overflowedResponses).toBeGreaterThan(0);
  expect(snapshot.series.reduce((sum, row) => sum + row.count, 0)).toBe(30000);
  expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThan(1024 * 1024);
  for (const row of snapshot.series) {
    expect(row.statusBuckets.reduce((sum, value) => sum + value, 0)).toBe(
      row.count,
    );
    expect(row.durationBuckets.reduce((sum, value) => sum + value, 0)).toBe(
      row.count,
    );
    expect(row.unknownSize).toBe(row.count);
  }
});
it("drops blocked intervals, reports the loss after drain, and contains synchronous sink failures", () => {
  class Sink extends EventEmitter {
    lines: string[] = [];
    blocked = true;
    failing = false;
    write(value: string) {
      if (this.failing) throw Error("secret-sink-error");
      this.lines.push(value);
      return !this.blocked;
    }
  }
  const metrics = new ApiMetrics(),
    sink = new Sink();
  const reporter = apiMetricsReporter(metrics, sink as unknown as PassThrough);
  reporter.flush();
  for (let i = 0; i < 100; i++) reporter.flush();
  expect(sink.lines).toHaveLength(1);
  sink.blocked = false;
  sink.emit("drain");
  reporter.flush();
  expect(JSON.parse(sink.lines[1] ?? "").droppedIntervals).toBe(100);
  sink.failing = true;
  expect(() => reporter.flush()).not.toThrow();
  sink.failing = false;
  reporter.flush();
  expect(JSON.parse(sink.lines[2] ?? "").droppedIntervals).toBe(1);
  reporter.close();
  expect(sink.listenerCount("drain")).toBe(0);
  expect(sink.listenerCount("error")).toBe(0);
});
