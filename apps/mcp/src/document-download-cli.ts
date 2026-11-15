import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { documentParamsSchema } from "@webcg/contracts";
import { WebCgApi } from "./api-client";
import { configFromEnvironment } from "./config";
import { downloadDocument } from "./document-download";
import { failureCode } from "./errors";

try {
  const { values } = parseArgs({
    options: {
      workspace: { type: "string" },
      kind: { type: "string" },
      id: { type: "string" },
      revision: { type: "string" },
      output: { type: "string" },
      "max-bytes": { type: "string" },
    },
  });
  if (!values.output) throw Error("output_required");
  const identity = documentParamsSchema.parse({
    workspaceId: values.workspace,
    kind: values.kind,
    id: values.id,
    revision: values.revision,
  });
  const abort = new AbortController();
  process.once("SIGINT", () => abort.abort());
  process.once("SIGTERM", () => abort.abort());
  const result = await downloadDocument(
    new WebCgApi(configFromEnvironment()),
    {
      ...identity,
      output: resolve(values.output),
      ...(values["max-bytes"] ? { maxBytes: Number(values["max-bytes"]) } : {}),
    },
    abort.signal,
  );
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  process.stderr.write(`webcg: ${failureCode(error)}\n`);
  process.exitCode = 1;
}
