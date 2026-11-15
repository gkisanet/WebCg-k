import { readFile, writeFile } from "node:fs/promises";
import { communicationApiOperations } from "@webcg/contracts";
import { communicationOpenApi } from "./communication-openapi";

const file = new URL(
  "../../../docs/v2/communication.openapi.json",
  import.meta.url,
);
const serialized = `${JSON.stringify(communicationOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error(
      "Communication OpenAPI is stale; run contract:v2:communication",
    );
  console.info(
    `Communication OpenAPI matches ${communicationApiOperations.length} runtime operations.`,
  );
} else {
  await writeFile(file, serialized);
  console.info(
    `Exported communication OpenAPI (${communicationApiOperations.length} operations).`,
  );
}
