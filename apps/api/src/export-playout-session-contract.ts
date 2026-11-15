import { readFile, writeFile } from "node:fs/promises";
import { playoutSessionApiOperations } from "@webcg/contracts";
import { playoutSessionOpenApi } from "./playout-session-openapi";

const file = new URL(
  "../../../docs/v2/playout-session.openapi.json",
  import.meta.url,
);
const serialized = `${JSON.stringify(playoutSessionOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error(
      "Playout session OpenAPI is stale; run contract:v2:playout-session",
    );
  console.info(
    `Playout session OpenAPI matches ${playoutSessionApiOperations.length} runtime operations.`,
  );
} else {
  await writeFile(file, serialized);
  console.info(
    `Exported playout session OpenAPI (${playoutSessionApiOperations.length} operations).`,
  );
}
