/** Fixture-only request correlation. No raw URL, body, SQL or credential capture. */
import { randomUUID } from "node:crypto";
import { ApiMetrics } from "../../apps/api/src/api-metrics";
import type { createApi } from "../../apps/api/src/app";
import { requestWork } from "../../apps/api/src/request-work";

const clock = () => ({ wall: Date.now(), monotonic: performance.now() });
type Timing = {
  id: string;
  method: string;
  route: string;
  received: ReturnType<typeof clock>;
  headers?: ReturnType<typeof clock>;
  finished?: ReturnType<typeof clock>;
  status?: number;
  outcome?: string;
  commandSequence?: number;
  responseBytes?: number;
  work?: ReturnType<ApiMetrics["begin"]>["work"];
};

export class PlayoutRequestTrace extends ApiMetrics {
  private readonly observations = new WeakMap<object, Timing>();
  private rows: Timing[] = [];
  private dropped = 0;
  constructor(private readonly limit = 16384) {
    super();
  }

  override begin(...args: Parameters<ApiMetrics["begin"]>) {
    const observation = super.begin(...args);
    const [method, route] = args;
    if (route?.startsWith("/api/v2/")) {
      const entry = { id: randomUUID(), method, route, received: clock() };
      this.observations.set(observation.work, entry);
      this.rows.push(entry);
      if (this.rows.length > this.limit) {
        this.rows.shift();
        this.dropped++;
      }
    }
    return observation;
  }

  override finish(...args: Parameters<ApiMetrics["finish"]>) {
    const [observation, status, outcome] = args;
    const entry = this.observations.get(observation.work);
    if (entry && !entry.finished) {
      entry.finished = clock();
      entry.status = status;
      entry.outcome = outcome;
      entry.work = structuredClone(observation.work);
    }
    super.finish(...args);
  }

  attach(app: ReturnType<typeof createApi>) {
    app.addHook("preSerialization", async (_request, _reply, payload) => {
      const work = requestWork.getStore();
      const entry = work && this.observations.get(work);
      if (entry && payload && typeof payload === "object") {
        const directive = Reflect.get(payload, "directive");
        const command =
          Reflect.get(payload, "command") ??
          (directive && typeof directive === "object"
            ? Reflect.get(directive, "command")
            : undefined);
        const sequence =
          command && typeof command === "object"
            ? Reflect.get(command, "sequence")
            : undefined;
        if (typeof sequence === "number") entry.commandSequence = sequence;
      }
      return payload;
    });
    app.addHook("onSend", async (_request, reply, payload) => {
      const work = requestWork.getStore();
      const entry = work && this.observations.get(work);
      if (entry && work) {
        entry.headers = clock();
        if (typeof payload === "string")
          entry.responseBytes = Buffer.byteLength(payload);
        reply.header("X-WebCG-Timing-Id", entry.id);
        reply.header(
          "Server-Timing",
          [
            `total;dur=${(entry.headers.monotonic - entry.received.monotonic).toFixed(3)}`,
            ...Object.entries(work).map(
              ([name, value]) => `${name};dur=${value.durationMs.toFixed(3)}`,
            ),
          ].join(", "),
        );
      }
      return payload;
    });
    app.get(
      "/latency-request-trace",
      { config: { rendererAuth: true, serviceCommon: true } },
      () => this.trace(),
    );
  }

  trace() {
    return {
      clock: "process-monotonic-v1",
      dropped: this.dropped,
      requests: structuredClone(this.rows),
    };
  }
}
