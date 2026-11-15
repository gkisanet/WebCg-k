import { readFile, writeFile } from "node:fs/promises";
import { aiApiOperations } from "@webcg/contracts";
import { aiOpenApi } from "./ai-openapi";

const file = new URL("../../../docs/v2/ai.openapi.json", import.meta.url);
const serialized = `${JSON.stringify(aiOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error("Ai OpenAPI is stale; run contract:v2:ai");
  console.info(
    `Ai OpenAPI matches ${aiApiOperations.length} runtime operations.`,
  );
} else {
  await writeFile(file, serialized);
  console.info(`Exported ai OpenAPI (${aiApiOperations.length} operations).`);
}
