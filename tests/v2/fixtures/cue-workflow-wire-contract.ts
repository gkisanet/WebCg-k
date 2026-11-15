import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cueWorkflowApiOperations } from "@webcg/contracts";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { isCueWorkflowRoute } from "../../../apps/api/src/cue-workflow-contract";
import { checkWorkspaceOperationWire } from "./operation-wire-contract";

export const cueWorkflowWireDocument = JSON.parse(
  readFileSync(
    new URL("../../../docs/v2/cue-workflow.openapi.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({
  $id: "urn:webcg:cue-workflow",
  components: cueWorkflowWireDocument.components,
});
export const cueWorkflowWireSchema = (name: string) => {
  const validate = ajv.getSchema(
    `urn:webcg:cue-workflow#/components/schemas/${name}`,
  );
  if (!validate) throw Error(`missing_wire_schema:${name}`);
  return validate;
};
const routes = [...cueWorkflowApiOperations]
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
const receipts = new Set<string>();
/** Independently validate actual HTTP bytes against the checked-in JSON artifact. */
export function checkCueWorkflowWire(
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
  if (/\/operations\/cuesheet\.(?:workflow|handoff)\//.test(path)) {
    const validate = cueWorkflowWireSchema(
      response.statusCode >= 400 ? "ApiError" : "Receipt",
    );
    if (!validate(response.json()))
      throw Error(
        `invalid_cue-workflow_receipt:${JSON.stringify(validate.errors)}`,
      );
    if (
      response.statusCode === 200 &&
      (response.json() as { status: string }).status === "committed"
    )
      receipts.add(path.split("/").at(-2) as string);
    return;
  }
  if (!isCueWorkflowRoute(path)) return;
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
  const validate = cueWorkflowWireSchema(name);
  if (!validate(response.json()))
    throw Error(
      `invalid_wire_response:${route.op.operationId}:${JSON.stringify(validate.errors)}`,
    );
  if (response.statusCode === route.op.status)
    checked.add(route.op.operationId);
}
export function cueWorkflowWireCoverage() {
  return [...checked].sort();
}

export function writeCueWorkflowWireCoverage(
  name:
    | "workflow"
    | "handoff"
    | "preparation"
    | "status"
    | "monitor"
    | "source",
) {
  const folder = new URL(
    "../../../.local/v2/cue-workflow-contract/",
    import.meta.url,
  );
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    new URL(`${name}.json`, folder),
    `${JSON.stringify({ operations: cueWorkflowWireCoverage(), receipts: [...receipts].sort() }, null, 2)}\n`,
  );
}

export function cueWorkflowReceiptAction(method: string, url: string) {
  const id = routes.find(
    (r) => r.op.method === method && r.pattern.test(url.split("?")[0] ?? ""),
  )?.op.operationId;
  const actions: Record<string, string> = {
    updateCuesheetWorkflow: "cuesheet.workflow",
    commandCuesheetHandoff: "cuesheet.handoff",
  };
  return id ? actions[id] : undefined;
}
