import {
  assetApiOperations,
  assetApiSchemas,
  assetRegisteredFontKeySchema,
  automationOperationKeySchema,
} from "@webcg/contracts";
import { z } from "zod";
import { resourceId } from "./drafts";
import { jsonSchema } from "./wire-json-schema";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const content = (name: string) => ({
  "application/json": { schema: ref(name) },
});
const binaryContent = (types: readonly string[]) =>
  Object.fromEntries(
    types.map((type) => [
      type,
      { schema: { type: "string", format: "binary" } },
    ]),
  );
export function assetOpenApi() {
  const inputs = new Set<string>(
    assetApiOperations.flatMap((op) => (op.body ? [op.body] : [])),
  );
  const schemas = Object.fromEntries(
    Object.entries(assetApiSchemas).map(([name, schema]) => [
      name,
      jsonSchema(schema, inputs.has(name) ? "input" : "output"),
    ]),
  );
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of assetApiOperations) {
    const parameters: object[] = [...op.path.matchAll(/\{(\w+)\}/g)].map(
      (m) => ({
        name: m[1],
        in: "path",
        required: true,
        schema: jsonSchema(
          m[1] === "registeredKey"
            ? assetRegisteredFontKeySchema
            : m[1] === "assetRevision"
              ? z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
              : resourceId,
        ),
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
          ...(name === "rightsConfirmed"
            ? {
                description:
                  "Required query parameter rightsConfirmed=true; literal false or absence is rejected.",
              }
            : {}),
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
        [400, "Invalid request or duplicate resolve IDs."],
        [401, "Missing/invalid user token."],
        [403, "Current authority is insufficient."],
        [404, "Resource missing, wrong kind or inaccessible."],
        [409, "Revision, idempotency or existing font registration conflict."],
        [413, "Upload byte/pixel limits or JSON body limit exceeded."],
        [415, "Unsupported media/container or image MIME mismatch."],
        [
          422,
          "Malformed image/font, invalid dependencies or blocked resource.",
        ],
        [
          503,
          "Asset busy/unavailable or integrity/response failure; recover receipt before replay.",
        ],
      ].map(([status, description]) => [
        status,
        { description, content: content("ApiError") },
      ]),
    );
    const headers: Record<string, unknown> = {
      "Cache-Control": { schema: { type: "string", const: "no-store" } },
    };
    if (op.outputMime)
      Object.assign(headers, {
        "Content-Length": {
          schema: { type: "integer", minimum: 0, maximum: 68 * 1024 * 1024 },
        },
        "X-Content-Type-Options": {
          schema: { type: "string", const: "nosniff" },
        },
        "Content-Security-Policy": {
          schema: { type: "string", const: "default-src 'none'; sandbox" },
        },
        "Cross-Origin-Resource-Policy": {
          schema: { type: "string", const: "same-origin" },
        },
        ...(op.attachment
          ? {
              "Content-Disposition": {
                schema: {
                  type: "string",
                  pattern: "^attachment; filename\\*=UTF-8''",
                },
              },
            }
          : {}),
      });
    const operations = paths[op.path] ?? {};
    paths[op.path] = operations;
    operations[op.method.toLowerCase()] = {
      operationId: op.operationId,
      summary: op.summary,
      description: op.recovery,
      security: [{ UserBearer: [] }],
      parameters,
      ...(op.body || op.inputMime
        ? {
            requestBody: {
              required: true,
              content: op.body
                ? content(op.body)
                : binaryContent(op.inputMime ?? []),
            },
          }
        : {}),
      responses: {
        [op.status]: {
          description: "Current accessible asset metadata or verified bytes.",
          headers,
          content: op.response
            ? content(op.response)
            : binaryContent(op.outputMime ?? []),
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
      title: "WebCG image/font asset API",
      version: "2.0.0",
      description:
        "All 12 assets/registered-fonts operations. Read-only approved font previews, binary uploads, immutable originals/outputs, metadata, derivatives, resolve and existing five-action receipts. Resource lifecycle, renderer delivery and authoring asset inspection are separate contracts. See asset-api.md.",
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
            "Current actor, workspace membership and per-operation capabilities.",
        },
      },
      schemas,
    },
    "x-receipts": {
      path: "/workspaces/{workspaceId}/operations/{action}/{key}",
      actions: [
        "asset.image.upload",
        "asset.font.register",
        "asset.font.upload",
        "asset.image.derivative",
        "asset.image.metadata",
      ],
      response: ref("Receipt"),
      description:
        "Generic route is outside these 12 operations. Upload/register/derivative receipts re-read current accessible metadata for the original immutable identity. Metadata patch receipts return their historical result after current source access checks.",
    },
    "x-server-invariants": [
      "Raster images: at most 20 MiB input, 40,000,000 oriented original pixels. Output normalized to stripped sRGB PNG, at most 16,777,216 pixels, 16,384 per dimension, 68 MiB. Animated images are unsupported; MIME must match detected image bytes.",
      "SVG files: UTF-8, at most 256 KiB, 2,000 nodes, depth 32, 120,000 path numbers, and normalized dimensions up to 8,192. Supported static file expressions are converted and checked again; scripts, external references and unsupported expressions are rejected. Exact uploaded bytes remain original; the checked SVG is retained as vector, omitted from list responses, and PNG remains content. Existing canonical AI sources keep their exact bytes.",
      "Derivative region is normalized against the oriented original, lies fully in [0,1], and requested pixels fit 16,777,216. Integer rounding/scaling determines actual pixels. Raster derivatives do not enlarge source pixels; SVG derivatives rerasterize the checked vector at the requested bounded size. Source access and original digest bind idempotency.",
      "Fonts: 8 MiB upload, 32 MiB declared expanded WOFF size, at most 256 tables; worker deadline 5 seconds, worker old/young heap limits 128/16 MiB. Actual family/weight/style comes from file parsing, not request labels.",
      "Image/font tasks share DB/domain admission: two global, one per workspace/actor, up to eight queued (two per workspace, one per actor), ten-second wait. Existing per-process limits also apply. Busy is 503 asset_busy; expired or unavailable admission is 503 workload_unavailable. Committed identical retries recheck current access and recover without conversion or admission. This is not a physical memory or billing cap.",
      "Font source is empty or HTTPS and rightsConfirmed must be true; filenames cannot contain slashes or control characters. Source URLs are metadata and are not fetched.",
      "Assets are immutable revision 1; image metadata has independent revision. Explicit workspace grants cannot be reversed through metadata PATCH. Publication grants expose output only, masking original/vector/derivedFrom/metadata for readers without source access.",
      "Local content/original responses verify size and whole-file SHA-256 in bounded chunks before headers, then stream from the same file handle with per-chunk hash checks. Current authority is rechecked after verification without holding DB locks during I/O. Disconnect closes the file. Content-Length identifies incomplete transfers; restart the same immutable URL after current authorization, with no Range/resume guarantee. Compatibility adapters without stream support retain the checked buffer reader. Registered font list never exposes local file paths; original filenames are percent encoded.",
      "Asset identity/workspace/descriptor checks and current access are server-authoritative. Service or successful DTO integrity failure is a redacted 503, not caller 400. Archived resources are omitted from lists; existing exact references may still resolve until purge, governed by the separate lifecycle service.",
    ],
  };
}
