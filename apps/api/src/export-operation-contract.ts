import { readFile, writeFile } from "node:fs/promises";
import {
  workspaceOperationActions,
  workspaceOperationApiOperations,
} from "@webcg/contracts";
import { workspaceOperationOpenApi } from "./operation-openapi";

const file = new URL(
  "../../../docs/v2/operation.openapi.json",
  import.meta.url,
);
const serialized = `${JSON.stringify(workspaceOperationOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error("Operation OpenAPI is stale; run contract:v2:operation");
  console.info(
    `Operation OpenAPI matches ${workspaceOperationApiOperations.length} runtime routes and ${workspaceOperationActions.length} actions.`,
  );
} else {
  await writeFile(file, serialized);
  console.info(
    `Exported operation OpenAPI (${workspaceOperationActions.length} actions).`,
  );
}
