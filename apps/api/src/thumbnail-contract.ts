import { thumbnailApiOperations, thumbnailApiSchemas } from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import { automationRoutePath } from "./automation-contract";

export const isThumbnailRoute = (url: string) =>
  /^\/api\/v2\/workspaces\/[^/]+\/thumbnails(?:\/|$)/.test(url);
/** Preserve existing input/auth ordering. Validate successful JSON without stripping fields. */
export function registerThumbnailContract(app: FastifyInstance) {
  const entries = new Map(
    thumbnailApiOperations.map((op) => [
      `${op.method} ${automationRoutePath(op.path)}`,
      op,
    ]),
  );
  if (entries.size !== thumbnailApiOperations.length)
    throw Error("duplicate_thumbnail_contract");
  const registered = new Set<string>();
  app.addHook("onRoute", (route) => {
    if (!isThumbnailRoute(route.url)) return;
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      if (method === "HEAD" && entries.has(`GET ${route.url}`)) continue;
      const key = `${method} ${route.url}`,
        op = entries.get(key);
      if (!op) throw Error(`undocumented_thumbnail_route:${key}`);
      if (registered.has(key)) throw Error(`duplicate_thumbnail_route:${key}`);
      if ((route.bodyLimit ?? app.initialConfig.bodyLimit) !== op.bodyLimit)
        throw Error(`thumbnail_body_limit_mismatch:${key}`);
      registered.add(key);
      const send = route.onSend;
      route.onSend = [
        ...(Array.isArray(send) ? send : send ? [send] : []),
        async (request, reply, payload) => {
          if (reply.statusCode >= 200 && reply.statusCode < 300) {
            if (
              reply.statusCode !== op.status ||
              reply.getHeader("cache-control") !== "private, no-store" ||
              reply.getHeader("x-content-type-options") !== "nosniff" ||
              reply.getHeader("cross-origin-resource-policy") !== "same-origin"
            )
              throw Error(`thumbnail_response_headers:${op.operationId}`);
            if (
              op.outputMime &&
              (reply.getHeader("content-type") !== op.outputMime ||
                (request.method !== "HEAD" &&
                  (!Buffer.isBuffer(payload) ||
                    payload.length < 1 ||
                    payload.length > 8 * 1024 * 1024)))
            )
              throw Error(`thumbnail_binary_contract:${op.operationId}`);
          }
          return payload;
        },
      ];
      const previous = route.preSerialization;
      route.preSerialization = [
        ...(Array.isArray(previous) ? previous : previous ? [previous] : []),
        async (_request, reply, payload) => {
          if (
            !op.outputMime &&
            reply.statusCode >= 200 &&
            reply.statusCode < 300 &&
            (reply.statusCode !== op.status ||
              !op.response ||
              !thumbnailApiSchemas[op.response].safeParse(payload).success)
          )
            throw Error(`thumbnail_response_contract:${op.operationId}`);
          return payload;
        },
      ];
    }
  });
  app.addHook("onReady", async () => {
    const missing = [...entries.keys()].filter((key) => !registered.has(key));
    if (missing.length)
      throw Error(`unregistered_thumbnail_contract:${missing.join(",")}`);
  });
}
