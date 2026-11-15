import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { designLibraryApiOperations } from "@webcg/contracts";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { isDesignLibraryRoute } from "../../../apps/api/src/design-library-contract";
import { checkWorkspaceOperationWire } from "./operation-wire-contract";

export const designLibraryWireDocument = JSON.parse(
  readFileSync(
    new URL("../../../docs/v2/design-library.openapi.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({
  $id: "urn:webcg:design-library",
  components: designLibraryWireDocument.components,
});
export const designLibraryWireSchema = (name: string) => {
  const validate = ajv.getSchema(
    `urn:webcg:design-library#/components/schemas/${name}`,
  );
  if (!validate) throw Error(`missing_wire_schema:${name}`);
  return validate;
};
const routes = designLibraryApiOperations.map((op) => ({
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
export function checkDesignLibraryWire(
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
    /\/operations\/(program\.design\.(?:create|save|publish|default)|cuesheet\.design\.apply|bundle\.(?:publish|draft\.(?:open|save)|release\.publish))\/[^/]+$/.test(
      path,
    )
  ) {
    const validate = designLibraryWireSchema(
      response.statusCode >= 400 ? "ApiError" : "Receipt",
    );
    if (!validate(response.json()))
      throw Error(
        `invalid_design-library_receipt:${JSON.stringify(validate.errors)}`,
      );
    if (
      response.statusCode === 200 &&
      (response.json() as { status: string }).status === "committed"
    )
      receipts.add(path.split("/").at(-2) as string);
    return;
  }
  if (!isDesignLibraryRoute(path)) return;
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
  const validate = designLibraryWireSchema(name);
  if (!validate(response.json()))
    throw Error(
      `invalid_wire_response:${route.op.operationId}:${JSON.stringify(validate.errors)}`,
    );
  if (response.statusCode === route.op.status)
    checked.add(route.op.operationId);
}
export function designLibraryWireCoverage() {
  return [...checked].sort();
}

export function writeDesignLibraryWireCoverage(
  name: "designs" | "bundles" | "html",
) {
  const folder = new URL(
    "../../../.local/v2/design-library-contract/",
    import.meta.url,
  );
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    new URL(`${name}.json`, folder),
    `${JSON.stringify({ operations: designLibraryWireCoverage(), receipts: [...receipts].sort() }, null, 2)}\n`,
  );
}

export function designLibraryReceiptAction(method: string, url: string) {
  const id = routes.find(
    (r) => r.op.method === method && r.pattern.test(url.split("?")[0] ?? ""),
  )?.op.operationId;
  const actions: Record<string, string> = {
    createProgramDesign: "program.design.create",
    saveProgramDesign: "program.design.save",
    publishProgramDesign: "program.design.publish",
    setDefaultProgramDesign: "program.design.default",
    applyCuesheetDesign: "cuesheet.design.apply",
    publishBundle: "bundle.publish",
    openBundleDraft: "bundle.draft.open",
    saveBundleDraft: "bundle.draft.save",
    publishBundleDraft: "bundle.release.publish",
  };
  return id ? actions[id] : undefined;
}
