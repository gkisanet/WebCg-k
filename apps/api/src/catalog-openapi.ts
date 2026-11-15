import {
  automationOperationKeySchema,
  type CatalogApiSchemaName,
  catalogApiOperations,
  catalogApiSchemas,
} from "@webcg/contracts";
import type { z } from "zod";
import { resourceId } from "./drafts";
import { JSON_PAGE_BYTES } from "./json-page-budget";
import { jsonSchema } from "./wire-json-schema";

const ref = (name: CatalogApiSchemaName) => ({
  $ref: `#/components/schemas/${name}`,
});
const content = (schema: object) => ({ "application/json": { schema } });
/** No placeholder payloads: request/response definitions come from runtime schemas. */
export function catalogOpenApi() {
  const inputs = new Set(
    catalogApiOperations.flatMap((o) => (o.body ? [o.body] : [])),
  );
  const schemas = Object.fromEntries(
    Object.entries(catalogApiSchemas).map(([name, schema]) => [
      name,
      jsonSchema(
        schema,
        inputs.has(name as CatalogApiSchemaName) ? "input" : "output",
      ),
    ]),
  );
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of catalogApiOperations) {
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
          "HTTP body exceeds x-body-limit-bytes, or a legacy publication/page cannot fit its byte budget. Grid/HTML create/save allow 24 MiB; other routes use 2 MiB.",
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
          429,
          "HTML validation busy: at most two active claims/tasks per process and two pending unexpired jobs per workspace. Retry later with the same request identity; no Retry-After SLA.",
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
      description: op.recovery,
      tags: ["Catalog and HTML validation"],
      security: [{ UserBearer: [] }],
      parameters,
      ...(op.body
        ? {
            requestBody: {
              required: true,
              content: content(ref(op.body)),
            },
          }
        : {}),
      responses: {
        [op.status]: {
          description:
            op.status === 202
              ? "Validation accepted; inspect pending/passed/failed/stale. No publication is created."
              : "Accessible source, immutable publication, dependency review or validation evidence.",
          headers: {
            "Cache-Control": { schema: { type: "string", const: "no-store" } },
          },
          content: op.response
            ? content(ref(op.response))
            : { "image/png": { schema: { type: "string", format: "binary" } } },
        },
        ...failures,
      },
      ...([
        "listHtmlRevisions",
        "listCatalogShares",
        "listSourcePublications",
        "listCatalogSharesPage",
        "listSourcePublicationsPage",
      ].includes(op.operationId)
        ? { "x-response-limit-bytes": JSON_PAGE_BYTES }
        : {}),
      "x-body-limit-bytes": op.bodyLimit ?? 2 * 1024 * 1024,
      "x-authority": op.authority,
      "x-recovery": op.recovery,
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "WebCG grid/HTML catalog, validation and publication API",
      version: "2.0.0",
      description:
        "Complete grid/HTML catalog and HTML publication/validation namespaces (17 operations). Shared inputs/DTOs, exact revision publication, current access and actor-owned recovery. See catalog-api.md. Native graphic authoring and generic operations/asset APIs remain separate scopes.",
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
            "Existing authenticated actor and current workspace membership. draft.read/edit, graphic.publish, source access and dependency authority are checked per operation. Possession of a token is insufficient.",
        },
      },
      schemas,
    },
    "x-receipts": {
      path: "/workspaces/{workspaceId}/operations/{action}/{key}",
      actions: [
        "catalog.create",
        "catalog.save",
        "catalog.share",
        "catalog.html.publish",
      ],
      response: ref("Receipt"),
      description:
        "Existing generic operations route is outside these 17 operations. Only these four catalog actions use this receipt schema. Current actor/source/asset authority is required; historical result is not current revision.",
    },
    "x-server-invariants": [
      "HTML revision pages are capped at 28 MiB including their JSON envelope. limit is an upper bound, not a promised item count; continue with nextCursor until null. Size metadata and bounded documents use one repeatable-read snapshot; the look-ahead document is also validated. A single legacy document above the item budget returns 413 without truncation.",
      "Request kind must match value.kind. Document dimensions must match resource dimensions. Grid cells/HTML selections/field keys/steps must be unique and in bounds.",
      "Own-key HTML values have at most 200 fields. Image identity/byte limits, fonts (max 32/32 MiB total), source access and program references remain server-authoritative.",
      "Shared copies are immutable; share creates/reuses one copy of the exact source revision and leaves original access unchanged. Publications are immutable workspace-visible documents; one publication per source revision.",
      "Publication requires graphic.publish, current accessible source, exact expectedRevision/programId and valid candidate/validation method/runtime. Required asset disclosure binds candidateDigest and confirmed=true.",
      "Validation requestId is actor/workspace scoped; exact request replay only. Worker deadline 45s; persisted attempt lease 90s. A stale pending attempt may restart with the same request; a completed failed attempt is not silently rerun.",
      "Two active validation claims/tasks per process and two unexpired pending jobs per workspace. Busy returns 429. A validation preview is at most 1 MiB and available only for a currently passed result.",
      "passed checks default inputs and lifecycle smoke behavior, not arbitrary future inputs, editorial correctness, visual quality or physical output. Publishing remains an explicit user-capability operation; MCP does not expose a publish tool.",
      "Stored payload or successful response contract failure is a redacted 503, not caller 400. Query receipts with the original actor and preserve exact key/request after uncertainty.",
    ],
  };
}
