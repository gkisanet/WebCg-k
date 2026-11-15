import { readFile, writeFile } from "node:fs/promises";
import { contextProjectApiOperations } from "@webcg/contracts";
import { contextProjectOpenApi } from "./context-project-openapi";

const file = new URL(
  "../../../docs/v2/context-project.openapi.json",
  import.meta.url,
);
const serialized = `${JSON.stringify(contextProjectOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error(
      "ContextProject OpenAPI is stale; run contract:v2:context-project",
    );
  console.info(
    `ContextProject OpenAPI matches ${contextProjectApiOperations.length} runtime operations.`,
  );
} else {
  await writeFile(file, serialized);
  console.info(
    `Exported context-project OpenAPI (${contextProjectApiOperations.length} operations).`,
  );
}
