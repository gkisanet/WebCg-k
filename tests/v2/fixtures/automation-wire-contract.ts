import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { automationApiOperations } from "@webcg/contracts";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";

export const automationWireDocument = JSON.parse(
  readFileSync(
    new URL("../../../docs/v2/automation.openapi.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({
  $id: "urn:webcg:automation",
  components: automationWireDocument.components,
});
export const automationWireSchema = (name: string) => {
  const validate = ajv.getSchema(
    `urn:webcg:automation#/components/schemas/${name}`,
  );
  if (!validate) throw Error(`missing_wire_schema:${name}`);
  return validate;
};
const routes = automationApiOperations.map((op) => ({
  op,
  pattern: new RegExp(
    `^/api/v2${op.path
      .split("/")
      .map((s) => (s.startsWith("{") ? "[^/]+" : s))
      .join("/")}$`,
  ),
}));
const checked = new Set<string>();
/** Independently validate actual HTTP bytes against the checked-in JSON artifact. */
export function checkAutomationWire(
  method: string,
  url: string,
  response: { statusCode: number; json: () => unknown },
) {
  const path = url.split("?")[0] ?? "";
  if (!path.includes("/automation/")) return;
  const route = routes.find(
    (r) => r.op.method === method && r.pattern.test(path),
  );
  if (!route) throw Error(`uncovered_wire_route:${method} ${path}`);
  const name = response.statusCode >= 400 ? "ApiError" : route.op.response;
  const validate = automationWireSchema(name);
  if (!validate(response.json()))
    throw Error(
      `invalid_wire_response:${route.op.operationId}:${JSON.stringify(validate.errors)}`,
    );
  if (response.statusCode === 200) checked.add(route.op.operationId);
}
export function automationWireCoverage() {
  return [...checked].sort();
}

export function writeAutomationWireCoverage(name: "automation" | "alerts") {
  const folder = new URL(
    "../../../.local/v2/automation-contract/",
    import.meta.url,
  );
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    new URL(`${name}.json`, folder),
    `${JSON.stringify({ operations: automationWireCoverage() }, null, 2)}\n`,
  );
}
