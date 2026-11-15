import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { assetApiOperations } from "@webcg/contracts";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { isAssetRoute } from "../../../apps/api/src/asset-contract";
import { checkWorkspaceOperationWire } from "./operation-wire-contract";

export const assetWireDocument = JSON.parse(
  readFileSync(
    new URL("../../../docs/v2/asset.openapi.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({
  $id: "urn:webcg:asset",
  components: assetWireDocument.components,
});
export const assetWireSchema = (name: string) => {
  const validate = ajv.getSchema(`urn:webcg:asset#/components/schemas/${name}`);
  if (!validate) throw Error(`missing_wire_schema:${name}`);
  return validate;
};
const routes = assetApiOperations.map((op) => ({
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
export function checkAssetWire(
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
    /\/operations\/asset\.(image\.(upload|metadata|derivative)|font\.(register|upload))\//.test(
      path,
    )
  ) {
    const validate = assetWireSchema(
      response.statusCode >= 400 ? "ApiError" : "Receipt",
    );
    if (!validate(response.json()))
      throw Error(`invalid_asset_receipt:${JSON.stringify(validate.errors)}`);
    return;
  }
  if (!isAssetRoute(path)) return;
  const route = routes.find(
    (r) => r.op.method === method && r.pattern.test(path),
  );
  if (!route) throw Error(`uncovered_wire_route:${method} ${path}`);
  if (response.statusCode < 400 && response.statusCode !== route.op.status)
    throw Error(
      `unexpected_wire_status:${route.op.operationId}:${response.statusCode}`,
    );
  if (response.statusCode < 400) {
    if (response.headers["cache-control"] !== "no-store")
      throw Error("asset_cache_header");
    if (route.op.outputMime) {
      if (
        !route.op.outputMime.includes(
          String(response.headers["content-type"]),
        ) ||
        response.headers["x-content-type-options"] !== "nosniff" ||
        response.headers["content-security-policy"] !==
          "default-src 'none'; sandbox" ||
        response.headers["cross-origin-resource-policy"] !== "same-origin" ||
        !Buffer.isBuffer(response.rawPayload) ||
        response.rawPayload.length === 0 ||
        response.rawPayload.length >
          (route.op.attachment ? 20 : 68) * 1024 * 1024 ||
        (route.op.attachment &&
          !String(response.headers["content-disposition"]).startsWith(
            "attachment; filename*=UTF-8''",
          ))
      )
        throw Error("asset_binary_contract");
      checked.add(route.op.operationId);
      return;
    }
  }
  const name = response.statusCode >= 400 ? "ApiError" : route.op.response;
  if (!name) throw Error("missing_wire_response_schema");
  const validate = assetWireSchema(name);
  if (!validate(response.json()))
    throw Error(
      `invalid_wire_response:${route.op.operationId}:${JSON.stringify(validate.errors)}`,
    );
  if (response.statusCode === route.op.status)
    checked.add(route.op.operationId);
}
export function assetWireCoverage() {
  return [...checked].sort();
}

export function writeAssetWireCoverage(name: "assets") {
  const folder = new URL("../../../.local/v2/asset-contract/", import.meta.url);
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    new URL(`${name}.json`, folder),
    `${JSON.stringify({ operations: assetWireCoverage() }, null, 2)}\n`,
  );
}
