import {
  authoringApiOperations,
  authoringApiSchemas,
  automationOperationKeySchema,
} from "@webcg/contracts";
import type { z } from "zod";
import { resourceId } from "./drafts";
import { NATIVE_SUMMARY_BYTES } from "./native-summary";
import {
  playoutStaticDocumentWireSchema,
  playoutWireJsonSchema,
} from "./playout-wire-json-schema";
import { jsonSchema } from "./wire-json-schema";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const content = (name: string) => ({
  "application/json": { schema: ref(name) },
});
export function authoringOpenApi() {
  const inputs = new Set<string>(
    authoringApiOperations.flatMap((op) => (op.body ? [op.body] : [])),
  );
  const schemas = Object.fromEntries(
    Object.entries({
      ...authoringApiSchemas,
      StaticDocument: playoutStaticDocumentWireSchema,
    }).map(([name, schema]) => [
      name,
      playoutWireJsonSchema(
        schema,
        name,
        inputs.has(name) ? "input" : "output",
      ),
    ]),
  );
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of authoringApiOperations) {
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
        [422, "Publication/sharing/dependencies are blocked."],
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
          description: "Native authoring result; no output command is issued.",
          headers: {
            "Cache-Control": { schema: { type: "string", const: "no-store" } },
          },
          content: content(op.response),
        },
        ...errors,
      },
      "x-body-limit-bytes": 2 * 1024 * 1024,
      ...([
        "listNativeDrafts",
        "listNativePublications",
        "nativePublicationRevisions",
      ].includes(op.operationId)
        ? { "x-summary-row-limit-bytes": NATIVE_SUMMARY_BYTES }
        : {}),
      "x-authority": op.authority,
      "x-recovery": op.recovery,
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "WebCG native graphic authoring API",
      version: "2.0.0",
      description:
        "Draft/publication namespaces: 22 operations including inspection, asset checks, candidate review, sharing and copying. General asset upload/content and generic operation routes are separate scopes. See authoring-api.md.",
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
            "Current actor and workspace membership/capabilities required for every request.",
        },
      },
      schemas,
    },
    "x-receipts": {
      path: "/workspaces/{workspaceId}/operations/{action}/{key}",
      actions: [
        "draft.create",
        "draft.save",
        "draft.archive",
        "publication.create",
        "publication.copy",
        "graphic.share.update",
        "graphic.resource.metadata",
      ],
      response: ref("Receipt"),
      description:
        "Seven existing actor-owned receipt actions, outside the 22 operations.",
    },
    "x-server-invariants": [
      "Draft, latest publication and publication revision lists project summary fields in SQL; scene bodies are not transferred to Node. Projected JSON heads are limited to 256 KiB and checked against row/workspace identities, including the cursor lookahead. Invalid heads return redacted 503 without a partial page. This does not validate the full scene or bound PostgreSQL TOAST/JSON processing.",
      "Create uses revision 1 and null basePublication in the path workspace. Save preserves draft/graphic/scene identities and publication baseline; successful edits advance revision.",
      "Native scene schemas are concrete recursive structures. Bounded traversal, unique IDs, version-dependent features, editor-to-scene projection, reference consistency and program membership are additionally checked by the server.",
      "Inspect is structural-only; asset inspect is asset-integrity-only. Neither is browser validation, editorial approval or physical output acceptance.",
      "Prepare is read-only and available for private drafts or drafts with native motion steps. Private publication requires the reviewed candidate digest; workspace publication rejects disclosure. For workspace motion, prepare is preview and publish pins expectedRevision.",
      "Publish stores immutable release and moves draft baseline/revision atomically. Existing usage pins are not changed. Dependency access, descriptor/byte integrity and program design binding remain server-authoritative.",
      "Sharing active candidate digest binds settings, content and explicit asset permissions. allowReshare requires allowFork. Sharing/copy do not implement an external transport endpoint.",
      "History uses decimal bigint cursor (maximum 9223372036854775807), not a JavaScript number. Revision pages are descending; nextCursor is a decimal string passed as after.",
      "Response schema/integrity failures return redacted 503. Preserve original request identity after uncertainty; a receipt contains the historical result, not current state.",
    ],
  };
}
