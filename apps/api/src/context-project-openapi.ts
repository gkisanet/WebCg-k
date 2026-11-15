import {
  automationOperationKeySchema,
  contextProjectApiOperations,
  contextProjectApiSchemas,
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
export function contextProjectOpenApi() {
  const inputs = new Set<string>(
    contextProjectApiOperations.flatMap((op) => (op.body ? [op.body] : [])),
  );
  const schemas = Object.fromEntries(
    Object.entries({
      ...contextProjectApiSchemas,
      StaticDocument: playoutStaticDocumentWireSchema,
    }).map(([name, schema]) => [
      name,
      playoutWireJsonSchema(
        schema,
        name,
        // Historical receipts retain omitted defaults from the original result.
        inputs.has(name) || name === "Result" || name === "Receipt"
          ? "input"
          : "output",
      ),
    ]),
  );
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of contextProjectApiOperations) {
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
          "Revision, identity, idempotency or candidate conflict; inspect error.code.",
        ],
        [413, "Body exceeds 2 MiB."],
        [415, "Unsupported content type; writes require application/json."],
        [422, "Invalid source/assets/timeline or locked track."],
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
            "Context or project management result; no output command is issued.",
          headers: {
            "Cache-Control": { schema: { type: "string", const: "no-store" } },
          },
          content: content(op.response),
        },
        ...errors,
      },
      "x-body-limit-bytes": 2 * 1024 * 1024,
      "x-authority": op.authority,
      "x-recovery": op.recovery,
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "WebCG context and project management API",
      version: "2.0.0",
      description:
        "Eight context/directory/project operations. Session execution, source synchronization, urgent placement and output preparation are outside this contract. See context-project-api.md.",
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
      actions: ["playout.create", "playout.edit", "playout.convert"],
      response: ref("Receipt"),
      description:
        "Actor-owned historical project results, separate from the eight operations; current edit capability still required.",
    },
    "x-server-invariants": [
      "Project lists select IDs/revisions, then fully validate one selected document at a time in the same REPEATABLE READ snapshot. The cursor lookahead body is not read. HTTP disconnect stops subsequent reads; pending SQL and synchronous validation may finish first. This preserves full validation and legacy sizes, but adds one query per selected document and does not bound a single document, total CPU, PostgreSQL processing or heap. Authorization locks remain until transaction completion.",
      "Discovery snapshots and member labels are not authorization. Every workspace operation rechecks current membership under a lock; the Auth label cache does not affect assignment or grants.",
      "GET legacy projects returns a conversion proposal, without writing the backup or changing the saved revision. Explicit grid-conversion commits the proposal. GU is a layout coordinate, not time.",
      "Project creation pins cuesheet items/publications and source revision. Later source changes are not silently applied; use the separate source review API.",
      "Project JSON is limited to 1,800,000 UTF-8 bytes after compilation, in addition to the 2 MiB HTTP request limit. Content validation and track locks can reject schema-valid requests.",
      "Stored project identity and revision must match the physical row. Historical receipts must match audit target/revision; corrupt stored data is a redacted 503, not invalid client input.",
      "Successful edits advance project revision; optional structural timelineChange is undo data, not output acknowledgement. Source/urgent/waiting events may appear in the bounded history endpoint.",
      "Archived or purged projects are excluded from current reads; authorized original-actor receipt recovery does not require the current source row. Replaying the exact original request preserves its original result.",
    ],
  };
}
