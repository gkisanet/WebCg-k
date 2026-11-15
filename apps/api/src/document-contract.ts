import {
  documentApiOperations,
  documentApiSchemas,
  documentParamsSchema,
  operationResultChunkQuerySchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { automationRoutePath } from "./automation-contract";
import { documentTransfer } from "./document-transfer";
import { withHttpAbort } from "./http-abort";

export function registerDocumentContract(app: FastifyInstance) {
  const entries = new Map(
    documentApiOperations.map((op) => [automationRoutePath(op.path), op]),
  );
  const registered = new Set<string>();
  app.addHook("onRoute", (route) => {
    if (
      !/^\/api\/v2\/workspaces\/[^/]+\/document-transfers(?:\/|$)/.test(
        route.url,
      )
    )
      return;
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      const op = entries.get(route.url);
      if (method === "HEAD" && op) continue;
      if (method !== "GET" || !op || registered.has(route.url))
        throw Error("undocumented_document_route");
      registered.add(route.url);
      const prior = route.preSerialization;
      route.preSerialization = [
        ...(Array.isArray(prior) ? prior : prior ? [prior] : []),
        async (request, reply, payload) => {
          if (reply.statusCode >= 200 && reply.statusCode < 300) {
            const params = documentParamsSchema.parse(request.params);
            const result = documentApiSchemas[op.response].safeParse(payload);
            if (
              reply.statusCode !== 200 ||
              !result.success ||
              Object.entries(params).some(
                ([key, value]) =>
                  result.data[key as keyof typeof params] !== value,
              )
            )
              throw Error("document_response_contract");
          }
          return payload;
        },
      ];
    }
  });
  app.addHook("onReady", async () => {
    if (registered.size !== entries.size)
      throw Error("unregistered_document_contract");
  });
}
export function registerDocumentRoutes(app: FastifyInstance, pool: Pool) {
  for (const op of documentApiOperations)
    app.get(automationRoutePath(op.path), async (request, reply) => {
      const identity = documentParamsSchema.parse(request.params);
      const chunk =
        op.response === "Chunk"
          ? operationResultChunkQuerySchema.parse(request.query)
          : undefined;
      return withHttpAbort(reply, (signal) =>
        documentTransfer(
          pool,
          { workspaceId: identity.workspaceId, actorId: request.actorId },
          identity,
          chunk,
          signal,
        ),
      );
    });
}
