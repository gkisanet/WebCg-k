/** Export language-independent contracts from the schemas used by the server. */
import { readFile, writeFile } from "node:fs/promises";
import {
  changeOutputBindingSchema,
  outputClientAccessSchema,
  outputClientLaunchReceiptSchema,
  outputClientLaunchSchema,
  outputClientListQuerySchema,
  outputClientPageSchema,
  outputClientReceiptSchema,
  outputClientRevisionRequestSchema,
  outputClientSchema,
  outputClientStatusSchema,
  outputDiscoveryPageSchema,
  outputDiscoveryQuerySchema,
  outputSyncAssetQuerySchema,
  outputSyncEventsQuerySchema,
  outputSyncEventsSchema,
  outputSyncGrantRequestSchema,
  outputSyncGrantSchema,
  outputSyncManifestQuerySchema,
  outputSyncManifestSchema,
  registerOutputClientSchema,
} from "@webcg/contracts";
import { z } from "zod";
import {
  playoutStaticDocumentWireSchema,
  playoutWireJsonSchema,
} from "./playout-wire-json-schema";

const definitions = {
  StaticDocument: playoutStaticDocumentWireSchema,
  OutputSyncGrantRequest: outputSyncGrantRequestSchema,
  OutputSyncGrant: outputSyncGrantSchema,
  OutputSyncManifest: outputSyncManifestSchema,
  OutputSyncEvents: outputSyncEventsSchema,
  OutputClient: outputClientSchema,
  RegisterOutputClient: registerOutputClientSchema,
  ChangeOutputBinding: changeOutputBindingSchema,
  OutputClientPage: outputClientPageSchema,
  OutputClientReceipt: outputClientReceiptSchema,
  OutputClientAccess: outputClientAccessSchema,
  OutputClientStatus: outputClientStatusSchema,
  OutputClientRevisionRequest: outputClientRevisionRequestSchema,
  OutputClientLaunch: outputClientLaunchSchema,
  OutputClientLaunchReceipt: outputClientLaunchReceiptSchema,
  OutputDiscoveryPage: outputDiscoveryPageSchema,
};
const schemas = Object.fromEntries(
  Object.entries(definitions).map(([name, schema]) => {
    const { $schema, ...definition } =
      name === "OutputSyncManifest" || name === "StaticDocument"
        ? { $schema: undefined, ...playoutWireJsonSchema(schema, name) }
        : z.toJSONSchema(schema, { target: "draft-2020-12" });
    void $schema;
    if (
      name === "RegisterOutputClient" &&
      typeof definition.properties?.outlets === "object"
    )
      definition.properties.outlets.uniqueItems = true;
    return [name, definition];
  }),
);
const ref = (name: keyof typeof definitions) => ({
  $ref: `#/components/schemas/${name}`,
});
const queryParameters = (schema: z.ZodObject) => {
  const json = z.toJSONSchema(schema, { io: "output" });
  return Object.entries(json.properties ?? {}).map(([name, property]) => ({
    name,
    in: "query",
    // Output schemas include defaults, but callers may omit defaulted inputs.
    required: !schema.shape[name]?.safeParse(undefined).success,
    schema: property,
  }));
};
type Operation = {
  summary: string;
  operationId: string;
  security: object[];
  parameters?: object[];
  requestBody?: object;
  responses: Record<string, object>;
};
const paths: Record<string, Record<string, Operation>> = {};
const userBase = "/workspaces/{workspaceId}";
function add(
  path: string,
  method: string,
  name: string,
  summary: string,
  response: keyof typeof definitions,
  body?: keyof typeof definitions,
  query?: z.ZodObject,
) {
  const parameters: object[] = [...path.matchAll(/\{(\w+)\}/g)].map(
    (match) => ({
      name: match[1],
      in: "path",
      required: true,
      schema:
        match[1] === "sha256"
          ? { type: "string", pattern: "^[0-9a-f]{64}$" }
          : { type: "string", minLength: 1, maxLength: 160 },
    }),
  );
  if (query) parameters.push(...queryParameters(query));
  const content = (schema: object) => ({ "application/json": { schema } });
  const errors = Object.fromEntries(
    [400, 401, 403, 404, 409, 413, 422, 429, 503].map((status) => [
      String(status),
      {
        description: "See the API guide for error codes and recovery rules.",
        content: content({ $ref: "#/components/schemas/ApiError" }),
      },
    ]),
  );
  const operation: Operation = {
    summary,
    operationId: name,
    security: [
      { [path.startsWith(userBase) ? "UserBearer" : "OutputClientBearer"]: [] },
    ],
    ...(parameters.length ? { parameters } : {}),
    ...(body
      ? { requestBody: { required: true, content: content(ref(body)) } }
      : {}),
    responses: {
      "200": {
        description: "Success. Reads and connection setup never issue TAKE.",
        content: content(ref(response)),
      },
      ...errors,
    },
  };
  paths[path] ??= {};
  paths[path][method] = operation;
  return operation;
}
add(
  "/output-client/access",
  "get",
  "readOutputAccess",
  "Read granted workspace, outlets and renderer generation",
  "OutputClientAccess",
);
add(
  "/output-client/projects",
  "get",
  "discoverOutputProjects",
  "Discover only permitted workspace/outlet projects",
  "OutputDiscoveryPage",
  undefined,
  outputDiscoveryQuerySchema,
);
add(
  "/output-client/binding",
  "get",
  "readOutputBinding",
  "Read the explicitly stored connection",
  "OutputClient",
);
add(
  "/output-client/binding",
  "put",
  "changeOutputBinding",
  "Set or clear a connection using its expected revision",
  "OutputClient",
  "ChangeOutputBinding",
);
add(
  "/output-client/renderer-bootstrap",
  "post",
  "launchOutputRenderer",
  "Issue an expiring one-use renderer URL for the exact connection/generation",
  "OutputClientLaunchReceipt",
  "OutputClientLaunch",
);
add(
  "/output-client/sync-grants",
  "post",
  "issueOutputSyncGrant",
  "Issue or rotate a 15-minute download-only grant for the current explicit binding",
  "OutputSyncGrant",
  "OutputSyncGrantRequest",
);
const manifest = add(
  "/output-client/sync/manifest",
  "get",
  "readOutputSyncManifest",
  "Capture the current fixed project or read a retained bundle; never asserts renderer readiness",
  "OutputSyncManifest",
  undefined,
  outputSyncManifestQuerySchema,
);
const events = add(
  "/output-client/sync/events",
  "get",
  "watchOutputSyncChanges",
  "Wait for scoped hints; missing or expired cursors require manifest reconciliation. Rechecks authority after waiting.",
  "OutputSyncEvents",
  undefined,
  outputSyncEventsQuerySchema,
);
events.security = [{ OutputSyncBearer: [] }];
manifest.security = [{ OutputSyncBearer: [] }];
manifest.parameters = [
  ...(manifest.parameters ?? []),
  {
    name: "If-None-Match",
    in: "header",
    required: false,
    schema: { type: "string" },
  },
];
manifest.responses = {
  ...manifest.responses,
  "200": {
    ...manifest.responses["200"],
    headers: { ETag: { schema: { type: "string" } } },
  },
  "304": {
    description:
      "Same authorized immutable manifest; current permission and expiry checks still run.",
    headers: { ETag: { schema: { type: "string" } } },
  },
};
const download = add(
  "/output-client/sync/assets/{sha256}",
  "get",
  "downloadOutputSyncAsset",
  "Download only a file referenced by the exact retained bundle; authorization is rechecked after file verification",
  "OutputSyncManifest",
  undefined,
  outputSyncAssetQuerySchema,
);
download.security = [{ OutputSyncBearer: [] }];
download.responses = {
  ...download.responses,
  "200": {
    description:
      "Verified bytes. Range requests are not supported in L1; responses contain the full file.",
    content: { "*/*": { schema: { type: "string", format: "binary" } } },
  },
};
const clients = `${userBase}/output-clients`;
add(
  clients,
  "get",
  "listOutputClients",
  "List client metadata without returning keys",
  "OutputClientPage",
  undefined,
  outputClientListQuerySchema,
);
add(
  clients,
  "post",
  "registerOutputClient",
  "Register a client; the same ID/body returns credential:null on replay",
  "OutputClientReceipt",
  "RegisterOutputClient",
);
add(
  `${clients}/{clientId}`,
  "get",
  "getOutputClient",
  "Read client metadata",
  "OutputClient",
);
add(
  `${clients}/{clientId}/status`,
  "get",
  "getOutputClientStatus",
  "Read metadata and current renderer generation",
  "OutputClientStatus",
);
add(
  `${clients}/{clientId}/binding`,
  "put",
  "manageOutputBinding",
  "Set or clear the issuer's client connection",
  "OutputClient",
  "ChangeOutputBinding",
);
add(
  `${clients}/{clientId}/rotate`,
  "post",
  "rotateOutputClientKey",
  "Rotate an unbound client's key; old credentials are rejected",
  "OutputClientReceipt",
  "OutputClientRevisionRequest",
);
add(
  `${clients}/{clientId}/revoke`,
  "post",
  "revokeOutputClient",
  "Revoke the client and its derived renderer grants",
  "OutputClientReceipt",
  "OutputClientRevisionRequest",
);
add(
  `${clients}/{clientId}/renderer-bootstrap`,
  "post",
  "manageOutputRendererLaunch",
  "Issue a one-use renderer URL with exact revision/generation",
  "OutputClientLaunchReceipt",
  "OutputClientLaunch",
);
add(
  `${userBase}/output-projects`,
  "get",
  "manageOutputProjectDiscovery",
  "Discover workspace/outlet projects and separate observed execution status",
  "OutputDiscoveryPage",
  undefined,
  outputDiscoveryQuerySchema,
);
const document = {
  openapi: "3.1.0",
  info: {
    title: "WebCG external output client API",
    version: "2.0.0",
    description:
      "API-only web rehearsal. CasparCG IP/AMCP/device output acceptance is deferred. See output-client-api.md.",
  },
  servers: [{ url: "/api/v2" }],
  paths,
  components: {
    securitySchemes: {
      UserBearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      OutputSyncBearer: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "opaque 43-character base64url key",
        description:
          "One current client binding; manifest and referenced asset reads only. No TAKE, renderer or authoring authority.",
      },
      OutputClientBearer: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "opaque 43-character base64url key",
        description:
          "One workspace/client; limited outlets. Does not grant editing or TAKE.",
      },
    },
    schemas: {
      ...schemas,
      ApiError: {
        type: "object",
        required: ["error"],
        properties: {
          error: {
            type: "object",
            required: ["code"],
            properties: {
              code: { type: "string" },
              currentRevision: { type: "integer", minimum: 0 },
            },
          },
        },
      },
    },
  },
};
const file = new URL(
  "../../../docs/v2/output-client.openapi.json",
  import.meta.url,
);
const serialized = `${JSON.stringify(document, null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error(
      "Output client OpenAPI is stale; run contract:v2:output-clients",
    );
  console.info(
    "Output client OpenAPI matches the server schemas (18 operations).",
  );
} else {
  await writeFile(file, serialized);
  console.info("Exported output client OpenAPI (18 operations).");
}
