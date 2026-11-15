import { readFile, writeFile } from "node:fs/promises";
import { lifecycleApiOperations } from "@webcg/contracts";
import { lifecycleOpenApi } from "./lifecycle-openapi";

const file = new URL(
  "../../../docs/v2/lifecycle.openapi.json",
  import.meta.url,
);
const serialized = `${JSON.stringify(lifecycleOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error("Lifecycle OpenAPI is stale; run contract:v2:lifecycle");
  console.info(
    `Lifecycle OpenAPI matches ${lifecycleApiOperations.length} runtime operations.`,
  );
} else {
  await writeFile(file, serialized);
  console.info(
    `Exported lifecycle OpenAPI (${lifecycleApiOperations.length} operations).`,
  );
}
