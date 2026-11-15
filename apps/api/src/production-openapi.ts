import {
  automationOperationKeySchema,
  productionApiOperations,
  productionApiSchemas,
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
export function productionOpenApi() {
  const inputs = new Set<string>(
    productionApiOperations.flatMap((op) => (op.body ? [op.body] : [])),
  );
  const schemas = Object.fromEntries(
    Object.entries({
      ...productionApiSchemas,
      StaticDocument: playoutStaticDocumentWireSchema,
    }).map(([name, schema]) => [
      name,
      playoutWireJsonSchema(
        schema,
        name,
        // Historical receipts retain omitted defaults from the original result.
        inputs.has(name) ||
          name === "Cuesheet" ||
          name === "ProgramResult" ||
          name === "Receipt"
          ? "input"
          : "output",
      ),
    ]),
  );
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of productionApiOperations) {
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
          "Revision, identity, idempotency or referenced program slot conflict; inspect error.code.",
        ],
        [413, "Body exceeds the operation-specific limit."],
        [415, "Unsupported content type; writes require application/json."],
        [
          422,
          "Invalid schedule, assignee, publication/assets, program/design or item structure.",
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
            "Program or cuesheet management result; no output command is issued.",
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
      title: "WebCG program and cuesheet management API",
      version: "2.0.0",
      description:
        "Eleven core production operations. Theme/design/workflow/handoff/AI and output status namespaces are outside this contract. See production-api.md.",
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
        "program.create",
        "program.save",
        "cuesheet.create",
        "cuesheet.save",
        "cuesheet.items.save",
        "cuesheet.duplicate",
        "cuesheet.basic-info",
        "cuesheet.append",
        "cuesheet.event.apply",
      ],
      response: ref("Receipt"),
      description:
        "Nine actor-owned historical results with current kind-specific edit authority. append/event.apply are internal automation writes, not new public mutation endpoints.",
    },
    "x-server-invariants": [
      "Every operation checks current membership. Programs require draft.edit for writes/recovery; cuesheets require cuesheet.edit; both also require draft.read.",
      "Create/full-save/item-save cuesheet routes accept up to 24 MiB; other routes use 2 MiB. Item count is capped at 500. Server assigns item/instance/data counters; client counters do not prove content equality.",
      "Full saves use expectedRevision. Partial item saves check structure and item revisions, or explicit native context/field tokens; unrelated native fields may merge. HTML edits use whole-item conflict checks.",
      "Calendar date/time consistency, unique IDs, parent hierarchy, publication pins, image/font permissions, program/theme provenance and current assignee are additionally validated on the server.",
      "Changing program slots cannot remove keys referenced by draft or published theme mappings. Omitted assignee preserves it; explicit null clears it; assignment checks current readable membership.",
      "Copy is atomic and remaps item/instance identities and provenance, preserving publication pins. Optional sourceRevision should be supplied for reviewed copies. Program changes may select a different default theme and preserve excluded provenance.",
      "Archive filtering and immutable publication references follow the lifecycle contract. Historical receipt reads do not require the source to remain active and preserve originally omitted fields/defaults.",
      "Stored head identity/revision and item identity are checked against physical rows; receipts against audit target/revision. Invalid stored results are redacted 503, not client input errors. Keep original write identity after uncertain outcomes.",
      "Successful preparation writes can notify dependent projects; they do not silently replace captured project content or issue broadcast output commands.",
    ],
  };
}
