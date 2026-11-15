import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { contextProjectApiOperations } from "@webcg/contracts";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { isContextProjectRoute } from "../../../apps/api/src/context-project-contract";
import { checkWorkspaceOperationWire } from "./operation-wire-contract";

export const contextProjectWireDocument = JSON.parse(
  readFileSync(
    new URL("../../../docs/v2/context-project.openapi.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({
  $id: "urn:webcg:context-project",
  components: contextProjectWireDocument.components,
});
export const contextProjectWireSchema = (name: string) => {
  const validate = ajv.getSchema(
    `urn:webcg:context-project#/components/schemas/${name}`,
  );
  if (!validate) throw Error(`missing_wire_schema:${name}`);
  return validate;
};
const routes = contextProjectApiOperations.map((op) => ({
  op,
  pattern: new RegExp(
    `^/api/v2${op.path
      .split("/")
      .map((s) => (s.startsWith("{") ? "[^/]+" : s))
      .join("/")}$`,
  ),
}));
const checked = new Set<string>();
const receipts = new Set<string>();
/** Independently validate actual HTTP bytes against the checked-in JSON artifact. */
export function checkContextProjectWire(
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
  if (/\/operations\/(playout\.(?:create|edit|convert))\//.test(path)) {
    const validate = contextProjectWireSchema(
      response.statusCode >= 400 ? "ApiError" : "Receipt",
    );
    if (!validate(response.json()))
      throw Error(
        `invalid_context-project_receipt:${JSON.stringify(validate.errors)}`,
      );
    if (
      response.statusCode === 200 &&
      (response.json() as { status: string }).status === "committed"
    )
      receipts.add(path.split("/").at(-2) as string);
    return;
  }
  if (!isContextProjectRoute(path)) return;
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
  const validate = contextProjectWireSchema(name);
  if (!validate(response.json()))
    throw Error(
      `invalid_wire_response:${route.op.operationId}:${JSON.stringify(validate.errors)}`,
    );
  if (response.statusCode === route.op.status)
    checked.add(route.op.operationId);
}
export function contextProjectWireCoverage() {
  return [...checked].sort();
}

export function writeContextProjectWireCoverage(name: "projects" | "context") {
  const folder = new URL(
    "../../../.local/v2/context-project-contract/",
    import.meta.url,
  );
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    new URL(`${name}.json`, folder),
    `${JSON.stringify({ operations: contextProjectWireCoverage(), receipts: [...receipts].sort() }, null, 2)}\n`,
  );
}
