import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { thumbnailApiOperations } from "@webcg/contracts";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { isThumbnailRoute } from "../../../apps/api/src/thumbnail-contract";

export const thumbnailWireDocument = JSON.parse(
  readFileSync(
    new URL("../../../docs/v2/thumbnail.openapi.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({
  $id: "urn:webcg:thumbnail",
  components: thumbnailWireDocument.components,
});
export const thumbnailWireSchema = (name: string) => {
  const validate = ajv.getSchema(
    `urn:webcg:thumbnail#/components/schemas/${name}`,
  );
  if (!validate) throw Error(`missing_wire_schema:${name}`);
  return validate;
};
const routes = [...thumbnailApiOperations]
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
const metadata = new Map<string, import("@webcg/contracts").Thumbnail>();
/** Independently validate actual HTTP bytes against the checked-in JSON artifact. */
export function checkThumbnailWire(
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
  if (!isThumbnailRoute(path)) return;
  const route = routes.find(
    (r) => r.op.method === method && r.pattern.test(path),
  );
  if (!route) throw Error(`uncovered_wire_route:${method} ${path}`);
  if (response.statusCode < 400 && response.statusCode !== route.op.status)
    throw Error(
      `unexpected_wire_status:${route.op.operationId}:${response.statusCode}`,
    );
  if (response.statusCode === 200) {
    if (
      response.headers["cache-control"] !== "private, no-store" ||
      response.headers["x-content-type-options"] !== "nosniff" ||
      response.headers["cross-origin-resource-policy"] !== "same-origin"
    )
      throw Error("thumbnail_headers");
    if (route.op.outputMime) {
      const key = new URL(url, "http://fixture").searchParams.get("key") ?? "";
      const previous = metadata.get(key);
      const media =
        route.op.outputMime === "image/png"
          ? previous?.poster
          : previous?.motion;
      if (
        !media ||
        response.headers["content-type"] !== route.op.outputMime ||
        Number(response.headers["content-length"]) !==
          response.rawPayload.length ||
        response.rawPayload.length !== media.byteLength ||
        createHash("sha256").update(response.rawPayload).digest("hex") !==
          media.sha256
      )
        throw Error("thumbnail_binary_contract");
      checked.add(route.op.operationId);
      return;
    }
    const value = response.json() as import("@webcg/contracts").Thumbnail;
    metadata.set(value.key, value);
  }
  const name = response.statusCode >= 400 ? "ApiError" : route.op.response;
  if (!name) throw Error("missing_wire_response_schema");
  const validate = thumbnailWireSchema(name);
  if (!validate(response.json()))
    throw Error(
      `invalid_wire_response:${route.op.operationId}:${JSON.stringify(validate.errors)}`,
    );
  if (response.statusCode === route.op.status)
    checked.add(route.op.operationId);
}
export function thumbnailWireCoverage() {
  return [...checked].sort();
}

export function writeThumbnailWireCoverage(name: "thumbnail") {
  const folder = new URL(
    "../../../.local/v2/thumbnail-contract/",
    import.meta.url,
  );
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    new URL(`${name}.json`, folder),
    `${JSON.stringify({ operations: thumbnailWireCoverage() }, null, 2)}\n`,
  );
}
