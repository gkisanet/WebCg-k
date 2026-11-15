import { readFile, writeFile } from "node:fs/promises";
import { productionApiOperations } from "@webcg/contracts";
import { productionOpenApi } from "./production-openapi";

const file = new URL(
  "../../../docs/v2/production.openapi.json",
  import.meta.url,
);
const serialized = `${JSON.stringify(productionOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error("Production OpenAPI is stale; run contract:v2:production");
  console.info(
    `Production OpenAPI matches ${productionApiOperations.length} runtime operations.`,
  );
} else {
  await writeFile(file, serialized);
  console.info(
    `Exported production OpenAPI (${productionApiOperations.length} operations).`,
  );
}
