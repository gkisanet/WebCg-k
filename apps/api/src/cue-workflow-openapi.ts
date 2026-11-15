import {
  automationOperationKeySchema,
  cueWorkflowApiOperations,
  cueWorkflowApiSchemas,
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
export function cueWorkflowOpenApi() {
  const inputs = new Set<string>(
    cueWorkflowApiOperations.flatMap((op) => (op.body ? [op.body] : [])),
  );
  const schemas = Object.fromEntries(
    Object.entries({
      ...cueWorkflowApiSchemas,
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
  for (const op of cueWorkflowApiOperations) {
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
          "Invalid handoff content, unavailable attachment or empty workflow.",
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
            "Workflow, preparation or observation result; no output command is issued.",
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
      title: "WebCG cue workflow, preparation and observation API",
      version: "2.0.0",
      description:
        "Twelve cue workflow, preparation, notification and observation operations. See cue-workflow-api.md.",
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
      actions: ["cuesheet.workflow", "cuesheet.handoff"],
      response: ref("Receipt"),
      description:
        "Actor-owned historical workflow results. Current draft.read + cuesheet.edit required. Older workflow records lack audit identity; replay additionally verifies the original target and body hash.",
    },
    "x-server-invariants": [
      "Twelve existing operations; preparation and observation reads never issue output commands or renew leases. All use the existing 2 MiB body limit.",
      "Workflow step revision, handoff revision, request/submission revision and cuesheet content revision are independent. Fingerprints bind current section content and request revision.",
      "Handoff request/claim/submit/review follow existing readiness, designer-role, image availability and revision checks. Current historical recovery requires base write capabilities and never re-applies state.",
      "Read receipts for new workflow writes bind audit target, stage and revision; old unaudited workflow receipts retain structural validation. Handoff receipts bind existing audits. Same-key retries use an operation lock across cuesheets.",
      "Notifications are actor-specific and checked against current visibility. Acknowledgement is naturally repeatable, has no operation receipt and never accepts source changes or declares readiness.",
      "Observation confirmation is server-time/renderer-authority based and expires after ten seconds. Frozen output snapshots differ from desired/pending state; controller lease expiry does not prove output stopped.",
      "Observed output may remain visible for archived source cuesheets. Fresh workflow and handoff edits require active cuesheets; historical receipts remain recoverable.",
      "Stored identity/hash/schema failures and malformed successful responses are redacted 503. Missing resources and current rights remain authoritative.",
    ],
  };
}
