import { readFile, writeFile } from "node:fs/promises";
import { thumbnailApiOperations } from "@webcg/contracts";
import { thumbnailOpenApi } from "./thumbnail-openapi";

const file = new URL(
  "../../../docs/v2/thumbnail.openapi.json",
  import.meta.url,
);
const serialized = `${JSON.stringify(thumbnailOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error("Thumbnail OpenAPI is stale; run contract:v2:thumbnail");
  console.info(
    `Thumbnail OpenAPI matches ${thumbnailApiOperations.length} runtime operations.`,
  );
} else {
  await writeFile(file, serialized);
  console.info(
    `Exported thumbnail OpenAPI (${thumbnailApiOperations.length} operations).`,
  );
}
