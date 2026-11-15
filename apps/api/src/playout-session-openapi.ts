import {
  automationOperationKeySchema,
  type PlayoutSessionApiSchemaName,
  playoutSessionApiOperations,
  playoutSessionApiSchemas,
} from "@webcg/contracts";
import type { z } from "zod";
import { resourceId } from "./drafts";
import { JSON_PAGE_BYTES } from "./json-page-budget";
import { outputPreparationBudget } from "./output-preparation-budget";
import {
  playoutStaticDocumentWireSchema,
  playoutWireJsonSchema,
} from "./playout-wire-json-schema";
import { jsonSchema } from "./wire-json-schema";

const ref = (name: PlayoutSessionApiSchemaName) => ({
  $ref: `#/components/schemas/${name}`,
});
const content = (name: PlayoutSessionApiSchemaName) => ({
  "application/json": { schema: ref(name) },
});
export function playoutSessionOpenApi() {
  const inputs = new Set(
    playoutSessionApiOperations.flatMap((op) => (op.body ? [op.body] : [])),
  );
  const schemas = Object.fromEntries(
    Object.entries({
      ...playoutSessionApiSchemas,
      StaticDocument: playoutStaticDocumentWireSchema,
    }).map(([name, schema]) => [
      name,
      playoutWireJsonSchema(
        schema,
        name,
        inputs.has(name as PlayoutSessionApiSchemaName) ? "input" : "output",
      ),
    ]),
  );
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of playoutSessionApiOperations) {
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
        description:
          "Actor/workspace/action scoped; preserve the exact request and key after an uncertain response.",
      });
    const operations = paths[op.path] ?? {};
    paths[op.path] = operations;
    operations[op.method.toLowerCase()] = {
      operationId: op.operationId,
      summary: op.summary,
      security:
        op.auth === "bootstrap"
          ? []
          : [{ [op.auth === "user" ? "UserBearer" : "RendererBearer"]: [] }],
      parameters,
      ...(op.body
        ? { requestBody: { required: true, content: content(op.body) } }
        : {}),
      responses: {
        [op.status]: {
          description:
            op.status === 202
              ? "Accepted into the ledger; inspect command status for actual application."
              : "Current state, fixed candidate, receipt, credential or asset bytes.",
          headers: {
            "Cache-Control": { schema: { type: "string", const: "no-store" } },
            ...(!op.response
              ? {
                  "Content-Length": {
                    schema: {
                      type: "integer",
                      minimum: 0,
                      maximum: 68 * 1024 * 1024,
                    },
                  },
                  "X-Content-Type-Options": {
                    schema: { type: "string", const: "nosniff" },
                  },
                }
              : {}),
          },
          content: op.response
            ? content(op.response)
            : {
                "application/octet-stream": {
                  schema: { type: "string", format: "binary" },
                },
                "font/woff2": { schema: { type: "string", format: "binary" } },
              },
        },
        ...Object.fromEntries(
          [
            [400, "Malformed request or schema violation."],
            [401, "Missing, invalid, expired, consumed or rotated credential."],
            [403, "Current authority insufficient."],
            [
              404,
              "Resource not found in scope or asset absent from current manifest.",
            ],
            [
              409,
              "Revision, lease, generation, command, observation, publication or idempotency conflict. Inspect error.code and current state.",
            ],
            [
              413,
              "Request body, preparation source/publications/assets/result, session state, or a legacy history entry exceeds its byte budget; preserve the original key after an uncertain write.",
            ],
            [
              415,
              "Unsupported content type; send application/json for JSON writes.",
            ],
            [
              422,
              "Candidate, layout or publication cannot satisfy this request.",
            ],
            [
              503,
              "Service, stored data, asset integrity or response outcome unavailable. Recover receipt before replay.",
            ],
          ].map(([code, description]) => [
            code,
            { description, content: content("ApiError") },
          ]),
        ),
      },
      ...(op.operationId === "listCommands"
        ? { "x-response-limit-bytes": JSON_PAGE_BYTES }
        : {}),
      ...(["prepareOutput", "prepareSessionOutput"].includes(op.operationId)
        ? { "x-preparation-budget": outputPreparationBudget }
        : {}),
      "x-authority": op.authority,
      "x-recovery": op.recovery,
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "WebCG output sessions and renderer API",
      version: "2.0.0",
      description:
        "Session control, immutable output candidates, renderer credentials/reports/assets and actor-scoped recovery. See playout-session-api.md. Complements output-client.openapi.json and automation.openapi.json; no CasparCG device-output guarantee.",
    },
    servers: [{ url: "/api/v2" }],
    paths,
    components: {
      schemas,
      securitySchemes: {
        UserBearer: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
          description:
            "User authentication plus current workspace membership/capabilities.",
        },
        RendererBearer: {
          type: "http",
          scheme: "bearer",
          description:
            "Output-only bearer, never a user JWT. Program-output/connect accepts the persistent project/profile key. Other renderer routes require an execution credential: project-link authority or current legacy issuer authority, stream boot/generation, and optional output-client binding are checked.",
        },
      },
    },
    "x-server-invariants": [
      "Program output URLs identify project/profile and retain their display-only fragment key. User login, controller leases and sessionStorage do not authorize output. Browser connections and application receipts are independent; a new browser does not revoke existing program connections. Force stop retires the execution, while the same project URL waits transparently for the next session. Profiles must match the active execution; simultaneous profile conversion is not implied.",
      "New preparation measures stored project/publication JSON before document transfer under shared row locks; distinct publications and content hashes have aggregate budgets. Layers and manifest entries are counted incrementally before file I/O. Local files use verified streams. HTTP disconnect and a cooperative 30-second deadline cancel uncommitted work. Legacy adapters may buffer; in-flight SQL, synchronous CPU, asset metadata and process/DB memory are not hard-bounded. Existing committed-key recovery bypasses the new preparation budgets. File verification remains inside the authorized transaction.",
      "One active output session per project, with a shared rehearsal/live mode. Create rejoins that output; kind selects only the initial mode. Authorized mode changes preserve the renderer and graphics, increment the controller epoch and toggle the renderer rehearsal notice. Retired duplicate ledgers remain readable, accept no new controls and can still acknowledge their startup CUT. Existing joins must match the project profile.",
      "A new API process installs durable CUT intents and releases prior controller leases before accepting controls. Last observed output remains unconfirmed until renderer acknowledgement; pending CUT survives repeated restarts and expired deadlines. Network loss without API restart preserves the last frame.",
      "Lease is 15 seconds; observation freshness 10 seconds; bootstrap 60 seconds one-use; renderer credential 8 hours; new commands expire within 30 seconds. Store time is authoritative.",
      "Lease requests other than join require expectedEpoch; only transfer requires targetControllerId. Cross-field and current authority checks remain transactional.",
      "Expected progress/hash, current controller epoch, preparation digest, immutable publications and asset manifests are rechecked. accepted/preparing/committed do not mean applied.",
      "Ready bounds commit by validUntilMs; late matching ACK preserves actual observation but does not authorize output after expiry. Old generation cannot confirm current canvas.",
      "Manual command/arm/lease handoff stops existing session output grants. Renderer sync is a heartbeat and may expire pending commands.",
      "Binary assets use bounded verified local streams, whole-file SHA-256 before headers and per-chunk verification while sending. Authority is checked before/after verification without session row locks, so credentials/manifests can be revoked during I/O. Disconnect closes the stream. Content-Length and manifest byteLength/SHA-256 detect incomplete transfers; retry the same scoped URL with current credentials. This does not grant command/commit authority.",
      "History uses throughSequence and nextBeforeSequence, max 25 entries and 28 MiB per page. A short page can still have a continuation; stop only on null nextBeforeSequence. Size metadata and bounded snapshots are read in the same read-only repeatable-read transaction, including one validated look-ahead. A single oversized legacy entry fails as 413 without truncation. The high-water boundary fixes membership, not later command statuses.",
    ],
  };
}
