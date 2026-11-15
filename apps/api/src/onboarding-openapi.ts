import {
  automationOperationKeySchema,
  onboardingApiOperations,
  onboardingApiSchemas,
} from "@webcg/contracts";
import type { z } from "zod";
import { resourceId } from "./drafts";
import { jsonSchema } from "./wire-json-schema";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const content = (name: string) => ({
  "application/json": { schema: ref(name) },
});
export function onboardingOpenApi() {
  const schemas = Object.fromEntries(
    Object.entries(onboardingApiSchemas).map(([name, schema]) => [
      name,
      jsonSchema(schema, "input"),
    ]),
  );
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of onboardingApiOperations) {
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
        [422, "Invalid onboarding state."],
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
            "Workspace or invitation result; no output command is issued.",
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
      title: "WebCG workspace onboarding API",
      version: "2.0.0",
      description:
        "Six onboarding operations and one actor-key recovery endpoint. See onboarding-api.md.",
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
        "workspace.create",
        "workspace.join",
        "workspace.invite",
        "workspace.invite-revoke",
        "membership.job",
      ],
      response: ref("Receipt"),
      description:
        "Same actor-owned result as /onboarding-operations/{key}; current membership/ownership is rechecked.",
    },
    "x-server-invariants": [
      "All five writes share a global actor/key lock and namespace. Exact replay checks the original hash and current membership/owner; no replay restores revoked membership or privileges.",
      "Invitation codes are client-generated 256-bit lowercase hex; only hashes are stored. Codes and hashes are absent from receipts and lists. A code is single use, expiring and revocable.",
      "Invitation revocation does not remove existing members. The current owner must still be a member before an invitation can admit anyone. Existing members cannot upgrade by joining twice.",
      "Job role is a label, never a grant. expectedRevision is jobRevision, not authorityRevision; inspect /session after success. Audit revision 1 is an operation marker, not the current job counter.",
      "Creator authoring capabilities and contributor/viewer grants do not imply a live output lease. Membership authority and execution remain separate.",
      "Global operations, workspace operation mirrors and audit action/target are compared; malformed stored results or successful responses fail as redacted 503.",
      "Invitation listing returns at most 100 usable records newest first, without pagination. All request body limits remain 2 MiB.",
    ],
  };
}
