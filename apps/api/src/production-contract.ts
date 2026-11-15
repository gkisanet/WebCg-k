import {
  productionApiOperations,
  productionApiSchemas,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import { automationRoutePath } from "./automation-contract";

export const isProductionRoute = (url: string) =>
  /^\/api\/v2\/workspaces\/[^/]+\/programs(?:\/[^/]+)?$/.test(url) ||
  /^\/api\/v2\/workspaces\/[^/]+\/cuesheets(?:\/[^/]+(?:\/(?:items|basic-info))?)?$/.test(
    url,
  );
/** Preserve existing input/auth ordering. Validate successful JSON without stripping fields. */
export function registerProductionContract(app: FastifyInstance) {
  const entries = new Map(
    productionApiOperations.map((op) => [
      `${op.method} ${automationRoutePath(op.path)}`,
      op,
    ]),
  );
  if (entries.size !== productionApiOperations.length)
    throw Error("duplicate_production_contract");
  const registered = new Set<string>();
  app.addHook("onRoute", (route) => {
    if (
      route.url === "/api/v2/workspaces/:workspaceId/operations/:action/:key"
    ) {
      const previous = route.preSerialization;
      route.preSerialization = [
        ...(Array.isArray(previous) ? previous : previous ? [previous] : []),
        async (request, reply, payload) => {
          const { action } = request.params as { action: string };
          if (
            /^(program\.(create|save)|cuesheet\.(create|save|items\.save|duplicate|basic-info|append|event\.apply))$/.test(
              action,
            ) &&
            reply.statusCode === 200 &&
            !productionApiSchemas.Receipt.safeParse(payload).success
          )
            throw Error("production_receipt_response_contract");
          return payload;
        },
      ];
      return;
    }
    if (!isProductionRoute(route.url)) return;
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      if (method === "HEAD" && entries.has(`GET ${route.url}`)) continue;
      const key = `${method} ${route.url}`,
        op = entries.get(key);
      if (!op) throw Error(`undocumented_production_route:${key}`);
      if (registered.has(key)) throw Error(`duplicate_production_route:${key}`);
      if (route.bodyLimit !== op.bodyLimit)
        throw Error(`production_body_limit_mismatch:${key}`);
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
              !productionApiSchemas[op.response].safeParse(payload).success)
          )
            throw Error(`production_response_contract:${op.operationId}`);
          return payload;
        },
      ];
    }
  });
  app.addHook("onReady", async () => {
    const missing = [...entries.keys()].filter((key) => !registered.has(key));
    if (missing.length)
      throw Error(`unregistered_production_contract:${missing.join(",")}`);
  });
}
