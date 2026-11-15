import {
  automationOperationKeySchema,
  MAX_HTML_VALUE_TEXT_LENGTH,
  MAX_SCENE_FIELD_TEXT_LENGTH,
  operationPreparationActionSchema,
  operationPreparationIdSchema,
  operationResultChunkQuerySchema,
  workspaceOperationActionSchema,
  workspaceOperationApiOperations,
  workspaceOperationApiSchemas,
  workspaceOperationDefinitions,
} from "@webcg/contracts";
import { z } from "zod";
import { cachedContextualActions } from "./contextual-operation-result";
import {
  CUESHEET_INDEX_ENTRY_BYTES,
  CUESHEET_INDEX_METADATA_BYTES,
} from "./cuesheet-result-index";
import {
  CUESHEET_SCAN_HEAD_BYTES,
  CUESHEET_SCAN_ITEM_BYTES,
} from "./cuesheet-result-scan";
import {
  SEGMENT_FIELD_BATCH,
  SEGMENT_FIELD_BATCH_BYTES,
  SEGMENT_INLINE_FIELD_BYTES,
} from "./cuesheet-segment-fields";
import {
  SEGMENT_ARRAY_ITEMS,
  SEGMENT_ENTRY_BYTES,
  SEGMENT_JSON_BYTES,
  SEGMENT_MAX_PARTS,
  SEGMENT_STRING_CHARS,
} from "./cuesheet-segments";
import { cachedDesignLibraryActions } from "./design-library-operation-result";
import { resourceId } from "./drafts";
import { PREPARATION_LIMITS } from "./operation-result-preparations";
import {
  playoutStaticDocumentWireSchema,
  playoutWireJsonSchema,
} from "./playout-wire-json-schema";
import { cachedProjectActions } from "./project-operation-result";
import { jsonSchema } from "./wire-json-schema";

const name = (action: string) => `Receipt_${action.replace(/[.-]/g, "_")}`;
const ref = (value: string) => ({ $ref: `#/components/schemas/${value}` });
const content = (value: string) => ({
  "application/json": { schema: ref(value) },
});
export function workspaceOperationOpenApi() {
  const operation = workspaceOperationApiOperations[0];
  if (!operation) throw Error("missing_operation_contract");
  const definitions = Object.entries(workspaceOperationDefinitions);
  const schemas: Record<string, unknown> = {
    ApiError: jsonSchema(workspaceOperationApiSchemas.ApiError),
    ResultManifest: jsonSchema(workspaceOperationApiSchemas.ResultManifest),
    ResultChunk: jsonSchema(workspaceOperationApiSchemas.ResultChunk),
    Preparation: jsonSchema(workspaceOperationApiSchemas.Preparation),
    Unknown: {
      type: "object",
      properties: { status: { const: "unknown", type: "string" } },
      required: ["status"],
      additionalProperties: false,
    },
    StaticDocument: playoutWireJsonSchema(
      playoutStaticDocumentWireSchema,
      "StaticDocument",
    ),
    Receipt: { anyOf: definitions.map(([action]) => ref(name(action))) },
  };
  const results = new Map<z.ZodType, string>();
  for (const [action, definition] of definitions) {
    if (!(definition.schema instanceof z.ZodUnion))
      throw Error("operation_wire_union");
    const variant = definition.schema.options.find(
      (option) => option instanceof z.ZodObject && option.shape.result,
    );
    if (!(variant instanceof z.ZodObject)) throw Error("operation_wire_result");
    const result = variant.shape.result as z.ZodType;
    let resultName = results.get(result);
    if (!resultName) {
      resultName = `Result_${action.replace(/[.-]/g, "_")}`;
      results.set(result, resultName);
      schemas[resultName] = playoutWireJsonSchema(result, resultName, "input");
    }
    const envelope = jsonSchema(variant.omit({ result: true }));
    schemas[name(action)] = {
      anyOf: [
        ref("Unknown"),
        {
          ...envelope,
          properties: { ...envelope.properties, result: ref(resultName) },
          required: [...(envelope.required ?? []), "result"],
        },
      ],
    };
  }
  const document = {
    openapi: "3.1.0",
    info: {
      title: "WebCG workspace operation recovery API",
      version: "2.0.0",
      description:
        "Six actor/workspace recovery and preparation routes with 53 receipt contracts and asynchronous preparation for eight cuesheet actions. See operation-api.md.",
    },
    servers: [{ url: "/api/v2" }],
    paths: {
      [operation.path]: {
        get: {
          operationId: operation.operationId,
          summary: "Recover an own operation without repeating its mutation",
          security: [{ UserBearer: [] }],
          parameters: [
            {
              name: "workspaceId",
              in: "path",
              required: true,
              schema: jsonSchema(resourceId),
            },
            {
              name: "action",
              in: "path",
              required: true,
              schema: jsonSchema(workspaceOperationActionSchema),
            },
            {
              name: "key",
              in: "path",
              required: true,
              schema: jsonSchema(automationOperationKeySchema),
            },
          ],
          responses: {
            200: {
              description:
                "unknown or committed result; select the action-specific schema in x-action-contracts. Tagged receipts must echo the requested action/key. Historical success is not current state or authorization.",
              headers: {
                "Cache-Control": {
                  schema: { type: "string", const: "no-store" },
                },
              },
              content: content("Receipt"),
            },
            ...Object.fromEntries(
              [
                [400, "Invalid action/key/path."],
                [401, "Missing/invalid authentication."],
                [
                  403,
                  "Current capability, membership, owner or target access insufficient.",
                ],
                [404, "Original resource/access no longer available."],
                [413, "Request body exceeds 2 MiB."],
                [
                  503,
                  "Service unavailable or stored/response integrity mismatch; do not infer failed write or generate a new key.",
                ],
              ].map(([status, description]) => [
                status,
                { description, content: content("ApiError") },
              ]),
            ),
          },
          "x-body-limit-bytes": operation.bodyLimit,
          "x-action-contracts": Object.fromEntries(
            definitions.map(([action, definition]) => [
              action,
              {
                response: ref(name(action)),
                authority: definition.authority,
                guide: definition.guide,
                echoesActionAndKey: definition.tagged,
              },
            ]),
          ),
        },
      },
    },
    components: {
      securitySchemes: {
        UserBearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      },
      schemas,
    },
    "x-server-invariants": [
      "The runtime dispatch is an exhaustive action-to-reader map. Successful responses are checked against the requested action variant and original key; a sibling action's valid result is not accepted.",
      "Every reader checks current authority. Unknown includes never received, in-flight, rolled-back or other actors' keys; it is not proof that a mutation failed. GET never repeats the original write or takes an output lease.",
      "Most actions use actor/workspace/action/key identity. Onboarding uses a global actor/key identity and additionally checks the requested workspace/action. Keep the original target, body and key for an identical write replay.",
      "Three communication receipts intentionally retain their existing untagged {status,result} shape. The requested action chooses the result schema; they must not be decoded by a generic untagged union alone.",
      "Lifecycle, output-client, session command, automation, AI and HTML validation recovery have separate endpoints/namespaces. Unsupported actions on this route fail with 400, not unknown.",
      "No universal targetId/revision fields are invented. Historical DTOs and conditional source/asset access differ by action. Integrity verification strength and original-resource purge behavior remain described by the linked domain contracts.",
    ],
  };
  const standard = document.paths[operation.path]?.get;
  if (!standard) throw Error("missing_operation_contract");
  for (const op of workspaceOperationApiOperations.slice(1, 3)) {
    const chunk = op.operationId === "getWorkspaceOperationResultChunk";
    const route = {
      ...standard,
      operationId: op.operationId,
      summary: chunk
        ? "Read a verified-result chunk under current authority"
        : "Describe an own result without transferring the complete receipt",
      description:
        "Preserves action-specific current authority on every request. Eight cuesheet actions use a bounded, verified transfer cache: source/audit changes invalidate it, and cold builds validate one item at a time. Six project actions share that cache and recheck current draft.read/playout.edit plus original audit target/revision; their cold build validates the complete bounded result. Eight program design/bundle actions also share the cache, preserving their edit versus publish capabilities and original full result/audit checks. Oversized legacy parts and other actions retain the original full reader. PostgreSQL materialization and global process memory are not bounded by this wire contract. Manifest SHA-256 covers canonical UTF-8 JSON of the complete original receipt. Chunks use base64 for byte-safe Unicode boundaries. Keep workspace/action/key/digest fixed; validate offsets, total length and final SHA-256. unknown is not proof of failure. No mutation is repeated.",
      parameters: [
        ...standard.parameters,
        ...(chunk
          ? Object.entries(operationResultChunkQuerySchema.shape).map(
              ([name, field]) => ({
                name,
                in: "query",
                required: !field.isOptional(),
                schema: jsonSchema(field),
              }),
            )
          : []),
      ],
      responses: {
        ...standard.responses,
        200: {
          ...standard.responses[200],
          description: chunk
            ? "A fixed-size byte chunk; nextOffset=null only at the exact end."
            : "unknown or a committed result descriptor.",
          content: content(chunk ? "ResultChunk" : "ResultManifest"),
        },
        409: {
          description:
            "operation_result_changed: digest differs; do not combine transfers. Re-read manifest after inspection.",
          content: content("ApiError"),
        },
      },
      "x-response-limit-bytes": chunk ? 6 * 1024 * 1024 : 4096,
      "x-cuesheet-transfer-cache": {
        migration: 54,
        actions: [
          "cuesheet.create",
          "cuesheet.save",
          "cuesheet.items.save",
          "cuesheet.duplicate",
          "cuesheet.basic-info",
          "cuesheet.append",
          "cuesheet.event.apply",
          "cuesheet.design.apply",
        ],
        maxSourceBytes: 120 * 1024 * 1024,
        maxHeadBytes: 512 * 1024,
        maxItemBytes: 4 * 1024 * 1024,
        maxEntryBytes: 128 * 1024 * 1024,
        maxDatabaseCacheBytes: 256 * 1024 * 1024,
        maxEntries: 256,
        ttlSeconds: 1800,
        overflowIndex: {
          migration: 57,
          maxMetadataBytes: CUESHEET_INDEX_METADATA_BYTES,
          maxEntryMetadataBytes: CUESHEET_INDEX_ENTRY_BYTES,
          maxEntries: 256,
          ttlSeconds: 1800,
          maxHeadBytes: CUESHEET_SCAN_HEAD_BYTES,
          maxItemBytes: CUESHEET_SCAN_ITEM_BYTES,
          extraBodyCacheBytes: 0,
          segmented: {
            migration: 59,
            format: "segments-v1",
            maxEntryMetadataBytes: SEGMENT_ENTRY_BYTES,
            maxParts: SEGMENT_MAX_PARTS,
            maxProjectionBytes: SEGMENT_JSON_BYTES,
            stringWindowCodePoints: SEGMENT_STRING_CHARS,
            arrayWindowItems: SEGMENT_ARRAY_ITEMS,
            maxHeadMapKeys: 8192,
            fieldBatch: {
              maxFields: SEGMENT_FIELD_BATCH,
              maxInlineFieldBytes: SEGMENT_INLINE_FIELD_BYTES,
              maxInlineValuesBytes: SEGMENT_FIELD_BATCH_BYTES,
              maxWarmPrefetchBytes: SEGMENT_FIELD_BATCH_BYTES,
              compatibility:
                "Existing segments-v1 descriptors remain valid. Newly prepared small fields use JSON parts; warm JSON reads prefetch only intersecting parts. Larger strings retain character windows. Metadata overhead and PostgreSQL internal work are outside these value-byte budgets.",
            },
            nativeStringCodePoints: MAX_SCENE_FIELD_TEXT_LENGTH,
            htmlStringCodePoints: MAX_HTML_VALUE_TEXT_LENGTH,
            validation:
              "Splits native values, HTML inputs and head designExcludedItemIds/designSourceRefs/fieldVersions. Validates bounded metadata and each original value, Unicode code point length, scope, audit and hierarchy before saving the whole hash. Preserves canonical bytes and verifies each selected segment. Shares the existing 8MiB metadata quota and builder lock; no body-cache expansion.",
            cost: "PostgreSQL may decompress/extract the source for every window. Other metadata is bounded to 1MiB and head maps to 8192 keys; descriptor limits and SQL/request/worker timeouts remain. Unsupported structures retain the synchronous reader fallback and fail asynchronous preparation with unsupported_size.",
          },
          validation:
            "Cold build validates every item, scope, ID, parent hierarchy and whole-file hash. Stores only digest-bound part lengths/hashes; warm chunks read intersecting parts and verify their hashes. Current authorization and source/audit locks are required; source/audit repairs invalidate the index. Shares the one-builder lock.",
          cost: "No aggregate receipt is retained in Node or in the body cache. Warm reads avoid full iteration/size measurement but PostgreSQL may still decompress the source per selected part. Per-part copies, cold scan cost, client file budget and request timeouts remain.",
        },
        legacyOversize:
          "Uses the verified part or segment index within its projection/descriptor budgets, otherwise the original full reader. No new recovery size rejection or hard process heap/CPU bound.",
      },
      "x-project-transfer-cache": {
        migration: 54,
        actions: cachedProjectActions,
        maxSourceBytes: 120 * 1024 * 1024,
        maxEntryBytes: 128 * 1024 * 1024,
        maxDatabaseCacheBytes: 256 * 1024 * 1024,
        maxEntries: 256,
        ttlSeconds: 1800,
        budgetScope:
          "Shared across all 31 cached actions, including the one-builder database lock.",
        validation:
          "Full original result schema and audit target/revision on cold build; current draft.read/playout.edit on every request. Historical results survive current project changes/deletion; no implicit schema conversion or default insertion.",
        legacyOversize:
          "Uses the original full reader; no new recovery size rejection. Cold assembly and PostgreSQL/process resources are not hard-bounded.",
      },
      "x-design-library-transfer-cache": {
        migration: 54,
        actions: cachedDesignLibraryActions,
        maxSourceBytes: 120 * 1024 * 1024,
        maxEntryBytes: 128 * 1024 * 1024,
        maxDatabaseCacheBytes: 256 * 1024 * 1024,
        maxEntries: 256,
        ttlSeconds: 1800,
        budgetScope:
          "Shared across all 31 cached actions; no extra per-kind capacity or builder slot.",
        authority:
          "Current draft.read and graphic.publish for program.design.publish/bundle.publish/bundle.release.publish; draft.read and draft.edit for the other five actions.",
        validation:
          "Original full checkDesignOperation/checkBundleOperation, including cross-result mappings/content and distinct draft/release counters. Preserve raw historical JSON. Bundles store item values and publication references, not publication bodies.",
        legacyOversize:
          "Uses the original full reader. Cold assembly and PostgreSQL/process resources remain outside a hard heap/CPU bound.",
      },
      "x-contextual-transfer-cache": {
        migration: 56,
        actions: cachedContextualActions,
        maxSourceBytesEach: 120 * 1024 * 1024,
        maxEntryBytes: 128 * 1024 * 1024,
        maxDatabaseCacheBytes: 256 * 1024 * 1024,
        maxEntries: 256,
        ttlSeconds: 1800,
        budgetScope:
          "Shared across all 31 cached actions and the one-builder database lock.",
        validation:
          "Cold builds reuse the original reader's full current-source validation and result transformation. Any source UPDATE or delete/reinsert changes its incarnation token. Warm reads recheck current membership, source visibility and original lifecycle rules; conditional asset.use is reauthorized from a digest-bound attestation. No membership decision is cached.",
        legacyFallback:
          "Missing/invalid audit or oversized source/result uses the original reader. Cold assembly, SQL JSON projection and process/DB resources have no hard heap/CPU bound.",
      },
      "x-action-contracts": Object.fromEntries(
        definitions.map(([action, definition]) => [
          action,
          {
            response: ref(chunk ? "ResultChunk" : "ResultManifest"),
            sourceReceipt: ref(name(action)),
            authority: definition.authority,
            guide: definition.guide,
            echoesActionAndKey: true,
          },
        ]),
      ),
    };
    // Both modes retain the action authority map; their wire DTO is the response above.
    Object.assign(document.paths, { [op.path]: { get: route } });
  }
  for (const op of workspaceOperationApiOperations.slice(3)) {
    const route = {
      operationId: op.operationId,
      security: [{ UserBearer: [] }],
      summary: op.operationId,
      description:
        "Eight cuesheet actions only. Current draft.read/cuesheet.edit and own actor/workspace/action/key are required on every call. POST with the same preparation UUID is idempotent; retain that UUID after an uncertain response. A separate operation-result worker validates bounded parts and persists progress. Polling never builds a receipt. Ready manifests are invalidated by source/audit changes or cache expiry/eviction. Cancellation fences job completion; a reusable validated cache may survive a late cancellation. Larger unsupported parts fail explicitly without an aggregate reader. No original mutation or output command is repeated.",
      parameters: [
        ...standard.parameters.map((p) =>
          p.name === "action"
            ? { ...p, schema: jsonSchema(operationPreparationActionSchema) }
            : p,
        ),
        {
          name: "id",
          in: "path",
          required: true,
          schema: jsonSchema(operationPreparationIdSchema),
        },
      ],
      ...(op.method === "POST"
        ? {
            requestBody: {
              required: false,
              content: {
                "application/json": {
                  schema: { type: "object", additionalProperties: false },
                },
              },
            },
          }
        : {}),
      responses: {
        [op.status]: {
          description:
            "Persisted preparation state; only ready includes a manifest. validatedItems counts schema-checked items, not percent or completed hierarchy validation.",
          content: content("Preparation"),
        },
        ...Object.fromEntries(
          [400, 401, 403, 404, 409, 413, 503].map((status) => [
            status,
            {
              description:
                status === 409
                  ? "UUID identity conflict or another active preparation for this receipt."
                  : "Rejected or unavailable; safe error envelope.",
              content: content("ApiError"),
            },
          ]),
        ),
      },
      "x-body-limit-bytes": op.bodyLimit,
      "x-preparation-limits": PREPARATION_LIMITS,
    };
    const paths = document.paths as Record<string, Record<string, unknown>>;
    paths[op.path] = { ...paths[op.path], [op.method.toLowerCase()]: route };
  }
  return document;
}
