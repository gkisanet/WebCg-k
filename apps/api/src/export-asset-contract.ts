import { readFile, writeFile } from "node:fs/promises";
import { assetApiOperations } from "@webcg/contracts";
import { assetOpenApi } from "./asset-openapi";

const file = new URL("../../../docs/v2/asset.openapi.json", import.meta.url);
const serialized = `${JSON.stringify(assetOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error("Asset OpenAPI is stale; run contract:v2:assets");
  console.info(
    `Asset OpenAPI matches ${assetApiOperations.length} runtime operations.`,
  );
} else {
  await writeFile(file, serialized);
  console.info(
    `Exported asset OpenAPI (${assetApiOperations.length} operations).`,
  );
}
