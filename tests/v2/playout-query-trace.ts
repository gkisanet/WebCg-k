/** Bounded, fixture-only SQL timing. Keeps templates' hashes, never SQL/parameters/IDs. */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type { createApi } from "../../apps/api/src/app";
import type { createPool } from "../../apps/api/src/db";

type Pool = ReturnType<typeof createPool>;

type Query = { fingerprint: string; label: string; ms: number };
type Trace = {
  method: string;
  route: string;
  status: number;
  queries: Query[];
};
export class PlayoutQueryTrace {
  private readonly context = new AsyncLocalStorage<Trace>();
  private readonly labels = new Map<
    string,
    { fingerprint: string; label: string }
  >();
  private traces: Trace[] = [];
  pool(pool: Pool): Pool {
    return new Proxy(pool, {
      get: (target, property) => {
        if (property === "connect")
          return async () => {
            const client = await target.connect();
            return new Proxy(client, {
              get: (connection, key) => {
                if (key === "query")
                  return (...args: unknown[]) => {
                    const trace = this.context.getStore();
                    if (
                      !trace ||
                      typeof args[0] !== "string" ||
                      typeof args.at(-1) === "function"
                    )
                      return Reflect.apply(connection.query, connection, args);
                    const sql = args[0];
                    let label = this.labels.get(sql);
                    if (!label) {
                      const verb =
                        sql.trim().split(/\s+/, 1)[0]?.toUpperCase() ?? "QUERY";
                      const table =
                        /v2_authoring\.([a-z_]+)/.exec(sql)?.[1] ??
                        (/pg_advisory/.test(sql)
                          ? "operation_lock"
                          : /clock_timestamp/.test(sql)
                            ? "clock"
                            : "transaction");
                      label = {
                        fingerprint: createHash("sha256")
                          .update(sql)
                          .digest("hex")
                          .slice(0, 16),
                        label: `${verb} ${table}`,
                      };
                      if (this.labels.size < 512) this.labels.set(sql, label);
                    }
                    const started = performance.now();
                    return Promise.resolve(
                      Reflect.apply(connection.query, connection, args),
                    ).finally(() => {
                      if (trace.queries.length < 128)
                        trace.queries.push({
                          ...label,
                          ms: performance.now() - started,
                        });
                    });
                  };
                const value = Reflect.get(connection, key);
                return typeof value === "function"
                  ? value.bind(connection)
                  : value;
              },
            });
          };
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }
  register(app: ReturnType<typeof createApi>) {
    const observations = new WeakMap<object, Trace>();
    app.addHook("onRequest", (request, _reply, done) => {
      const trace: Trace = {
        method: request.method,
        route: request.routeOptions.url ?? "unknown",
        status: 0,
        queries: [],
      };
      observations.set(request, trace);
      this.context.run(trace, done);
    });
    app.addHook("onResponse", async (request, reply) => {
      const trace = observations.get(request);
      if (
        trace &&
        trace.method === "POST" &&
        trace.route.includes("/sessions/") &&
        trace.route.endsWith("/commands") &&
        this.traces.length < 256
      )
        this.traces.push({ ...trace, status: reply.statusCode });
    });
    app.get(
      "/latency-query-metrics",
      { config: { rendererAuth: true, serviceCommon: true } },
      () => {
        const traces = this.traces;
        this.traces = [];
        return { traces };
      },
    );
  }
}
