import {
  type AutomationApiSchemaName,
  automationApiOperations,
  automationApiSchemas,
  automationOperationKeySchema,
} from "@webcg/contracts";
import type { z } from "zod";
import { resourceId } from "./drafts";
import { jsonSchema } from "./wire-json-schema";

const ref = (name: AutomationApiSchemaName) => ({
  $ref: `#/components/schemas/${name}`,
});
const content = (schema: object) => ({ "application/json": { schema } });
/** No placeholder payloads: request/response definitions come from runtime schemas. */
export function automationOpenApi() {
  const inputs = new Set(
    automationApiOperations.flatMap((o) => (o.body ? [o.body] : [])),
  );
  const schemas = Object.fromEntries(
    Object.entries(automationApiSchemas).map(([name, schema]) => [
      name,
      jsonSchema(
        schema,
        inputs.has(name as AutomationApiSchemaName) ? "input" : "output",
      ),
    ]),
  );
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of automationApiOperations) {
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
        description:
          "Scoped to actor/workspace/action. Preserve this key and the exact body after an uncertain result.",
        schema: jsonSchema(automationOperationKeySchema),
      });
    const failures = Object.fromEntries(
      [
        [
          400,
          "Malformed request or schema violation; correct the input before retry.",
        ],
        [401, "Missing/invalid/expired user token; sign in again."],
        [
          403,
          "Current authority is insufficient; never switch identity to bypass a rejection.",
        ],
        [404, "Resource is missing or outside the caller's scope."],
        [
          409,
          "Identity, revision, lease, policy or event conflict; inspect error.code and current resource state.",
        ],
        [
          413,
          "HTTP body exceeds 2 MiB or recipe/run exceeds the 256 KiB application bound.",
        ],
        [
          415,
          "Unsupported content type; JSON writes require application/json.",
        ],
        [
          422,
          "Stored publication, layout, usage or linked resource cannot satisfy the request.",
        ],
        [
          503,
          "Service/integrity/response outcome uncertain; inspect receipt and durable state before replaying exact identity.",
        ],
      ].map(([code, description]) => [
        String(code),
        { description, content: content(ref("ApiError")) },
      ]),
    );
    const operations = paths[op.path] ?? {};
    paths[op.path] = operations;
    operations[op.method.toLowerCase()] = {
      operationId: op.operationId,
      summary: op.summary,
      description: op.description,
      tags: ["Automation"],
      security: [{ UserBearer: [] }],
      parameters,
      ...(op.body
        ? {
            requestBody: {
              required: !op.bodyOptional,
              content: content(ref(op.body)),
            },
          }
        : {}),
      responses: {
        "200": {
          description:
            "Durable state or receipt. accepted/committed does not assert renderer application or device output.",
          content: content(ref(op.response)),
        },
        ...failures,
      },
      "x-authority": op.authority,
      "x-recovery": op.recovery,
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "WebCG automation management and recovery API",
      version: "2.0.0",
      description:
        "Complete /workspaces/{workspaceId}/automation namespace. Authenticated normalized events, reusable recipes/runs, one-shot approvals, preparation/output grants, jobs and receipts. Local HTML web rehearsal; provider authentication, general authoring/session APIs, remote OAuth and CasparCG device acceptance are separate contracts. See automation-api.md. Cross-field and database invariants remain server-authoritative.",
    },
    servers: [{ url: "/api/v2" }],
    paths,
    components: {
      securitySchemes: {
        UserBearer: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
          description:
            "Existing authenticated actor and current workspace membership. Owner privileges are checked for grant issuance/revocation; bearer possession alone is insufficient.",
        },
      },
      schemas,
    },
    "x-server-invariants": [
      "Recipe/run JSON is bounded to 256 KiB; HTTP JSON body is bounded to 2 MiB. HTML image values must also satisfy width*height<=16777216.",
      "Normalized initial event: version=1 and referencesVersion=null. Corrections/cancels reference an earlier version. expiresAt>effectiveAt.",
      "Preparation grants: unique input-rule keys and recipe bindings, min<=max for numeric rules, all event regions contained, startsAt<endsAt and duration<=24h; one unrevoked policy per round.",
      "Approval excludes CUT; exact request lifetime <=30s and current run/publication/plan/controller authority required.",
      "Output regions stay within normalized [0,1] frame; actions unique and include out; parent grant interval contains display interval; endsAt<=cleanupUntil<=endsAt+30s; recipe step allowed.",
      "Policy hashes, source scope, current authority, lease epoch, output occupancy/priority and budgets are checked transactionally; schemas alone do not authorize execution.",
      "Worker-only prefixes job-, approval-, output-job-, output-prep-, output-control- cannot be used to impersonate internal attempts.",
      "Manual output/arm/lease handoff stops all existing output grants in that session. No automatic join/takeover.",
    ],
  };
}
