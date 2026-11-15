import { readFile, writeFile } from "node:fs/promises";
import { automationApiOperations } from "@webcg/contracts";
import { automationOpenApi } from "./automation-openapi";

const file = new URL(
  "../../../docs/v2/automation.openapi.json",
  import.meta.url,
);
const serialized = `${JSON.stringify(automationOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error("Automation OpenAPI is stale; run contract:v2:automation");
  console.info(
    `Automation OpenAPI matches ${automationApiOperations.length} runtime operations.`,
  );
} else {
  await writeFile(file, serialized);
  console.info(
    `Exported automation OpenAPI (${automationApiOperations.length} operations).`,
  );
}
