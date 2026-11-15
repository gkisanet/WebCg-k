import {
  projectWorkflowApiOperations,
  projectWorkflowApiSchemas,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import { automationRoutePath } from "./automation-contract";

export const isProjectWorkflowRoute = (url: string) =>
  /^\/api\/v2\/workspaces\/[^/]+\/playout-projects\/[^/]+\/(?:source-review|source-apply|urgent-preview|urgent-add|waiting-place)$/.test(
    url,
  ) ||
  /^\/api\/v2\/workspaces\/[^/]+\/rehearsal-operators(?:\/[^/]+)?$/.test(url);
/** Preserve existing input/auth ordering. Validate successful JSON without stripping fields. */
export function registerProjectWorkflowContract(app: FastifyInstance) {
  const entries = new Map(
    projectWorkflowApiOperations.map((op) => [
      `${op.method} ${automationRoutePath(op.path)}`,
      op,
    ]),
  );
  if (entries.size !== projectWorkflowApiOperations.length)
    throw Error("duplicate_project_workflow_contract");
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
            /^(playout\.(source\.apply|urgent\.add|waiting\.place)|membership\.rehearsal)$/.test(
              action,
            ) &&
            reply.statusCode === 200 &&
            !projectWorkflowApiSchemas.Receipt.safeParse(payload).success
          )
            throw Error("project_workflow_receipt_response_contract");
          return payload;
        },
      ];
      return;
    }
    if (!isProjectWorkflowRoute(route.url)) return;
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      if (method === "HEAD" && entries.has(`GET ${route.url}`)) continue;
      const key = `${method} ${route.url}`,
        op = entries.get(key);
      if (!op) throw Error(`undocumented_project_workflow_route:${key}`);
      if (registered.has(key))
        throw Error(`duplicate_project_workflow_route:${key}`);
      if (route.bodyLimit !== op.bodyLimit)
        throw Error(`project_workflow_body_limit_mismatch:${key}`);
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
              !projectWorkflowApiSchemas[op.response].safeParse(payload)
                .success)
          )
            throw Error(`project_workflow_response_contract:${op.operationId}`);
          return payload;
        },
      ];
    }
  });
  app.addHook("onReady", async () => {
    const missing = [...entries.keys()].filter((key) => !registered.has(key));
    if (missing.length)
      throw Error(
        `unregistered_project_workflow_contract:${missing.join(",")}`,
      );
  });
}
