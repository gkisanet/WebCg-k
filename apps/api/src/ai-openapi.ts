import { aiApiOperations, aiApiSchemas } from "@webcg/contracts";
import { resourceId } from "./drafts";
import { jsonSchema } from "./wire-json-schema";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const content = (name: string) => ({
  "application/json": { schema: ref(name) },
});
export function aiOpenApi() {
  const schemas = Object.fromEntries(
    Object.entries(aiApiSchemas).map(([name, schema]) => [
      name,
      jsonSchema(schema, "input"),
    ]),
  );
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of aiApiOperations) {
    const parameters: object[] = [...op.path.matchAll(/\{(\w+)\}/g)].map(
      (m) => ({
        name: m[1],
        in: "path",
        required: true,
        schema: jsonSchema(resourceId),
      }),
    );
    if (op.operationId === "getCueAiConfig")
      parameters.push({
        name: "feature",
        in: "query",
        required: false,
        schema: {
          type: "string",
          enum: ["cuesheet", "proofread"],
          default: "cuesheet",
        },
      });
    const errors = Object.fromEntries(
      [
        [400, "Invalid request. Correct the input."],
        [401, "Missing/invalid user token."],
        [403, "Current capability is insufficient."],
        [404, "Resource unavailable or inaccessible."],
        [
          409,
          "Revision, identity or idempotency conflict; inspect error.code.",
        ],
        [
          408,
          "Request cancelled or timed out; recover the original request ID.",
        ],
        [
          429,
          "Shared admission/actor/workspace busy or provider rate limited.",
        ],
        [502, "Provider failed or returned an invalid proposal."],
        [413, "Body exceeds the operation-specific limit."],
        [415, "Unsupported content type; writes require application/json."],
        [422, "Missing pinned publication."],
        [
          503,
          "Service/integrity/response outcome uncertain; recover original receipt before retry.",
        ],
      ].map(([status, description]) => [
        status,
        { description, content: content("ApiError") },
      ]),
    );
    const operations = paths[op.path] ?? {};
    paths[op.path] = operations;
    operations[op.method.toLowerCase()] = {
      operationId: op.operationId,
      summary: op.summary,
      description: op.recovery,
      security: [{ UserBearer: [] }],
      parameters,
      ...(op.body
        ? { requestBody: { required: true, content: content(op.body) } }
        : {}),
      responses: {
        [op.status]: {
          description:
            "AI proposal or journal result; no output command is issued.",
          headers: {
            "Cache-Control": { schema: { type: "string", const: "no-store" } },
          },
          content: content(op.response),
        },
        ...errors,
      },
      "x-body-limit-bytes": op.bodyLimit ?? 2 * 1024 * 1024,
      "x-authority": op.authority,
      "x-recovery": op.recovery,
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "WebCG cuesheet AI API",
      version: "2.0.0",
      description:
        "Thirteen AI settings, configuration, proposal and journal operations. See ai-api.md.",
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
      "All five operations require current cuesheet.edit. History and recovery are actor/workspace scoped.",
      "Cross-field constraints use the same validators as provider responses: request ID, original text, numeric facts, template/field membership, source quotes, unique IDs and contiguous parent branches (three levels, sixty items). JSON Schema describes structural limits; these relational constraints are checked at runtime.",
      "Only explicit reviewed authoring writes can apply suggestions. No output commands are issued.",
      "Malformed stored results and successful responses fail as redacted 503; invalid input is 400 and invalid provider proposals are 502.",
      "One pending provider request per actor/workspace across API processes. Shared DB/domain admission limits execution to four globally, two per workspace and one per actor across workspaces; queue is sixteen/four/one and wait is ten seconds. A rejected queued request ID is terminal error. Successful identical replay needs no new permit. Lease/storage/policy failure is 503 workload_unavailable. Request timeout is 85 seconds; recovery cancels pending older than two minutes. Terminal cancellation cannot be resurrected by a late provider response.",
      "Usage fields can be null (unknown), and cost is reported provider usage rather than an invoice. The API does not automatically retry a paid request.",
    ],
  };
}
