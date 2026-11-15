import { lifecycleApiOperations, lifecycleApiSchemas } from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import { automationRoutePath } from "./automation-contract";

export const isLifecycleRoute = (url: string) =>
  /^\/api\/v2\/workspaces\/[^/]+\/resources(?:\/|$)/.test(url);
/** Existing handlers use shared inputs and keep current authorization ordering. */
export function registerLifecycleContract(app: FastifyInstance) {
  const entries = new Map(
    lifecycleApiOperations.map((op) => [
      `${op.method} ${automationRoutePath(op.path)}`,
      op,
    ]),
  );
  if (entries.size !== lifecycleApiOperations.length)
    throw Error("duplicate_lifecycle_contract");
  const registered = new Set<string>();
  app.addHook("onRoute", (route) => {
    if (!isLifecycleRoute(route.url)) return;
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      if (method === "HEAD" && entries.has(`GET ${route.url}`)) continue;
      const key = `${method} ${route.url}`,
        op = entries.get(key);
      if (!op) throw Error(`undocumented_lifecycle_route:${key}`);
      if (registered.has(key)) throw Error(`duplicate_lifecycle_route:${key}`);
      if (route.bodyLimit !== undefined)
        throw Error(`lifecycle_body_limit_mismatch:${key}`);
      registered.add(key);
      const previous = route.preSerialization;
      route.preSerialization = [
        ...(Array.isArray(previous) ? previous : previous ? [previous] : []),
        async (_request, reply, payload) => {
          if (
            reply.statusCode >= 200 &&
            reply.statusCode < 300 &&
            (reply.statusCode !== op.status ||
              !op.response ||
              !lifecycleApiSchemas[op.response].safeParse(payload).success)
          )
            throw Error(`lifecycle_response_contract:${op.operationId}`);
          return payload;
        },
      ];
    }
  });
  app.addHook("onReady", async () => {
    const missing = [...entries.keys()].filter((key) => !registered.has(key));
    if (missing.length)
      throw Error(`unregistered_lifecycle_contract:${missing.join(",")}`);
  });
}
