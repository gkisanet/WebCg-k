import { readFile, writeFile } from "node:fs/promises";
import { onboardingApiOperations } from "@webcg/contracts";
import { onboardingOpenApi } from "./onboarding-openapi";

const file = new URL(
  "../../../docs/v2/onboarding.openapi.json",
  import.meta.url,
);
const serialized = `${JSON.stringify(onboardingOpenApi(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(file, "utf8")) !== serialized)
    throw Error("Onboarding OpenAPI is stale; run contract:v2:onboarding");
  console.info(
    `Onboarding OpenAPI matches ${onboardingApiOperations.length} runtime operations.`,
  );
} else {
  await writeFile(file, serialized);
  console.info(
    `Exported onboarding OpenAPI (${onboardingApiOperations.length} operations).`,
  );
}
