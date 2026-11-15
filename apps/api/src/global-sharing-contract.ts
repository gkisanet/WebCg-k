import {
  globalResourceKindSchema,
  globalShareListQuerySchema,
  globalSharingOperations,
  globalSharingSchemas,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { checkedJsonPage } from "./json-page-budget";
import { jsonSchema } from "./wire-json-schema";

export function registerGlobalSharingContract(app: FastifyInstance) {
  const expected = new Map(
    globalSharingOperations.map((op) => [
      `${op[0]} ${op[1].replace(/\{(\w+)\}/g, ":$1")}`,
      op,
    ]),
  );
  const seen = new Set<string>();
  app.addHook("onRoute", (route) => {
    if (!route.url.startsWith("/api/v2/workspaces/:workspaceId/global-shares"))
      return;
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      if (method === "HEAD") continue;
      const key = `${method} ${route.url}`,
        op = expected.get(key);
      if (!op || seen.has(key))
        throw Error(`global_sharing_route_contract:${key}`);
      seen.add(key);
      if (op[4]) {
        const schema = globalSharingSchemas[op[4]],
          previous = route.preSerialization;
        route.preSerialization = [
          ...(Array.isArray(previous) ? previous : previous ? [previous] : []),
          async (_req, reply, payload) => {
            if (
              reply.statusCode >= 200 &&
              reply.statusCode < 300 &&
              !schema.safeParse(payload).success
            )
              throw Error(`global_sharing_response_contract:${key}`);
            return reply.statusCode >= 200 && reply.statusCode < 300
              ? checkedJsonPage(payload)
              : payload;
          },
        ];
      }
    }
  });
  app.addHook("onReady", async () => {
    if (seen.size !== expected.size)
      throw Error("global_sharing_contract_missing");
  });
}

export function globalSharingOpenApi() {
  const inputs = new Set(globalSharingOperations.map((op) => op[3]));
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [
    method,
    path,
    operationId,
    body,
    response,
  ] of globalSharingOperations) {
    const write =
      method === "PUT" || (method === "POST" && !path.endsWith("/prepare"));
    const parameters: unknown[] = [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({
      name: m[1],
      in: "path",
      required: true,
      schema: jsonSchema(
        m[1] === "kind"
          ? globalResourceKindSchema
          : m[1] === "revision"
            ? z.number().int().positive()
            : z.string().min(1).max(160),
      ),
    }));
    if (write)
      parameters.push({
        name: "Idempotency-Key",
        in: "header",
        required: true,
        schema: { type: "string", minLength: 8, maxLength: 128 },
      });
    if (operationId === "listGlobalShares")
      for (const [name, schema] of Object.entries(
        globalShareListQuerySchema.shape,
      ))
        parameters.push({
          name,
          in: "query",
          required: name === "kind",
          schema: jsonSchema(schema, "input"),
        });
    paths[path] ??= {};
    paths[path][method.toLowerCase()] = {
      operationId,
      parameters,
      ...(body
        ? {
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: { $ref: `#/components/schemas/${body}` },
                },
              },
            },
          }
        : {}),
      responses: {
        "200": {
          description:
            "Current authorized result. Retained releases survive account/workspace closure; withdrawal stops new access and leaves completed copies intact.",
          content: response
            ? {
                "application/json": {
                  schema: { $ref: `#/components/schemas/${response}` },
                },
              }
            : {
                "application/octet-stream": {
                  schema: { type: "string", format: "binary" },
                },
              },
        },
        ...Object.fromEntries(
          [400, 401, 403, 404, 409, 413, 422, 503].map((status) => [
            status,
            {
              description:
                "Invalid input, denied current authority, hidden/withdrawn resource, changed revision/candidate, blocked transfer or temporary failure.",
            },
          ]),
        ),
      },
      security: [{ bearerAuth: [] }],
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "WebCG global resource sharing", version: "1.0.0" },
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
      schemas: Object.fromEntries(
        Object.entries(globalSharingSchemas).map(([name, schema]) => [
          name,
          jsonSchema(
            schema,
            inputs.has(name as keyof typeof globalSharingSchemas)
              ? "input"
              : "output",
          ),
        ]),
      ),
    },
  };
}
