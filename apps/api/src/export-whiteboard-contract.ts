import { readFile, writeFile } from "node:fs/promises";
import {
  whiteboardLiveSchema,
  whiteboardLiveWriteSchema,
  whiteboardPageSchema,
  whiteboardSchema,
  whiteboardWriteSchema,
} from "@webcg/contracts";
import { jsonSchema } from "./wire-json-schema";

const response = (schema: unknown) => ({
  description: "Authorized board data",
  content: { "application/json": { schema } },
});
const params = [
  {
    name: "workspaceId",
    in: "path",
    required: true,
    schema: { type: "string" },
  },
];
const detail = [
  ...params,
  {
    name: "id",
    in: "path",
    required: true,
    schema: { type: "string", format: "uuid" },
  },
];
const common = {
  security: [{ UserBearer: [] }],
  responses: {
    "400": { description: "Invalid document" },
    "401": { description: "Authentication required" },
    "403": { description: "Current workspace capability required" },
    "409": { description: "Revision or idempotency conflict" },
  },
};
const document = {
  openapi: "3.1.0",
  info: {
    title: "WebCG whiteboard document API",
    version: "2.0.0",
    description:
      "Team documents. draft.read for reads; draft.read and draft.edit for writes. Fenced editor live drafts are read by the playout controller; output still requires explicit PGM control. Runtime additionally validates matching HD/UHD dimensions, unique stroke IDs, point bounds and a total 20000-point budget.",
  },
  servers: [{ url: "/api/v2" }],
  paths: {
    "/workspaces/{workspaceId}/whiteboards": {
      get: {
        ...common,
        operationId: "listWhiteboards",
        parameters: [
          ...params,
          {
            name: "after",
            in: "query",
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          ...common.responses,
          "200": response(jsonSchema(whiteboardPageSchema)),
        },
      },
    },
    "/workspaces/{workspaceId}/whiteboards/{id}/live": {
      get: {
        ...common,
        operationId: "readWhiteboardLive",
        parameters: [
          ...detail,
          {
            name: "after",
            in: "query",
            schema: { type: "string", maxLength: 180 },
          },
        ],
        responses: {
          ...common.responses,
          "200": response(jsonSchema(whiteboardLiveSchema)),
        },
      },
      put: {
        ...common,
        operationId: "publishWhiteboardLive",
        parameters: detail,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: jsonSchema(whiteboardLiveWriteSchema, "input"),
            },
          },
        },
        responses: {
          ...common.responses,
          "200": response(jsonSchema(whiteboardLiveSchema)),
        },
      },
    },
    "/workspaces/{workspaceId}/whiteboards/{id}": {
      get: {
        ...common,
        operationId: "readWhiteboard",
        parameters: detail,
        responses: {
          ...common.responses,
          "404": { description: "Missing board" },
          "200": response(jsonSchema(whiteboardSchema)),
        },
      },
      put: {
        ...common,
        operationId: "writeWhiteboard",
        parameters: [
          ...detail,
          {
            name: "Idempotency-Key",
            in: "header",
            required: true,
            schema: { type: "string", minLength: 8, maxLength: 128 },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: jsonSchema(whiteboardWriteSchema, "input"),
            },
          },
        },
        responses: {
          ...common.responses,
          "200": response(jsonSchema(whiteboardSchema)),
        },
      },
    },
  },
  components: {
    securitySchemes: { UserBearer: { type: "http", scheme: "bearer" } },
  },
};
const file = new URL(
    "../../../docs/v2/whiteboard.openapi.json",
    import.meta.url,
  ),
  serialized = `${JSON.stringify(document, null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error("Whiteboard OpenAPI is stale");
  console.info("Whiteboard OpenAPI matches document schemas.");
} else await writeFile(file, serialized);
