import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { canonicalJson } from "@webcg/contracts";
import { WebCgApi } from "./api-client";
import { parseConfig } from "./config";
import { McpFailure } from "./errors";
import { runGraphicsWorkflow } from "./workflow-playback";
import {
  checkWorkflowDirectory,
  readWorkflowFile,
  workflowPaths,
  workflowRequestSchema,
} from "./workflow-store";

const path = process.argv[2];
if (!path) throw new McpFailure("invalid_request");
const request = workflowRequestSchema.parse(await readWorkflowFile(path));
request.config = { ...request.config, ...parseConfig(request.config) };
if (!request.config.expectedActorId) throw new McpFailure("invalid_request");
const paths = workflowPaths(
  request.config,
  request.input,
  request.config.expectedActorId,
);
if (
  resolve(path) !== paths.request ||
  createHash("sha256").update(canonicalJson(request.input)).digest("hex") !==
    request.fingerprint
)
  throw new McpFailure("invalid_request");
await checkWorkflowDirectory(paths.directory);
await runGraphicsWorkflow(new WebCgApi(request.config), request, paths);
