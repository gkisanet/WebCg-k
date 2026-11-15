import {
  contextProjectApiOperations,
  contextProjectApiSchemas,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import { automationRoutePath } from "./automation-contract";

export const isContextProjectRoute = (url: string) =>
  url === "/api/v2/session" ||
  /^\/api\/v2\/workspaces\/[^/]+\/members$/.test(url) ||
  /^\/api\/v2\/workspaces\/[^/]+\/playout-projects(?:\/[^/]+(?:\/(?:history|grid-conversion|commands))?)?$/.test(
    url,
  );
/** Preserve existing input/auth ordering. Validate successful JSON without stripping fields. */
export function registerContextProjectContract(app: FastifyInstance) {
  const entries = new Map(
    contextProjectApiOperations.map((op) => [
      `${op.method} ${automationRoutePath(op.path)}`,
      op,
    ]),
  );
  if (entries.size !== contextProjectApiOperations.length)
    throw Error("duplicate_context_project_contract");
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
            /^playout\.(create|edit|convert)$/.test(action) &&
            reply.statusCode === 200 &&
            !contextProjectApiSchemas.Receipt.safeParse(payload).success
          )
            throw Error("project_receipt_response_contract");
          return payload;
        },
      ];
      return;
    }
    if (!isContextProjectRoute(route.url)) return;
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      if (method === "HEAD" && entries.has(`GET ${route.url}`)) continue;
      const key = `${method} ${route.url}`,
        op = entries.get(key);
      if (!op) throw Error(`undocumented_context_project_route:${key}`);
      if (registered.has(key))
        throw Error(`duplicate_context_project_route:${key}`);
      if (route.bodyLimit !== undefined)
        throw Error(`context_project_body_limit_mismatch:${key}`);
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
              !contextProjectApiSchemas[op.response].safeParse(payload).success)
          )
            throw Error(`context_project_response_contract:${op.operationId}`);
          return payload;
        },
      ];
    }
  });
  app.addHook("onReady", async () => {
    const missing = [...entries.keys()].filter((key) => !registered.has(key));
    if (missing.length)
      throw Error(`unregistered_context_project_contract:${missing.join(",")}`);
  });
}
