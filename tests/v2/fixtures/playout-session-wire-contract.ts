import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { playoutSessionApiOperations } from "@webcg/contracts";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { isPlayoutSessionRoute } from "../../../apps/api/src/playout-session-contract";
import { checkWorkspaceOperationWire } from "./operation-wire-contract";

export const playoutSessionWireDocument = JSON.parse(
  readFileSync(
    new URL("../../../docs/v2/playout-session.openapi.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({
  $id: "urn:webcg:playout-session",
  components: playoutSessionWireDocument.components,
});
export const playoutSessionWireSchema = (name: string) => {
  const validate = ajv.getSchema(
    `urn:webcg:playout-session#/components/schemas/${name}`,
  );
  if (!validate) throw Error(`missing_wire_schema:${name}`);
  return validate;
};
const routes = playoutSessionApiOperations.map((op) => ({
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
export function checkPlayoutSessionWire(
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
  if (!isPlayoutSessionRoute(path)) return;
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
      !["application/octet-stream", "font/woff2"].includes(
        String(response.headers["content-type"]),
      ) ||
      response.headers["x-content-type-options"] !== "nosniff" ||
      response.headers["cache-control"] !== "no-store" ||
      !Buffer.isBuffer(response.rawPayload)
    )
      throw Error("invalid_binary_wire_response");
    checked.add(route.op.operationId);
    return;
  }
  const name = response.statusCode >= 400 ? "ApiError" : route.op.response;
  if (!name) throw Error("missing_wire_response_schema");
  const validate = playoutSessionWireSchema(name);
  if (!validate(response.json()))
    throw Error(
      `invalid_wire_response:${route.op.operationId}:${JSON.stringify(validate.errors)}`,
    );
  if (response.statusCode === route.op.status)
    checked.add(route.op.operationId);
}
export function playoutSessionWireCoverage() {
  return [...checked].sort();
}

export function writePlayoutSessionWireCoverage(
  name: "sessions" | "preparations",
) {
  const folder = new URL(
    "../../../.local/v2/playout-session-contract/",
    import.meta.url,
  );
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    new URL(`${name}.json`, folder),
    `${JSON.stringify({ operations: playoutSessionWireCoverage() }, null, 2)}\n`,
  );
}
