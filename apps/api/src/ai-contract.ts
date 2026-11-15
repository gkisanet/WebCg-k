import { aiApiOperations, aiApiSchemas } from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import { automationRoutePath } from "./automation-contract";

export const isAiRoute = (url: string) =>
  /^\/api\/v2\/workspaces\/[^/]+\/(?:ai\/(?:config|settings|(?:html|svg)\/(?:config|generate|executions\/[^/]+)|executions(?:\/[^/]+)?|cuesheets)|cuesheets\/[^/]+\/proofread)$/.test(
    url,
  );
/** Preserve existing input/auth ordering. Validate successful JSON without stripping fields. */
export function registerAiContract(app: FastifyInstance) {
  const entries = new Map(
    aiApiOperations.map((op) => [
      `${op.method} ${automationRoutePath(op.path)}`,
      op,
    ]),
  );
  if (entries.size !== aiApiOperations.length)
    throw Error("duplicate_ai_contract");
  const registered = new Set<string>();
  app.addHook("onRoute", (route) => {
    if (!isAiRoute(route.url)) return;
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      if (method === "HEAD" && entries.has(`GET ${route.url}`)) continue;
      const key = `${method} ${route.url}`,
        op = entries.get(key);
      if (!op) throw Error(`undocumented_ai_route:${key}`);
      if (registered.has(key)) throw Error(`duplicate_ai_route:${key}`);
      if ((route.bodyLimit ?? app.initialConfig.bodyLimit) !== op.bodyLimit)
        throw Error(`ai_body_limit_mismatch:${key}`);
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
              !aiApiSchemas[op.response].safeParse(payload).success)
          )
            throw Error(`ai_response_contract:${op.operationId}`);
          return payload;
        },
      ];
    }
  });
  app.addHook("onReady", async () => {
    const missing = [...entries.keys()].filter((key) => !registered.has(key));
    if (missing.length)
      throw Error(`unregistered_ai_contract:${missing.join(",")}`);
  });
}
