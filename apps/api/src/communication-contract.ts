import {
  communicationApiOperations,
  communicationApiSchemas,
  communicationReceiptSchemas,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import { automationRoutePath } from "./automation-contract";

export const isCommunicationRoute = (url: string) =>
  /^\/api\/v2\/workspaces\/[^/]+\/communication(?:\/|$)/.test(url);
/** Preserve existing input/auth ordering. Validate successful JSON without stripping fields. */
export function registerCommunicationContract(app: FastifyInstance) {
  const entries = new Map(
    communicationApiOperations.map((op) => [
      `${op.method} ${automationRoutePath(op.path)}`,
      op,
    ]),
  );
  if (entries.size !== communicationApiOperations.length)
    throw Error("duplicate_communication_contract");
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
            Object.hasOwn(communicationReceiptSchemas, action) &&
            reply.statusCode === 200
          ) {
            const parsed = communicationApiSchemas.Receipt.safeParse(payload);
            if (
              !parsed.success ||
              (parsed.data.status === "committed" &&
                !communicationReceiptSchemas[
                  action as keyof typeof communicationReceiptSchemas
                ].safeParse(parsed.data.result).success)
            )
              throw Error("communication_receipt_response_contract");
          }
          return payload;
        },
      ];
      return;
    }
    if (!isCommunicationRoute(route.url)) return;
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      if (method === "HEAD" && entries.has(`GET ${route.url}`)) continue;
      const key = `${method} ${route.url}`,
        op = entries.get(key);
      if (!op) throw Error(`undocumented_communication_route:${key}`);
      if (registered.has(key))
        throw Error(`duplicate_communication_route:${key}`);
      if ((route.bodyLimit ?? app.initialConfig.bodyLimit) !== op.bodyLimit)
        throw Error(`communication_body_limit_mismatch:${key}`);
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
              !communicationApiSchemas[op.response].safeParse(payload).success)
          )
            throw Error(`communication_response_contract:${op.operationId}`);
          return payload;
        },
      ];
    }
  });
  app.addHook("onReady", async () => {
    const missing = [...entries.keys()].filter((key) => !registered.has(key));
    if (missing.length)
      throw Error(`unregistered_communication_contract:${missing.join(",")}`);
  });
}
