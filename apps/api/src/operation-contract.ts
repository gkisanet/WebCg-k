import {
  matchesWorkspaceOperation,
  operationPreparationSchema,
  workspaceOperationActionSchema,
  workspaceOperationApiOperations,
  workspaceOperationApiSchemas,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import { automationRoutePath } from "./automation-contract";

export const isWorkspaceOperationRoute = (url: string) =>
  /^\/api\/v2\/workspaces\/[^/]+\/operations(?:\/|$)/.test(url);
export function registerWorkspaceOperationContract(app: FastifyInstance) {
  const entries = new Map(
    workspaceOperationApiOperations.map((op) => [
      `${op.method} ${automationRoutePath(op.path)}`,
      op,
    ]),
  );
  const registered = new Set<string>();
  app.addHook("onRoute", (route) => {
    if (!isWorkspaceOperationRoute(route.url)) return;
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      if (method === "HEAD" && entries.has(`GET ${route.url}`)) continue;
      const routeKey = `${method} ${route.url}`;
      const operation = entries.get(routeKey);
      if (!operation) throw Error("undocumented_operation_route");
      if (registered.has(routeKey)) throw Error("duplicate_operation_route");
      if (
        (route.bodyLimit ?? app.initialConfig.bodyLimit) !== operation.bodyLimit
      )
        throw Error("operation_body_limit_mismatch");
      registered.add(routeKey);
      const prior = route.preSerialization;
      route.preSerialization = [
        ...(Array.isArray(prior) ? prior : prior ? [prior] : []),
        async (request, reply, payload) => {
          if (reply.statusCode >= 200 && reply.statusCode < 300) {
            const params = request.params as {
              workspaceId: string;
              action: unknown;
              key: string;
              id?: string;
            };
            const action = workspaceOperationActionSchema.safeParse(
              params.action,
            );
            if (
              reply.statusCode !== operation.status ||
              !action.success ||
              !(operation.operationId === "getWorkspaceOperation"
                ? matchesWorkspaceOperation(payload, action.data, params.key)
                : (() => {
                    if (operation.operationId.endsWith("Preparation")) {
                      const prepared =
                        operationPreparationSchema.safeParse(payload);
                      if (!prepared.success) return false;
                      const value = prepared.data;
                      return (
                        value.workspaceId === params.workspaceId &&
                        value.action === action.data &&
                        value.key === params.key &&
                        value.id === params.id?.toLowerCase() &&
                        (value.status === "ready"
                          ? value.manifest?.status === "committed" &&
                            value.manifest.workspaceId === params.workspaceId &&
                            value.manifest.action === action.data &&
                            value.manifest.key === params.key
                          : value.manifest === null)
                      );
                    }
                    const schema =
                      operation.operationId ===
                      "getWorkspaceOperationResultManifest"
                        ? workspaceOperationApiSchemas.ResultManifest
                        : workspaceOperationApiSchemas.ResultChunk;
                    const result = schema.safeParse(payload);
                    return (
                      result.success &&
                      result.data.workspaceId === params.workspaceId &&
                      result.data.action === action.data &&
                      result.data.key === params.key
                    );
                  })())
            )
              throw Error("operation_response_contract");
          }
          return payload;
        },
      ];
    }
  });
  app.addHook("onReady", async () => {
    if (registered.size !== entries.size)
      throw Error("unregistered_operation_contract");
  });
}
