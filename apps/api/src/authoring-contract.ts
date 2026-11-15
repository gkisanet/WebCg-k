import { authoringApiOperations, authoringApiSchemas } from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import { automationRoutePath } from "./automation-contract";

export const isAuthoringRoute = (url: string) =>
  /^\/api\/v2\/workspaces\/[^/]+\/(?:drafts|publications)(?:\/|$)/.test(url);
/** Preserve existing input/auth ordering. Validate successful JSON without stripping fields. */
export function registerAuthoringContract(app: FastifyInstance) {
  const entries = new Map(
    authoringApiOperations.map((op) => [
      `${op.method} ${automationRoutePath(op.path)}`,
      op,
    ]),
  );
  if (entries.size !== authoringApiOperations.length)
    throw Error("duplicate_authoring_contract");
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
            /^(draft\.(create|save|archive)|publication\.(create|copy)|graphic\.(share\.update|resource\.metadata))$/.test(
              action,
            ) &&
            reply.statusCode === 200 &&
            !authoringApiSchemas.Receipt.safeParse(payload).success
          )
            throw Error("native_receipt_response_contract");
          return payload;
        },
      ];
      return;
    }
    if (!isAuthoringRoute(route.url)) return;
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      if (method === "HEAD" && entries.has(`GET ${route.url}`)) continue;
      const key = `${method} ${route.url}`,
        op = entries.get(key);
      if (!op) throw Error(`undocumented_authoring_route:${key}`);
      if (registered.has(key)) throw Error(`duplicate_authoring_route:${key}`);
      if (route.bodyLimit !== undefined)
        throw Error(`authoring_body_limit_mismatch:${key}`);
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
              !authoringApiSchemas[op.response].safeParse(payload).success)
          )
            throw Error(`authoring_response_contract:${op.operationId}`);
          return payload;
        },
      ];
    }
  });
  app.addHook("onReady", async () => {
    const missing = [...entries.keys()].filter((key) => !registered.has(key));
    if (missing.length)
      throw Error(`unregistered_authoring_contract:${missing.join(",")}`);
  });
}
