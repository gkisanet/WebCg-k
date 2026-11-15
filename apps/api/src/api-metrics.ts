import { randomUUID } from "node:crypto";
import type { Writable } from "node:stream";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  emptyRequestWork,
  type RequestWork,
  requestWork,
  type WorkPhase,
} from "./request-work";

const durationBounds = [10, 50, 100, 500, 1000, 5000, 15000, 90000];
const sizeBounds = [1024, 16384, 262144, 2097152, 8388608, 33554432];
const statusCodes = [401, 403, 409, 413, 429, 503];
const maxRoutes = 512;
const maxSeries = 512;
type Series = {
  work: RequestWork;
  route: string;
  method: string;
  statusClass: number;
  outcome: "completed" | "aborted";
  count: number;
  statusBuckets: number[];
  durationMsSum: number;
  durationBuckets: number[];
  serializedBytesSum: number;
  serializedBytesMax: number;
  sizeBuckets: number[];
  unknownSize: number;
};
type Observation = {
  work: RequestWork;
  routeKey: string;
  started: number;
  bytes: number | null;
  finished: boolean;
};
const bucket = (bounds: number[], value: number) => {
  const index = bounds.findIndex((bound) => value <= bound);
  return index < 0 ? bounds.length : index;
};

/** Per-process, fixed-cardinality aggregates. Never retains raw URLs, IDs, headers, bodies or errors. */
export class ApiMetrics {
  private readonly instanceId = randomUUID();
  private readonly routes = new Map<
    string,
    { method: string; route: string }
  >();
  private series = new Map<string, Series>();
  private startedAt = new Date().toISOString();
  private started = performance.now();
  private active = 0;
  private peakActive = 0;
  private overflowedResponses = 0;

  register(method: string, route: string) {
    const key = `${method} ${route}`;
    if (this.routes.size < maxRoutes && route.length <= 256)
      this.routes.set(key, { method, route });
  }
  begin(method: string, route: string | undefined): Observation {
    this.active++;
    this.peakActive = Math.max(this.peakActive, this.active);
    const key = `${method} ${route}`;
    return {
      work: emptyRequestWork(),
      routeKey: this.routes.has(key) ? key : "UNMATCHED",
      started: performance.now(),
      bytes: null,
      finished: false,
    };
  }
  finish(observation: Observation, status: number, outcome: Series["outcome"]) {
    if (observation.finished) return;
    observation.finished = true;
    this.active--;
    const statusClass = outcome === "aborted" ? 0 : Math.floor(status / 100);
    const category = statusClass >= 1 && statusClass <= 5 ? statusClass : 0;
    let route = this.routes.get(observation.routeKey) ?? {
      method: "OTHER",
      route: "UNMATCHED",
    };
    let key = `${observation.routeKey} ${category} ${outcome}`;
    if (!this.series.has(key) && this.series.size >= maxSeries) {
      this.overflowedResponses++;
      key = `OVERFLOW ${category} ${outcome}`;
      route = { method: "OTHER", route: "OVERFLOW" };
    }
    let row = this.series.get(key);
    if (!row) {
      row = {
        work: emptyRequestWork(),
        ...route,
        statusClass: category,
        outcome,
        count: 0,
        statusBuckets: Array(statusCodes.length + 1).fill(0),
        durationMsSum: 0,
        durationBuckets: Array(durationBounds.length + 1).fill(0),
        serializedBytesSum: 0,
        serializedBytesMax: 0,
        sizeBuckets: Array(sizeBounds.length + 1).fill(0),
        unknownSize: 0,
      };
      this.series.set(key, row);
    }
    const elapsed = Math.max(0, performance.now() - observation.started);
    row.count++;
    for (const phase of Object.keys(row.work) as WorkPhase[]) {
      row.work[phase].count += observation.work[phase].count;
      row.work[phase].durationMs += observation.work[phase].durationMs;
    }
    const selectedStatus = statusCodes.indexOf(status);
    const statusIndex =
      selectedStatus < 0 ? statusCodes.length : selectedStatus;
    row.statusBuckets[statusIndex] = (row.statusBuckets[statusIndex] ?? 0) + 1;
    row.durationMsSum += elapsed;
    const durationIndex = bucket(durationBounds, elapsed);
    row.durationBuckets[durationIndex] =
      (row.durationBuckets[durationIndex] ?? 0) + 1;
    if (observation.bytes === null) row.unknownSize++;
    else {
      row.serializedBytesSum += observation.bytes;
      row.serializedBytesMax = Math.max(
        row.serializedBytesMax,
        observation.bytes,
      );
      const sizeIndex = bucket(sizeBounds, observation.bytes);
      row.sizeBuckets[sizeIndex] = (row.sizeBuckets[sizeIndex] ?? 0) + 1;
    }
  }
  snapshot() {
    const ended = performance.now();
    const endedAt = new Date().toISOString();
    const result = {
      type: "webcg.api.metrics",
      schemaVersion: 1,
      instanceId: this.instanceId,
      startedAt: this.startedAt,
      endedAt,
      intervalMs: ended - this.started,
      active: this.active,
      peakActive: this.peakActive,
      overflowedResponses: this.overflowedResponses,
      durationBoundsMs: durationBounds,
      sizeBoundsBytes: sizeBounds,
      statusCodes: [...statusCodes, "other"],
      series: [...this.series.values()],
    };
    this.series = new Map();
    this.started = ended;
    this.startedAt = endedAt;
    this.peakActive = this.active;
    this.overflowedResponses = 0;
    return result;
  }
}

export function registerApiMetrics(app: FastifyInstance, metrics: ApiMetrics) {
  const observations = new WeakMap<FastifyRequest, Observation>();
  app.addHook("onRoute", (route) => {
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method])
      metrics.register(method, route.url);
  });
  app.addHook("onRequest", (request, reply, done) => {
    const observation = metrics.begin(request.method, request.routeOptions.url);
    observations.set(request, observation);
    // A disconnect can occur after the request body has been read, so onRequestAbort alone is insufficient.
    reply.raw.once("close", () => {
      if (!reply.raw.writableFinished)
        metrics.finish(observation, 0, "aborted");
    });
    requestWork.run(observation.work, done);
  });
  app.addHook("onSend", async (request, _reply, payload) => {
    const observation = observations.get(request);
    if (observation)
      observation.bytes =
        typeof payload === "string"
          ? Buffer.byteLength(payload)
          : Buffer.isBuffer(payload)
            ? payload.byteLength
            : payload == null
              ? 0
              : null;
    return payload;
  });
  app.addHook("onResponse", async (request, reply) => {
    const observation = observations.get(request);
    if (observation) metrics.finish(observation, reply.statusCode, "completed");
  });
}

/** Stops writing when the sink reports backpressure; no private retry queue is retained. */
export function apiMetricsReporter(
  metrics: ApiMetrics,
  sink: Pick<Writable, "write" | "on" | "off">,
) {
  let blocked = false;
  let droppedIntervals = 0;
  const drain = () => {
    blocked = false;
  };
  const error = () => {
    blocked = true;
  };
  sink.on("drain", drain);
  sink.on("error", error);
  const flush = () => {
    const snapshot = metrics.snapshot();
    if (blocked) {
      droppedIntervals++;
      return;
    }
    try {
      const line = `${JSON.stringify({ ...snapshot, droppedIntervals })}\n`;
      if (Buffer.byteLength(line) > 1024 * 1024) {
        droppedIntervals++;
        return;
      }
      blocked = !sink.write(line);
      droppedIntervals = 0;
    } catch {
      droppedIntervals++;
    }
  };
  return {
    flush,
    close() {
      sink.off("drain", drain);
      sink.off("error", error);
    },
  };
}
