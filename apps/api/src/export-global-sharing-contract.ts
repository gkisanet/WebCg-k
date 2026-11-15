import { readFile, writeFile } from "node:fs/promises";
import { globalSharingOpenApi } from "./global-sharing-contract";

const file = new URL(
  "../../../docs/v2/global-sharing.openapi.json",
  import.meta.url,
);
const serialized = `${JSON.stringify(globalSharingOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error(
      "Global sharing OpenAPI is stale; run contract:v2:global-sharing",
    );
  console.info("Global sharing OpenAPI matches 9 runtime operations.");
} else {
  await writeFile(file, serialized);
  console.info("Exported global sharing OpenAPI.");
}
