import {
  thumbnailApiOperations,
  thumbnailApiSchemas,
  thumbnailParamsSchema,
} from "@webcg/contracts";
import type { z } from "zod";
import { jsonSchema } from "./wire-json-schema";

const content = (name: string) => ({
  "application/json": { schema: { $ref: `#/components/schemas/${name}` } },
});
export function thumbnailOpenApi() {
  const schemas = Object.fromEntries(
    Object.entries(thumbnailApiSchemas).map(([name, schema]) => [
      name,
      jsonSchema(schema),
    ]),
  );
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of thumbnailApiOperations) {
    const parameters: object[] = Object.entries(
      thumbnailParamsSchema.shape,
    ).map(([name, schema]) => ({
      name,
      in: "path",
      required: true,
      schema: jsonSchema(schema),
    }));
    for (const [name, field] of Object.entries(op.query.shape)) {
      const schema = field as z.ZodType;
      parameters.push({
        name,
        in: "query",
        required: !schema.isOptional(),
        schema: jsonSchema(schema),
      });
    }
    const errors = Object.fromEntries(
      [
        [
          400,
          "Malformed kind, revision, dimensions, key or extra query parameters.",
        ],
        [401, "Missing/invalid bearer token."],
        [403, "Current read/asset authority denied."],
        [
          404,
          "Missing publication/dependency, absent media, missing/corrupt cache or mismatched key.",
        ],
        [
          409,
          "thumbnail_changed: source identity changed while preparing/capturing; fetch metadata again.",
        ],
        [413, "Request body exceeds 2 MiB."],
        [415, "Unsupported content type."],
        [
          422,
          "Invalid default materialization or asset URL/dependency budget.",
        ],
        [
          503,
          "Capture unavailable/busy, invalid derived result or stored/response integrity failure; retry metadata with backoff.",
        ],
      ].map(([status, description]) => [
        status,
        { description, content: content("ApiError") },
      ]),
    );
    paths[op.path] = {
      get: {
        operationId: op.operationId,
        summary: op.summary,
        description: op.recovery,
        security: [{ UserBearer: [] }],
        parameters,
        responses: {
          200: {
            description:
              "Verified metadata or full derived media buffer; no authoring/publication/output mutation.",
            headers: {
              "Cache-Control": {
                schema: { type: "string", const: "private, no-store" },
              },
              "X-Content-Type-Options": {
                schema: { type: "string", const: "nosniff" },
              },
              "Cross-Origin-Resource-Policy": {
                schema: { type: "string", const: "same-origin" },
              },
              ...(op.outputMime
                ? {
                    "Content-Length": {
                      schema: {
                        type: "integer",
                        minimum: 1,
                        maximum: 8 * 1024 * 1024,
                      },
                    },
                  }
                : {}),
            },
            content: op.response
              ? content(op.response)
              : {
                  [op.outputMime as string]: {
                    schema: { type: "string", format: "binary" },
                  },
                },
          },
          ...errors,
        },
        "x-body-limit-bytes": op.bodyLimit,
        "x-authority": op.authority,
        "x-recovery": op.recovery,
        ...(op.outputMime ? { "x-max-response-bytes": 8 * 1024 * 1024 } : {}),
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "WebCG pinned publication thumbnail API",
      version: "2.0.0",
      description: "Three metadata/PNG/WebM operations. See thumbnail-api.md.",
    },
    servers: [{ url: "/api/v2" }],
    paths,
    components: {
      securitySchemes: {
        UserBearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      },
      schemas,
    },
    "x-server-invariants": [
      "Metadata GET performs synchronous derived capture on cache miss; no polling job, pending response or operation receipt exists. Media GET never generates missing content. Range/conditional requests are not implemented; successful responses contain the complete buffer with status 200.",
      "Exact publication kind/ID/revision, workspace, dimensions, dependency identities and runtime/capture method determine the key. Current authorization and source/dependency access are rechecked before and after capture/cache lookup. Cache is never an authorization grant.",
      "PNG and optional WebM are each at most 8 MiB. Length/hash are validated before cache write and after read. Metadata must match the target. Motion null implies duration zero; non-null implies a positive duration up to 3000ms. Decoder correctness is verified with real Chromium acceptance, not inferred solely from hashes.",
      "Process-local cache coalesces identical keys, caps eight in-flight keys and two capture slots, signals cancellation after 45 seconds, and aborts shared capture only after all observers leave. Captures additionally share DB/domain browser admission with HTML validation: two global, one per workspace/actor, eight queued, ten-second wait. Cache hits/media reads bypass admission. Expired or unavailable permits fail as 503 workload_unavailable; this is not a physical resource cap.",
      "Best-effort cache sweep after writes retains at most 64 entries/128 MiB and removes files older than seven days unless in flight; no strict TTL-on-read or global disk quota is promised.",
      "Operator-controlled renderer bundle runs without API tokens/cookies or provider/database credentials in its process environment. Only the bundle origin (excluding /api/) is allowed as network input; assets are supplied as verified bytes.",
    ],
  };
}
