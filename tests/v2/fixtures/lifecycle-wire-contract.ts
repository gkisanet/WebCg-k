import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { lifecycleApiOperations } from "@webcg/contracts";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { isLifecycleRoute } from "../../../apps/api/src/lifecycle-contract";

export const lifecycleWireDocument = JSON.parse(
  readFileSync(
    new URL("../../../docs/v2/lifecycle.openapi.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({
  $id: "urn:webcg:lifecycle",
  components: lifecycleWireDocument.components,
});
export const lifecycleWireSchema = (name: string) => {
  const validate = ajv.getSchema(
    `urn:webcg:lifecycle#/components/schemas/${name}`,
  );
  if (!validate) throw Error(`missing_wire_schema:${name}`);
  return validate;
};
const routes = lifecycleApiOperations.map((op) => ({
  op,
  pattern: new RegExp(
    `^/api/v2${op.path
      .split("/")
      .map((s) => (s.startsWith("{") ? "[^/]+" : s))
      .join("/")}$`,
  ),
}));
const checked = new Set<string>();
const variants = new Set<string>();
const receipts = new Set<string>();
/** Independently validate actual HTTP bytes against the checked-in JSON artifact. */
export function checkLifecycleWire(
  method: string,
  url: string,
  response: {
    statusCode: number;
    json: () => unknown;
    headers: Record<string, unknown>;
    rawPayload: Buffer;
  },
) {
  const path = url.split("?")[0] ?? "";
  if (!isLifecycleRoute(path)) return;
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
  const validate = lifecycleWireSchema(name);
  if (!validate(response.json()))
    throw Error(
      `invalid_wire_response:${route.op.operationId}:${JSON.stringify(validate.errors)}`,
    );
  if (response.statusCode === route.op.status) {
    checked.add(route.op.operationId);
    const parts = path.split("/");
    variants.add(`${route.op.operationId}:${parts[6]}`);
    if (
      route.op.operationId === "getResourceLifecycleReceipt" &&
      (response.json() as { status: string }).status === "committed"
    )
      receipts.add(`${parts[6]}:${parts[8]}`);
  }
}
export function lifecycleWireCoverage() {
  return [...checked].sort();
}

export function writeLifecycleWireCoverage(name: "resources") {
  const folder = new URL(
    "../../../.local/v2/lifecycle-contract/",
    import.meta.url,
  );
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    new URL(`${name}.json`, folder),
    `${JSON.stringify({ operations: lifecycleWireCoverage(), variants: [...variants].sort(), receipts: [...receipts].sort() }, null, 2)}\n`,
  );
}
