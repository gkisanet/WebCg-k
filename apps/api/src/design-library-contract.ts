import {
  designLibraryApiOperations,
  designLibraryApiSchemas,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import { automationRoutePath } from "./automation-contract";

export const isDesignLibraryRoute = (url: string) =>
  /^\/api\/v2\/workspaces\/[^/]+\/programs\/[^/]+\/(?:designs(?:\/[^/]+(?:\/releases(?:\/[^/]+)?)?)?|design-default)$/.test(
    url,
  ) ||
  /^\/api\/v2\/workspaces\/[^/]+\/cuesheets\/[^/]+\/design-(?:plan|apply)$/.test(
    url,
  ) ||
  /^\/api\/v2\/workspaces\/[^/]+\/bundles(?:\/[^/]+(?:\/(?:draft|releases))?)?$/.test(
    url,
  );
/** Preserve existing input/auth ordering. Validate successful JSON without stripping fields. */
export function registerDesignLibraryContract(app: FastifyInstance) {
  const entries = new Map(
    designLibraryApiOperations.map((op) => [
      `${op.method} ${automationRoutePath(op.path)}`,
      op,
    ]),
  );
  if (entries.size !== designLibraryApiOperations.length)
    throw Error("duplicate_design_library_contract");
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
            /^(program\.design\.(create|save|publish|default)|cuesheet\.design\.apply|bundle\.(publish|draft\.(open|save)|release\.publish))$/.test(
              action,
            ) &&
            reply.statusCode === 200 &&
            !designLibraryApiSchemas.Receipt.safeParse(payload).success
          )
            throw Error("design_library_receipt_response_contract");
          return payload;
        },
      ];
      return;
    }
    if (!isDesignLibraryRoute(route.url)) return;
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      if (method === "HEAD" && entries.has(`GET ${route.url}`)) continue;
      const key = `${method} ${route.url}`,
        op = entries.get(key);
      if (!op) throw Error(`undocumented_design_library_route:${key}`);
      if (registered.has(key))
        throw Error(`duplicate_design_library_route:${key}`);
      if (route.bodyLimit !== op.bodyLimit)
        throw Error(`design_library_body_limit_mismatch:${key}`);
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
              !designLibraryApiSchemas[op.response].safeParse(payload).success)
          )
            throw Error(`design_library_response_contract:${op.operationId}`);
          return payload;
        },
      ];
    }
  });
  app.addHook("onReady", async () => {
    const missing = [...entries.keys()].filter((key) => !registered.has(key));
    if (missing.length)
      throw Error(`unregistered_design_library_contract:${missing.join(",")}`);
  });
}
