import { readFile, writeFile } from "node:fs/promises";
import { cueWorkflowApiOperations } from "@webcg/contracts";
import { cueWorkflowOpenApi } from "./cue-workflow-openapi";

const file = new URL(
  "../../../docs/v2/cue-workflow.openapi.json",
  import.meta.url,
);
const serialized = `${JSON.stringify(cueWorkflowOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error("CueWorkflow OpenAPI is stale; run contract:v2:cue-workflow");
  console.info(
    `CueWorkflow OpenAPI matches ${cueWorkflowApiOperations.length} runtime operations.`,
  );
} else {
  await writeFile(file, serialized);
  console.info(
    `Exported cue-workflow OpenAPI (${cueWorkflowApiOperations.length} operations).`,
  );
}
