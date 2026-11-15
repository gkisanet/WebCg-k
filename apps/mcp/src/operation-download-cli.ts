import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  automationOperationKeySchema,
  workspaceOperationActionSchema,
} from "@webcg/contracts";
import { WebCgApi } from "./api-client";
import { configFromEnvironment, resourceId } from "./config";
import { failureCode } from "./errors";
import { downloadOperationResult } from "./operation-download";

try {
  const { values } = parseArgs({
    options: {
      workspace: { type: "string" },
      action: { type: "string" },
      key: { type: "string" },
      output: { type: "string" },
      "max-bytes": { type: "string" },
      prepare: { type: "boolean" },
      "preparation-id": { type: "string" },
      "prepare-timeout-ms": { type: "string" },
    },
  });
  if (!values.output) throw Error("output_required");
  const abort = new AbortController();
  process.once("SIGINT", () => abort.abort());
  process.once("SIGTERM", () => abort.abort());
  const preparationId =
    values.prepare || values["preparation-id"]
      ? (values["preparation-id"] ?? randomUUID())
      : undefined;
  if (preparationId)
    process.stderr.write(`webcg preparation: ${preparationId}\n`);
  const result = await downloadOperationResult(
    new WebCgApi(configFromEnvironment()),
    {
      workspaceId: resourceId.parse(values.workspace),
      action: workspaceOperationActionSchema.parse(values.action),
      key: automationOperationKeySchema.parse(values.key),
      output: resolve(values.output),
      ...(preparationId
        ? {
            prepare: {
              id: preparationId,
              ...(values["prepare-timeout-ms"]
                ? { timeoutMs: Number(values["prepare-timeout-ms"]) }
                : {}),
            },
          }
        : {}),
      ...(values["max-bytes"] ? { maxBytes: Number(values["max-bytes"]) } : {}),
    },
    abort.signal,
  );
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  process.stderr.write(`webcg: ${failureCode(error)}\n`);
  process.exitCode = 1;
}
