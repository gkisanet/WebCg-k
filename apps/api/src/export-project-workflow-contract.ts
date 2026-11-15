import { readFile, writeFile } from "node:fs/promises";
import { projectWorkflowApiOperations } from "@webcg/contracts";
import { projectWorkflowOpenApi } from "./project-workflow-openapi";

const file = new URL(
  "../../../docs/v2/project-workflow.openapi.json",
  import.meta.url,
);
const serialized = `${JSON.stringify(projectWorkflowOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error(
      "ProjectWorkflow OpenAPI is stale; run contract:v2:project-workflow",
    );
  console.info(
    `ProjectWorkflow OpenAPI matches ${projectWorkflowApiOperations.length} runtime operations.`,
  );
} else {
  await writeFile(file, serialized);
  console.info(
    `Exported project-workflow OpenAPI (${projectWorkflowApiOperations.length} operations).`,
  );
}
