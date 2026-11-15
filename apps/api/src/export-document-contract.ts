import { readFile, writeFile } from "node:fs/promises";
import { documentOpenApi } from "./document-openapi";

const file = new URL("../../../docs/v2/document.openapi.json", import.meta.url);
const serialized = `${JSON.stringify(documentOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error("Document OpenAPI is stale; run contract:v2:document");
  console.info("Document OpenAPI matches 2 runtime routes.");
} else await writeFile(file, serialized);
