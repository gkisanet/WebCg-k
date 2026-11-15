import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { OperationPreparation } from "@webcg/contracts";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";

export const operationWireDocument = JSON.parse(
  readFileSync(
    new URL("../../../docs/v2/operation.openapi.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ strict: false, allErrors: true, inlineRefs: false });
addFormats(ajv);
ajv.addSchema({
  $id: "urn:webcg:operation",
  components: operationWireDocument.components,
});
export const operationWireSchema = (name: string) => {
  const validate = ajv.getSchema(
    `urn:webcg:operation#/components/schemas/${name}`,
  );
  if (!validate) throw Error(`missing_operation_wire_schema:${name}`);
  return validate;
};
const actionContracts =
  operationWireDocument.paths[
    "/workspaces/{workspaceId}/operations/{action}/{key}"
  ].get["x-action-contracts"];
/** Exact HTTP bytes checked against the standalone artifact, including the path action/key relationship. */
export function checkWorkspaceOperationWire(
  method: string,
  url: string,
  response: {
    statusCode: number;
    json: () => unknown;
    headers: Record<string, unknown>;
  },
) {
  const prep =
    /^\/api\/v2\/workspaces\/([^/]+)\/operations\/([^/]+)\/([^/]+)\/result\/preparations\/([^/]+)(\/cancel)?$/.exec(
      url.split("?")[0] ?? "",
    );
  if (prep) {
    const mode = prep[5] ? "cancel" : method === "POST" ? "start" : "get";
    const status = mode === "start" ? 202 : 200;
    const raw = response.json();
    const validate = operationWireSchema(
      response.statusCode >= 400 ? "ApiError" : "Preparation",
    );
    if (!validate(raw))
      throw Error(
        `invalid_preparation_http:${JSON.stringify(validate.errors)}`,
      );
    const value = raw as OperationPreparation;
    if (response.statusCode >= 400) return;
    if (
      response.statusCode !== status ||
      response.headers["cache-control"] !== "no-store" ||
      value.workspaceId !== decodeURIComponent(prep[1] ?? "") ||
      value.action !== decodeURIComponent(prep[2] ?? "") ||
      value.key !== decodeURIComponent(prep[3] ?? "") ||
      value.id !== decodeURIComponent(prep[4] ?? "").toLowerCase()
    )
      throw Error("preparation_http_identity");
    if (
      value.status === "ready"
        ? value.manifest?.status !== "committed" ||
          value.manifest.workspaceId !== value.workspaceId ||
          value.manifest.action !== value.action ||
          value.manifest.key !== value.key
        : value.manifest !== null
    )
      throw Error("preparation_http_manifest");
    const folder = new URL(
      "../../../.local/v2/operation-contract/preparations/",
      import.meta.url,
    );
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      new URL(`${mode}.${value.status}.json`, folder),
      `${JSON.stringify({ mode, status: value.status, validatedHttp: true })}\n`,
    );
    return;
  }
  const match =
    /^\/api\/v2\/workspaces\/[^/]+\/operations\/([^/]+)\/([^/]+)(\/result(?:\/chunks)?)?$/.exec(
      url.split("?")[0] ?? "",
    );
  if (!match || method !== "GET") return;
  const transfer = match[3];
  const action = decodeURIComponent(match[1] ?? ""),
    key = decodeURIComponent(match[2] ?? "");
  const contract = actionContracts[action];
  if (response.statusCode < 400 && (response.statusCode !== 200 || !contract))
    throw Error("undocumented_operation_http_success");
  const name =
    response.statusCode >= 400
      ? "ApiError"
      : transfer
        ? transfer.endsWith("/chunks")
          ? "ResultChunk"
          : "ResultManifest"
        : contract.response.$ref.split("/").at(-1);
  const validate = operationWireSchema(name);
  const value = response.json();
  if (!validate(value))
    throw Error(
      `invalid_operation_http:${action}:${JSON.stringify(validate.errors)}`,
    );
  if (response.statusCode !== 200) return;
  if (response.headers["cache-control"] !== "no-store")
    throw Error("operation_cache_header");
  if (!value || typeof value !== "object" || !("status" in value))
    throw Error("operation_http_status");
  if (
    value.status === "committed" &&
    (transfer || contract.echoesActionAndKey) &&
    (!("action" in value) ||
      value.action !== action ||
      !("key" in value) ||
      value.key !== key)
  )
    throw Error("operation_http_identity");
  if (transfer) {
    const folder = new URL(
      "../../../.local/v2/operation-contract/transfers/",
      import.meta.url,
    );
    mkdirSync(folder, { recursive: true });
    const mode = transfer.endsWith("/chunks") ? "chunk" : "manifest";
    writeFileSync(
      new URL(`${action}.${mode}.${value.status}.json`, folder),
      `${JSON.stringify({ action, mode, status: value.status, validatedHttp: true })}\n`,
    );
    return;
  }
  const folder = new URL(
    "../../../.local/v2/operation-contract/actions/",
    import.meta.url,
  );
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    new URL(`${action}.${value.status}.json`, folder),
    `${JSON.stringify({ action, status: value.status, validatedHttp: true }, null, 2)}\n`,
  );
}
