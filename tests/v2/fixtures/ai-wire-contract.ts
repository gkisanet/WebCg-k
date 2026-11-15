import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { aiApiOperations } from "@webcg/contracts";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { isAiRoute } from "../../../apps/api/src/ai-contract";

export const aiWireDocument = JSON.parse(
  readFileSync(
    new URL("../../../docs/v2/ai.openapi.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({
  $id: "urn:webcg:ai",
  components: aiWireDocument.components,
});
export const aiWireSchema = (name: string) => {
  const validate = ajv.getSchema(`urn:webcg:ai#/components/schemas/${name}`);
  if (!validate) throw Error(`missing_wire_schema:${name}`);
  return validate;
};
const routes = [...aiApiOperations]
  .sort(
    (a, b) =>
      (a.path.match(/\{/g)?.length ?? 0) - (b.path.match(/\{/g)?.length ?? 0),
  )
  .map((op) => ({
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
export function checkAiWire(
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
  if (!isAiRoute(path)) return;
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
  const validate = aiWireSchema(name);
  if (!validate(response.json()))
    throw Error(
      `invalid_wire_response:${route.op.operationId}:${JSON.stringify(validate.errors)}`,
    );
  if (response.statusCode === route.op.status)
    checked.add(route.op.operationId);
}
export function aiWireCoverage() {
  return [...checked].sort();
}

export function writeAiWireCoverage(name: "ai" | "ai-settings" | "svg-ai") {
  const folder = new URL("../../../.local/v2/ai-contract/", import.meta.url);
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    new URL(`${name}.json`, folder),
    `${JSON.stringify({ operations: aiWireCoverage() }, null, 2)}\n`,
  );
}
