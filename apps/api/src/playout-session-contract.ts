import {
  automationOperationKeySchema,
  playoutSessionApiOperations,
  playoutSessionApiSchemas,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { automationRoutePath } from "./automation-contract";
import { resourceId } from "./drafts";

export function isPlayoutSessionRoute(url: string) {
  return (
    /^\/api\/v2\/workspaces\/[^/]+\/playout-events$/.test(url) ||
    /^\/api\/v2\/playout-renderer(?:\/|$)/.test(url) ||
    /^\/api\/v2\/program-output(?:\/|$)/.test(url) ||
    /^\/api\/v2\/workspaces\/[^/]+\/playout-session-operations(?:\/|$)/.test(
      url,
    ) ||
    /^\/api\/v2\/workspaces\/[^/]+\/playout-projects\/[^/]+\/(?:program-output|sessions|output-preparations|presence|html-card-states)(?:\/|$)/.test(
      url,
    )
  );
}
/** User inputs are validated after user authentication. Renderer handlers retain
 * their existing token/parameter/body ordering and use the same shared schemas.
 * Binary payloads bypass JSON serialization; their bytes are checked by the Store.
 */
export function registerPlayoutSessionContract(app: FastifyInstance) {
  const entries = new Map(
    playoutSessionApiOperations.map((op) => [
      `${op.method} ${automationRoutePath(op.path)}`,
      op,
    ]),
  );
  if (entries.size !== playoutSessionApiOperations.length)
    throw Error("duplicate_playout_session_contract");
  const registered = new Set<string>();
  app.addHook("onRoute", (route) => {
    if (!isPlayoutSessionRoute(route.url)) return;
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      if (method === "HEAD" && entries.has(`GET ${route.url}`)) continue;
      const key = `${method} ${route.url}`,
        op = entries.get(key);
      if (!op) throw Error(`undocumented_playout_session_route:${key}`);
      if (registered.has(key))
        throw Error(`duplicate_playout_session_route:${key}`);
      registered.add(key);
      if (op.auth === "user") {
        const params = z.object(
          Object.fromEntries(
            [...op.path.matchAll(/\{(\w+)\}/g)].map((m) => [
              m[1] as string,
              op.parameters?.[m[1] as string] ?? resourceId,
            ]),
          ),
        );
        const previous = route.preValidation;
        route.preValidation = [
          ...(Array.isArray(previous) ? previous : previous ? [previous] : []),
          async (request) => {
            params.parse(request.params);
            op.query?.parse(request.query);
            if (op.idempotencyKey)
              automationOperationKeySchema.parse(
                request.headers["idempotency-key"],
              );
            if (op.body) playoutSessionApiSchemas[op.body].parse(request.body);
          },
        ];
      }
      const previous = route.preSerialization;
      route.preSerialization = [
        ...(Array.isArray(previous) ? previous : previous ? [previous] : []),
        async (_request, reply, payload) => {
          if (
            reply.statusCode >= 200 &&
            reply.statusCode < 300 &&
            (reply.statusCode !== op.status ||
              !op.response ||
              !playoutSessionApiSchemas[op.response].safeParse(payload).success)
          )
            throw Error(`playout_session_response_contract:${op.operationId}`);
          return payload;
        },
      ];
    }
  });
  app.addHook("onReady", async () => {
    const missing = [...entries.keys()].filter((key) => !registered.has(key));
    if (missing.length)
      throw Error(`unregistered_playout_session_contract:${missing.join(",")}`);
  });
}
