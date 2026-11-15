import {
  automationOperationKeySchema,
  communicationApiOperations,
  communicationApiSchemas,
} from "@webcg/contracts";
import type { z } from "zod";
import { resourceId } from "./drafts";
import {
  playoutStaticDocumentWireSchema,
  playoutWireJsonSchema,
} from "./playout-wire-json-schema";
import { jsonSchema } from "./wire-json-schema";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const content = (name: string) => ({
  "application/json": { schema: ref(name) },
});
export function communicationOpenApi() {
  const inputs = new Set<string>(
    communicationApiOperations.flatMap((op) => (op.body ? [op.body] : [])),
  );
  const schemas = Object.fromEntries(
    Object.entries({
      ...communicationApiSchemas,
      StaticDocument: playoutStaticDocumentWireSchema,
    }).map(([name, schema]) => [
      name,
      playoutWireJsonSchema(
        schema,
        name,
        // Historical receipts retain omitted defaults from the original result.
        inputs.has(name) || !["ApiError", "StaticDocument"].includes(name)
          ? "input"
          : "output",
      ),
    ]),
  );
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of communicationApiOperations) {
    const parameters: object[] = [...op.path.matchAll(/\{(\w+)\}/g)].map(
      (m) => ({
        name: m[1],
        in: "path",
        required: true,
        schema: jsonSchema(op.parameters?.[m[1] as string] ?? resourceId),
      }),
    );
    if (op.query)
      for (const [name, field] of Object.entries(op.query.shape)) {
        const schema = field as z.ZodType;
        parameters.push({
          name,
          in: "query",
          required: !schema.isOptional(),
          schema: jsonSchema(schema),
        });
      }
    if (op.idempotencyKey)
      parameters.push({
        name: "Idempotency-Key",
        in: "header",
        required: true,
        schema: jsonSchema(automationOperationKeySchema),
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
        [413, "Body exceeds the operation-specific limit."],
        [415, "Unsupported content type; writes require application/json."],
        [422, "Unavailable assignee, invalid task result or source content."],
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
          description: "Communication result; no output command is issued.",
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
      title: "WebCG communication, notices and design task API",
      version: "2.0.0",
      description:
        "Nineteen communication, notice, design task and unified news operations. See communication-api.md.",
    },
    servers: [{ url: "/api/v2" }],
    paths,
    components: {
      securitySchemes: {
        UserBearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      },
      schemas,
    },
    "x-receipts": {
      path: "/workspaces/{workspaceId}/operations/{action}/{key}",
      actions: [
        "communication.write",
        "communication.notice.write",
        "design.task.write",
      ],
      response: ref("Receipt"),
      description:
        "Actor-owned thread, notice and task receipts; current authority and target visibility are checked. Audit target and revision must match.",
    },
    "x-server-invariants": [
      "All nineteen operations use the existing 2 MiB body limit; metadata and success responses are checked against the runtime contract.",
      "Thread announcements, private questions, workspace notices, design tasks and source notifications keep distinct audiences and cursor/read namespaces.",
      "Receipt recovery and identical retries check current authority and audited result identity/revision. Reading a receipt does not reapply content or grant permission.",
      "Task result submission/review/application and explicit recheck use separate task/cue revisions and design/application stamps. Application does not update an existing output project or issue output commands.",
      "Read acknowledgements are actor-specific and repeatable. Per-stream cutoffs and original filters preserve later arrivals; a task sequence is not a delivery cutoff.",
      "Stored schema/identity failures and malformed successful responses fail as redacted 503; malformed requests remain 400.",
    ],
  };
}
