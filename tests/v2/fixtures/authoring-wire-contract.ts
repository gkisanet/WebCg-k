import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { authoringApiOperations } from "@webcg/contracts";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { isAuthoringRoute } from "../../../apps/api/src/authoring-contract";
import { checkWorkspaceOperationWire } from "./operation-wire-contract";

export const authoringWireDocument = JSON.parse(
  readFileSync(
    new URL("../../../docs/v2/authoring.openapi.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({
  $id: "urn:webcg:authoring",
  components: authoringWireDocument.components,
});
export const authoringWireSchema = (name: string) => {
  const validate = ajv.getSchema(
    `urn:webcg:authoring#/components/schemas/${name}`,
  );
  if (!validate) throw Error(`missing_wire_schema:${name}`);
  return validate;
};
const routes = authoringApiOperations.map((op) => ({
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
export function checkAuthoringWire(
  method: string,
  url: string,
  response: {
    statusCode: number;
    json: () => unknown;
    headers: Record<string, unknown>;
    rawPayload: Buffer;
  },
) {
  checkWorkspaceOperationWire(method, url, response);
  const path = url.split("?")[0] ?? "";
  if (
    /\/operations\/(draft\.(create|save|archive)|publication\.(create|copy)|graphic\.(share\.update|resource\.metadata))\//.test(
      path,
    )
  ) {
    const validate = authoringWireSchema(
      response.statusCode >= 400 ? "ApiError" : "Receipt",
    );
    if (!validate(response.json()))
      throw Error(
        `invalid_authoring_receipt:${JSON.stringify(validate.errors)}`,
      );
    return;
  }
  if (!isAuthoringRoute(path)) return;
  const route = routes.find(
    (r) => r.op.method === method && r.pattern.test(path),
  );
  if (!route) throw Error(`uncovered_wire_route:${method} ${path}`);
  if (response.statusCode < 400 && response.statusCode !== route.op.status)
    throw Error(
      `unexpected_wire_status:${route.op.operationId}:${response.statusCode}`,
    );
  const name = response.statusCode >= 400 ? "ApiError" : route.op.response;
  if (!name) throw Error("missing_wire_response_schema");
  const validate = authoringWireSchema(name);
  if (!validate(response.json()))
    throw Error(
      `invalid_wire_response:${route.op.operationId}:${JSON.stringify(validate.errors)}`,
    );
  if (response.statusCode === route.op.status)
    checked.add(route.op.operationId);
}
export function authoringWireCoverage() {
  return [...checked].sort();
}

export function writeAuthoringWireCoverage(name: "native") {
  const folder = new URL(
    "../../../.local/v2/authoring-contract/",
    import.meta.url,
  );
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    new URL(`${name}.json`, folder),
    `${JSON.stringify({ operations: authoringWireCoverage() }, null, 2)}\n`,
  );
}
