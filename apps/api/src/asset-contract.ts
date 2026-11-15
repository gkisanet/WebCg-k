import { assetApiOperations, assetApiSchemas } from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import { automationRoutePath } from "./automation-contract";

export const isAssetRoute = (url: string) =>
  /^\/api\/v2\/workspaces\/[^/]+\/(?:assets|registered-fonts)(?:\/|$)/.test(
    url,
  );
/** Inputs retain existing handler/service authority ordering. Binary bodies bypass
 * JSON serialization; their MIME, headers and exact bytes are checked in HTTP acceptance. */
export function registerAssetContract(app: FastifyInstance) {
  const entries = new Map(
    assetApiOperations.map((op) => [
      `${op.method} ${automationRoutePath(op.path)}`,
      op,
    ]),
  );
  if (entries.size !== assetApiOperations.length)
    throw Error("duplicate_asset_contract");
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
            /^asset\.(image\.(upload|derivative|metadata)|font\.(register|upload))$/.test(
              action,
            ) &&
            reply.statusCode === 200 &&
            !assetApiSchemas.Receipt.safeParse(payload).success
          )
            throw Error("asset_receipt_response_contract");
          return payload;
        },
      ];
      return;
    }
    if (!isAssetRoute(route.url)) return;
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      if (method === "HEAD" && entries.has(`GET ${route.url}`)) continue;
      const key = `${method} ${route.url}`,
        op = entries.get(key);
      if (!op) throw Error(`undocumented_asset_route:${key}`);
      if (registered.has(key)) throw Error(`duplicate_asset_route:${key}`);
      if (route.bodyLimit !== op.bodyLimit)
        throw Error(`asset_body_limit_mismatch:${key}`);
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
              !assetApiSchemas[op.response].safeParse(payload).success)
          )
            throw Error(`asset_response_contract:${op.operationId}`);
          return payload;
        },
      ];
    }
  });
  app.addHook("onReady", async () => {
    const missing = [...entries.keys()].filter((key) => !registered.has(key));
    if (missing.length)
      throw Error(`unregistered_asset_contract:${missing.join(",")}`);
  });
}
