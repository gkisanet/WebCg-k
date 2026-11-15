import {
  type AutomationApiOperation,
  automationApiOperations,
  automationApiSchemas,
  automationOperationKeySchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { resourceId } from "./drafts";

export function automationRoutePath(path: string) {
  return `/api/v2${path.replace(/\{(\w+)\}/g, ":$1")}`;
}
export function validateAutomationResponse(
  operation: AutomationApiOperation,
  payload: unknown,
) {
  const checked = automationApiSchemas[operation.response].safeParse(payload);
  // A bad server response is an uncertain server outcome, never a client 400.
  // No request payload, credential, provider text or schema diagnostics escape.
  if (!checked.success)
    throw new Error(`automation_response_contract:${operation.operationId}`);
}
/** The wire contract is enforced on the same registered routes it documents.
 * No JSON-schema stripping/coercion or serializer projection is introduced.
 * Business validation, transactions and authorization remain in existing Stores.
 */
export function registerAutomationContract(app: FastifyInstance) {
  const entries = new Map(
    automationApiOperations.map((op) => [
      `${op.method} ${automationRoutePath(op.path)}`,
      op,
    ]),
  );
  if (entries.size !== automationApiOperations.length)
    throw Error("duplicate_automation_contract");
  const registered = new Set<string>();
  app.addHook("onRoute", (route) => {
    const prefix = "/api/v2/workspaces/:workspaceId/automation";
    if (route.url !== prefix && !route.url.startsWith(`${prefix}/`)) return;
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) {
      if (method === "HEAD" && entries.has(`GET ${route.url}`)) continue;
      const key = `${method} ${route.url}`,
        op = entries.get(key);
      if (!op) throw Error(`undocumented_automation_route:${key}`);
      if (registered.has(key)) throw Error(`duplicate_automation_route:${key}`);
      registered.add(key);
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
          if (op.body)
            automationApiSchemas[op.body].parse(
              op.bodyOptional ? (request.body ?? {}) : request.body,
            );
        },
      ];
      const serializers = route.preSerialization;
      route.preSerialization = [
        ...(Array.isArray(serializers)
          ? serializers
          : serializers
            ? [serializers]
            : []),
        async (_request, reply, payload) => {
          if (reply.statusCode >= 200 && reply.statusCode < 300)
            validateAutomationResponse(op, payload);
          return payload;
        },
      ];
    }
  });
  app.addHook("onReady", async () => {
    const missing = [...entries.keys()].filter((key) => !registered.has(key));
    if (missing.length)
      throw Error(`unregistered_automation_contract:${missing.join(",")}`);
  });
}
