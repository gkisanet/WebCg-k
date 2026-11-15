import {
  documentApiOperations,
  documentApiSchemas,
  documentParamsSchema,
  graphicPublicationSchema,
  operationResultChunkQuerySchema,
  storedPlayoutProjectSchema,
} from "@webcg/contracts";
import { documentTransferBudget } from "./document-transfer";
import {
  playoutStaticDocumentWireSchema,
  playoutWireJsonSchema,
} from "./playout-wire-json-schema";
import { jsonSchema } from "./wire-json-schema";

const content = (name: string) => ({
  "application/json": { schema: { $ref: `#/components/schemas/${name}` } },
});
export function documentOpenApi() {
  return {
    openapi: "3.1.0",
    info: {
      title: "WebCG stored document file transfer API",
      version: "2.0.0",
      description:
        "Revision-pinned, currently authorized exports of validated stored projects and native publications. No project conversion, live source status or mutation. See document-api.md.",
    },
    servers: [{ url: "/api/v2" }],
    paths: Object.fromEntries(
      documentApiOperations.map((op) => [
        op.path,
        {
          get: {
            operationId: op.operationId,
            security: [{ UserBearer: [] }],
            parameters: [
              ...Object.entries(documentParamsSchema.shape).map(
                ([name, schema]) => ({
                  name,
                  in: "path",
                  required: true,
                  schema: jsonSchema(schema),
                }),
              ),
              ...(op.response === "Chunk"
                ? Object.entries(operationResultChunkQuerySchema.shape).map(
                    ([name, schema]) => ({
                      name,
                      in: "query",
                      required: name === "sha256",
                      schema: jsonSchema(schema),
                    }),
                  )
                : []),
            ],
            responses: {
              200: {
                description:
                  "Verified manifest or one base64 chunk. Check identity, offsets, byte length and whole-file SHA-256 before publishing the file.",
                content: content(op.response),
                headers: {
                  "Cache-Control": {
                    schema: { type: "string", const: "no-store" },
                  },
                },
              },
              ...Object.fromEntries(
                [
                  [400, "Malformed request or non-boundary offset."],
                  [401, "Current user authentication required."],
                  [
                    403,
                    "Current draft.read required, including cached transfers.",
                  ],
                  [404, "Resource missing, or project archived/purged."],
                  [
                    409,
                    "Current project revision or export digest changed; discard partial file and explicitly choose a new revision.",
                  ],
                  [
                    413,
                    "Source/result exceeds export budget; original GET and operation recovery are unchanged.",
                  ],
                  [
                    429,
                    "Another cold document builder owns the database admission slot; retry with the same identity.",
                  ],
                  [
                    503,
                    "Stored source/cache integrity or service unavailable; no partial success.",
                  ],
                ].map(([status, description]) => [
                  status,
                  { description, content: content("ApiError") },
                ]),
              ),
            },
            "x-budget": documentTransferBudget,
          },
        },
      ]),
    ),
    components: {
      schemas: {
        ...Object.fromEntries(
          Object.entries(documentApiSchemas).map(([name, schema]) => [
            name,
            jsonSchema(schema),
          ]),
        ),
        StaticDocument: playoutWireJsonSchema(
          playoutStaticDocumentWireSchema,
          "StaticDocument",
        ),
        StoredProject: playoutWireJsonSchema(
          storedPlayoutProjectSchema,
          "StoredProject",
          "input",
        ),
        NativePublication: playoutWireJsonSchema(
          graphicPublicationSchema,
          "NativePublication",
          "input",
        ),
      },
      securitySchemes: {
        UserBearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      },
    },
    "x-file-schema-by-kind": {
      "playout-project": { $ref: "#/components/schemas/StoredProject" },
      "native-publication": { $ref: "#/components/schemas/NativePublication" },
    },
    "x-invariants": [
      "Each request checks current workspace draft.read and source existence. Projects also require active lifecycle and the exact current revision; immutable native publications use their explicit published revision, independently of draft visibility.",
      "A cold build locks the source, measures its UTF-8 PostgreSQL JSON text before transfer, validates the full existing source schema and row identity, then caches canonical stored JSON. It still assembles one bounded document in Node; no hard heap/CPU or PostgreSQL TOAST/disk bound is claimed.",
      "Source UPDATE/DELETE triggers invalidate cached documents. Warm reads lock metadata and verify chunk shape/hash without fetching source JSON. Expiry/oldest eviction affects only rebuildable exports, never original data or operation keys. Separate document and operation caches each have their own 256 MiB logical body budget.",
      "Disconnect cooperatively cancels uncommitted work. SQL and synchronous validation may finish before noticing cancellation. Files preserve the stored schema version and optional field omissions, with sorted JSON keys; existing GET project conversion is not applied.",
    ],
  };
}
