import { readFile, writeFile } from "node:fs/promises";
import { catalogApiOperations } from "@webcg/contracts";
import { catalogOpenApi } from "./catalog-openapi";

const file = new URL("../../../docs/v2/catalog.openapi.json", import.meta.url);
const serialized = `${JSON.stringify(catalogOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error("Catalog OpenAPI is stale; run contract:v2:catalog");
  console.info(
    `Catalog OpenAPI matches ${catalogApiOperations.length} runtime operations.`,
  );
} else {
  await writeFile(file, serialized);
  console.info(
    `Exported catalog OpenAPI (${catalogApiOperations.length} operations).`,
  );
}
