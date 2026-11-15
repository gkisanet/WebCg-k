import { readFile, writeFile } from "node:fs/promises";
import { authoringApiOperations } from "@webcg/contracts";
import { authoringOpenApi } from "./authoring-openapi";

const file = new URL(
  "../../../docs/v2/authoring.openapi.json",
  import.meta.url,
);
const serialized = `${JSON.stringify(authoringOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error("Authoring OpenAPI is stale; run contract:v2:authoring");
  console.info(
    `Authoring OpenAPI matches ${authoringApiOperations.length} runtime operations.`,
  );
} else {
  await writeFile(file, serialized);
  console.info(
    `Exported authoring OpenAPI (${authoringApiOperations.length} operations).`,
  );
}
