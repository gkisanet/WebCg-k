import {
  onboardingApiOperations,
  onboardingApiSchemas,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import { automationRoutePath } from "./automation-contract";

export const isOnboardingRoute = (url: string) =>
  /^\/api\/v2\/(?:workspaces|workspace-joins|onboarding-operations\/[^/]+)$/.test(
    url,
  ) ||
  /^\/api\/v2\/workspaces\/[^/]+\/(?:my-job|invitations(?:\/[^/]+\/revoke)?|member-management(?:\/operations\/[^/]+|\/[^/]+(?:\/revoke)?)?)$/.test(
    url,
  );
/** Preserve existing input/auth ordering. Validate successful JSON without stripping fields. */
export function registerOnboardingContract(app: FastifyInstance) {
  const entries = new Map(
    onboardingApiOperations.map((op) => [
      `${op.method} ${automationRoutePath(op.path)}`,
      op,
    ]),
  );
  if (entries.size !== onboardingApiOperations.length)
    throw Error("duplicate_onboarding_contract");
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
            /^(workspace\.(create|join|invite|invite-revoke)|membership\.job)$/.test(
              action,
            ) &&
            reply.statusCode === 200 &&
            !onboardingApiSchemas.Receipt.safeParse(payload).success
          )
            throw Error("onboarding_receipt_response_contract");
          return payload;
        },
      ];
      return;
    }
    if (!isOnboardingRoute(route.url)) return;
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      if (method === "HEAD" && entries.has(`GET ${route.url}`)) continue;
      const key = `${method} ${route.url}`,
        op = entries.get(key);
      if (!op) throw Error(`undocumented_onboarding_route:${key}`);
      if (registered.has(key)) throw Error(`duplicate_onboarding_route:${key}`);
      if ((route.bodyLimit ?? app.initialConfig.bodyLimit) !== op.bodyLimit)
        throw Error(`onboarding_body_limit_mismatch:${key}`);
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
              !onboardingApiSchemas[op.response].safeParse(payload).success)
          )
            throw Error(`onboarding_response_contract:${op.operationId}`);
          return payload;
        },
      ];
    }
  });
  app.addHook("onReady", async () => {
    const missing = [...entries.keys()].filter((key) => !registered.has(key));
    if (missing.length)
      throw Error(`unregistered_onboarding_contract:${missing.join(",")}`);
  });
}
