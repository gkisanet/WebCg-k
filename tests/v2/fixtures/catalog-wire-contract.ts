import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { catalogApiOperations } from "@webcg/contracts";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { isCatalogRoute } from "../../../apps/api/src/catalog-contract";
import { checkWorkspaceOperationWire } from "./operation-wire-contract";

export const catalogWireDocument = JSON.parse(
  readFileSync(
    new URL("../../../docs/v2/catalog.openapi.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({
  $id: "urn:webcg:catalog",
  components: catalogWireDocument.components,
});
export const catalogWireSchema = (name: string) => {
  const validate = ajv.getSchema(
    `urn:webcg:catalog#/components/schemas/${name}`,
  );
  if (!validate) throw Error(`missing_wire_schema:${name}`);
  return validate;
};
const routes = catalogApiOperations.map((op) => ({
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
export function checkCatalogWire(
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
  if (/\/operations\/catalog\.(create|save|share|html\.publish)\//.test(path)) {
    const validate = catalogWireSchema(
      response.statusCode >= 400 ? "ApiError" : "Receipt",
    );
    if (!validate(response.json()))
      throw Error(`invalid_catalog_receipt:${JSON.stringify(validate.errors)}`);
    return;
  }
  if (!isCatalogRoute(path)) return;
  const route = routes.find(
    (r) => r.op.method === method && r.pattern.test(path),
  );
  if (!route) throw Error(`uncovered_wire_route:${method} ${path}`);
  if (response.statusCode < 400 && response.statusCode !== route.op.status)
    throw Error(
      `unexpected_wire_status:${route.op.operationId}:${response.statusCode}`,
    );
  if (response.statusCode < 400 && !route.op.response) {
    if (
      response.headers["content-type"] !== "image/png" ||
      response.headers["cache-control"] !== "no-store" ||
      !Buffer.isBuffer(response.rawPayload) ||
      response.rawPayload.length > 1024 * 1024 ||
      !response.rawPayload
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    )
      throw Error("invalid_binary_wire_response");
    checked.add(route.op.operationId);
    return;
  }
  const name = response.statusCode >= 400 ? "ApiError" : route.op.response;
  if (!name) throw Error("missing_wire_response_schema");
  const validate = catalogWireSchema(name);
  if (!validate(response.json()))
    throw Error(
      `invalid_wire_response:${route.op.operationId}:${JSON.stringify(validate.errors)}`,
    );
  if (response.statusCode === route.op.status)
    checked.add(route.op.operationId);
}
export function catalogWireCoverage() {
  return [...checked].sort();
}

export function writeCatalogWireCoverage(
  name: "catalog" | "validations" | "assets",
) {
  const folder = new URL(
    "../../../.local/v2/catalog-contract/",
    import.meta.url,
  );
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    new URL(`${name}.json`, folder),
    `${JSON.stringify({ operations: catalogWireCoverage() }, null, 2)}\n`,
  );
}
