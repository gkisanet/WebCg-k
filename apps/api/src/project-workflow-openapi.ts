import {
  automationOperationKeySchema,
  projectWorkflowApiOperations,
  projectWorkflowApiSchemas,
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
export function projectWorkflowOpenApi() {
  const inputs = new Set<string>(
    projectWorkflowApiOperations.flatMap((op) => (op.body ? [op.body] : [])),
  );
  const schemas = Object.fromEntries(
    Object.entries({
      ...projectWorkflowApiSchemas,
      StaticDocument: playoutStaticDocumentWireSchema,
    }).map(([name, schema]) => [
      name,
      playoutWireJsonSchema(
        schema,
        name,
        // Historical receipts retain omitted defaults from the original result.
        inputs.has(name) ||
          name === "Applied" ||
          name === "Added" ||
          name === "Placed" ||
          name === "Receipt"
          ? "input"
          : "output",
      ),
    ]),
  );
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of projectWorkflowApiOperations) {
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
          "Revision, identity, idempotency or stale review token conflict; inspect error.code.",
        ],
        [413, "Body exceeds the operation-specific limit."],
        [415, "Unsupported content type; writes require application/json."],
        [
          422,
          "Invalid source/publication/assets, locked track, structure or unavailable placement.",
        ],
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
            "Project workflow or qualification result; no output command is issued.",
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
      title: "WebCG project source, placement and qualification API",
      version: "2.0.0",
      description:
        "Seven workflow operations. Output preparation/session operations remain in playout-session.openapi.json. See project-workflow-api.md.",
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
        "playout.source.apply",
        "playout.urgent.add",
        "playout.waiting.place",
        "membership.rehearsal",
      ],
      response: ref("Receipt"),
      description:
        "Four actor-owned historical results with current action-specific authority. Qualification recovery also requires a currently readable target.",
    },
    "x-server-invariants": [
      "All request bodies use the existing 2 MiB limit; stored project and preparation results also enforce 1,800,000 UTF-8 JSON bytes.",
      "Review token binds exact project/source/observation basis. A matching token does not override current rights, publication/assets, track locks or structure validation.",
      "Source cells have facet-specific value types; pending counts, duplicate facets and cross-field consistency are additionally checked by the server.",
      "Source acceptance can be unchanged while acknowledging or skipping decisions. Use changed and returned revision; never assume every write increments the project.",
      "Urgent preview is read-only. Add can create a waiting entry; waiting-place only accepts a valid placed proposal. Writes preserve unrelated project content and never update current output.",
      "Designers/operators with draft.read qualify automatically. The owner can assign additional playout.rehearse grants to other jobs. Directory allowed reflects effective eligibility; write receipts record explicit grants. Current owner/target membership is checked again for receipt recovery.",
      "Stored results are checked against workspace/target/audited revision before commit or replay. Invalid success payloads are redacted 503. Historical results do not reapply newer state.",
    ],
  };
}
