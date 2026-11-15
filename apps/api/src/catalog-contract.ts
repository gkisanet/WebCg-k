import { catalogApiOperations, catalogApiSchemas } from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import { automationRoutePath } from "./automation-contract";

export const isCatalogRoute = (url: string) =>
  /^\/api\/v2\/workspaces\/[^/]+\/(?:catalog|html-publications|html-validations)(?:\/|$)/.test(
    url,
  );
/** Inputs use the shared request/query schemas in the existing handlers/Stores.
 * Preserve kind=grid publication 404 and existing authorization ordering.
 * PNG bypasses JSON serialization and is checked separately in HTTP acceptance.
 */
export function registerCatalogContract(app: FastifyInstance) {
  const entries = new Map(
    catalogApiOperations.map((op) => [
      `${op.method} ${automationRoutePath(op.path)}`,
      op,
    ]),
  );
  if (entries.size !== catalogApiOperations.length)
    throw Error("duplicate_catalog_contract");
  const registered = new Set<string>();
  app.addHook("onRoute", (route) => {
    if (!isCatalogRoute(route.url)) return;
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      if (method === "HEAD" && entries.has(`GET ${route.url}`)) continue;
      const key = `${method} ${route.url}`,
        op = entries.get(key);
      if (!op) throw Error(`undocumented_catalog_route:${key}`);
      if (registered.has(key)) throw Error(`duplicate_catalog_route:${key}`);
      if (route.bodyLimit !== op.bodyLimit)
        throw Error(`catalog_body_limit_mismatch:${key}`);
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
              !catalogApiSchemas[op.response].safeParse(payload).success)
          )
            throw Error(`catalog_response_contract:${op.operationId}`);
          return payload;
        },
      ];
    }
  });
  app.addHook("onReady", async () => {
    const missing = [...entries.keys()].filter((key) => !registered.has(key));
    if (missing.length)
      throw Error(`unregistered_catalog_contract:${missing.join(",")}`);
  });
}
