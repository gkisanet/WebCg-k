import { readFile, writeFile } from "node:fs/promises";
import { designLibraryApiOperations } from "@webcg/contracts";
import { designLibraryOpenApi } from "./design-library-openapi";

const file = new URL(
  "../../../docs/v2/design-library.openapi.json",
  import.meta.url,
);
const serialized = `${JSON.stringify(designLibraryOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error(
      "DesignLibrary OpenAPI is stale; run contract:v2:design-library",
    );
  console.info(
    `DesignLibrary OpenAPI matches ${designLibraryApiOperations.length} runtime operations.`,
  );
} else {
  await writeFile(file, serialized);
  console.info(
    `Exported design-library OpenAPI (${designLibraryApiOperations.length} operations).`,
  );
}
