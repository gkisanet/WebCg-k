import {
  automationOperationKeySchema,
  designLibraryApiOperations,
  designLibraryApiSchemas,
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
export function designLibraryOpenApi() {
  const inputs = new Set<string>(
    designLibraryApiOperations.flatMap((op) => (op.body ? [op.body] : [])),
  );
  const schemas = Object.fromEntries(
    Object.entries({
      ...designLibraryApiSchemas,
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
  for (const op of designLibraryApiOperations) {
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
        [
          422,
          "Invalid fixed publication/assets, field mapping, provenance or bundle structure.",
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
            "Design or bundle management result; no output command is issued.",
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
      title: "WebCG program design and graphic bundle API",
      version: "2.0.0",
      description:
        "Seventeen program design, cuesheet theme and bundle operations. See design-library-api.md.",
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
        "program.design.create",
        "program.design.save",
        "program.design.publish",
        "program.design.default",
        "cuesheet.design.apply",
        "bundle.publish",
        "bundle.draft.open",
        "bundle.draft.save",
        "bundle.release.publish",
      ],
      response: ref("Receipt"),
      description:
        "Nine actor-owned historical results with current action-specific edit/publication authority.",
    },
    "x-server-invariants": [
      "Existing request body limit is 2 MiB for all seventeen routes. Bundle contents contain 1..100 items and at least one graphic; program mappings and cuesheet choices cap at 500.",
      "Design versions, published release revisions, program default revision and bundle draft/source/release revisions are distinct counters.",
      "Draft design pending mappings cannot be published. A fixed mapping identifies namespace, publication revision, variant/step and field bindings, never a display title or latest revision.",
      "The program default controls graphics-library previews. New cuesheets start without a design; defaults do not rewrite existing cuesheets. Design plan is read-only; apply checks the reviewed cuesheet revision and selected mappings, remaps inputs/provenance and preserves excluded items.",
      "Creating a bundle publishes immediately. Open/save require draft.edit; publishing requires graphic.publish. Published bundle contents are immutable; a later release does not rewrite copied cuesheet items.",
      "Design release pagination uses numeric before/nextCursor; bundle release pagination uses numeric after with a decimal-string nextCursor. Library pagination uses ID cursors.",
      "Stored identities/revisions and audited write results are checked. Invalid server results return redacted 503; recover the original operation after uncertainty.",
      "Historical receipts preserve original omitted defaults and require current authority. Active resource checks block fresh edits to archived originals; exact fixed releases remain usable.",
    ],
  };
}
